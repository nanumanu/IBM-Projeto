"""Testes da ponte entre o console e o agente SafeOne no watsonx Orchestrate (sem rede)."""
import os
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from console import watson
from console.server import app


class ExtractTextTest(unittest.TestCase):
    def test_conteudo_em_string(self):
        body = {"choices": [{"message": {"role": "assistant", "content": "Rastro da ACC-900001"}}]}
        self.assertEqual(watson.extract_text(body), "Rastro da ACC-900001")

    def test_conteudo_em_lista_de_blocos(self):
        body = {
            "choices": [
                {"message": {"role": "assistant", "content": [{"response_type": "text", "text": "Parte 1"}, {"response_type": "text", "text": "Parte 2"}]}}
            ]
        }
        self.assertEqual(watson.extract_text(body), "Parte 1\n\nParte 2")

    def test_ignora_mensagens_que_nao_sao_do_agente(self):
        body = {"choices": [{"message": {"role": "tool", "content": "saida interna"}}]}
        self.assertEqual(watson.extract_text(body), "")


class WatsonRoutesTest(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_status_sem_chave(self):
        with mock.patch.dict(os.environ, {"WXO_API_KEY": ""}):
            self.assertFalse(self.client.get("/api/watson/status").json()["configured"])

    def test_chat_sem_chave_responde_503(self):
        with mock.patch.dict(os.environ, {"WXO_API_KEY": ""}):
            res = self.client.post("/api/watson/chat", json={"message": "oi"})
        self.assertEqual(res.status_code, 503)
        self.assertIn("WXO_API_KEY", res.json()["detail"])

    def test_chat_inclui_conta_aberta_e_devolve_contas_citadas(self):
        captured = {}

        def fake_chat(message, thread_id=None, context=None):
            captured.update(message=message, context=context)
            return {"text": "Foi para ACC-900002", "thread_id": "t1", "accounts": ["ACC-900002"]}

        with mock.patch.object(watson, "chat", side_effect=fake_chat):
            res = self.client.post("/api/watson/chat", json={"message": "Para onde foi o dinheiro?", "focus_account": "ACC-900001"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["accounts"], ["ACC-900002"])
        self.assertIn("ACC-900001", captured["message"])
        self.assertEqual(captured["context"], {"focus_account": "ACC-900001"})


if __name__ == "__main__":
    unittest.main()
