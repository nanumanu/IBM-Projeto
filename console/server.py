"""Console do analista do SafeOne: servidor do front end.

Serve a página em console/static e uma API JSON fina que chama as MESMAS ferramentas que os
agentes usam no watsonx Orchestrate (orchestrate/safeone_tools.py). Assim os números do painel
batem com os do chat. Nada aqui muda as ferramentas nem os agentes publicados.

Rodar, na raiz do repositório:
    pip install -r requirements.txt -r orchestrate/requirements.txt
    uvicorn console.server:app --port 8090
"""
import pathlib
import re
import sys
from collections import defaultdict
from datetime import timedelta

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

ROOT = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / "orchestrate"))
import safeone_tools as t  # noqa: E402

ACCOUNT_RE = re.compile(r"^ACC-\d{3,6}$")

app = FastAPI(title="SafeOne Console", docs_url=None, redoc_url=None)
APPROVED: set[str] = set()


def _content(result):
    # o ADK 2.19 embrulha o retorno em ToolResponse; o dict fica em .content
    return getattr(result, "content", result)


def _call(fn, account_id: str, *args):
    if not ACCOUNT_RE.match(account_id):
        raise HTTPException(422, "Use o formato ACC-000000.")
    try:
        return _content(fn(account_id, *args))
    except ValueError as e:
        raise HTTPException(404, str(e)) from None


class DecisionIn(BaseModel):
    approved: bool
    analyst_name: str = Field("", max_length=80)


class FeedbackIn(BaseModel):
    was_fraud: bool


@app.get("/api/scan")
def scan():
    return _content(t.scan_recent_activity())


@app.get("/api/accounts/{account_id}/score")
def score(account_id: str):
    return _call(t.score_account, account_id)


@app.get("/api/accounts/{account_id}/investigation")
def investigation(account_id: str):
    return _call(t.investigate_account, account_id)


@app.get("/api/accounts/{account_id}/dossier")
def dossier(account_id: str):
    return _call(t.build_case_dossier, account_id)


@app.post("/api/accounts/{account_id}/decision")
def decision(account_id: str, body: DecisionIn):
    result = _call(t.record_analyst_decision, account_id, body.approved, body.analyst_name)
    # as ferramentas não guardam estado; o console lembra as aprovações enquanto estiver no ar
    (APPROVED.add if body.approved else APPROVED.discard)(account_id)
    return result


@app.post("/api/accounts/{account_id}/notifications")
def notifications(account_id: str):
    if account_id not in APPROVED:
        raise HTTPException(409, "Os avisos só podem ser redigidos depois da aprovação do analista.")
    return _call(t.draft_notifications, account_id, True)


@app.post("/api/accounts/{account_id}/feedback")
def feedback(account_id: str, body: FeedbackIn):
    return _call(t.record_feedback, account_id, body.was_fraud)


@app.get("/api/accounts/{account_id}/flow")
def flow(account_id: str):
    """Dados do gráfico de dispersão: de onde o dinheiro veio (por instituição) e para onde foi."""
    inv = _call(t.investigate_account, account_id)
    w = t._build_world()
    since = w["now"] - timedelta(hours=24)
    disputed = {d["transaction_id"] for d in w["disputes"] if d["dst"] == account_id}
    sources = defaultdict(lambda: {"amount": 0.0, "transfers": 0, "disputed": 0})
    for x in w["txs"]:
        if x["dst"] == account_id and x["at"] > since:
            s = sources[t.INSTITUTIONS[w["accounts"][x["src"]]["institution"]]]
            s["amount"] += x["amount"]
            s["transfers"] += 1
            s["disputed"] += x["id"] in disputed
    net = inv["network"]
    return {
        "account_id": account_id,
        "institution": inv["account"]["institution"],
        "sources": [{"institution": k, **v, "amount": round(v["amount"], 2)}
                    for k, v in sorted(sources.items(), key=lambda kv: -kv[1]["amount"])],
        "inbound_total": net["inbound_total"],
        "outbound_total": net["outbound_total"],
        "remaining": net["estimated_remaining"],
        "trail": net["money_trail"],
    }


app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(ROOT / "static" / "index.html")
