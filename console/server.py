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
import json
import math
import hashlib
import threading
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import BackgroundTasks, FastAPI, HTTPException, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError, ConfigDict
from sqlalchemy import JSON, Column, MetaData, String, Table, delete, insert, select

from app.db import engine
from console import forensics as fx
from console import watson
from console.weight_examples import reference_cases
from console.forensics import st, unwrap

ROOT = pathlib.Path(__file__).resolve().parent
ACCOUNT_RE = re.compile(r"^ACC-\d{3,6}$")

app = FastAPI(
    title="SafeOne · Console Investigativo de Fraudes e PLD",
    version="2.0.0",
)

# As decisões do console ficam em tabela própria no banco configurado da aplicação.
_metadata = MetaData()
_cases_table = Table("console_cases", _metadata,
                     Column("account_id", String(20), primary_key=True),
                     Column("data", JSON, nullable=False))
_settings_table = Table("console_settings", _metadata,
                        Column("key", String(40), primary_key=True),
                        Column("data", JSON, nullable=False))
_default_weights = dict(st.WEIGHTS)
_weight_lock = threading.Lock()
_metadata.create_all(engine)
with engine.connect() as connection:
    _saved_cases = {row.account_id: row.data for row in connection.execute(select(_cases_table))}
    _saved_weights = connection.execute(select(_settings_table.c.data).where(_settings_table.c.key == "weights")).scalar_one_or_none()
    if _saved_weights:
        st.WEIGHTS.update(_saved_weights)
for _aid, _case in _saved_cases.items():
    if _case.get("weight_update", {}).get("status") == "pending":
        _case["weight_update"]["status"] = "failed"
        with engine.begin() as _connection:
            _connection.execute(delete(_cases_table).where(_cases_table.c.account_id == _aid))
            _connection.execute(insert(_cases_table).values(account_id=_aid, data=_case))
SESSION: dict[str, Any] = {
    "cases": _saved_cases,
}


def _save_case(account_id: str, data: dict[str, Any]) -> None:
    with engine.begin() as connection:
        connection.execute(delete(_cases_table).where(_cases_table.c.account_id == account_id))
        connection.execute(insert(_cases_table).values(account_id=account_id, data=data))
    SESSION["cases"][account_id] = data


def _validate_account_id(account_id: str) -> str:
    norm = account_id.strip().upper()
    if not ACCOUNT_RE.match(norm):
        raise HTTPException(422, "Identificador inválido. Use o formato ACC-000000.")
    return norm


def _world() -> dict[str, Any]:
    return st._build_world()


JSON_RETRY_HINT = "\n\nA resposta anterior não pôde ser lida. Responda novamente somente com o JSON pedido, sem Markdown e sem texto fora dele."


def _strip_json_fence(text: str) -> str:
    return re.sub(r"^```(?:json)?\s*|\s*```$", "", (text or "").strip(), flags=re.IGNORECASE)


def _ask_watson_json(prompt: str, parse: Any, context: dict[str, Any] | None, error_message: str) -> Any:
    """Pede uma resposta em JSON ao SafeOne AI e repete quando ela vem fora do formato.

    `parse` recebe o texto e levanta ValueError/TypeError/KeyError/ValidationError se ele não servir.
    Falha de conexão vira 503; resposta inválida em todas as tentativas vira 502.
    """
    for attempt in range(watson.MAX_ATTEMPTS):
        try:
            text = watson.chat(prompt if attempt == 0 else prompt + JSON_RETRY_HINT, context=context).get("text", "")
        except watson.WatsonError as exc:
            raise HTTPException(503, str(exc)) from None
        try:
            return parse(text)
        except (ValueError, TypeError, KeyError, AttributeError, ValidationError):
            continue
    raise HTTPException(502, error_message)


def _decision_context_hash(ws: dict[str, Any]) -> str:
    """Identifica os dados decisórios, ignorando datas geradas novamente a cada leitura."""
    def stable(value: Any) -> Any:
        if isinstance(value, dict):
            return {key: stable(item) for key, item in value.items() if key not in {"at", "opened_at", "tx_at", "dispute_at", "first_in_at", "last_in_at", "first_out_at", "last_out_at", "generated_at"}}
        if isinstance(value, list):
            return [stable(item) for item in value]
        return value
    context = {
        "account_id": ws.get("account_id"),
        "facts": ws.get("concrete_facts", {}),
        "metrics": ws.get("calculated_metrics", {}),
        "questions": ws.get("forensic_questions", []),
        "actions": ws.get("decision_desk", {}).get("proposed_actions", []),
    }
    data = json.dumps(stable(context), sort_keys=True, ensure_ascii=False, separators=(",", ":"), default=str)
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


class DecisionRequest(BaseModel):
    approved: bool
    analyst_name: str = Field(..., min_length=1, max_length=80)
    selected_action_ids: list[str] | None = None
    technical_note: str = Field("", max_length=1200)
    generated_report: str = Field("", max_length=30000)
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
        workspace = fx.build_workspace(w, aid, SESSION)
        workspace["decision_context_hash"] = _decision_context_hash(workspace)
        return workspace
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from None


@app.post("/api/accounts/{account_id}/decision")
def submit_decision(account_id: str, body: DecisionRequest, background_tasks: BackgroundTasks = None) -> dict[str, Any]:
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
        "generated_report": body.generated_report.strip(),
        "validated_questions": body.validated_questions,
        "actions": action_results,
        "executed_count": sum(1 for x in action_results if x["status"] == "executada"),
        "amount_preserved_cascade": round(preserved_sum, 2),
        "amount_requested_back": round(returned_sum, 2),
    }

    case_slot = dict(SESSION["cases"].get(aid, {}))
    if not body.approved:
        case_slot["feedback"] = _build_feedback(aid, FeedbackRequest(was_fraud=False, analyst_name=analyst))
    case_slot["decision"] = record
    case_slot["risk_snapshot"] = st._assess(w, aid)
    case_slot["weight_update"] = {"status": "pending", "decision_at": record["decided_at"]}
    if not body.approved:
        case_slot.pop("notifications", None)

    _save_case(aid, case_slot)
    if background_tasks is not None:
        background_tasks.add_task(_auto_update_weights, aid, record["decided_at"])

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

    _save_case(aid, {**SESSION["cases"].get(aid, {}), "notifications": res})
    return res


@app.post("/api/accounts/{account_id}/feedback")
def submit_feedback(account_id: str, body: FeedbackRequest) -> dict[str, Any]:
    """Registra confirmação pericial final (fraude vs. falso positivo) e calibra os pesos."""
    aid = _validate_account_id(account_id)
    enriched = _build_feedback(aid, body)
    _save_case(aid, {**SESSION["cases"].get(aid, {}), "feedback": enriched})
    return enriched


def _auto_update_weights(aid: str, decision_at: str) -> None:
    """Atualiza pesos com o Watson, serializando alterações e preservando a decisão se falhar."""
    with _weight_lock:
        slot = SESSION["cases"].get(aid, {})
        if slot.get("decision", {}).get("decided_at") != decision_at:
            return
        before = dict(st.WEIGHTS)
        history = [{"account_id": key, "decision": value.get("decision", {}).get("status"),
                    "feedback": value.get("feedback", {}).get("label"), "risk": value.get("risk_snapshot")}
                   for key, value in SESSION["cases"].items() if value.get("decision") and value.get("risk_snapshot")]
        examples = reference_cases()
        prompt = (
            "Avalie os sinais do caso atual e dos demais casos abaixo e proponha pesos para o sistema antifraude. "
            "Aprovação ou rejeição das ações não comprova fraude ou legitimidade: use decisões apenas como contexto. "
            "Use somente os dados fornecidos, não chame ferramentas e não registre decisões. "
            "Retorne apenas JSON válido no formato {\"weights\":{\"network_fan_in\":35,\"pass_through\":25,\"new_account\":15,\"disputes\":15,\"inbound_spike\":10},\"explanation\":\"justificativa curta\"}. "
            "Compare os sinais e desfechos dos casos históricos encerrados. "
            "Use os casos como base de análise, mesmo sem representatividade estatística, "
            "e proponha ajustes fundamentados nas diferenças entre os padrões de fraude e de atividade legítima. "
            "Se os dados não sustentarem uma mudança, "
            "mantenha os pesos e explique o motivo concreto observado nos sinais. "
            "Informe exatamente os cinco pesos entre 5 e 60. Na explicação, escreva um único parágrafo "
            "de no máximo três frases curtas, em português simples. Resuma os principais motivos "
            "dos aumentos e reduções com base nos padrões dos casos, agrupando sinais semelhantes "
            "e sem repetir todos os pesos ou descrever cada sinal separadamente. "
            "Use nomes naturais, como 'muitas instituições de origem', 'repasse rápido', 'conta recente', "
            "'contestações' e 'entrada fora do padrão'; nunca use nomes técnicos como network_fan_in, "
            "pass_through, new_account, disputes ou inbound_spike na explicação. "
            "Foque a explicação nos sinais e nas mudanças; não alegue desempenho comprovado ou validação estatística. "
            + json.dumps({"conta_atual": aid, "pesos_atuais": before, "casos": [*history, *examples]}, ensure_ascii=False)
        )
        try:
            raw = watson.chat(prompt, context={"selected_account": aid}).get("text", "")
            result = json.loads(re.sub(r"^```(?:json)?\s*|\s*```$", "", raw.strip(), flags=re.IGNORECASE))
            weights, explanation = result["weights"], result["explanation"]
            if (not isinstance(weights, dict) or set(weights) != set(before) or not isinstance(explanation, str) or not explanation.strip()
                or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not 5 <= v <= 60 for v in weights.values())):
                raise ValueError("Resposta inválida")
            slot = SESSION["cases"].get(aid, {})
            if slot.get("decision", {}).get("decided_at") != decision_at:
                return
            update = {"status": "applied", "before": before, "weights": weights, "explanation": explanation.strip()[:2000], "applied_at": datetime.now(timezone.utc).isoformat(), "case_count": len(history), "reference_count": len(examples)}
            updated = {**slot, "weight_update": update}
            with engine.begin() as connection:
                connection.execute(delete(_settings_table).where(_settings_table.c.key == "weights"))
                connection.execute(insert(_settings_table).values(key="weights", data=weights))
                connection.execute(delete(_cases_table).where(_cases_table.c.account_id == aid))
                connection.execute(insert(_cases_table).values(account_id=aid, data=updated))
            st.WEIGHTS.update(weights)
            SESSION["cases"][aid] = updated
        except (watson.WatsonError, ValueError, TypeError, KeyError, AttributeError):
            slot = SESSION["cases"].get(aid, {})
            if slot.get("decision", {}).get("decided_at") == decision_at:
                _save_case(aid, {**slot, "weight_update": {"status": "failed", "decision_at": decision_at}})


class WeightComplaintRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)


@app.post("/api/accounts/{account_id}/weights/retry")
def retry_weight_update(account_id: str, background_tasks: BackgroundTasks) -> dict[str, str]:
    aid = _validate_account_id(account_id)
    slot = SESSION["cases"].get(aid, {})
    if slot.get("weight_update", {}).get("status") != "failed":
        raise HTTPException(409, "Não há atualização com falha para tentar novamente.")
    decision_at = slot["decision"]["decided_at"]
    _save_case(aid, {**slot, "weight_update": {"status": "pending", "decision_at": decision_at}})
    background_tasks.add_task(_auto_update_weights, aid, decision_at)
    return {"status": "pending"}


@app.post("/api/accounts/{account_id}/weights/complaint")
def complain_about_weights(account_id: str, body: WeightComplaintRequest) -> dict[str, Any]:
    aid = _validate_account_id(account_id)
    slot = SESSION["cases"].get(aid, {})
    update = slot.get("weight_update", {})
    if update.get("status") != "applied":
        raise HTTPException(409, "Não há alteração automática de pesos para contestar.")
    message = body.message.strip()
    if not message:
        raise HTTPException(422, "Descreva a queixa.")
    complaint = {"message": message, "analyst_name": slot["decision"]["decided_by"], "recorded_at": datetime.now(timezone.utc).isoformat(), "weights": update["weights"], "applied_at": update["applied_at"], "status": "pendente"}
    _save_case(aid, {**slot, "weight_complaints": [*slot.get("weight_complaints", []), complaint]})
    return complaint


def _build_feedback(aid: str, body: FeedbackRequest) -> dict[str, Any]:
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
    return enriched


@app.post("/api/accounts/{account_id}/weights/suggest")
def suggest_weights(account_id: str) -> dict[str, Any]:
    aid = _validate_account_id(account_id)
    slot = SESSION["cases"].get(aid, {})
    if slot.get("decision", {}).get("status") != "aprovado" or slot.get("feedback"):
        raise HTTPException(409, "A sugestão exige um caso aprovado sem feedback registrado.")
    world = _world()
    try:
        st._check_account(world, aid)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from None
    risk = st._assess(world, aid)
    current = dict(st.WEIGHTS)
    prompt = (
        "Sugira pesos para os sinais de uma simulação antifraude após confirmação do caso pelo analista. "
        "Use somente os sinais e evidências fornecidos; pesos são parâmetros relativos, não percentuais. "
        "Não registre feedback, não chame ferramentas nem execute ações. Retorne somente JSON válido: "
        '{"weights":{"network_fan_in":35,"pass_through":25,"new_account":15,"disputes":15,"inbound_spike":10},"explanation":"justificativa curta"}. '
        "Inclua exatamente os cinco sinais, cada peso entre 5 e 60, e justifique a sugestão em um parágrafo. "
        "Dados: " + json.dumps({"account_id": aid, "score": risk["score"], "signals": risk["signals"], "current_weights": current}, ensure_ascii=False)
    )
    def parse(text: str) -> tuple[dict[str, Any], str]:
        result = json.loads(_strip_json_fence(text))
        weights = result["weights"]
        explanation = result["explanation"]
        if not isinstance(weights, dict) or set(weights) != set(current) or not isinstance(explanation, str) or not explanation.strip():
            raise ValueError()
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not 5 <= v <= 60 for v in weights.values()):
            raise ValueError()
        return weights, explanation

    weights, explanation = _ask_watson_json(
        prompt, parse, {"selected_account": aid},
        "O SafeOne AI não retornou uma sugestão válida de pesos. Tente novamente.",
    )
    suggestion = {"before": current, "weights": weights, "explanation": explanation.strip()[:2000]}
    _save_case(aid, {**slot, "weight_suggestion": suggestion})
    return suggestion


@app.post("/api/accounts/{account_id}/weights/apply")
def apply_weights(account_id: str) -> dict[str, Any]:
    aid = _validate_account_id(account_id)
    slot = SESSION["cases"].get(aid, {})
    suggestion = slot.get("weight_suggestion")
    if not suggestion or slot.get("feedback") or slot.get("decision", {}).get("status") != "aprovado":
        raise HTTPException(409, "Não há sugestão de pesos disponível para aplicar.")
    if suggestion["before"] != st.WEIGHTS:
        raise HTTPException(409, "Os pesos mudaram desde a sugestão. Gere outra sugestão.")
    risk = st._assess(_world(), aid)
    weights = suggestion["weights"]
    changes = {st.SIGNAL_LABELS[k]: {"before": v, "after": weights[k]} for k, v in st.WEIGHTS.items() if v != weights[k]}
    score = round(100 * sum(weights[s["name"]] * s["value"] for s in risk["signals"]) / sum(weights.values()), 1)
    feedback = {"label": "fraude", "analyst_name": slot["decision"]["decided_by"], "recorded_at": datetime.now(timezone.utc).isoformat(), "weight_changes": changes, "score_before": risk["score"], "score_after_learning": score, "explanation": suggestion["explanation"]}
    updated = {**slot, "feedback": feedback}
    updated.pop("weight_suggestion", None)
    with engine.begin() as connection:
        connection.execute(delete(_settings_table).where(_settings_table.c.key == "weights"))
        connection.execute(insert(_settings_table).values(key="weights", data=weights))
        connection.execute(delete(_cases_table).where(_cases_table.c.account_id == aid))
        connection.execute(insert(_cases_table).values(account_id=aid, data=updated))
    st.WEIGHTS.update(weights)
    SESSION["cases"][aid] = updated
    return feedback


class WatsonChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    thread_id: str | None = Field(None, max_length=80)
    focus_account: str | None = Field(None, max_length=20)
    selected_account: str | None = Field(None, max_length=20)


class LedgerFilterRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=1000)
    account_id: str = Field(..., max_length=20)


class DecisionReportRequest(BaseModel):
    selected_action_ids: list[str] = Field(default_factory=list, max_length=100)


def _report_actions_section(report: str, actions: list[dict[str, Any]]) -> str:
    """Insere as ações selecionadas com os dados do caso, preservando as outras seções."""
    def plain(value: Any) -> str:
        return re.sub(r"[\r\n]+", " ", str(value or "")).replace("**", "").strip()
    lines = ["## 5. Ações", ""]
    if not actions:
        lines.append("Nenhuma ação selecionada.")
    for action in actions:
        amount = action.get("amount") if action.get("type") != "bloquear_conta" else action.get("estimated_preserved")
        suffix = f" · {'Valor contestado' if action.get('type') != 'bloquear_conta' else 'Retenção estimada'}: **{fx.brl(amount)}**" if isinstance(amount, (int, float)) else ""
        lines.append(f"- **{plain(action.get('action_id'))}** — {plain(action.get('label'))}{suffix}")
        if action.get("reason"):
            lines.append(f"  {plain(action['reason'])}")
        lines.append("")
    section = "\n".join(lines).strip()
    heading = re.search(r"(?im)^\s*(?:#{1,3}\s*)?(?:\*\*)?(?:5[.)]\s*)?(?:ações|decisões)(?:\b|\s|:)[^\n]*$", report)
    next_section = re.compile(r"(?im)^\s*(?:#{1,3}\s*)?(?:\*\*)?(?:6[.)]\s*|7[.)]\s*|conclusão\b|resumo quantitativo\b)[^\n]*$")
    if heading:
        following = next_section.search(report, heading.end())
        return (report[:heading.start()].rstrip() + "\n\n" + section + "\n\n" + (report[following.start():].lstrip() if following else "")).strip()
    following = next_section.search(report)
    if following:
        return (report[:following.start()].rstrip() + "\n\n" + section + "\n\n" + report[following.start():].lstrip()).strip()
    return report.rstrip() + "\n\n" + section


@app.post("/api/accounts/{account_id}/decision/report")
def generate_decision_report(account_id: str, body: DecisionReportRequest) -> dict[str, str]:
    aid = _validate_account_id(account_id)
    try:
        ws = fx.build_workspace(_world(), aid, SESSION)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from None
    actions = ws["decision_desk"]["proposed_actions"]
    selected = set(body.selected_action_ids)
    if not selected.issubset({action["action_id"] for action in actions}):
        raise HTTPException(422, "A seleção contém ações que não estão disponíveis neste caso.")
    facts = {
        "case_id": ws.get("case_id"),
        "account": ws["concrete_facts"]["account"],
        "ledger_summary_24h": ws["concrete_facts"]["ledger_summary_24h"],
        "transactions": ws["concrete_facts"]["transactions"],
        "disputes": ws["concrete_facts"]["disputes"],
        "metrics": ws["calculated_metrics"],
        "selected_actions": [action for action in actions if action["action_id"] in selected],
    }
    report_instruction = (
        "Na seção de decisões apresente exclusivamente ações em selected_actions sob um único título "
        "Ações, sem subtítulos; inclua todas as ações selecionadas, inclusive "
        "solicitações de devolução MED, preservando cada ID e transação. Para cada uma informe "
        "ID, alvo, valor quando disponível, justificativa e resultado esperado. "
        "Em todo o relatório, mencione decisões e medidas somente quando estiverem em selected_actions; "
        "não recomende nem inclua identificadores de ações não selecionadas, inclusive no resumo e na conclusão. "
        "Não afirme que a IA selecionou as ações: "
        "a seleção pode ter sido feita ou alterada pelo analista. "
        if selected else
        "Nenhuma ação foi selecionada. Produza uma minuta de justificativa para rejeição do caso, "
        "considerando evidências disponíveis, hipóteses alternativas e limitações, sem inventar fatos. "
        "Se os dados não sustentarem uma rejeição, declare a insuficiência ou os sinais contrários; "
        "não trate a ausência de ações selecionadas como prova de inocência. Não invente ações ou "
        "afirme que a rejeição foi decidida ou registrada. "
    )
    prompt = (
        f"Para a investigação antifraude da conta {aid}, produza um dossiê executivo conciso em "
        "português brasileiro, legível em menos de dois minutos, usando somente os dados fornecidos. "
        "Responda exclusivamente em Markdown, sem bloco de código, sem HTML, sem barras gráficas "
        "de caracteres como █ e sem emojis; apresente percentuais apenas como números. "
        "Use títulos, parágrafos curtos, listas, negrito para valores e evidências e tabelas apenas "
        "quando necessárias. Não apresente força ou intensidade dos sinais, barras de sinal ou "
        "percentuais de força do sinal; explique apenas a evidência e sua relevância. "
        "Organize em sete seções: 1. Visão geral do caso (ID, conta, score, "
        "classificação quando fundamentada, total recebido, repassado, saldo líquido na janela, "
        "valor contestado e resumo); 2. O que aconteceu? (narrativa e tempos); 3. Evidências "
        "identificadas (relevância fundamentada, dados e por que são suspeitos, distinguindo fatos "
        "de inferências); 4. Rastreamento do dinheiro (origens, intermediárias, destinos, instituições, "
        "valores, percentuais e idades quando disponíveis, com setas e sem contar valores em dobro); "
        "5. Ações; 6. Conclusão da investigação; 7. Resumo quantitativo das ações "
        "(quantidade de bloqueios e devoluções e valores disponíveis, sem somar valores sobrepostos). "
        + report_instruction +
        "Apresente riscos e estimativas como tais; saldo líquido ou retido estimado não é saldo "
        "disponível confirmado. Não garanta recuperação nem apresente suspeita como fraude comprovada. "
        "Sinalize dados indisponíveis; não invente valores, decisões, evidências ou identificadores. "
        "Formate valores em reais no padrão brasileiro. Não registre decisões, não execute ações e não "
        "atribua aprovação ao analista. Não inclua frases como 'Ações propostas (só serão executadas "
        "com a aprovação do analista)' nem mencione aprovação como condição de execução. "
        "Em nenhuma parte do texto peça, solicite ou aguarde aprovação, "
        "autorização, validação ou rejeição do analista; não inclua chamadas para decisão nem perguntas "
        "ao leitor. A interface já dispõe desses controles. Se não houver ações selecionadas, "
        "apresente a minuta de rejeição para revisão. "
        "Dados do caso: " + json.dumps(facts, ensure_ascii=False, default=str)
    )
    unselected_ids = [str(action["action_id"]) for action in actions if action["action_id"] not in selected]
    for attempt in range(2):
        request = prompt if attempt == 0 else prompt + "\nA resposta anterior mencionou ações não selecionadas. Refaça o relatório sem mencioná-las em nenhuma seção."
        try:
            result = watson.chat(request, context={"selected_account": aid})
        except watson.WatsonError as exc:
            raise HTTPException(503, str(exc)) from None
        report = result.get("text", "").strip()
        if not report:
            raise HTTPException(502, "O SafeOne AI não retornou um relatório.")
        report = re.sub(r"^```(?:markdown|md)?\s*\n|\n```\s*$", "", report, flags=re.IGNORECASE).strip()
        report = _report_actions_section(report, facts["selected_actions"])
        if not any(re.search(rf"(?<![\w-]){re.escape(action_id)}(?![\w-])", report, re.IGNORECASE) for action_id in unselected_ids):
            return {"report": report}
    raise HTTPException(502, "O SafeOne AI incluiu ações não selecionadas no relatório. Tente gerar novamente.")


class DecisionSuggestionRequest(BaseModel):
    decision_context_hash: str | None = Field(None, pattern=r"^[a-f0-9]{64}$")


@app.post("/api/accounts/{account_id}/decision/suggest")
def suggest_decision_actions(account_id: str, body: DecisionSuggestionRequest | None = None) -> dict[str, Any]:
    """Pede ao SafeOne uma seleção para revisão, sem registrar ou executar decisão."""
    aid = _validate_account_id(account_id)
    try:
        ws = fx.build_workspace(_world(), aid, SESSION)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from None
    context_hash = _decision_context_hash(ws)
    if body and body.decision_context_hash and body.decision_context_hash != context_hash:
        raise HTTPException(409, "Os dados do caso mudaram. Reabra a conta antes de solicitar a sugestão.")
    if ws["decision_desk"].get("decision"):
        raise HTTPException(409, "Este caso já possui uma decisão registrada.")
    actions = ws["decision_desk"]["proposed_actions"]
    if not actions:
        return {"selected_action_ids": [], "explanation": "Não há ações propostas para esta conta."}
    transactions = ws["concrete_facts"]["transactions"]
    disputes = ws["concrete_facts"]["disputes"]
    cascade = ws["calculated_metrics"]["cascade_recovery"]["layers"]
    action_evidence = []
    for action in actions:
        target = action.get("target")
        related_transactions = [tx for tx in transactions if target in (tx.get("tx_id"), tx.get("src_account_id"), tx.get("dst_account_id"))]
        related_disputes = [item for item in disputes if target in (item.get("transaction_id"), item.get("src_account_id"), item.get("dst_account_id"))]
        related_cascade = [layer for layer in cascade if layer.get("account_id") == target]
        action_evidence.append({"action_id": action["action_id"], "transactions": related_transactions, "disputes": related_disputes, "cascade": related_cascade})
    facts = {
        "account": ws["concrete_facts"]["account"],
        "ledger_summary_24h": ws["concrete_facts"]["ledger_summary_24h"],
        "prior_history_30d": ws["concrete_facts"].get("prior_history_30d"),
        "score": ws["calculated_metrics"]["score"],
        "pass_through": ws["calculated_metrics"]["pass_through"],
        "dwell_time": ws["calculated_metrics"]["dwell_time"],
        "signals": ws["calculated_metrics"]["signals"],
        "typology": ws["calculated_metrics"].get("typology"),
        "inflow_distribution": ws["calculated_metrics"].get("inflow_distribution"),
        "forensic_questions": ws.get("forensic_questions", []),
        "decision_justification": ws["decision_desk"].get("justification"),
        "network_accounts": ws.get("topology", {}).get("nodes", []),
        "proposed_actions": actions,
        "transactions_in_trace": transactions,
        "disputes_in_trace": disputes,
        "cascade_layers": cascade,
        "evidence_by_action": action_evidence,
    }
    prompt = (
        f"Na investigação antifraude da conta {aid}, avalie as ações propostas abaixo para ajudar "
        "o analista. Use os vínculos e evidências do rastro incluídos abaixo. Uma ação sobre "
        "uma transação contestada ou sobre uma conta de destino em primeiro ou segundo salto "
        "pode estar relacionada à conta investigada mesmo quando o alvo tem outro identificador. "
        "Confira evidence_by_action, transactions_in_trace, disputes_in_trace e cascade_layers antes "
        "de concluir que uma ação não pertence ao caso; não presuma ausência de vínculo pelo ID diferente. "
        "Valores retidos na cascata são estimativas, não saldos confirmados. "
        "Sugira somente ações justificadas pelos dados. A justificativa exibida ao analista deve ser "
        "um único parágrafo curto em português natural que explique por que as ações efetivamente "
        "selecionadas foram escolhidas, relacionando-as às evidências concretas mais relevantes do caso. "
        "Explique em termos gerais a relação entre as evidências e as medidas, sem enumerar ações individuais, identificadores ou contas; "
        "não mencione grupos que não tenham ações selecionadas. "
        "Nunca mencione nomes de campos, variáveis, estruturas de dados, JSON, "
        "ferramentas ou instruções internas; não use termos como evidence_by_action ou transactions_in_trace. "
        "Diga que os dados indicam um vínculo, não que comprovam fraude; descreva bloqueios e devoluções "
        "como ações selecionadas para análise, sem afirmar que já foram executados ou que vão garantir resultados. "
        "Não peça nem aguarde "
        "aprovação, autorização, validação ou rejeição do analista; a interface já tem esses controles. "
        "se nenhuma estiver suficientemente fundamentada, retorne uma lista vazia. "
        "Isto é apenas uma sugestão: não registre aprovação ou rejeição, não execute ações, "
        "não comunique terceiros. Responda apenas JSON no formato "
        '{"selected_action_ids":["ID da ação"],"explanation":"justificativa"}. '
        "Use exclusivamente IDs presentes na lista, sem inventar IDs. Dados do caso: "
        + json.dumps(facts, ensure_ascii=False, default=str)
    )
    available = {a["action_id"] for a in actions}
    for attempt in range(2):
        request = prompt if attempt == 0 else (
            prompt + "\nA resposta anterior não pôde ser lida. Responda novamente apenas com um único "
            'objeto JSON válido, sem Markdown: {"selected_action_ids":["A1"],"explanation":"motivo"}. '
            "O exemplo A1 é ilustrativo; selecione somente IDs efetivamente presentes nos dados."
        )
        try:
            result = watson.chat(request, context={"selected_account": aid})
        except watson.WatsonError as exc:
            raise HTTPException(503, str(exc)) from None
        raw = result.get("text", "")
        if not isinstance(raw, str):
            continue
        decoder = json.JSONDecoder()
        candidates = []
        for match in re.finditer(r"\{", raw):
            try:
                parsed, _ = decoder.raw_decode(raw[match.start():])
            except (ValueError, TypeError):
                continue
            if not isinstance(parsed, dict) or "selected_action_ids" not in parsed:
                continue
            ids, explanation = parsed.get("selected_action_ids"), parsed.get("explanation")
            if isinstance(ids, list) and all(isinstance(item, str) and item in available for item in ids) and isinstance(explanation, str) and explanation.strip():
                candidates.append({"selected_action_ids": list(dict.fromkeys(ids)), "explanation": explanation[:2000], "decision_context_hash": context_hash})
        if len(candidates) == 1:
            return candidates[0]
    raise HTTPException(502, "O SafeOne AI não conseguiu retornar uma seleção válida após nova tentativa. Nenhuma ação foi alterada; tente novamente.")


class LedgerCondition(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    field: Literal["tx_id", "at", "minutes_ago", "hop_level", "direction_label", "src_account_id", "src_holder", "src_institution", "src_age_days", "src_holder_type", "dst_account_id", "dst_holder", "dst_institution", "dst_age_days", "dst_holder_type", "amount", "channel", "disputed", "dispute_reason", "focus_account_id", "focus_holder_type", "focus_institution", "focus_age_days", "focus_med_count", "focus_pass_through_percent", "focus_dwell_minutes"]
    operator: Literal["eq", "contains", "gt", "gte", "lt", "lte"]
    value: str | float | bool


class LedgerCriteria(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    direction: Literal["in", "out"] | None = None
    min_amount: float | None = Field(None, ge=0, allow_inf_nan=False)
    max_amount: float | None = Field(None, ge=0, allow_inf_nan=False)
    above_amount: float | None = Field(None, ge=0, allow_inf_nan=False)
    below_amount: float | None = Field(None, ge=0, allow_inf_nan=False)
    disputed: bool | None = None
    account: str | None = Field(None, pattern=r"^ACC-\d{3,6}$")
    channel: str | None = Field(None, min_length=1, max_length=40)
    hop: Literal["in", "hop1", "hop2"] | None = None
    account_age_under_days: int | None = Field(None, ge=1, le=36500)
    account_age_side: Literal["source", "destination", "either"] | None = None
    conditions: list[LedgerCondition] | None = Field(None, min_length=1, max_length=10)
    any_conditions: list[LedgerCondition] | None = Field(None, min_length=1, max_length=10)
    local_time_from: str | None = Field(None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    local_time_to: str | None = Field(None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    same_institution: bool | None = None
    sort_by: Literal["amount", "at"] | None = None
    sort_order: Literal["asc", "desc"] | None = None
    limit: int | None = Field(None, ge=1, le=100)


@app.post("/api/watson/ledger-filter")
def watson_ledger_filter(body: LedgerFilterRequest) -> dict[str, Any]:
    account_id = _validate_account_id(body.account_id)
    prompt = (
        "Em uma investigação antifraude, o analista está examinando as transações do livro razão "
        "da conta em foco para identificar movimentações relevantes. Como etapa de triagem da "
        "investigação, interprete o pedido do analista como critérios para filtrar essas transações. "
        "Não registre decisões nem execute ações sobre contas. "
        "Responda SOMENTE um objeto JSON com "
        '"criteria" e "explanation". Todos os campos de criteria são opcionais e independentes: '
        'inclua somente os solicitados, mesmo quando houver apenas um. Exemplo: para "transações acima de 1000 reais", '
        'responda {"criteria":{"above_amount":1000},"explanation":"Transações acima de R$ 1.000."}. '
        'No livro razão, "relato MED", "contestação MED" e "transação contestada" indicam '
        'disputed=true. Para "transações com relato MED", responda '
        '{"criteria":{"disputed":true},"explanation":"Transações contestadas com relato MED."}. '
        'Transações não contestadas correspondem a disputed=false. '
        'Idade da conta em dias: account_age_under_days seleciona contas com idade estritamente menor '
        'que o valor; account_age_side pode ser "source", "destination" ou "either". '
        'Se o pedido não especificar origem ou destino, use "either". Para um mês, use 30 dias. '
        'Por exemplo, "contas criadas há menos de um mês" corresponde a '
        '{"criteria":{"account_age_under_days":30,"account_age_side":"either"},'
        '"explanation":"Transações com conta de origem ou destino criada há menos de 30 dias."}. '
        'Além disso, conditions é uma lista de comparações combinadas com E, cada uma com field, operator e value. '
        'any_conditions tem o mesmo formato, mas basta uma comparação ser verdadeira (OU); '
        'conditions e any_conditions são combinadas entre si com E. '
        'Campos numéricos: minutes_ago (minutos decorridos desde a transação), hop_level, src_age_days, dst_age_days, amount. '
        'Campo de data e horário: at, use gt, gte, lt, lte ou eq com valor ISO 8601 incluindo fuso horário. '
        'Campos de texto: tx_id, direction_label, src_account_id, src_holder, src_institution, dst_account_id, '
        'dst_holder, dst_institution, channel, dispute_reason. Campo booleano: disputed. '
        'Operadores: eq, contains (somente texto), gt, gte, lt, lte (números ou data e horário). '
        'Para "transações de há 2 dias", use uma janela entre 48 e 72 horas atrás: '
        '{"criteria":{"conditions":[{"field":"minutes_ago","operator":"gte","value":2880},'
        '{"field":"minutes_ago","operator":"lt","value":4320}]},'
        '"explanation":"Transações realizadas entre 48 e 72 horas atrás."}. '
        'Para "nas últimas 48 horas", use minutes_ago lte 2880. Para pedidos sobre campos disponíveis, '
        'use conditions mesmo quando não houver um critério especial. '
        'Para horário do dia exibido no navegador, use local_time_from e local_time_to como HH:MM, '
        'ambos inclusivos; uma faixa que cruza a meia-noite é permitida. '
        'Para "entre 11:00 e 12:00", use {"local_time_from":"11:00","local_time_to":"12:00"}. '
        'A situação contestada MED corresponde a disputed=true e liquidada a disputed=false. '
        'Os dados de contas relacionados à transação incluem ID, titular, instituição e idade em dias '
        'de origem (src_*) e destino (dst_*); use esses campos em conditions. '
        'Também são disponíveis src_holder_type e dst_holder_type (PF ou PJ). '
        'Os campos focus_account_id, focus_holder_type, focus_institution, focus_age_days, '
        'focus_med_count, focus_pass_through_percent e focus_dwell_minutes referem-se somente à conta aberta '
        'no painel, não às outras contas da transação. focus_med_count é o total de contestações diretas, '
        'focus_pass_through_percent é o repasse percentual e focus_dwell_minutes é a latência mínima. '
        'Use esses campos quando o pedido mencionar explicitamente a conta aberta ou seus indicadores, '
        'e explique que o critério se aplica à conta aberta e consequentemente a todas as linhas. '
        'Não atribua os indicadores da conta aberta à origem ou destino de outras contas. '
        'same_institution=true seleciona transferências entre contas da mesma instituição; false seleciona instituições diferentes. '
        'Para maiores/menores valores ou transações mais recentes/antigas, use sort_by (amount ou at), '
        'sort_order (desc ou asc) e, quando solicitado, limit (1 a 100). Não limite nem ordene sem pedido. '
        'Exemplos: "as 5 maiores saídas PIX" = {"direction":"out","channel":"PIX","sort_by":"amount","sort_order":"desc","limit":5}. '
        '"origem Banco Aurora ou destino Banco Aurora" = {"any_conditions":['
        '{"field":"src_institution","operator":"contains","value":"Banco Aurora"},'
        '{"field":"dst_institution","operator":"contains","value":"Banco Aurora"}]}. '
        'Para uma instituição, pessoa ou conta sem papel especificado, procure em origem OU destino; '
        'se o usuário especificar origem ou destino, respeite esse papel. '
        'Para nomes de instituições ou titulares, use contains em vez de eq, preservando o nome solicitado, '
        'inclusive quando o usuário disser "empresa". Não confunda instituição com titular: '
        'para "transações que tenham a empresa Pago Fácil IP", use '
        '{"any_conditions":[{"field":"src_institution","operator":"contains","value":"Pago Fácil"},'
        '{"field":"dst_institution","operator":"contains","value":"Pago Fácil"}]}. '
        'A comparação textual ignora maiúsculas e acentos. Não invente uma entidade diferente. '
        'Valores a partir de e até são inclusivos; acima de e abaixo de são exclusivos. '
        'Uma solicitação por "fraude", "suspeita" ou "bloqueada" não equivale automaticamente a contestação: '
        'se os dados disponíveis não comprovarem o critério, retorne criteria null e peça esclarecimento. '
        'Campos aceitos: '
        'direction ("in" ou "out", em relação à conta aberta), min_amount e max_amount '
        '(números em reais, inclusivos), above_amount e below_amount (limites exclusivos), '
        'disputed (booleano), account (ID ACC-...), '
        'channel (nome exato), hop ("in", "hop1" ou "hop2", este último inclui saltos maiores), '
        'account_age_under_days, account_age_side, local_time_from, local_time_to, conditions, any_conditions, same_institution, sort_by, sort_order e limit conforme descrito acima. '
        'Combine os critérios com E. Não invente critérios ou valores. Para pedido ambíguo ou '
        'não suportado, retorne criteria null e explique em explanation. '
        f"Conta aberta: {account_id}. Pedido: {body.message}"
    )
    def parse(text: str) -> dict[str, Any]:
        parsed = json.loads(_strip_json_fence(text))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("explanation"), str):
            raise ValueError("Resposta inválida")
        criteria = parsed.get("criteria")
        if criteria is None:
            return {"criteria": None, "explanation": parsed["explanation"][:500]}
        if not isinstance(criteria, dict) or not criteria:
            raise ValueError("Filtro vazio")
        validated = LedgerCriteria.model_validate(criteria).model_dump(exclude_none=True)
        numeric_fields = {"minutes_ago", "hop_level", "src_age_days", "dst_age_days", "amount", "focus_age_days", "focus_med_count", "focus_pass_through_percent", "focus_dwell_minutes"}
        for condition in validated.get("conditions", []) + validated.get("any_conditions", []):
            field, op, value = condition["field"], condition["operator"], condition["value"]
            if field == "at":
                if not isinstance(value, str) or op == "contains" or datetime.fromisoformat(value.replace("Z", "+00:00")).utcoffset() is None:
                    raise ValueError("Data sem fuso horário")
            elif field in numeric_fields:
                if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or op == "contains":
                    raise ValueError("Comparação numérica inválida")
            elif field == "disputed":
                if not isinstance(value, bool) or op != "eq":
                    raise ValueError("Comparação booleana inválida")
            elif not isinstance(value, str) or not value.strip() or op not in ("eq", "contains"):
                raise ValueError("Comparação textual inválida")
        if "account_age_side" in validated and "account_age_under_days" not in validated:
            raise ValueError("Idade da conta não informada")
        if "sort_order" in validated and "sort_by" not in validated:
            raise ValueError("Ordenação sem campo")
        if "limit" in validated and "sort_by" not in validated:
            raise ValueError("Limite sem ordenação")
        if not validated or ("min_amount" in validated and "max_amount" in validated and validated["min_amount"] > validated["max_amount"]):
            raise ValueError("Filtro inválido")
        return {"criteria": validated, "explanation": parsed["explanation"][:500]}

    return _ask_watson_json(
        prompt, parse, {"selected_account": account_id},
        "O SafeOne AI não retornou um filtro válido. Tente reformular o pedido.",
    )


@app.get("/api/watson/status")
def watson_status() -> dict[str, Any]:
    """Diz se o console tem credenciais para falar com o agente SafeOne no Orchestrate."""
    return watson.status()


class CaseNavigationRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)


@app.post("/api/watson/navigate")
def navigate_from_chat(body: CaseNavigationRequest) -> dict[str, Any]:
    """Resolve pedidos de navegação usando apenas contas e casos disponíveis no console."""
    message = body.message.strip()
    if not message:
        raise HTTPException(422, "Informe qual caso ou conta deseja abrir.")
    explicit = re.findall(r"\b(ACC|CASO)-(\d{3,6})\b", message.upper())
    if len({number for _, number in explicit}) == 1:
        aid = f"ACC-{explicit[0][1]}"
        if aid not in _world()["accounts"]:
            return {"account_id": None, "options": [], "message": f"Não encontrei a conta {aid}."}
        if any(kind == "CASO" for kind, _ in explicit) and aid not in {case["account_id"] for case in get_overview()["cases"]}:
            return {"account_id": None, "options": [], "message": f"Não encontrei um caso para a conta {aid}."}
        return {"account_id": aid, "options": [], "message": f"Abrindo o grafo da conta {aid}."}
    cases = get_overview()["cases"]
    if not cases:
        return {"account_id": None, "options": [], "message": "Não há casos disponíveis na fila."}
    prompt = (
        "Selecione os casos da lista que correspondem ao pedido de navegação. "
        "Use somente os dados fornecidos; não chame ferramentas e não registre decisões. "
        "Caso mais grave significa maior score. Respeite todos os critérios mencionados. "
        "Se houver mais de uma correspondência, retorne todas; se nenhuma corresponder, "
        "retorne lista vazia. Se o pedido for ambíguo ou não puder ser verificado com os dados, "
        "retorne lista vazia e peça esclarecimento. Nunca invente contas ou fatos. "
        'Responda somente JSON: {"account_ids":["ACC-000000"],"message":"explicação breve"}. '
        + json.dumps({"pedido": message, "casos": cases}, ensure_ascii=False, default=str)
    )
    available = {case["account_id"]: case for case in cases}

    def parse(text: str) -> tuple[list[str], str]:
        result = json.loads(_strip_json_fence(text))
        ids, explanation = result["account_ids"], result["message"]
        if (not isinstance(ids, list) or not isinstance(explanation, str) or not explanation.strip()
                or any(not isinstance(item, str) or item not in available for item in ids)):
            raise ValueError()
        return list(dict.fromkeys(ids)), explanation

    ids, explanation = _ask_watson_json(
        prompt, parse, None, "Não consegui identificar o caso com segurança. Tente descrever novamente.",
    )
    options = [{"account_id": aid, "holder": available[aid]["holder"], "score": available[aid]["score"]} for aid in ids]
    return {"account_id": ids[0] if len(ids) == 1 else None, "options": options if len(ids) > 1 else [], "message": explanation.strip()[:500]}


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
        result = watson.chat(message, body.thread_id, context or None)
        if not result["text"].strip():
            result["text"] = "O SafeOne AI não conseguiu responder agora. Tente reformular a pergunta."
        return result
    except watson.WatsonError as exc:
        raise HTTPException(503, str(exc)) from None


@app.post("/api/reset")
def reset_session() -> dict[str, str]:
    """Apaga os registros do console para uma nova rodada de análise."""
    with engine.begin() as connection:
        connection.execute(delete(_cases_table))
        connection.execute(delete(_settings_table))
    SESSION["cases"].clear()
    st.WEIGHTS.update(_default_weights)
    return {"status": "ok"}


app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")


@app.get("/", include_in_schema=False)
def serve_index():
    return FileResponse(ROOT / "static" / "grafo.html")
