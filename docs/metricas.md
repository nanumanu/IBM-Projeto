# Métricas do SafeOne: custo, tempo e dinheiro preservado

Cada número tem uma etiqueta:

- **Medido:** saiu do próprio SafeOne.
- **Estimado:** cálculo a partir de premissas declaradas. Precisa ser confirmado.
- **Mercado:** dado público de terceiros, usado só como contexto. Não é resultado do SafeOne.

Os dados do SafeOne são sintéticos. Nenhum número abaixo vem de operação real.

## 1. Dinheiro preservado

| Indicador | Valor | Etiqueta |
| --- | --- | --- |
| Entrou na conta-laranja ACC-900001 | R$ 44.053,90, de 14 instituições | Medido (cenário sintético) |
| Ainda nas contas no momento da detecção | **R$ 22.908,03 (52%)**: R$ 4.405,38 na ACC-900001, R$ 5.286,48 na ACC-900002 e R$ 13.216,17 na ACC-900003 | Medido (cenário sintético) |
| Devolução solicitada com a aprovação do analista | R$ 10.671,29 (4 transferências contestadas) | Medido (cenário sintético) |
| Recuperação média do MED do Pix em 2025 | 9,3% do valor contestado | Mercado (Banco Central, citado por terceiros) |
| Recuperação via MED, jan/2022 a abr/2026 | 8,9% (R$ 2,2 bi de R$ 24,52 bi) | Mercado (análise de dados do BC) |
| Principal motivo de não devolução | saldo insuficiente na conta recebedora (R$ 4,06 bi) | Mercado (análise de dados do BC) |

**Como usar:** o MED recupera pouco principalmente porque, quando a vítima reclama, o dinheiro já saiu
da primeira conta. O SafeOne segue o dinheiro além da primeira conta, como pretende o MED 2.0. No cenário
de demonstração, ele detecta o golpe enquanto 52% do valor ainda está nas contas. Esses 52% vêm de um
cenário sintético e não podem ser comparados diretamente com os 9% reais do MED.

## 2. Tempo

| Indicador | Valor | Etiqueta |
| --- | --- | --- |
| Tempo da conta-laranja para repassar o dinheiro | primeiro repasse cerca de 70 min depois da primeira entrada | Medido (cenário sintético) |
| Cálculo das ferramentas (varredura, score, rastro, dossiê) | 0,07 s | Medido |
| Resposta dos agentes no Orchestrate | cerca de 15 s por mensagem (16 mensagens em cerca de 4 min no `rodar_testes.py`) | Estimado a partir do tempo de execução dos testes |
| Investigação manual de um alerta de fraude | 10 a 30 min por caso | Mercado (fontes de fornecedores, só como referência) |
| **Redução de tempo por caso** | de cerca de 20 min para menos de 1 min, **cerca de 95%** | Estimado |

**Premissas da estimativa:** 20 min de investigação manual (ponto médio da faixa de mercado) e até 1
min com o SafeOne, da varredura até o dossiê na tela. Para trocar a estimativa por um número medido,
cronometre a mesma investigação da ACC-900001 feita à mão e feita com o SafeOne.

## 3. Custo

| Indicador | Valor | Etiqueta |
| --- | --- | --- |
| watsonx Orchestrate Essentials | a partir de US$ 530/mês, com 4.000 usuários ativos e 50 mensagens por usuário | Mercado (preço de tabela da IBM; varia por região) |
| Custo por mensagem dentro da cota do Essentials | cerca de US$ 0,0027 (US$ 530 ÷ 200.000 mensagens) | Estimado |
| Custo por caso no roteiro da demo (5 mensagens do analista) | cerca de US$ 0,013 | Estimado |
| Servidor próprio para as ferramentas | nenhum: rodam dentro do Orchestrate | Medido (arquitetura) |

**Premissas da estimativa:** a cota do plano é usada por inteiro, e cada caso é uma conversa de 5
mensagens. O custo real depende do plano contratado e do uso. A conta do desafio é da organização, e o
consumo dela não está visível para o time.

## Fontes

- Preço do Orchestrate: [IBM Cloud, catálogo](https://cloud.ibm.com/catalog/services/watsonx-orchestrate?lnk=hpprbr), [IBM, página de preços](https://www.ibm.com/ae-ar/products/watson-orchestrate/pricing)
- MED do Pix: [Banco Central, MED 2.0 (Circuito Pix)](https://www.bcb.gov.br/content/estabilidadefinanceira/pix/MED/MED_2-0_Circuito_Pix-Dia_1.pdf), [O Povo, "MED devolve 8,9 a cada 100 reais"](https://mais.opovo.com.br/reportagens-especiais/2026/07/24/a-cada-rs-100-em-golpes-no-pix-instituicoes-devolvem-apenas-rs-890.html), [TripleTrad, estatísticas de golpes do Pix](https://www.tripletrad.com.br/golpes-do-pix/)
- Tempo de investigação manual (fornecedores): [INETCO](https://www.inetco.com/why-slow-fraud-investigations-cost-more-than-you-think-the-roi-case-for-ai-assisted-investigation/), [DataVisor](https://www.datavisor.com/blog/why-fraud-case-management-breaks-down-and-the-playbook-to-fix-it), [Flagright](https://www.flagright.com/post/understanding-false-positives-in-transaction-monitoring)
