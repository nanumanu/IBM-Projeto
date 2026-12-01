"""Casos fictícios de referência para demonstrar a avaliação dos pesos.

Os sinais são exemplos normalizados de 0 a 1, não dados históricos reais.
"""

from datetime import date, timedelta

_SIGNALS = ("network_fan_in", "pass_through", "new_account", "disputes", "inbound_spike")

_SCENARIOS = [
    ("DEMO-01", "Rede de contas recentes com contestações", "fraude simulada", (0.9, 1.0, 1.0, 1.0, 0.9)),
    ("DEMO-02", "Repasse rápido e várias contestações", "fraude simulada", (0.6, 1.0, 0.5, 1.0, 0.8)),
    ("DEMO-03", "Conta nova com pico de entrada e contestação", "fraude simulada", (0.5, 0.8, 1.0, 0.7, 1.0)),
    ("DEMO-04", "Recebimentos pulverizados e saída rápida", "fraude simulada", (1.0, 0.9, 0.5, 0.7, 0.7)),
    ("DEMO-05", "Conta antiga com desvio de padrão e contestações", "fraude simulada", (0.6, 0.8, 0.0, 1.0, 1.0)),
    ("DEMO-06", "Conta recente usada como passagem", "fraude simulada", (0.7, 1.0, 1.0, 0.5, 0.6)),
    ("DEMO-07", "Rateio de moradia entre colegas", "legítimo simulado", (0.8, 0.9, 0.5, 0.0, 0.6)),
    ("DEMO-08", "Comércio estabelecido com muitas origens", "legítimo simulado", (1.0, 0.1, 0.0, 0.0, 0.2)),
    ("DEMO-09", "Campanha de arrecadação pontual", "legítimo simulado", (0.9, 0.2, 0.0, 0.0, 1.0)),
    ("DEMO-10", "Conta nova com pagamentos de família", "legítimo simulado", (0.2, 0.2, 1.0, 0.0, 0.3)),
    ("DEMO-11", "Empresa antiga com repasse a fornecedores", "legítimo simulado", (0.5, 0.9, 0.0, 0.0, 0.4)),
    ("DEMO-12", "Evento comunitário com arrecadação e pagamento", "legítimo simulado", (0.8, 0.8, 0.0, 0.0, 0.9)),
    ("DEMO-13", "Conta intermediária com origem contestada", "fraude simulada", (0.5, 0.9, 0.0, 0.7, 0.8)),
    ("DEMO-14", "Arrecadação fraudulenta em conta nova", "fraude simulada", (1.0, 0.7, 1.0, 0.7, 1.0)),
    ("DEMO-15", "Desvio por conta de passagem recente", "fraude simulada", (0.4, 1.0, 1.0, 1.0, 0.8)),
    ("DEMO-16", "Transferências contestadas em sequência", "fraude simulada", (0.7, 0.8, 0.5, 1.0, 0.9)),
    ("DEMO-17", "Venda excepcional de equipamento usado", "legítimo simulado", (0.1, 0.2, 0.0, 0.0, 0.9)),
    ("DEMO-18", "Divisão de despesas de viagem", "legítimo simulado", (0.7, 0.9, 0.0, 0.0, 0.8)),
    ("DEMO-19", "Pequena empresa recém-aberta", "legítimo simulado", (0.7, 0.5, 1.0, 0.0, 0.7)),
    ("DEMO-20", "Conta antiga com contestação resolvida", "legítimo simulado", (0.3, 0.1, 0.0, 0.4, 0.2)),
]

_REASONS = (
    "Vítimas confirmaram o golpe e os repasses para contas relacionadas.",
    "Contestações e análise do destino confirmaram a movimentação fraudulenta.",
    "A investigação vinculou a conta recente aos relatos de vítimas.",
    "Os relatos e o rastro das transferências confirmaram a rede simulada.",
    "O titular relatou acesso indevido e transações não autorizadas.",
    "A conta foi vinculada a uma rede de passagem e aos relatos recebidos.",
    "Os comprovantes demonstraram divisão periódica de aluguel.",
    "As vendas e o histórico justificaram os recebimentos pulverizados.",
    "A campanha e seus beneficiários foram identificados na revisão.",
    "Os pagamentos foram identificados como transferências familiares.",
    "Notas e histórico da empresa sustentaram os pagamentos aos fornecedores.",
    "Ingressos e comprovantes sustentaram a organização do evento.",
    "O rastro e a contestação confirmaram a passagem de recursos desviados.",
    "Os participantes relataram uma campanha falsa e os repasses foram rastreados.",
    "Relatos e vínculos com outros destinatários confirmaram a fraude.",
    "As transações contestadas foram atribuídas ao mesmo golpe simulado.",
    "Contrato e comprovante explicaram a entrada pontual.",
    "Reservas e comprovantes explicaram o rateio e o pagamento conjunto.",
    "Registros comerciais justificaram os recebimentos e pagamentos iniciais.",
    "A contestação foi corrigida após revisão dos comprovantes.",
)


def reference_cases() -> list[dict]:
    return [{"id": ident.replace("DEMO-", "CASO-HIST-"), "cenario": scenario, "resultado": outcome.replace(" simulada", "").replace(" simulado", ""),
             "data_encerramento": (date(2026, 5, 10) + timedelta(days=index * 8)).isoformat(),
             "parecer": _REASONS[index].replace(" simulada", "").replace(" simulado", ""), "sinais_normalizados": dict(zip(_SIGNALS, values))}
            for index, (ident, scenario, outcome, values) in enumerate(_SCENARIOS)]
