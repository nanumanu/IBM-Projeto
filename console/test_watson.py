"""Testes da ponte entre o console e o agente SafeOne no watsonx Orchestrate (sem rede)."""
import os
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from console import watson
from console.server import app, LedgerFilterRequest, watson_ledger_filter, suggest_decision_actions, DecisionReportRequest, generate_decision_report, DecisionSuggestionRequest, _decision_context_hash
from fastapi import HTTPException


class CaseNavigationTest(unittest.TestCase):
    def setUp(self):
        from console import server
        self.server = server
        self.cases = [
            {"account_id": "ACC-900001", "holder": "Renan Moura", "score": 100},
            {"account_id": "ACC-900020", "holder": "Mariana Kehl", "score": 65},
        ]

    def test_conta_explicita_so_abre_se_existir(self):
        with mock.patch.object(self.server, "_world", return_value={"accounts": {"ACC-900001": {}}}):
            found = self.server.navigate_from_chat(self.server.CaseNavigationRequest(message="abra ACC-900001"))
            missing = self.server.navigate_from_chat(self.server.CaseNavigationRequest(message="abra ACC-999999"))
        self.assertEqual(found["account_id"], "ACC-900001")
        self.assertIsNone(missing["account_id"])

    def test_selecao_por_descricao_usa_casos_reais_da_fila(self):
        with mock.patch.object(self.server, "get_overview", return_value={"cases": self.cases}), mock.patch.object(watson, "chat", return_value={"text": '{"account_ids":["ACC-900001"],"message":"Caso de maior score."}'}) as chat:
            result = self.server.navigate_from_chat(self.server.CaseNavigationRequest(message="abra o caso mais grave"))
        self.assertEqual(result["account_id"], "ACC-900001")
        self.assertIn("Mariana Kehl", chat.call_args.args[0])

    def test_ambiguo_oferece_escolha_e_id_inventado_e_rejeitado(self):
        with mock.patch.object(self.server, "get_overview", return_value={"cases": self.cases}), mock.patch.object(watson, "chat", return_value={"text": '{"account_ids":["ACC-900001","ACC-900020"],"message":"Qual dos casos?"}'}):
            result = self.server.navigate_from_chat(self.server.CaseNavigationRequest(message="abra um caso"))
        self.assertIsNone(result["account_id"])
        self.assertEqual(len(result["options"]), 2)
        with mock.patch.object(self.server, "get_overview", return_value={"cases": self.cases}), mock.patch.object(watson, "chat", return_value={"text": '{"account_ids":["ACC-999999"],"message":"Encontrei."}'}):
            with self.assertRaises(HTTPException) as error:
                self.server.navigate_from_chat(self.server.CaseNavigationRequest(message="abra o mais grave"))
        self.assertEqual(error.exception.status_code, 502)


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


class LedgerCriteriaTest(unittest.TestCase):
    def test_combina_saida_com_maiores_valores(self):
        result = {"text": '{"criteria":{"direction":"out","channel":"PIX","sort_by":"amount","sort_order":"desc","limit":5},"explanation":"Cinco maiores saídas PIX."}'}
        with mock.patch.object(watson, "chat", return_value=result):
            data = watson_ledger_filter(LedgerFilterRequest(message="5 maiores saídas PIX", account_id="ACC-900001"))
        self.assertEqual(data["criteria"]["limit"], 5)
        self.assertEqual(data["criteria"]["sort_order"], "desc")

    def test_aceita_alternativas_de_origem_ou_destino(self):
        result = {"text": '{"criteria":{"any_conditions":[{"field":"src_institution","operator":"contains","value":"Aurora"},{"field":"dst_institution","operator":"contains","value":"Aurora"}]},"explanation":"Origem ou destino Aurora."}'}
        with mock.patch.object(watson, "chat", return_value=result):
            data = watson_ledger_filter(LedgerFilterRequest(message="Banco Aurora", account_id="ACC-900001"))
        self.assertEqual(len(data["criteria"]["any_conditions"]), 2)

    def test_rejeita_limite_sem_ordenacao(self):
        with mock.patch.object(watson, "chat", return_value={"text": '{"criteria":{"limit":5},"explanation":"Cinco."}'}):
            with self.assertRaises(HTTPException):
                watson_ledger_filter(LedgerFilterRequest(message="as cinco maiores", account_id="ACC-900001"))


class DecisionSuggestionTest(unittest.TestCase):
    def setUp(self):
        self.workspace = {
            "decision_desk": {"proposed_actions": [{"action_id": "A1", "reason": "Evidência"}, {"action_id": "A2", "reason": "Outra evidência"}]},
            "concrete_facts": {"account": {"account_id": "ACC-900001"}, "ledger_summary_24h": {}, "transactions": [], "disputes": []},
            "calculated_metrics": {"score": 70, "pass_through": {}, "dwell_time": {}, "signals": [], "cascade_recovery": {"layers": []}},
        }

    def test_sugestao_retorna_apenas_acoes_disponiveis(self):
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value={"text": '{"selected_action_ids":["A2"],"explanation":"Há evidência."}'}):
            result = suggest_decision_actions("ACC-900001")
        self.assertEqual(result["selected_action_ids"], ["A2"])

    def test_sugestao_com_contexto_diferente_nao_chama_watson(self):
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat") as chat:
            with self.assertRaises(HTTPException) as error:
                suggest_decision_actions("ACC-900001", DecisionSuggestionRequest(decision_context_hash="0" * 64))
        self.assertEqual(error.exception.status_code, 409)
        chat.assert_not_called()

    def test_sugestao_retorna_identificador_do_contexto(self):
        context_hash = _decision_context_hash(self.workspace)
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value={"text": '{"selected_action_ids":["A2"],"explanation":"Há evidência."}'}) as chat:
            result = suggest_decision_actions("ACC-900001", DecisionSuggestionRequest(decision_context_hash=context_hash))
        self.assertEqual(result["decision_context_hash"], context_hash)
        self.assertIn('"forensic_questions"', chat.call_args.args[0])
        self.assertIn('"proposed_actions"', chat.call_args.args[0])

    def test_rejeita_acao_inventada(self):
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value={"text": '{"selected_action_ids":["A9"],"explanation":"Teste."}'}):
            with self.assertRaises(HTTPException) as error:
                suggest_decision_actions("ACC-900001")
        self.assertEqual(error.exception.status_code, 502)

    def test_aceita_json_acompanhado_de_texto(self):
        response = {"text": 'Segue a seleção:\n```json\n{"selected_action_ids":["A2"],"explanation":"Há evidência."}\n```'}
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value=response):
            result = suggest_decision_actions("ACC-900001")
        self.assertEqual(result["selected_action_ids"], ["A2"])

    def test_tenta_novamente_quando_resposta_nao_e_estruturada(self):
        responses = [{"text": "Segue o dossiê."}, {"text": '{"selected_action_ids":["A1"],"explanation":"Há evidência."}'}]
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", side_effect=responses) as chat:
            result = suggest_decision_actions("ACC-900001")
        self.assertEqual(result["selected_action_ids"], ["A1"])
        self.assertEqual(chat.call_count, 2)

    def test_nao_aplica_duas_selecoes_conflitantes(self):
        response = {"text": '{"selected_action_ids":["A1"],"explanation":"Um."} {"selected_action_ids":["A2"],"explanation":"Outro."}'}
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value=response):
            with self.assertRaises(HTTPException) as error:
                suggest_decision_actions("ACC-900001")
        self.assertEqual(error.exception.status_code, 502)

    def test_envia_evidencia_de_acao_relacionada_ao_rastro(self):
        self.workspace["decision_desk"]["proposed_actions"][1]["target"] = "ACC-900002"
        self.workspace["concrete_facts"]["transactions"] = [{"tx_id": "TX-01", "src_account_id": "ACC-900001", "dst_account_id": "ACC-900002"}]
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value={"text": '{"selected_action_ids":["A2"],"explanation":"Destino do repasse."}'}) as chat:
            suggest_decision_actions("ACC-900001")
        self.assertIn('"evidence_by_action"', chat.call_args.args[0])
        self.assertIn('"dst_account_id": "ACC-900002"', chat.call_args.args[0])

    def test_relatorio_inclui_somente_acoes_selecionadas(self):
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value={"text": "Minuta técnica."}) as chat:
            result = generate_decision_report("ACC-900001", DecisionReportRequest(selected_action_ids=["A2"]))
        self.assertIn("Minuta técnica.", result["report"])
        self.assertIn("**A2**", result["report"])
        prompt = chat.call_args.args[0]
        self.assertIn('"action_id": "A2"', prompt)
        self.assertNotIn('"action_id": "A1"', prompt)

    def test_relatorio_inclui_med_selecionado_na_secao_acoes(self):
        self.workspace["decision_desk"]["proposed_actions"][1].update({"type": "solicitar_devolucao", "target": "TX-123", "label": "Solicitar devolução MED da transação TX-123", "amount": 120.0})
        response = {"text": "## 1. Visão geral\nResumo.\n\n## 5. Ações\nTexto incompleto.\n\n## 6. Conclusão\nFim."}
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value=response):
            result = generate_decision_report("ACC-900001", DecisionReportRequest(selected_action_ids=["A2"]))
        self.assertIn("## 5. Ações", result["report"])
        self.assertNotIn("### Recuperação MED", result["report"])
        self.assertIn("**A2**", result["report"])
        self.assertIn("TX-123", result["report"])
        self.assertIn("R$ 120,00", result["report"])
        self.assertIn("## 6. Conclusão", result["report"])
        self.assertNotIn("Texto incompleto.", result["report"])

    def test_relatorio_substitui_acoes_sem_titulo_markdown(self):
        self.workspace["decision_desk"]["proposed_actions"][1].update({"type": "solicitar_devolucao", "target": "TX-123", "label": "Devolução MED TX-123", "amount": 120.0})
        response = {"text": "Dossiê do caso\n\nEvidências\nFato.\n\nAções propostas (apenas para aprovação do analista)\n\n| ID | Tipo\n\n| --- | ---\n\n| A1 | Bloqueio"}
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value=response):
            result = generate_decision_report("ACC-900001", DecisionReportRequest(selected_action_ids=["A2"]))
        self.assertIn("## 5. Ações", result["report"])
        self.assertIn("**A2**", result["report"])
        self.assertNotIn("aprovação do analista", result["report"])
        self.assertNotIn("| A1 |", result["report"])

    def test_relatorio_rejeita_acoes_invalidas(self):
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat") as chat:
            with self.assertRaises(HTTPException):
                generate_decision_report("ACC-900001", DecisionReportRequest(selected_action_ids=["A9"]))
        chat.assert_not_called()

    def test_relatorio_tenta_novamente_se_conclusao_menciona_acao_nao_selecionada(self):
        responses = [{"text": "## 6. Conclusão\nExecutar A1."}, {"text": "## 6. Conclusão\nA seleção está fundamentada."}]
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", side_effect=responses) as chat:
            result = generate_decision_report("ACC-900001", DecisionReportRequest(selected_action_ids=["A2"]))
        self.assertEqual(chat.call_count, 2)
        self.assertNotIn("A1", result["report"])
        self.assertIn("**A2**", result["report"])

    def test_relatorio_sem_acoes_remove_acoes_incluidas_pelo_modelo(self):
        response = {"text": "## 5. Ações\n- A1 — Bloquear conta\n\n## 6. Conclusão\nMinuta para revisão."}
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value=response):
            result = generate_decision_report("ACC-900001", DecisionReportRequest())
        self.assertIn("Nenhuma ação selecionada.", result["report"])
        self.assertNotIn("A1", result["report"])

    def test_relatorio_sem_acoes_solicita_minuta_de_rejeicao(self):
        with mock.patch("console.server._world", return_value={}), mock.patch("console.server.fx.build_workspace", return_value=self.workspace), mock.patch.object(watson, "chat", return_value={"text": "Minuta para revisão."}) as chat:
            generate_decision_report("ACC-900001", DecisionReportRequest())
        self.assertIn("justificativa para rejeição do caso", chat.call_args.args[0])
        self.assertIn("não trate a ausência de ações selecionadas como prova de inocência", chat.call_args.args[0])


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

    def test_filtro_livro_razao_valida_criterios_do_watson(self):
        with mock.patch.object(watson, "chat", return_value={"text": '{"criteria":{"min_amount":1000,"disputed":true},"explanation":"Contestadas a partir de R$ 1.000"}'}):
            res = self.client.post("/api/watson/ledger-filter", json={"message": "contestadas acima de mil", "account_id": "ACC-900001"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["criteria"], {"min_amount": 1000, "disputed": True})

    def test_filtro_rejeita_criterio_desconhecido(self):
        with mock.patch.object(watson, "chat", return_value={"text": '{"criteria":{"codigo":"executar"},"explanation":"Filtro"}'}):
            res = self.client.post("/api/watson/ledger-filter", json={"message": "filtre", "account_id": "ACC-900001"})
        self.assertEqual(res.status_code, 502)

    def test_filtro_por_idade_de_conta(self):
        result = {"text": '{"criteria":{"account_age_under_days":30,"account_age_side":"either"},"explanation":"Conta com menos de 30 dias."}'}
        with mock.patch.object(watson, "chat", return_value=result):
            res = self.client.post("/api/watson/ledger-filter", json={"message": "contas criadas há menos de um mês", "account_id": "ACC-900001"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["criteria"], {"account_age_under_days": 30, "account_age_side": "either"})

    def test_pedido_ambiguo_nao_aplica_filtro(self):
        with mock.patch.object(watson, "chat", return_value={"text": '{"criteria":null,"explanation":"Especifique o valor."}'}):
            res = self.client.post("/api/watson/ledger-filter", json={"message": "valores altos", "account_id": "ACC-900001"})
        self.assertIsNone(res.json()["criteria"])

    def test_filtro_por_idade_da_transacao_e_instituicao(self):
        result = {"text": '{"criteria":{"conditions":[{"field":"minutes_ago","operator":"gte","value":2880},{"field":"src_institution","operator":"contains","value":"Banco"}]},"explanation":"Filtro de transações."}'}
        with mock.patch.object(watson, "chat", return_value=result):
            res = self.client.post("/api/watson/ledger-filter", json={"message": "transações de há dois dias de um banco", "account_id": "ACC-900001"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.json()["criteria"]["conditions"]), 2)

    def test_filtro_rejeita_comparacao_invalida(self):
        result = {"text": '{"criteria":{"conditions":[{"field":"amount","operator":"contains","value":"100"}]},"explanation":"Filtro."}'}
        with mock.patch.object(watson, "chat", return_value=result):
            res = self.client.post("/api/watson/ledger-filter", json={"message": "filtre", "account_id": "ACC-900001"})
        self.assertEqual(res.status_code, 502)


if __name__ == "__main__":
    unittest.main()


class RetryTest(unittest.TestCase):
    """O SafeOne às vezes recusa ou foge do formato; o console repete antes de mostrar erro."""

    def reply(self, text, thread="t1"):
        return {"text": text, "raw_text": text, "thread_id": thread, "accounts": []}

    def test_recusa_curta_e_repetida_na_mesma_conversa(self):
        replies = [self.reply("Desculpe, não posso ajudar com isso."), self.reply("Dossiê da ACC-900001: score 100.")]
        with mock.patch.object(watson, "_chat_once", side_effect=replies) as once:
            result = watson.chat("Investigue a conta ACC-900001.")
        self.assertEqual(result["text"], "Dossiê da ACC-900001: score 100.")
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(once.call_args_list[1].args[1], "t1")

    def test_resposta_vazia_e_repetida(self):
        with mock.patch.object(watson, "_chat_once", side_effect=[self.reply(""), self.reply("Pronto.")]):
            self.assertEqual(watson.chat("oi")["text"], "Pronto.")

    def test_texto_longo_com_desculpe_nao_e_recusa(self):
        long_text = "Desculpe, não encontrei contestações. " + "Rastro detalhado. " * 40
        self.assertFalse(watson.looks_like_refusal(long_text))
        self.assertTrue(watson.looks_like_refusal("I'm sorry, I can't help with that."))

    def test_para_depois_do_limite_de_tentativas(self):
        refusal = self.reply("Não consigo gerar essa resposta.")
        with mock.patch.object(watson, "_chat_once", return_value=refusal) as once:
            result = watson.chat("gere o relatório")
        self.assertEqual(once.call_count, watson.MAX_ATTEMPTS)
        self.assertEqual(result["text"], "Não consigo gerar essa resposta.")

    def test_erro_5xx_repete_e_4xx_nao(self):
        server_error = watson.WatsonError("erro 500")
        server_error.retryable = True
        with mock.patch.object(watson, "_chat_once", side_effect=[server_error, self.reply("ok")]):
            self.assertEqual(watson.chat("oi")["text"], "ok")
        with mock.patch.object(watson, "_chat_once", side_effect=watson.WatsonError("erro 400")) as once:
            with self.assertRaises(watson.WatsonError):
                watson.chat("oi")
        self.assertEqual(once.call_count, 1)

    def test_navegacao_repete_quando_json_vem_quebrado(self):
        from console import server
        cases = [{"account_id": "ACC-900001", "holder": "Renan Moura", "score": 100}]
        replies = [{"text": "Claro! O caso mais grave é o da Renan."}, {"text": '{"account_ids":["ACC-900001"],"message":"Maior score."}'}]
        with mock.patch.object(server, "get_overview", return_value={"cases": cases}), mock.patch.object(watson, "chat", side_effect=replies) as chat:
            result = server.navigate_from_chat(server.CaseNavigationRequest(message="abra o caso mais grave"))
        self.assertEqual(result["account_id"], "ACC-900001")
        self.assertIn("não pôde ser lida", chat.call_args_list[1].args[0])

    def test_chat_vazio_mostra_mensagem_amigavel(self):
        client = TestClient(app)
        with mock.patch.object(watson, "chat", return_value={"text": "", "thread_id": None, "accounts": []}):
            res = client.post("/api/watson/chat", json={"message": "oi"})
        self.assertIn("não conseguiu responder", res.json()["text"])
