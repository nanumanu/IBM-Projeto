"""Testes do servidor do console. Usam as mesmas ferramentas do Orchestrate (precisa do ADK)."""
import pytest

pytest.importorskip("ibm_watsonx_orchestrate")

from fastapi.testclient import TestClient  # noqa: E402

from console import server  # noqa: E402

client = TestClient(server.app)


@pytest.fixture(autouse=True)
def _limpa_aprovacoes():
    server.APPROVED.clear()


def test_pagina_e_arquivos():
    assert client.get("/").status_code == 200
    for f in ("app.js", "sankey.js", "styles.css", "config.js"):
        assert client.get(f"/static/{f}").status_code == 200


def test_varredura_bate_com_o_chat():
    cases = client.get("/api/scan").json()["suspicious_cases"]
    assert [c["account_id"] for c in cases] == ["ACC-900001", "ACC-900020"]
    assert client.get("/api/accounts/ACC-900010/score").json()["score"] == 42.0


def test_fluxo_da_conta_laranja():
    f = client.get("/api/accounts/ACC-900001/flow").json()
    assert len(f["sources"]) == 14
    assert round(sum(s["amount"] for s in f["sources"]), 2) == f["inbound_total"]
    assert sum(s["disputed"] for s in f["sources"]) == 4
    assert [d["account_id"] for d in f["trail"]] == ["ACC-900002", "ACC-900003"]
    assert f["trail"][0]["forwarded_to"][0]["account_id"] == "ACC-900004"


def test_avisos_so_depois_da_aprovacao():
    assert client.post("/api/accounts/ACC-900001/notifications").status_code == 409
    r = client.post("/api/accounts/ACC-900001/decision", json={"approved": True, "analyst_name": "Manuela"}).json()
    assert r["status"] == "aprovado" and len(r["actions"]) == 7
    msgs = client.post("/api/accounts/ACC-900001/notifications").json()["messages"]
    assert [m["audience"] for m in msgs].count("vitima") == 4
    client.post("/api/accounts/ACC-900001/decision", json={"approved": False})
    assert client.post("/api/accounts/ACC-900001/notifications").status_code == 409


def test_feedback_do_falso_positivo():
    r = client.post("/api/accounts/ACC-900020/feedback", json={"was_fraud": False}).json()
    assert (r["score_before"], r["score_after_learning"]) == (65.0, 63.2)


def test_entradas_invalidas():
    assert client.get("/api/accounts/ACC-123/score").status_code == 404
    assert client.get("/api/accounts/x' or 1=1/score").status_code == 422
    assert client.post("/api/accounts/ACC-900001/decision",
                       json={"approved": True, "analyst_name": "x" * 81}).status_code == 422
