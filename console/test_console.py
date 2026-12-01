"""Testes automatizados do Console Investigativo do SafeOne.

Podem ser executados tanto via `pytest` quanto via `python -m unittest console/test_console.py`.
Validam:
  - Paridade exata de scores e alertas com o agente do watsonx Orchestrate
  - Separação entre dados concretos (fatos do ledger) e métricas calculadas
  - Rastreamento multi-salto, conservação financeira (<= 100%) e cascata MED 2.0
  - Detecção de contaminação a montante em contas de 1º e 2º salto
  - Quesitos periciais pré-respondidos (distinção entre golpe e rateio legítimo)
  - Decisão humana granular por ação, comunicações pós-aprovação e aprendizado
"""
from __future__ import annotations

import unittest
import tempfile
from unittest import mock

from sqlalchemy import create_engine

from console import forensics as fx
from console import server


class ConsoleForensicsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.db_dir = tempfile.TemporaryDirectory()
        self.test_engine = create_engine(f"sqlite:///{self.db_dir.name}/console.db")
        self.engine_patch = mock.patch.object(server, "engine", self.test_engine)
        self.engine_patch.start()
        server._metadata.create_all(self.test_engine)
        server.reset_session()

    def tearDown(self) -> None:
        server.SESSION["cases"].clear()
        server.st.WEIGHTS.update(server._default_weights)
        self.engine_patch.stop()
        self.test_engine.dispose()
        self.db_dir.cleanup()

    def test_rejeicao_persiste_decisao_e_falso_positivo(self) -> None:
        from sqlalchemy import select

        server.submit_decision("ACC-900020", server.DecisionRequest(approved=False, analyst_name="Pedro Ammes"))
        with self.test_engine.connect() as connection:
            data = connection.execute(select(server._cases_table.c.data)).scalar_one()
        self.assertEqual(data["decision"]["status"], "rejeitado")
        self.assertEqual(data["feedback"]["label"], "legitimo")

    def test_sugestao_de_pesos_so_altera_score_apos_aplicacao(self) -> None:
        import json
        from sqlalchemy import select

        server.submit_decision("ACC-900001", server.DecisionRequest(approved=True, analyst_name="Pedro Ammes", selected_action_ids=["A1"]))
        original = dict(server.st.WEIGHTS)
        proposed = {**original, "disputes": 22}
        with mock.patch.object(server.watson, "chat", return_value={"text": json.dumps({"weights": proposed, "explanation": "As contestações reforçam o sinal."})}):
            server.suggest_weights("ACC-900001")
        self.assertEqual(server.st.WEIGHTS, original)
        result = server.apply_weights("ACC-900001")
        self.assertEqual(server.st.WEIGHTS, proposed)
        self.assertEqual(result["label"], "fraude")
        with self.test_engine.connect() as connection:
            self.assertEqual(connection.execute(select(server._settings_table.c.data)).scalar_one(), proposed)

    def test_atualizacao_automatica_e_queixa_persistida(self) -> None:
        import json
        from sqlalchemy import select

        first = server.submit_decision("ACC-900020", server.DecisionRequest(approved=False, analyst_name="Pedro Ammes"))
        second = server.submit_decision("ACC-900001", server.DecisionRequest(approved=True, analyst_name="Pedro Ammes", selected_action_ids=["A1"]))
        proposed = {**server.st.WEIGHTS, "disputes": 22}
        with mock.patch.object(server.watson, "chat", return_value={"text": json.dumps({"weights": proposed, "explanation": "Avaliação dos casos."})}) as chat:
            server._auto_update_weights("ACC-900001", second["decided_at"])
        self.assertIn("ACC-900020", chat.call_args.args[0])
        self.assertIn("CASO-HIST-20", chat.call_args.args[0])
        self.assertEqual(server.st.WEIGHTS, proposed)
        self.assertEqual(server.SESSION["cases"]["ACC-900001"]["weight_update"]["case_count"], 2)
        self.assertEqual(server.SESSION["cases"]["ACC-900001"]["weight_update"]["reference_count"], 20)
        server.complain_about_weights("ACC-900001", server.WeightComplaintRequest(message="Revisar contestações"))
        with self.test_engine.connect() as connection:
            records = dict(connection.execute(select(server._cases_table.c.account_id, server._cases_table.c.data)).all())
            weights = connection.execute(select(server._settings_table.c.data)).scalar_one()
        self.assertEqual(weights, proposed)
        self.assertEqual(records["ACC-900001"]["weight_complaints"][0]["message"], "Revisar contestações")

    def test_falha_do_watson_mantem_pesos(self) -> None:
        decision = server.submit_decision("ACC-900020", server.DecisionRequest(approved=False, analyst_name="Pedro Ammes"))
        before = dict(server.st.WEIGHTS)
        with mock.patch.object(server.watson, "chat", side_effect=server.watson.WatsonError("offline")):
            server._auto_update_weights("ACC-900020", decision["decided_at"])
        self.assertEqual(server.st.WEIGHTS, before)
        self.assertEqual(server.SESSION["cases"]["ACC-900020"]["weight_update"]["status"], "failed")

    def test_relatorio_formatado_e_parecer_sao_registrados_separadamente(self) -> None:
        report = "## Evidências\n" + "Texto " * 300
        body = server.DecisionRequest(approved=False, analyst_name="Analista", technical_note="Nota do analista", generated_report=report)
        decision = server.submit_decision("ACC-900001", body)
        self.assertEqual(decision["technical_note"], "Nota do analista")
        self.assertEqual(decision["generated_report"], report.strip())

    def test_contestacoes_diretas_viram_acoes_med_sem_duplicar(self) -> None:
        original = fx.st.build_case_dossier
        def dossier_without_refunds(account_id):
            dossier = dict(fx.unwrap(original(account_id)))
            dossier["proposed_actions"] = [a for a in dossier["proposed_actions"] if a["type"] != "solicitar_devolucao"]
            return dossier
        with mock.patch.object(fx.st, "build_case_dossier", side_effect=dossier_without_refunds):
            ws = server.get_account_workspace("ACC-900001")
        direct = {d["transaction_id"] for d in ws["concrete_facts"]["disputes"] if d["is_direct"]}
        actions = [a for a in ws["decision_desk"]["proposed_actions"] if a["type"] == "solicitar_devolucao"]
        self.assertEqual({a["target"] for a in actions}, direct)
        self.assertEqual(len(actions), len(direct))
        self.assertTrue(all(a["origin"] == "contestacao_med" and not a["default_selected"] for a in actions))

    def test_overview_paridade_com_agente(self) -> None:
        ov = server.get_overview()
        case_ids = [c["account_id"] for c in ov["cases"]]
        self.assertEqual(case_ids, ["ACC-900001", "ACC-900030", "ACC-900040", "ACC-900060", "ACC-900050", "ACC-900020"])
        scores = {c["account_id"]: c["score"] for c in ov["cases"]}
        self.assertEqual(scores["ACC-900001"], 100.0)
        self.assertEqual(scores["ACC-900020"], 65.0)
        # Contas de destino e a loja legítima não entram na fila
        for aid in ("ACC-900010", "ACC-900031", "ACC-900041", "ACC-900051", "ACC-900061", "ACC-900062"):
            self.assertNotIn(aid, scores)
        # Ganho real do bloqueio em cascata MED 2.0 sobre o MED 1.0 isolado
        self.assertGreater(
            ov["kpis"]["med2_cascade_recoverable_total"],
            ov["kpis"]["med1_recoverable_total"] * 5,
        )

    def test_conta_laranja_fatos_calculos_e_cascata_med2(self) -> None:
        ws = server.get_account_workspace("ACC-900001")
        facts = ws["concrete_facts"]
        calc = ws["calculated_metrics"]

        self.assertEqual(facts["account"]["age_days"], 6)
        self.assertEqual(facts["ledger_summary_24h"]["direct_disputes_count"], 4)
        self.assertEqual(calc["inflow_distribution"]["distinct_institutions"], 14)
        self.assertEqual(calc["pass_through"]["percent"], 90.0)
        self.assertIsNotNone(calc["dwell_time"]["min_lag_minutes"])
        self.assertLessEqual(calc["dwell_time"]["min_lag_minutes"], 15)

        # MED 1.0 retém 10%, enquanto Cascata MED 2.0 rastreia 100% nos 1º e 2º saltos
        casc = calc["cascade_recovery"]
        self.assertAlmostEqual(casc["med1_share_pct"], 10.0, places=1)
        self.assertAlmostEqual(casc["med2_share_pct"], 100.0, places=1)

        # Inclui as 7 ações do agente + extensão explícita de 2º salto (ACC-900004)
        actions = ws["decision_desk"]["proposed_actions"]
        self.assertEqual(len(actions), 8)
        targets = [a["target"] for a in actions if a["type"] == "bloquear_conta"]
        self.assertIn("ACC-900004", targets)

    def test_contaminacao_a_montante_no_segundo_salto(self) -> None:
        ws4 = server.get_account_workspace("ACC-900004")
        taint = ws4["calculated_metrics"]["upstream_contamination"]
        self.assertEqual(len(taint), 1)
        self.assertEqual(taint[0]["source_account_id"], "ACC-900001")
        self.assertEqual(taint[0]["hop_distance"], 2)
        # Grafo mostra caminho completo desde a conta coletora (-2 saltos)
        layers = {n["layer"] for n in ws4["topology"]["nodes"]}
        self.assertIn(-2, layers)
        self.assertIn(-1, layers)

    def test_falso_positivo_republica_vs_loja_legitima(self) -> None:
        ws_rep = server.get_account_workspace("ACC-900020")
        self.assertEqual(ws_rep["calculated_metrics"]["inflow_distribution"]["cv_percent"], 0.0)
        self.assertEqual(ws_rep["calculated_metrics"]["inflow_distribution"]["pattern"], "cotas_identicas")
        q2 = next(q for q in ws_rep["forensic_questions"] if q["id"] == "Q2")
        self.assertEqual(q2["tone"], "safe")

        ws_shop = server.get_account_workspace("ACC-900010")
        self.assertEqual(ws_shop["calculated_metrics"]["score"], 42.0)
        self.assertFalse(ws_shop["calculated_metrics"]["above_threshold"])
        self.assertGreater(ws_shop["concrete_facts"]["prior_history_30d"]["inbound_tx_count"], 500)

    def test_consulta_livre_filtros(self) -> None:
        hops = server.search_accounts(q="", filter_kind="hops", limit=50)
        hop_ids = {a["account_id"] for a in hops["accounts"]}
        for expected in ("ACC-900001", "ACC-900002", "ACC-900003", "ACC-900004"):
            self.assertIn(expected, hop_ids)

        pjs = server.search_accounts(q="Padaria", filter_kind="pj", limit=20)
        self.assertEqual([a["account_id"] for a in pjs["accounts"]], ["ACC-900010"])

    def test_decisao_seletiva_comunicacao_e_aprendizado(self) -> None:
        from fastapi import HTTPException

        # Sem aprovação prévia, avisos são bloqueados (409)
        with self.assertRaises(HTTPException) as ctx:
            server.trigger_notifications("ACC-900001")
        self.assertEqual(ctx.exception.status_code, 409)

        # Aprovação seletiva de apenas 2 bloqueios (A1 e MED2-0004)
        dec = server.submit_decision(
            "ACC-900001",
            server.DecisionRequest(
                approved=True,
                analyst_name="Perita Helena",
                selected_action_ids=["A1", "MED2-0004"],
                technical_note="Bloqueio prioritário da coletora e do cofre de 2º salto.",
                validated_questions=["Q1", "Q3", "Q6"],
            ),
        )
        self.assertEqual(dec["status"], "aprovado")
        self.assertEqual(dec["executed_count"], 2)
        self.assertGreater(dec["amount_preserved_cascade"], 20000)

        notices = server.trigger_notifications("ACC-900001")
        self.assertEqual(len(notices["messages"]), 5)  # 1 titular + 4 vítimas

        fb = server.submit_feedback(
            "ACC-900020",
            server.FeedbackRequest(was_fraud=False, analyst_name="Perita Helena"),
        )
        self.assertEqual((fb["score_before"], fb["score_after_learning"]), (65.0, 63.2))


if __name__ == "__main__":
    unittest.main()
