"""Motor de análise forense para o Console Investigativo do SafeOne.

Separa rigorosamente:
  1. DADOS CONCRETOS (fatos brutos do cadastro, livro-razão de transferências e contestações MED)
  2. DADOS CALCULADOS (score ponderado, dwell time FIFO, coeficiente de variação das entradas,
     rastreabilidade em cascata MED 2.0 por salto e propagação de contaminação a montante)
  3. QUESITOS PERICIAIS PRÉ-RESPONDIDOS (as 6 perguntas canônicas que orientam a decisão humana)

Usa exatamente o mesmo universo determinístico de `orchestrate/safeone_tools.py` para manter
100% de paridade numérica com o agente conversacional no watsonx Orchestrate.
"""
from __future__ import annotations

import math
import pathlib
import statistics
import sys
import types
from collections import defaultdict
from datetime import datetime, timedelta
from typing import Any

ROOT = pathlib.Path(__file__).resolve().parent

# Permite rodar o console mesmo em ambientes Python onde o pacote pesado
# `ibm-watsonx-orchestrate` não esteja instalado localmente, sem alterar `safeone_tools.py`.
try:
    import ibm_watsonx_orchestrate  # noqa: F401
except ModuleNotFoundError:
    pkg = types.ModuleType("ibm_watsonx_orchestrate")
    ab = types.ModuleType("ibm_watsonx_orchestrate.agent_builder")
    tools_mod = types.ModuleType("ibm_watsonx_orchestrate.agent_builder.tools")

    def _noop_tool(fn=None, **_kwargs):
        if fn is None:
            return lambda f: f
        return fn

    tools_mod.tool = _noop_tool
    pkg.agent_builder = ab
    ab.tools = tools_mod
    sys.modules["ibm_watsonx_orchestrate"] = pkg
    sys.modules["ibm_watsonx_orchestrate.agent_builder"] = ab
    sys.modules["ibm_watsonx_orchestrate.agent_builder.tools"] = tools_mod

if str(ROOT.parent / "orchestrate") not in sys.path:
    sys.path.insert(0, str(ROOT.parent / "orchestrate"))

import safeone_tools as st  # noqa: E402

RECENT_MULE_AGE_DAYS = 30
ESTABLISHED_AGE_DAYS = 90


def unwrap(result: Any) -> Any:
    """Extrai o dicionário puro caso o ADK embrulhe o retorno em ToolResponse."""
    return getattr(result, "content", result)


def brl(v: float) -> str:
    s = f"{v:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return f"R$ {s}"


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() + "Z" if dt else None


def _mins_ago(now: datetime, dt: datetime) -> int:
    return max(0, int(round((now - dt).total_seconds() / 60)))


def _account_age_days(now: datetime, acc: dict) -> int:
    return max(0, (now - acc["opened_at"]).days)


def _compute_dwell_metrics(inbound_txs: list[dict], outbound_txs: list[dict]) -> dict[str, Any]:
    """Calcula métricas temporais de retenção (Dwell Time) por pareamento cronológico FIFO."""
    if not inbound_txs or not outbound_txs:
        return {
            "has_outflow": bool(outbound_txs),
            "min_lag_minutes": None,
            "fifo_avg_minutes": None,
            "burst_duration_minutes": (
                int(round((max(t["at"] for t in inbound_txs) - min(t["at"] for t in inbound_txs)).total_seconds() / 60))
                if len(inbound_txs) > 1
                else 0
            ),
            "first_in_at": _iso(min((t["at"] for t in inbound_txs), default=None)),
            "last_in_at": _iso(max((t["at"] for t in inbound_txs), default=None)),
            "first_out_at": _iso(min((t["at"] for t in outbound_txs), default=None)),
            "last_out_at": _iso(max((t["at"] for t in outbound_txs), default=None)),
            "formula": "Sem par entrada→saída na janela para cálculo de retenção.",
        }

    ins_sorted = sorted(inbound_txs, key=lambda x: x["at"])
    outs_sorted = sorted(outbound_txs, key=lambda x: x["at"])

    # Menor intervalo positivo entre uma entrada já recebida e a saída subsequente
    lags: list[float] = []
    for out_tx in outs_sorted:
        prior_ins = [in_tx["at"] for in_tx in ins_sorted if in_tx["at"] <= out_tx["at"]]
        if prior_ins:
            lags.append((out_tx["at"] - max(prior_ins)).total_seconds() / 60.0)
    min_lag = round(min(lags), 1) if lags else None

    # Pareamento contábil FIFO ponderado pelo valor (quanto tempo cada R$ ficou parado)
    pool = [[in_tx["at"], float(in_tx["amount"])] for in_tx in ins_sorted]
    weighted_minutes = 0.0
    matched_amount = 0.0
    p_idx = 0
    for out_tx in outs_sorted:
        rem = float(out_tx["amount"])
        while rem > 1e-6 and p_idx < len(pool):
            in_at, avail = pool[p_idx]
            if in_at > out_tx["at"]:
                break
            take = min(rem, avail)
            dt_min = max(0.0, (out_tx["at"] - in_at).total_seconds() / 60.0)
            weighted_minutes += take * dt_min
            matched_amount += take
            pool[p_idx][1] -= take
            rem -= take
            if pool[p_idx][1] <= 1e-6:
                p_idx += 1

    fifo_avg = round(weighted_minutes / matched_amount, 1) if matched_amount > 0 else None
    burst_min = (
        int(round((ins_sorted[-1]["at"] - ins_sorted[0]["at"]).total_seconds() / 60.0))
        if len(ins_sorted) > 1
        else 0
    )

    return {
        "has_outflow": True,
        "min_lag_minutes": min_lag,
        "fifo_avg_minutes": fifo_avg,
        "burst_duration_minutes": burst_min,
        "first_in_at": _iso(ins_sorted[0]["at"]),
        "last_in_at": _iso(ins_sorted[-1]["at"]),
        "first_out_at": _iso(outs_sorted[0]["at"]),
        "last_out_at": _iso(outs_sorted[-1]["at"]),
        "formula": "Δt_min = T(1ª saída) − T(última entrada anterior); Dwell FIFO = média ponderada por R$ (FIFO).",
    }


def _compute_inflow_stats(inbound_txs: list[dict], accounts: dict[str, dict]) -> dict[str, Any]:
    """Analisa a distribuição estatística dos valores recebidos (separa golpe difuso de rateio fixo)."""
    if not inbound_txs:
        return {
            "count": 0,
            "distinct_senders": 0,
            "distinct_institutions": 0,
            "mean_amount": 0.0,
            "median_amount": 0.0,
            "min_amount": 0.0,
            "max_amount": 0.0,
            "cv_percent": 0.0,
            "pattern": "sem_entradas",
            "pattern_label": "Sem entradas recentes",
            "formula": "CV = (desvio_padrão / média) × 100 sobre os valores de entrada em 24h.",
        }

    amounts = [t["amount"] for t in inbound_txs]
    mean_v = statistics.fmean(amounts)
    med_v = statistics.median(amounts)
    stdev_v = statistics.pstdev(amounts) if len(amounts) > 1 else 0.0
    cv = round((stdev_v / mean_v) * 100, 1) if mean_v > 0 else 0.0
    senders = {t["src"] for t in inbound_txs}
    insts = {accounts[t["src"]]["institution"] for t in inbound_txs}

    if len(amounts) >= 3 and cv < 3.0:
        pattern = "cotas_identicas"
        pattern_label = "Cotas idênticas (padrão típico de rateio/mensalidade)"
    elif len(insts) >= 8 and cv >= 20.0:
        pattern = "arrecadacao_difusa"
        pattern_label = "Valores heterogêneos multi-instituição (típico de arrecadação de golpes)"
    elif mean_v < 250.0 and len(amounts) >= 15:
        pattern = "varejo_pulverizado"
        pattern_label = "Micro-recebimentos pulverizados (típico de varejo/comércio)"
    else:
        pattern = "misto"
        pattern_label = "Entradas variadas sem concentração extrema"

    return {
        "count": len(amounts),
        "distinct_senders": len(senders),
        "distinct_institutions": len(insts),
        "mean_amount": round(mean_v, 2),
        "median_amount": round(med_v, 2),
        "min_amount": round(min(amounts), 2),
        "max_amount": round(max(amounts), 2),
        "cv_percent": cv,
        "pattern": pattern,
        "pattern_label": pattern_label,
        "formula": "CV = (σ / μ) × 100 calculado sobre as entradas da janela de 24h.",
    }


def list_directory(
    world: dict,
    q: str = "",
    filter_kind: str = "all",
    limit: int = 80,
) -> dict[str, Any]:
    """Diretório pesquisável de todas as contas para a Zona de Consulta Livre."""
    now = world["now"]
    since_24h = now - timedelta(hours=24)
    since_2h = now - timedelta(hours=st.WINDOW_HOURS)

    in_24h: dict[str, float] = defaultdict(float)
    out_24h: dict[str, float] = defaultdict(float)
    in_cnt_24h: dict[str, int] = defaultdict(int)
    active_2h: set[str] = set()
    hop_targets: set[str] = set()

    # Identifica contas com caso ativo para marcar seus destinos diretos/indiretos na consulta
    suspicious_ids: set[str] = set()
    for t in world["txs"]:
        if t["at"] > since_24h:
            in_24h[t["dst"]] += t["amount"]
            out_24h[t["src"]] += t["amount"]
            in_cnt_24h[t["dst"]] += 1
        if t["at"] > since_2h:
            active_2h.add(t["dst"])

    for aid in active_2h:
        r = st._assess(world, aid)
        if r["above_threshold"]:
            suspicious_ids.add(aid)

    for t in world["txs"]:
        if t["at"] > since_24h and t["src"] in suspicious_ids:
            hop_targets.add(t["dst"])
    for t in world["txs"]:
        if t["at"] > since_24h and t["src"] in hop_targets:
            hop_targets.add(t["dst"])

    disputes_by_dst: dict[str, int] = defaultdict(int)
    disputes_by_src: dict[str, int] = defaultdict(int)
    for d in world["disputes"]:
        disputes_by_dst[d["dst"]] += 1
        disputes_by_src[d["src"]] += 1

    q_norm = q.strip().lower()
    items: list[dict[str, Any]] = []

    for aid, acc in world["accounts"].items():
        age = _account_age_days(now, acc)
        inst_code = acc["institution"]
        inst_name = st.INSTITUTIONS[inst_code]
        has_disp = disputes_by_dst[aid] > 0
        is_victim = disputes_by_src[aid] > 0
        is_hop = aid in hop_targets and age < ESTABLISHED_AGE_DAYS

        if filter_kind == "recent" and age >= RECENT_MULE_AGE_DAYS:
            continue
        if filter_kind == "disputed" and not (has_disp or is_victim):
            continue
        if filter_kind == "pj" and acc["type"] != "PJ":
            continue
        if filter_kind == "hops" and not (aid in suspicious_ids or aid in hop_targets):
            continue

        if q_norm:
            hay = f"{aid} {acc['holder']} {inst_code} {inst_name} {acc['type']}".lower()
            if q_norm not in hay:
                continue

        # Prioridade de ordenação: casos suspeitos -> saltos -> contestadas -> maior entrada 24h
        priority = (
            3 if aid in suspicious_ids else
            2 if is_hop else
            1 if (has_disp or is_victim) else
            0
        )
        items.append({
            "account_id": aid,
            "holder": acc["holder"],
            "holder_type": acc["type"],
            "institution_code": inst_code,
            "institution_name": inst_name,
            "age_days": age,
            "inbound_24h": round(in_24h[aid], 2),
            "outbound_24h": round(out_24h[aid], 2),
            "inbound_count_24h": in_cnt_24h[aid],
            "disputes_received": disputes_by_dst[aid],
            "disputes_opened": disputes_by_src[aid],
            "is_suspicious_case": aid in suspicious_ids,
            "is_downstream_hop": aid in hop_targets,
            "_priority": priority,
        })

    items.sort(key=lambda x: (-x["_priority"], -x["inbound_24h"], x["account_id"]))
    total_matches = len(items)
    trimmed = [{k: v for k, v in it.items() if k != "_priority"} for it in items[:limit]]

    return {
        "total_accounts": len(world["accounts"]),
        "matched_count": total_matches,
        "accounts": trimmed,
    }


def build_workspace(world: dict, account_id: str, session_state: dict[str, Any]) -> dict[str, Any]:
    """Constrói o dossiê interativo completo de uma conta (com ou sem caso aberto).

    Retorna blocos explicitamente separados:
      - `concrete_facts`: fatos brutos e imutáveis do ledger/cadastro
      - `calculated_metrics`: inferências periciais, score, dwell time, CV, cascata MED 2.0
      - `topology`: nós, arestas e camadas para o Grafo de Vínculos e para o Sankey
      - `timeline`: eventos minuto a minuto para a Linha do Tempo Sincronizada
      - `forensic_questions`: os 6 quesitos críticos pré-respondidos com base factual e calculada
      - `decision_desk`: ações propostas + extensões de cascata MED 2.0 + estado atual da sessão
    """
    st._check_account(world, account_id)
    now = world["now"]
    accs = world["accounts"]
    acc = accs[account_id]
    since_24h = now - timedelta(hours=24)
    since_2h = now - timedelta(hours=st.WINDOW_HOURS)
    since_30d = now - timedelta(days=30)

    # Índices de contestações
    dispute_by_tx: dict[str, dict] = {d["transaction_id"]: d for d in world["disputes"]}
    disputes_by_dst: dict[str, list[dict]] = defaultdict(list)
    for d in world["disputes"]:
        disputes_by_dst[d["dst"]].append(d)

    # Transações em 24h indexadas
    txs_24h = [t for t in world["txs"] if t["at"] > since_24h]
    out_24h_idx: dict[str, list[dict]] = defaultdict(list)
    in_24h_idx: dict[str, list[dict]] = defaultdict(list)
    for t in txs_24h:
        out_24h_idx[t["src"]].append(t)
        in_24h_idx[t["dst"]].append(t)

    direct_in = sorted(in_24h_idx[account_id], key=lambda x: x["at"])
    direct_out = sorted(out_24h_idx[account_id], key=lambda x: x["at"])

    # Histórico anterior (30d excluindo as últimas 2h, igual ao baseline do Sentinela)
    prior_30d_in = [
        t for t in world["txs"]
        if t["dst"] == account_id and since_30d < t["at"] <= since_2h
    ]
    prior_30d_out = [
        t for t in world["txs"]
        if t["src"] == account_id and since_30d < t["at"] <= since_2h
    ]

    # ------------------------------------------------------------------
    # 1. RASTREAMENTO MULTI-SALTO COM CAUSALIDADE TEMPORAL (Upstream & Downstream)
    # ------------------------------------------------------------------
    # Salto +1 (destinos diretos a partir de `account_id`)
    hop1_first_at: dict[str, datetime] = {}
    hop1_received: dict[str, float] = defaultdict(float)
    hop1_txs: dict[str, list[dict]] = defaultdict(list)
    for t in direct_out:
        dst = t["dst"]
        hop1_received[dst] += t["amount"]
        hop1_txs[dst].append(t)
        if dst not in hop1_first_at or t["at"] < hop1_first_at[dst]:
            hop1_first_at[dst] = t["at"]

    # Salto +2 (saídas de um destino de Salto +1 ocorridas APÓS receber da conta foco)
    hop2_edges: list[dict] = []
    hop1_forwarded_causal: dict[str, float] = defaultdict(float)
    hop2_received_by_node: dict[str, float] = defaultdict(float)
    hop2_first_at: dict[str, datetime] = {}
    for h1_id, first_in_dt in hop1_first_at.items():
        for t in sorted(out_24h_idx[h1_id], key=lambda x: x["at"]):
            if t["at"] >= first_in_dt and t["dst"] != account_id:
                hop2_edges.append(t)
                hop1_forwarded_causal[h1_id] += t["amount"]
                hop2_received_by_node[t["dst"]] += t["amount"]
                if t["dst"] not in hop2_first_at or t["at"] < hop2_first_at[t["dst"]]:
                    hop2_first_at[t["dst"]] = t["at"]

    # Salto +3 eventual (caso exista cadeia mais longa)
    hop3_edges: list[dict] = []
    hop2_forwarded_causal: dict[str, float] = defaultdict(float)
    for h2_id, first_in_dt in hop2_first_at.items():
        for t in sorted(out_24h_idx[h2_id], key=lambda x: x["at"]):
            if t["at"] >= first_in_dt and t["dst"] not in (account_id, *hop1_first_at.keys()):
                hop3_edges.append(t)
                hop2_forwarded_causal[h2_id] += t["amount"]

    # Origem -1 (remetentes diretos para `account_id`) e Origem -2 (contaminação a montante!)
    upstream_hop1_ids = {t["src"] for t in direct_in}
    upstream_hop2_edges: list[dict] = []
    upstream_alerts: list[dict[str, Any]] = []

    for u1_id in sorted(upstream_hop1_ids):
        u1_risk = st._assess(world, u1_id)
        u1_age = _account_age_days(now, accs[u1_id])
        u1_disputes = disputes_by_dst[u1_id]
        # Se a origem direta é suspeita, recente (<30d) ou tem contestação, rastreamos Origem -2!
        if u1_risk["above_threshold"] or u1_disputes or u1_age < RECENT_MULE_AGE_DAYS:
            last_sent_to_focus = max(t["at"] for t in direct_in if t["src"] == u1_id)
            u2_in = [t for t in in_24h_idx[u1_id] if t["at"] <= last_sent_to_focus]
            upstream_hop2_edges.extend(u2_in)
            if u1_risk["above_threshold"] or u1_disputes:
                sent_val = round(sum(t["amount"] for t in direct_in if t["src"] == u1_id), 2)
                upstream_alerts.append({
                    "source_account_id": u1_id,
                    "hop_distance": 1,
                    "source_score": u1_risk["score"],
                    "source_disputes": len(u1_disputes),
                    "amount_received": sent_val,
                    "message": (
                        f"Recebeu {brl(sent_val)} diretamente de {u1_id} "
                        f"(Score {u1_risk['score']}/100, {len(u1_disputes)} contestação(ões) MED)."
                    ),
                })
            else:
                # Verifica se o remetente u1 (recente) recebeu de um u2 com caso crítico (2º salto!)
                u2_ids = {t["src"] for t in u2_in}
                for u2_id in sorted(u2_ids):
                    u2_risk = st._assess(world, u2_id)
                    u2_disputes = disputes_by_dst[u2_id]
                    if u2_risk["above_threshold"] or u2_disputes:
                        via_val = round(sum(t["amount"] for t in direct_in if t["src"] == u1_id), 2)
                        upstream_alerts.append({
                            "source_account_id": u2_id,
                            "intermediary_account_id": u1_id,
                            "hop_distance": 2,
                            "source_score": u2_risk["score"],
                            "source_disputes": len(u2_disputes),
                            "amount_received": via_val,
                            "message": (
                                f"Contaminação de 2º salto: recebeu {brl(via_val)} via {u1_id}, "
                                f"originados da conta investigada {u2_id} "
                                f"(Score {u2_risk['score']}/100, {len(u2_disputes)} contestação(ões) MED)."
                            ),
                        })

    # ------------------------------------------------------------------
    # 2. DADOS CALCULADOS: Score, Dwell Time, Estatística e Cascata MED 2.0
    # ------------------------------------------------------------------
    base_score_obj = unwrap(st.score_account(account_id))
    total_in_24h = round(sum(t["amount"] for t in direct_in), 2)
    total_out_24h = round(sum(t["amount"] for t in direct_out), 2)
    retained_center = round(max(0.0, total_in_24h - total_out_24h), 2)
    pass_ratio_24h = round(total_out_24h / total_in_24h, 4) if total_in_24h > 0 else 0.0
    age_days = _account_age_days(now, acc)

    dwell = _compute_dwell_metrics(direct_in, direct_out)
    inflow_stats = _compute_inflow_stats(direct_in, accs)

    # Cálculo pericial de recuperabilidade em cascata (MED 2.0 — Conservação Limitada / LIBR)
    cascade_breakdown: list[dict[str, Any]] = []
    if total_in_24h > 0 and retained_center > 0:
        cascade_breakdown.append({
            "hop": 0,
            "account_id": account_id,
            "holder": acc["holder"],
            "institution_name": st.INSTITUTIONS[acc["institution"]],
            "age_days": age_days,
            "received": total_in_24h,
            "forwarded": total_out_24h,
            "retained_amount": retained_center,
            "share_of_inflow_pct": round(100.0 * retained_center / total_in_24h, 1),
            "eligible_med_block": age_days < ESTABLISHED_AGE_DAYS or base_score_obj["above_threshold"],
            "layer_label": "Conta Central (MED 1.0)",
        })

    scale_h1 = min(1.0, total_in_24h / total_out_24h) if total_out_24h > 0 else 0.0
    for h1_id, raw_rec_val in sorted(hop1_received.items(), key=lambda kv: -kv[1]):
        rec_val = raw_rec_val * scale_h1
        h1_acc = accs[h1_id]
        h1_age = _account_age_days(now, h1_acc)
        fwd_val = min(rec_val, hop1_forwarded_causal[h1_id] * scale_h1)
        ret_val = round(max(0.0, rec_val - fwd_val), 2)
        eligible = h1_age < ESTABLISHED_AGE_DAYS or hop1_forwarded_causal[h1_id] > 0
        cascade_breakdown.append({
            "hop": 1,
            "account_id": h1_id,
            "holder": h1_acc["holder"],
            "institution_name": st.INSTITUTIONS[h1_acc["institution"]],
            "age_days": h1_age,
            "received": round(rec_val, 2),
            "forwarded": round(fwd_val, 2),
            "retained_amount": ret_val,
            "share_of_inflow_pct": round(100.0 * ret_val / total_in_24h, 1) if total_in_24h > 0 else 0.0,
            "eligible_med_block": eligible,
            "layer_label": "1º Salto (MED 2.0)" if eligible else "1º Salto · Conta Estabelecida",
        })

    for h2_id, raw_rec_val in sorted(hop2_received_by_node.items(), key=lambda kv: -kv[1]):
        h2_acc = accs[h2_id]
        h2_age = _account_age_days(now, h2_acc)
        # Limita ao que de fato veio da conta foco (proporcional/conservador)
        capped_rec = min(raw_rec_val * scale_h1, total_in_24h)
        fwd_val = min(capped_rec, hop2_forwarded_causal[h2_id] * scale_h1)
        ret_val = round(max(0.0, capped_rec - fwd_val), 2)
        eligible = h2_age < ESTABLISHED_AGE_DAYS
        cascade_breakdown.append({
            "hop": 2,
            "account_id": h2_id,
            "holder": h2_acc["holder"],
            "institution_name": st.INSTITUTIONS[h2_acc["institution"]],
            "age_days": h2_age,
            "received": round(capped_rec, 2),
            "forwarded": round(fwd_val, 2),
            "retained_amount": ret_val,
            "share_of_inflow_pct": round(100.0 * ret_val / total_in_24h, 1) if total_in_24h > 0 else 0.0,
            "eligible_med_block": eligible,
            "layer_label": "2º Salto em Cascata (MED 2.0)" if eligible else "2º Salto · Conta Estabelecida",
        })

    med1_recoverable = retained_center if (base_score_obj["above_threshold"] or upstream_alerts) else 0.0
    med2_recoverable = round(
        sum(item["retained_amount"] for item in cascade_breakdown if item["eligible_med_block"]),
        2,
    )
    established_outflow = round(
        sum(item["retained_amount"] for item in cascade_breakdown if not item["eligible_med_block"] and item["hop"] > 0),
        2,
    )

    # Enriquecimento dos 5 sinais com peso matemático exato e alvo de correlação visual
    total_w = sum(st.WEIGHTS.values())
    SIGNAL_TARGETS = {
        "network_fan_in": "inbound",
        "pass_through": "hops",
        "new_account": "focus_account",
        "disputes": "disputed",
        "inbound_spike": "inbound",
    }
    signals_enriched = []
    for s in base_score_obj["signals"]:
        pts = round(100.0 * (s["weight"] * s["value"]) / total_w, 1)
        signals_enriched.append({
            **s,
            "points_contribution": pts,
            "max_points": round(100.0 * s["weight"] / total_w, 1),
            "correlation_filter": SIGNAL_TARGETS.get(s["name"], "all"),
        })
    signals_enriched.sort(key=lambda s: -s["points_contribution"])

    # Classificação tipológica explicável
    direct_disputes = disputes_by_dst[account_id]
    recent_hops_count = sum(1 for item in cascade_breakdown if item["hop"] >= 1 and item["age_days"] < RECENT_MULE_AGE_DAYS)
    if base_score_obj["score"] >= 85 and recent_hops_count >= 1:
        typology = {
            "code": "rede_laranja_pulverizacao",
            "label": "Conta Coletora & Pulverização em Camadas",
            "tone": "critical",
            "summary": "Arrecadação multi-instituição seguida de repasse rápido para contas recém-abertas em cascata.",
        }
    elif upstream_alerts:
        hop_d = min(a["hop_distance"] for a in upstream_alerts)
        typology = {
            "code": f"conta_passagem_salto_{hop_d}",
            "label": f"Conta de Passagem ({hop_d}º Salto de Dispersão)",
            "tone": "critical" if age_days < RECENT_MULE_AGE_DAYS else "warning",
            "summary": "Nó intermediário/final abastecido por recursos provenientes de conta com alerta de fraude.",
        }
    elif base_score_obj["above_threshold"] and inflow_stats["pattern"] == "cotas_identicas" and not direct_disputes:
        typology = {
            "code": "rateio_provavel_fp",
            "label": "Alerta de Rede · Padrão Compatível com Rateio",
            "tone": "warning",
            "summary": "Score acima do limiar por conta recente e repasse, porém com cotas idênticas, destino antigo e zero contestações.",
        }
    elif acc["type"] == "PJ" and age_days >= 365 and not direct_disputes:
        typology = {
            "code": "comercio_estabelecido",
            "label": "Operação Comercial Estabelecida (PJ)",
            "tone": "safe",
            "summary": "Recebimento pulverizado compatível com histórico de 30 dias e maturidade cadastral.",
        }
    elif base_score_obj["above_threshold"]:
        typology = {
            "code": "anomalia_em_analise",
            "label": "Movimentação Atípica · Revisão Cautelar",
            "tone": "warning",
            "summary": "Combinação parcial de sinais acima do limiar; requer confirmação com origem.",
        }
    else:
        typology = {
            "code": "regular",
            "label": "Movimentação Dentro do Limiar",
            "tone": "safe",
            "summary": "Sem combinação suficiente de sinais para abertura automática de caso.",
        }

    # ------------------------------------------------------------------
    # 3. TOPOLOGIA UNIFICADA (Grafo de Vínculos Multi-Camada + Sankey MED 2.0)
    # ------------------------------------------------------------------
    node_ids_in_scope = {account_id}
    node_layer: dict[str, int] = {account_id: 0}

    for t in direct_in:
        if t["src"] not in node_layer:
            node_layer[t["src"]] = -1
            node_ids_in_scope.add(t["src"])
    for t in upstream_hop2_edges:
        if t["src"] not in node_layer:
            node_layer[t["src"]] = -2
            node_ids_in_scope.add(t["src"])
    for h1_id in hop1_first_at:
        if h1_id not in node_layer:
            node_layer[h1_id] = 1
            node_ids_in_scope.add(h1_id)
    for t in hop2_edges:
        if t["dst"] not in node_layer:
            node_layer[t["dst"]] = 2
            node_ids_in_scope.add(t["dst"])
    for t in hop3_edges:
        if t["dst"] not in node_layer:
            node_layer[t["dst"]] = 3
            node_ids_in_scope.add(t["dst"])

    relevant_txs = (
        [(t, -2) for t in upstream_hop2_edges]
        + [(t, -1) for t in direct_in]
        + [(t, 1) for t in direct_out]
        + [(t, 2) for t in hop2_edges]
        + [(t, 3) for t in hop3_edges]
    )

    # Deduplica transações mantendo seu nível de salto na cadeia
    seen_tx_ids: set[str] = set()
    chain_txs: list[tuple[dict, int]] = []
    for t, lvl in relevant_txs:
        if t["id"] not in seen_tx_ids:
            seen_tx_ids.add(t["id"])
            chain_txs.append((t, lvl))

    # Agrega arestas para o grafo
    edge_map: dict[tuple[str, str], dict[str, Any]] = {}
    for t, lvl in chain_txs:
        key = (t["src"], t["dst"])
        disp = dispute_by_tx.get(t["id"])
        e = edge_map.setdefault(key, {
            "id": f"{t['src']}->{t['dst']}",
            "source": t["src"],
            "target": t["dst"],
            "hop_level": lvl,
            "total_amount": 0.0,
            "tx_count": 0,
            "channels": set(),
            "first_at": t["at"],
            "last_at": t["at"],
            "disputed_count": 0,
            "disputed_amount": 0.0,
            "tx_ids": [],
        })
        e["total_amount"] = round(e["total_amount"] + t["amount"], 2)
        e["tx_count"] += 1
        e["channels"].add(t["channel"])
        e["first_at"] = min(e["first_at"], t["at"])
        e["last_at"] = max(e["last_at"], t["at"])
        e["tx_ids"].append(t["id"])
        if disp:
            e["disputed_count"] += 1
            e["disputed_amount"] = round(e["disputed_amount"] + disp["amount"], 2)

    graph_edges = [
        {
            **{k: v for k, v in e.items() if k not in ("channels", "first_at", "last_at")},
            "channels": sorted(e["channels"]),
            "first_at": _iso(e["first_at"]),
            "last_at": _iso(e["last_at"]),
            "minutes_ago_last": _mins_ago(now, e["last_at"]),
        }
        for e in sorted(edge_map.values(), key=lambda x: (x["hop_level"], -x["total_amount"]))
    ]

    # Monta os nós enriquecidos com métricas locais para o Grafo e para o Inspetor Lateral
    cascade_by_acc = {item["account_id"]: item for item in cascade_breakdown}
    graph_nodes: list[dict[str, Any]] = []
    for nid in sorted(node_ids_in_scope, key=lambda x: (node_layer[x], x)):
        n_acc = accs[nid]
        n_age = _account_age_days(now, n_acc)
        n_in_24 = round(sum(t["amount"] for t in in_24h_idx[nid]), 2)
        n_out_24 = round(sum(t["amount"] for t in out_24h_idx[nid]), 2)
        n_ret_24 = round(max(0.0, n_in_24 - n_out_24), 2)
        n_disp_in = len(disputes_by_dst[nid])
        n_disp_out = sum(1 for d in world["disputes"] if d["src"] == nid and d["dst"] in node_ids_in_scope)
        casc = cascade_by_acc.get(nid)
        layer = node_layer[nid]

        if nid == account_id:
            role_label = "Conta Investigada (Foco)"
            risk_kind = "focus_high" if (base_score_obj["score"] >= 85 or upstream_alerts) else (
                "focus_mid" if base_score_obj["above_threshold"] else "focus_low"
            )
        elif layer < 0:
            if n_disp_in or (n_age < RECENT_MULE_AGE_DAYS and layer == -1 and upstream_alerts):
                role_label = "Origem Contaminada (Coletora)" if layer == -1 else "Vítima / Origem Inicial"
                risk_kind = "suspicious_origin"
            elif n_disp_out:
                role_label = "Vítima (Abriu Contestação MED)"
                risk_kind = "victim_disputed"
            else:
                role_label = "Remetente / Origem" if layer == -1 else "Origem Inicial (-2 Saltos)"
                risk_kind = "origin"
        else:
            if n_age < RECENT_MULE_AGE_DAYS:
                role_label = f"{layer}º Salto · Conta Recente ({n_age}d)"
                risk_kind = "mule_recent"
            elif n_age < ESTABLISHED_AGE_DAYS:
                role_label = f"{layer}º Salto · Conta Intermediária ({n_age}d)"
                risk_kind = "mule_mid"
            else:
                role_label = f"{layer}º Salto · Conta Estabelecida ({n_age}d)"
                risk_kind = "established"

        graph_nodes.append({
            "account_id": nid,
            "holder": n_acc["holder"],
            "holder_type": n_acc["type"],
            "institution_code": n_acc["institution"],
            "institution_name": st.INSTITUTIONS[n_acc["institution"]],
            "opened_at": _iso(n_acc["opened_at"]),
            "age_days": n_age,
            "layer": layer,
            "role_label": role_label,
            "risk_kind": risk_kind,
            "inbound_24h": n_in_24,
            "outbound_24h": n_out_24,
            "retained_24h": n_ret_24,
            "cascade_received": casc["received"] if casc else 0.0,
            "cascade_forwarded": casc["forwarded"] if casc else 0.0,
            "cascade_retained": casc["retained_amount"] if casc else 0.0,
            "disputes_received": n_disp_in,
            "disputes_opened": n_disp_out,
        })

    # Dados dedicados ao Sankey Proporcional (sem ocultar contas antigas!)
    sankey_sources_by_inst: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"amount": 0.0, "transfers": 0, "disputed": 0, "accounts": set(), "tx_ids": []}
    )
    for t in direct_in:
        inst_name = st.INSTITUTIONS[accs[t["src"]]["institution"]]
        slot = sankey_sources_by_inst[inst_name]
        slot["amount"] += t["amount"]
        slot["transfers"] += 1
        slot["accounts"].add(t["src"])
        slot["tx_ids"].append(t["id"])
        if t["id"] in dispute_by_tx:
            slot["disputed"] += 1

    sankey_data = {
        "account_id": account_id,
        "institution_name": st.INSTITUTIONS[acc["institution"]],
        "inbound_total": total_in_24h,
        "outbound_total": total_out_24h,
        "retained_center": retained_center,
        "sources": [
            {
                "institution": inst_n,
                "amount": round(v["amount"], 2),
                "transfers": v["transfers"],
                "disputed": v["disputed"],
                "account_ids": sorted(v["accounts"]),
                "tx_ids": v["tx_ids"],
            }
            for inst_n, v in sorted(sankey_sources_by_inst.items(), key=lambda kv: -kv[1]["amount"])
        ],
        "hop1": [
            {
                "account_id": h1_id,
                "holder": accs[h1_id]["holder"],
                "institution_name": st.INSTITUTIONS[accs[h1_id]["institution"]],
                "age_days": _account_age_days(now, accs[h1_id]),
                "received": round(rec_v, 2),
                "retained": round(max(0.0, rec_v - min(rec_v, hop1_forwarded_causal[h1_id])), 2),
                "tx_ids": [t["id"] for t in hop1_txs[h1_id]],
                "hop2": [
                    {
                        "account_id": h2_dst,
                        "holder": accs[h2_dst]["holder"],
                        "institution_name": st.INSTITUTIONS[accs[h2_dst]["institution"]],
                        "age_days": _account_age_days(now, accs[h2_dst]),
                        "amount": round(sum(x["amount"] for x in hop2_edges if x["src"] == h1_id and x["dst"] == h2_dst), 2),
                        "tx_ids": [x["id"] for x in hop2_edges if x["src"] == h1_id and x["dst"] == h2_dst],
                    }
                    for h2_dst in sorted({x["dst"] for x in hop2_edges if x["src"] == h1_id})
                ],
            }
            for h1_id, rec_v in sorted(hop1_received.items(), key=lambda kv: -kv[1])
        ],
    }

    # ------------------------------------------------------------------
    # 4. LINHA DO TEMPO FORENSE E LIVRO-RAZÃO CONCRETO
    # ------------------------------------------------------------------
    ledger_rows: list[dict[str, Any]] = []
    timeline_events: list[dict[str, Any]] = []

    for t, lvl in sorted(chain_txs, key=lambda pair: pair[0]["at"], reverse=True):
        disp = dispute_by_tx.get(t["id"])
        src_a, dst_a = accs[t["src"]], accs[t["dst"]]
        row = {
            "tx_id": t["id"],
            "at": _iso(t["at"]),
            "minutes_ago": _mins_ago(now, t["at"]),
            "hop_level": lvl,
            "direction_label": (
                "Entrada Direta" if lvl == -1 else
                "Origem (-2 Saltos)" if lvl == -2 else
                "Saída Direta (1º Salto)" if lvl == 1 else
                f"Cascata ({lvl}º Salto)"
            ),
            "src_account_id": t["src"],
            "src_holder": src_a["holder"],
            "src_institution": st.INSTITUTIONS[src_a["institution"]],
            "src_age_days": _account_age_days(now, src_a),
            "dst_account_id": t["dst"],
            "dst_holder": dst_a["holder"],
            "dst_institution": st.INSTITUTIONS[dst_a["institution"]],
            "dst_age_days": _account_age_days(now, dst_a),
            "amount": t["amount"],
            "channel": t["channel"],
            "disputed": disp is not None,
            "dispute_reason": disp["reason"] if disp else None,
            "dispute_at": _iso(disp["at"]) if disp else None,
        }
        ledger_rows.append(row)

        lane = "inbound" if lvl < 0 else ("hop1" if lvl == 1 else "hop2")
        timeline_events.append({
            "event_id": t["id"],
            "kind": "transaction",
            "lane": lane,
            "at": _iso(t["at"]),
            "minutes_ago": _mins_ago(now, t["at"]),
            "amount": t["amount"],
            "channel": t["channel"],
            "src": t["src"],
            "dst": t["dst"],
            "disputed": disp is not None,
            "label": f"{t['src']} → {t['dst']} ({brl(t['amount'])})",
            "sub": disp["reason"] if disp else f"{t['channel']} · {st.INSTITUTIONS[src_a['institution']]} → {st.INSTITUTIONS[dst_a['institution']]}",
        })

    # Eventos de contestação MED (tanto diretos quanto a montante na rede visível)
    visible_disputes: list[dict[str, Any]] = []
    tx_lookup = {t["id"]: t for t, _ in chain_txs}
    for d in sorted(world["disputes"], key=lambda x: x["at"], reverse=True):
        if d["dst"] == account_id or d["transaction_id"] in tx_lookup:
            orig_tx = tx_lookup.get(d["transaction_id"]) or next(
                (x for x in world["txs"] if x["id"] == d["transaction_id"]), None
            )
            delay_min = (
                int(round((d["at"] - orig_tx["at"]).total_seconds() / 60.0))
                if orig_tx else None
            )
            d_obj = {
                "transaction_id": d["transaction_id"],
                "src_account_id": d["src"],
                "src_holder": accs[d["src"]]["holder"],
                "src_institution": st.INSTITUTIONS[accs[d["src"]]["institution"]],
                "dst_account_id": d["dst"],
                "is_direct": d["dst"] == account_id,
                "amount": d["amount"],
                "reason": d["reason"],
                "tx_at": _iso(orig_tx["at"]) if orig_tx else None,
                "dispute_at": _iso(d["at"]),
                "minutes_ago": _mins_ago(now, d["at"]),
                "victim_reaction_minutes": delay_min,
            }
            visible_disputes.append(d_obj)
            timeline_events.append({
                "event_id": f"MED-{d['transaction_id']}",
                "tx_ref": d["transaction_id"],
                "kind": "dispute",
                "lane": "disputes",
                "at": _iso(d["at"]),
                "minutes_ago": _mins_ago(now, d["at"]),
                "amount": d["amount"],
                "src": d["src"],
                "dst": d["dst"],
                "disputed": True,
                "label": f"Contestação MED · {d['transaction_id']} ({brl(d['amount'])})",
                "sub": f"{d['reason']} (aberta {delay_min} min após o Pix)" if delay_min is not None else d["reason"],
            })

    timeline_events.sort(key=lambda e: e["at"])

    # ------------------------------------------------------------------
    # 5. QUESITOS PERICIAIS PRÉ-RESPONDIDOS (6 Perguntas Críticas do Analista)
    # ------------------------------------------------------------------
    prior_30d_sum = round(sum(t["amount"] for t in prior_30d_in), 2)
    forensic_questions = _build_forensic_questions(
        account_id=account_id,
        acc=acc,
        age_days=age_days,
        prior_30d_count=len(prior_30d_in),
        prior_30d_sum=prior_30d_sum,
        total_in_24h=total_in_24h,
        total_out_24h=total_out_24h,
        pass_ratio_24h=pass_ratio_24h,
        inflow_stats=inflow_stats,
        dwell=dwell,
        cascade_breakdown=cascade_breakdown,
        med1_recoverable=med1_recoverable,
        med2_recoverable=med2_recoverable,
        established_outflow=established_outflow,
        direct_disputes=direct_disputes,
        upstream_alerts=upstream_alerts,
    )

    # ------------------------------------------------------------------
    # 6. MESA DE DECISÃO E AÇÕES GRANULARES (Paridade Agent + Extensão MED 2.0)
    # ------------------------------------------------------------------
    dossier_raw = unwrap(st.build_case_dossier(account_id))
    agent_actions = []
    blocked_targets_in_agent = set()
    for a in dossier_raw["proposed_actions"]:
        if a["type"] == "bloquear_conta":
            blocked_targets_in_agent.add(a["target"])
            casc_item = cascade_by_acc.get(a["target"])
            preserved = casc_item["retained_amount"] if casc_item else 0.0
            agent_actions.append({
                "action_id": a["action_id"],
                "origin": "agente_decisao",
                "type": a["type"],
                "target": a["target"],
                "label": f"Bloquear cautelarmente a conta {a['target']}",
                "reason": a.get("reason") or "Conta central sob investigação",
                "amount": None,
                "estimated_preserved": preserved,
                "default_selected": True,
            })
        else:
            agent_actions.append({
                "action_id": a["action_id"],
                "origin": "agente_decisao",
                "type": a["type"],
                "target": a["target"],
                "label": f"Solicitar devolução MED da transação {a['target']}",
                "reason": "Transferência formalmente contestada por vítima",
                "amount": a.get("amount"),
                "estimated_preserved": 0.0,
                "default_selected": True,
            })

    # Identifica se há contas recentes de 2º salto com saldo retido que o MED 1.0/1º salto não cobriu
    for item in cascade_breakdown:
        if (
            item["hop"] >= 2
            and item["eligible_med_block"]
            and item["retained_amount"] > 0
            and item["account_id"] not in blocked_targets_in_agent
            and base_score_obj["score"] >= 85
        ):
            agent_actions.append({
                "action_id": f"MED2-{item['account_id'][-4:]}",
                "origin": "extensao_cascata_med2",
                "type": "bloquear_conta",
                "target": item["account_id"],
                "label": f"Estender bloqueio em cascata (2º Salto) para {item['account_id']}",
                "reason": (
                    f"Conta aberta há {item['age_days']} dias em {item['institution_name']}; "
                    f"concentra {brl(item['retained_amount'])} ({item['share_of_inflow_pct']}%) repassados do 1º salto."
                ),
                "amount": None,
                "estimated_preserved": item["retained_amount"],
                "default_selected": True,
            })

    # Se é conta contaminada em 2º salto consultada diretamente (sem caso automático de fan-in),
    # oferece bloqueio cautelar pericial de passagem caso ainda retenha saldo.
    if not agent_actions and upstream_alerts and age_days < RECENT_MULE_AGE_DAYS:
        agent_actions.append({
            "action_id": "MED2-FOCO",
            "origin": "extensao_cascata_med2",
            "type": "bloquear_conta",
            "target": account_id,
            "label": f"Bloquear cautelarmente {account_id} por contaminação de rastro",
            "reason": upstream_alerts[0]["message"],
            "amount": None,
            "estimated_preserved": retained_center,
            "default_selected": True,
        })

    # Contestações diretas não cobertas pelo agente ficam disponíveis como ações da simulação.
    existing_med_targets = {a["target"] for a in agent_actions if a["type"] == "solicitar_devolucao"}
    for dispute in direct_disputes:
        tx_id = dispute["transaction_id"]
        if tx_id in existing_med_targets:
            continue
        agent_actions.append({
            "action_id": f"MED-{tx_id}",
            "origin": "contestacao_med",
            "type": "solicitar_devolucao",
            "target": tx_id,
            "label": f"Solicitar devolução MED da transação {tx_id}",
            "reason": "Transferência diretamente contestada; valor e possibilidade de recuperação dependem de análise.",
            "amount": dispute["amount"],
            "estimated_preserved": 0.0,
            "default_selected": False,
        })
        existing_med_targets.add(tx_id)

    saved_case = session_state.get("cases", {}).get(account_id, {})

    return {
        "account_id": account_id,
        "case_id": f"CASO-{account_id[4:]}",
        "generated_at": _iso(now),
        "concrete_facts": {
            "account": {
                "account_id": account_id,
                "holder": acc["holder"],
                "holder_type": acc["type"],
                "institution_code": acc["institution"],
                "institution_name": st.INSTITUTIONS[acc["institution"]],
                "opened_at": _iso(acc["opened_at"]),
                "age_days": age_days,
            },
            "ledger_summary_24h": {
                "inbound_total": total_in_24h,
                "inbound_tx_count": len(direct_in),
                "outbound_total": total_out_24h,
                "outbound_tx_count": len(direct_out),
                "net_balance_window": retained_center,
                "direct_disputes_count": len(direct_disputes),
                "direct_disputes_total": round(sum(d["amount"] for d in direct_disputes), 2),
            },
            "prior_history_30d": {
                "inbound_tx_count": len(prior_30d_in),
                "inbound_total": prior_30d_sum,
                "outbound_tx_count": len(prior_30d_out),
                "outbound_total": round(sum(t["amount"] for t in prior_30d_out), 2),
            },
            "transactions": ledger_rows,
            "disputes": visible_disputes,
        },
        "calculated_metrics": {
            "score": base_score_obj["score"],
            "threshold": base_score_obj["threshold"],
            "above_threshold": base_score_obj["above_threshold"],
            "typology": typology,
            "signals": signals_enriched,
            "pass_through": {
                "ratio": round(pass_ratio_24h, 4),
                "percent": round(pass_ratio_24h * 100, 1),
                "formula": "Saídas_24h / Entradas_24h na conta investigada.",
            },
            "dwell_time": dwell,
            "inflow_distribution": inflow_stats,
            "cascade_recovery": {
                "med1_only_amount": med1_recoverable,
                "med2_cascade_amount": med2_recoverable,
                "established_counterparty_amount": established_outflow,
                "med1_share_pct": round(100.0 * med1_recoverable / total_in_24h, 1) if total_in_24h > 0 else 0.0,
                "med2_share_pct": round(100.0 * med2_recoverable / total_in_24h, 1) if total_in_24h > 0 else 0.0,
                "layers": cascade_breakdown,
                "formula": "Regra de Conservação por Salto (LIBR): Saldo_Retido(nó) = Recebido_do_Rastro − min(Recebido, Repassado_após_recebimento).",
            },
            "upstream_contamination": upstream_alerts,
        },
        "topology": {
            "nodes": graph_nodes,
            "edges": graph_edges,
            "sankey": sankey_data,
            "summary": {
                "total_nodes": len(graph_nodes),
                "total_institutions": len({n["institution_code"] for n in graph_nodes}),
                "source_institutions": inflow_stats["distinct_institutions"],
                "max_downstream_hop": max([0] + [n["layer"] for n in graph_nodes if n["layer"] > 0]),
            },
        },
        "timeline": {
            "window_now": _iso(now),
            "events": timeline_events,
            "dwell_highlight": {
                "last_in_at": dwell["last_in_at"],
                "first_out_at": dwell["first_out_at"],
                "min_lag_minutes": dwell["min_lag_minutes"],
            },
        },
        "forensic_questions": forensic_questions,
        "decision_desk": {
            "recommendation": dossier_raw["recommendation"],
            "justification": dossier_raw["justification"],
            "proposed_actions": agent_actions,
            "decision": saved_case.get("decision"),
            "notifications": saved_case.get("notifications"),
            "feedback": saved_case.get("feedback"),
            "weight_suggestion": saved_case.get("weight_suggestion"),
            "weight_update": saved_case.get("weight_update"),
            "weight_complaints": saved_case.get("weight_complaints", []),
        },
    }


def _build_forensic_questions(
    *,
    account_id: str,
    acc: dict,
    age_days: int,
    prior_30d_count: int,
    prior_30d_sum: float,
    total_in_24h: float,
    total_out_24h: float,
    pass_ratio_24h: float,
    inflow_stats: dict[str, Any],
    dwell: dict[str, Any],
    cascade_breakdown: list[dict[str, Any]],
    med1_recoverable: float,
    med2_recoverable: float,
    established_outflow: float,
    direct_disputes: list[dict],
    upstream_alerts: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Gera respostas prévias objetivas para os 6 quesitos periciais clássicos de PLD/Fraude."""
    questions: list[dict[str, Any]] = []

    # Q1: Compatibilidade cadastral e histórica (KYC)
    if age_days < RECENT_MULE_AGE_DAYS and prior_30d_count == 0 and total_in_24h > 2000:
        q1_tone, q1_verdict = "risk", "Incompatível · Conta Recém-Aberta"
        q1_ans = (
            f"Conta {acc['type']} aberta há apenas {age_days} dias, sem nenhuma movimentação nos 30 dias "
            f"anteriores, passando abruptamente a captar {brl(total_in_24h)}."
        )
    elif acc["type"] == "PJ" and age_days >= 365 and prior_30d_count >= 50:
        q1_tone, q1_verdict = "safe", "Compatível · Histórico Estável"
        q1_ans = (
            f"Empresa (PJ) ativa há {age_days} dias (~{age_days // 365} anos) com histórico consistente "
            f"de {prior_30d_count} recebimentos ({brl(prior_30d_sum)}) nos últimos 30 dias."
        )
    elif age_days < RECENT_MULE_AGE_DAYS:
        q1_tone, q1_verdict = "caution", "Atenção · Onboarding Recente"
        q1_ans = (
            f"Conta aberta há {age_days} dias. Pouco tempo de maturação para estabelecer linha de base confiável."
        )
    else:
        q1_tone, q1_verdict = "safe", "Cadastro Maduro"
        q1_ans = f"Conta {acc['type']} aberta há {age_days} dias, com {prior_30d_count} entradas nos 30 dias prévios."

    questions.append({
        "id": "Q1",
        "category": "Cadastro & Histórico",
        "question": "O perfil cadastral e o histórico sustentam o volume movimentado?",
        "verdict": q1_verdict,
        "tone": q1_tone,
        "pre_answer": q1_ans,
        "concrete_ref": f"Abertura: {age_days}d · Histórico 30d: {prior_30d_count} TX ({brl(prior_30d_sum)})",
        "calculated_ref": f"Entrada 24h: {brl(total_in_24h)}",
        "correlation_filter": "focus_account",
    })

    # Q2: Natureza da arrecadação (Fan-in vs Rateio vs Varejo)
    if inflow_stats["pattern"] == "cotas_identicas":
        q2_tone, q2_verdict = "safe", "Padrão de Rateio (Cotas Fixas)"
        q2_ans = (
            f"Recebeu {inflow_stats['count']} transferências de valor idêntico ({brl(inflow_stats['mean_amount'])}) "
            f"vindas de {inflow_stats['distinct_institutions']} instituições — forte indício de divisão de despesa/aluguel."
        )
    elif inflow_stats["pattern"] == "arrecadacao_difusa":
        q2_tone, q2_verdict = "risk", "Arrecadação Difusa Multi-Banco"
        q2_ans = (
            f"Concentrou {inflow_stats['count']} entradas de valores díspares ({brl(inflow_stats['min_amount'])} a "
            f"{brl(inflow_stats['max_amount'])}) oriundas de {inflow_stats['distinct_institutions']} bancos distintos."
        )
    elif inflow_stats["pattern"] == "varejo_pulverizado":
        q2_tone, q2_verdict = "safe", "Vendas Pulverizadas de Baixo Tíquete"
        q2_ans = (
            f"{inflow_stats['count']} pagamentos de pequeno valor (média {brl(inflow_stats['mean_amount'])}), "
            f"aderente ao fluxo cotidiano de estabelecimento comercial."
        )
    elif inflow_stats["count"] == 0:
        q2_tone, q2_verdict = "neutral", "Sem Entradas na Janela"
        q2_ans = "Não houve créditos registrados nas últimas 24 horas para esta conta."
    else:
        q2_tone, q2_verdict = "caution" if upstream_alerts else "neutral", (
            "Entrada Concentrada de Repasse" if upstream_alerts else "Entradas Pontuais"
        )
        q2_ans = (
            f"{inflow_stats['count']} entrada(s) de {inflow_stats['distinct_institutions']} instituição(ões), "
            f"média de {brl(inflow_stats['mean_amount'])}."
        )

    questions.append({
        "id": "Q2",
        "category": "Padrão de Entrada (Fan-In)",
        "question": "As entradas sugerem vítimas de golpe, rateio legítimo ou comércio?",
        "verdict": q2_verdict,
        "tone": q2_tone,
        "pre_answer": q2_ans,
        "concrete_ref": f"{inflow_stats['count']} entradas · {inflow_stats['distinct_institutions']} bancos",
        "calculated_ref": f"CV = {inflow_stats['cv_percent']}% · Tíquete médio {brl(inflow_stats['mean_amount'])}",
        "correlation_filter": "inbound",
    })

    # Q3: Velocidade e Dwell Time (Conta de Passagem)
    min_lag = dwell["min_lag_minutes"]
    if pass_ratio_24h >= 0.75 and min_lag is not None and min_lag <= 35:
        q3_tone = "risk" if (direct_disputes or upstream_alerts or inflow_stats["pattern"] != "cotas_identicas") else "caution"
        q3_verdict = "Drenagem Rápida (Pass-Through)"
        q3_ans = (
            f"Esvaziou {pass_ratio_24h * 100:.0f}% dos recursos ({brl(total_out_24h)}), iniciando saídas apenas "
            f"{min_lag:g} min após entrada anterior (permanência média FIFO: {dwell['fifo_avg_minutes']:g} min)."
        )
    elif total_out_24h == 0 and total_in_24h > 0:
        q3_tone = "caution" if upstream_alerts else "safe"
        q3_verdict = "Saldo Integralmente Retido (0% Saída)"
        q3_ans = (
            f"100% do valor recebido em 24h ({brl(total_in_24h)}) permanece parado na conta até o momento, sem repasse."
        )
    else:
        q3_tone, q3_verdict = "safe", "Sem Esvaziamento Acelerado"
        q3_ans = f"Repasse na janela em {pass_ratio_24h * 100:.0f}% das entradas."

    questions.append({
        "id": "Q3",
        "category": "Cinemática & Dwell Time",
        "question": "Houve esvaziamento acelerado típico de conta de passagem?",
        "verdict": q3_verdict,
        "tone": q3_tone,
        "pre_answer": q3_ans,
        "concrete_ref": f"Saída 24h: {brl(total_out_24h)}",
        "calculated_ref": (
            f"Pass-through {pass_ratio_24h * 100:.0f}% · Latência mín. {min_lag:g} min"
            if min_lag is not None else f"Pass-through {pass_ratio_24h * 100:.0f}%"
        ),
        "correlation_filter": "hops",
    })

    # Q4: Contaminação da Rede de Destino (Saltos +1 e +2)
    hop_nodes = [x for x in cascade_breakdown if x["hop"] >= 1]
    recent_hops = [x for x in hop_nodes if x["age_days"] < RECENT_MULE_AGE_DAYS]
    hop2_nodes = [x for x in cascade_breakdown if x["hop"] >= 2]

    if recent_hops:
        q4_tone, q4_verdict = "risk", f"Pulverização para {len(recent_hops)} Conta(s) Recente(s)"
        h_desc = ", ".join(f"{x['account_id']} ({x['age_days']}d)" for x in recent_hops)
        q4_ans = (
            f"Os repasses seguiram para contas recém-abertas ({h_desc})"
            + (f", com salto em cascata adicional até o 2º nível." if hop2_nodes else ".")
        )
    elif hop_nodes and all(x["age_days"] >= ESTABLISHED_AGE_DAYS for x in hop_nodes):
        q4_tone, q4_verdict = "safe", "Destino Único/Estabelecido (Sem Cascata)"
        h_desc = ", ".join(f"{x['account_id']} ({x['age_days']}d)" for x in hop_nodes)
        q4_ans = f"Recursos enviados para contraparte antiga ({h_desc}), sem pulverização subsequente."
    elif not hop_nodes:
        q4_tone, q4_verdict = "neutral", "Sem Saltos de Saída"
        q4_ans = "Não há transferências de saída a partir desta conta nas últimas 24h."
    else:
        q4_tone, q4_verdict = "caution", "Destinos Intermediários"
        q4_ans = f"Saídas distribuídas para {len(hop_nodes)} conta(s); verificar vínculo comercial."

    questions.append({
        "id": "Q4",
        "category": "Saltos de Dispersão",
        "question": "Os destinatários dos repasses apresentam perfil de contas laranjas?",
        "verdict": q4_verdict,
        "tone": q4_tone,
        "pre_answer": q4_ans,
        "concrete_ref": f"{len(hop_nodes)} destino(s) mapeado(s) na cadeia",
        "calculated_ref": f"{len(recent_hops)} conta(s) destino com < {RECENT_MULE_AGE_DAYS} dias",
        "correlation_filter": "hops",
    })

    # Q5: Materialidade de Golpe (Contestações Diretas ou a Montante)
    if direct_disputes:
        disp_sum = sum(d["amount"] for d in direct_disputes)
        reasons = sorted({d["reason"] for d in direct_disputes})
        q5_tone, q5_verdict = "risk", f"{len(direct_disputes)} Contestação(ões) MED Direta(s)"
        q5_ans = (
            f"Há {len(direct_disputes)} notificações de fraude totalizando {brl(disp_sum)} "
            f"(relatos: {'; '.join(reasons[:2])})."
        )
    elif upstream_alerts:
        u = upstream_alerts[0]
        q5_tone, q5_verdict = "risk", f"Contaminação de Origem ({u['hop_distance']}º Salto)"
        q5_ans = u["message"]
    else:
        q5_tone, q5_verdict = "safe", "Nenhuma Contestação Registrada"
        q5_ans = "Nenhuma vítima contestou transferências diretas ou em saltos anteriores conectados."

    questions.append({
        "id": "Q5",
        "category": "Materialidade & MED",
        "question": "Existe relato formal de golpe por vítimas (direto ou em salto anterior)?",
        "verdict": q5_verdict,
        "tone": q5_tone,
        "pre_answer": q5_ans,
        "concrete_ref": f"{len(direct_disputes)} MED direto(s) · {len(upstream_alerts)} alerta(s) a montante",
        "calculated_ref": (
            f"Valor contestado direto: {brl(sum(d['amount'] for d in direct_disputes))}"
            if direct_disputes else "Rastro a montante verificado em 2 saltos"
        ),
        "correlation_filter": "disputed",
    })

    # Q6: Recuperabilidade Financeira (MED 1.0 vs MED 2.0 em Cascata)
    if med2_recoverable > med1_recoverable and med2_recoverable > 0:
        gain = round(med2_recoverable - med1_recoverable, 2)
        q6_tone, q6_verdict = "risk", f"Cascata MED 2.0 Preserva {brl(med2_recoverable)}"
        q6_ans = (
            f"Bloquear só a conta central preserva {brl(med1_recoverable)}. Acionar o bloqueio em cascata "
            f"nas contas recentes de 1º e 2º salto recupera +{brl(gain)} adicionais!"
        )
    elif med1_recoverable > 0:
        q6_tone, q6_verdict = "caution", f"Saldo Local Preservável: {brl(med1_recoverable)}"
        q6_ans = f"Há {brl(med1_recoverable)} parados diretamente na conta foco passíveis de bloqueio cautelar."
    elif established_outflow > 0:
        q6_tone, q6_verdict = "safe", "Saldo em Conta Antiga (Não Bloquear no Automático)"
        q6_ans = (
            f"{brl(established_outflow)} seguiram para conta antiga estabelecida; "
            "evitar bloqueio automático sem indício adicional de fraude."
        )
    else:
        q6_tone, q6_verdict = "neutral", "Sem Saldo Retido Elegível"
        q6_ans = "Não há saldo residual rastreável para bloqueio cautelar nesta janela."

    questions.append({
        "id": "Q6",
        "category": "Recuperação de Ativos",
        "question": "Onde o dinheiro parou e qual o ganho do bloqueio em cascata (MED 2.0)?",
        "verdict": q6_verdict,
        "tone": q6_tone,
        "pre_answer": q6_ans,
        "concrete_ref": f"Na conta foco: {brl(max(0.0, total_in_24h - total_out_24h))}",
        "calculated_ref": f"MED 1.0: {brl(med1_recoverable)} → MED 2.0 Cascata: {brl(med2_recoverable)}",
        "correlation_filter": "retained",
    })

    return questions
