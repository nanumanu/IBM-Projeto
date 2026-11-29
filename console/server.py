"""Servidor FastAPI do Console Investigativo do SafeOne.

Expõe contratos ricos para correlação pericial (fatos concretos vs. métricas calculadas,
grafo multi-salto, Sankey MED 2.0, linha do tempo sincronizada, quesitos pré-respondidos,
consulta livre de contas e decisão granular auditável), mantendo paridade total com as
ferramentas do agente no watsonx Orchestrate (`orchestrate/safeone_tools.py`).

Executar na raiz do repositório:
    uvicorn console.server:app --port 8090
"""
from __future__ import annotations

import pathlib
import re
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from console import forensics as fx
from console import watson
from console.forensics import st, unwrap

ROOT = pathlib.Path(__file__).resolve().parent
ACCOUNT_RE = re.compile(r"^ACC-\d{3,6}$")

app = FastAPI(
    title="SafeOne · Console Investigativo de Fraudes e PLD",
    version="2.0.0",
)

# Estado em memória da sessão investigativa do analista
SESSION: dict[str, Any] = {
    "cases": {},
}


def _validate_account_id(account_id: str) -> str:
    norm = account_id.strip().upper()
    if not ACCOUNT_RE.match(norm):
        raise HTTPException(422, "Identificador inválido. Use o formato ACC-000000.")
    return norm


def _world() -> dict[str, Any]:
    return st._build_world()


class DecisionRequest(BaseModel):
    approved: bool
    analyst_name: str = Field(..., min_length=1, max_length=80)
    selected_action_ids: list[str] | None = None
    technical_note: str = Field("", max_length=1200)
    validated_questions: list[str] = Field(default_factory=list)


class FeedbackRequest(BaseModel):
    was_fraud: bool
    analyst_name: str = Field("", max_length=80)
    comment: str = Field("", max_length=600)


@app.get("/api/overview")
def get_overview() -> dict[str, Any]:
    """Resumo global da varredura, KPIs de recuperabilidade MED 2.0 e fila priorizada."""
    w = _world()
    scan_res = unwrap(st.scan_recent_activity())
    enriched_cases: list[dict[str, Any]] = []

    total_inbound_risk = 0.0
    total_med1 = 0.0
    total_med2 = 0.0
    pending_count = 0

    for item in scan_res["suspicious_cases"]:
        aid = item["account_id"]
        ws = fx.build_workspace(w, aid, SESSION)
        facts = ws["concrete_facts"]
        calc = ws["calculated_metrics"]
        saved = SESSION["cases"].get(aid, {})
        dec = saved.get("decision")
        fbk = saved.get("feedback")

        in_24 = facts["ledger_summary_24h"]["inbound_total"]
        m1 = calc["cascade_recovery"]["med1_only_amount"]
        m2 = calc["cascade_recovery"]["med2_cascade_amount"]

        total_inbound_risk += in_24
        total_med1 += m1
        total_med2 += m2
        if not dec:
            pending_count += 1

        enriched_cases.append({
            "case_id": item["case_id"],
            "account_id": aid,
            "holder": facts["account"]["holder"],
            "holder_type": facts["account"]["holder_type"],
            "institution_name": facts["account"]["institution_name"],
            "age_days": facts["account"]["age_days"],
            "score": item["score"],
            "typology": calc["typology"],
            "inbound_24h": round(in_24, 2),
            "pass_through_pct": calc["pass_through"]["percent"],
            "min_lag_minutes": calc["dwell_time"]["min_lag_minutes"],
            "disputes_count": facts["ledger_summary_24h"]["direct_disputes_count"],
            "med1_recoverable": round(m1, 2),
            "med2_recoverable": round(m2, 2),
            "main_signals": item["main_signals"],
            "decision_status": dec["status"] if dec else "aguardando",
            "decided_by": dec["decided_by"] if dec else None,
            "feedback_label": fbk["label"] if fbk else None,
        })

    return {
        "scanned_at": datetime.now(timezone.utc).isoformat(),
        "kpis": {
            "accounts_evaluated_2h": scan_res["accounts_evaluated"],
            "total_accounts_network": len(w["accounts"]),
            "total_institutions": len(st.INSTITUTIONS),
            "suspicious_cases_count": len(enriched_cases),
            "pending_decisions_count": pending_count,
            "volume_under_analysis_24h": round(total_inbound_risk, 2),
            "med1_recoverable_total": round(total_med1, 2),
            "med2_cascade_recoverable_total": round(total_med2, 2),
        },
        "weights": [
            {"signal": k, "label": st.SIGNAL_LABELS[k], "weight": v}
            for k, v in sorted(st.WEIGHTS.items(), key=lambda kv: -kv[1])
        ],
        "cases": enriched_cases,
    }


@app.get("/api/accounts")
def search_accounts(
    q: str = Query("", max_length=80, description="Busca por ID, titular ou instituição"),
    filter_kind: str = Query("all", pattern="^(all|recent|disputed|pj|hops)$"),
    limit: int = Query(60, ge=1, le=200),
) -> dict[str, Any]:
    """Consulta livre sobre o universo de contas para triagem e investigação ad-hoc."""
    return fx.list_directory(_world(), q=q, filter_kind=filter_kind, limit=limit)


@app.get("/api/accounts/{account_id}/workspace")
def get_account_workspace(account_id: str) -> dict[str, Any]:
    """Dossiê pericial completo separando dados concretos, cálculos, topologia, timeline e quesitos."""
    aid = _validate_account_id(account_id)
    w = _world()
    try:
        return fx.build_workspace(w, aid, SESSION)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from None


@app.post("/api/accounts/{account_id}/decision")
def submit_decision(account_id: str, body: DecisionRequest) -> dict[str, Any]:
    """Registra aprovação (total ou seletiva por ação) ou rejeição humana com nota técnica."""
    aid = _validate_account_id(account_id)
    analyst = body.analyst_name.strip()
    if not analyst:
        raise HTTPException(422, "Informe a identificação do analista responsável.")

    w = _world()
    try:
        ws = fx.build_workspace(w, aid, SESSION)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from None

    proposed = ws["decision_desk"]["proposed_actions"]
    selected_set = (
        set(body.selected_action_ids)
        if body.selected_action_ids is not None
        else {a["action_id"] for a in proposed}
    )

    if body.approved and proposed and not selected_set.intersection({a["action_id"] for a in proposed}):
        raise HTTPException(422, "Selecione ao menos uma ação proposta para aprovar a execução.")

    # Executa também a ferramenta oficial para paridade de log/texto
    _ = unwrap(st.record_analyst_decision(aid, body.approved, analyst))

    action_results: list[dict[str, Any]] = []
    preserved_sum = 0.0
    returned_sum = 0.0

    for a in proposed:
        execute_this = body.approved and (a["action_id"] in selected_set)
        if execute_this:
            if a["type"] == "bloquear_conta":
                preserved_sum += a.get("estimated_preserved", 0.0)
                effect = (
                    f"Bloqueio cautelar ativado em {a['target']}; "
                    f"saldo estimado retido: {fx.brl(a.get('estimated_preserved', 0.0))}."
                )
            else:
                amt = a.get("amount") or 0.0
                returned_sum += amt
                effect = f"Ordem de devolução MED emitida ({fx.brl(amt)}) referente a {a['target']}."
            action_results.append({**a, "status": "executada", "effect": effect})
        else:
            reason_skip = "Caso rejeitado pelo analista." if not body.approved else "Não selecionada pelo analista."
            action_results.append({**a, "status": "descartada", "effect": reason_skip})

    record = {
        "case_id": f"CASO-{aid[4:]}",
        "account_id": aid,
        "status": "aprovado" if body.approved else "rejeitado",
        "decided_by": analyst,
        "decided_at": datetime.now(timezone.utc).isoformat(),
        "technical_note": body.technical_note.strip(),
        "validated_questions": body.validated_questions,
        "actions": action_results,
        "executed_count": sum(1 for x in action_results if x["status"] == "executada"),
        "amount_preserved_cascade": round(preserved_sum, 2),
        "amount_requested_back": round(returned_sum, 2),
    }

    case_slot = SESSION["cases"].setdefault(aid, {})
    case_slot["decision"] = record
    if not body.approved:
        case_slot.pop("notifications", None)

    return record


@app.post("/api/accounts/{account_id}/notifications")
def trigger_notifications(account_id: str) -> dict[str, Any]:
    """Gera avisos institucionais ao titular e às vítimas somente após aprovação humana."""
    aid = _validate_account_id(account_id)
    dec = SESSION["cases"].get(aid, {}).get("decision")
    if not dec or dec["status"] != "aprovado":
        raise HTTPException(409, "As comunicações só podem ser disparadas após aprovação humana do caso.")

    w = _world()
    try:
        st._check_account(w, aid)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from None

    res = unwrap(st.draft_notifications(aid, True))
    if res.get("error"):
        raise HTTPException(409, res["error"])

    SESSION["cases"].setdefault(aid, {})["notifications"] = res
    return res


@app.post("/api/accounts/{account_id}/feedback")
def submit_feedback(account_id: str, body: FeedbackRequest) -> dict[str, Any]:
    """Registra confirmação pericial final (fraude vs. falso positivo) e calibra os pesos."""
    aid = _validate_account_id(account_id)
    w = _world()
    try:
        res = unwrap(st.record_feedback(aid, body.was_fraud))
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from None

    enriched = {
        **res,
        "analyst_name": body.analyst_name.strip() or None,
        "comment": body.comment.strip() or None,
        "recorded_at": datetime.now(timezone.utc).isoformat(),
    }
    SESSION["cases"].setdefault(aid, {})["feedback"] = enriched
    return enriched


class WatsonChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    thread_id: str | None = Field(None, max_length=80)
    focus_account: str | None = Field(None, max_length=20)
    selected_account: str | None = Field(None, max_length=20)


@app.get("/api/watson/status")
def watson_status() -> dict[str, Any]:
    """Diz se o console tem credenciais para falar com o agente SafeOne no Orchestrate."""
    return watson.status()


@app.post("/api/watson/chat")
def watson_chat(body: WatsonChatRequest) -> dict[str, Any]:
    """Envia a pergunta do analista ao agente SafeOne, com a conta aberta no grafo como contexto."""
    context = {k: v for k, v in {"focus_account": body.focus_account, "selected_account": body.selected_account}.items() if v}
    message = body.message.strip()
    # Sem número de conta na pergunta, avisa o agente qual conta está aberta no grafo
    if context and not watson.ACCOUNT_RE.search(message):
        ref = context.get("selected_account") or context.get("focus_account")
        message = f"{message}\n\n(Conta aberta no grafo do analista: {ref})"
    try:
        return watson.chat(message, body.thread_id, context or None)
    except watson.WatsonError as exc:
        raise HTTPException(503, str(exc)) from None


@app.post("/api/reset")
def reset_session() -> dict[str, str]:
    """Limpa decisões em memória da sessão atual para nova rodada de análise."""
    SESSION["cases"].clear()
    return {"status": "ok"}


app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")


@app.get("/", include_in_schema=False)
def serve_index():
    return FileResponse(ROOT / "static" / "index.html")
