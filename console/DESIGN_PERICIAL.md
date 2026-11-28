# Documentação de Arquitetura e Design Pericial — SafeOne Console 2.0

Este documento registra o **raciocínio técnico, pericial e ergonômico** por trás de cada decisão da nova interface investigativa do **SafeOne**, construída do zero na branch `feat/console-investigativo`.

---

## 1. O Problema das Interfaces Genéricas em Antifraude

Painéis genéricos empilham cartões estáticos (um velocímetro de score, barras isoladas, um texto corrido e um botão binário "Aprovar/Rejeitar"). Na prática de uma mesa de **PLD/FT (Prevenção à Lavagem de Dinheiro)** ou de resposta a **fraudes Pix/MED**, esse formato falha por quatro motivos:

1. **Cegueira Temporal:** O analista vê *quanto* entrou e saiu, mas não vê *em quantos minutos* a conta foi esvaziada nem se as contestações chegaram depois da fuga do saldo.
2. **Fadiga de Correlação Mental (*Swivel-Chair Effect*):** O analista precisa ler um ID de transação numa tabela, subir a tela e tentar adivinhar a qual banco ou salto ele pertence no gráfico.
3. **Miopia de 1º Salto (Limitação MED 1.0):** Focar apenas no saldo residual da conta central ignora que 80%–90% do dinheiro roubado já saltou para contas recém-abertas de 1º e 2º nível.
4. **Mistura entre Fato Contábil e Inferência de Modelo:** Quando estimativas algorítmicas aparecem misturadas a registros brutos de extrato, o analista perde confiança jurídica para assinar um bloqueio cautelar.

---

## 2. Divisão Espacial em 3 Zonas Cognitivas Claras

A tela foi estruturada em um *workbench* de três colunas fixas sem desperdício de espaço vertical:

| Zona | Papel Cognitivo | Por que foi desenhada assim? |
| :--- | :--- | :--- |
| **ZONA 01 · Triagem & Consulta Livre** *(Esquerda)* | **Encontrar e Filtrar** | Separa claramente a *Fila Priorizada de Casos* (alertas acima do limiar) da *Consulta Livre* sobre todas as **326 contas** da rede (busca instantânea por ID, titular ou banco + filtros `Rede Suspeita`, `Com MED`, `Recentes <30d`, `PJ`), além de manter o histórico das contas inspecionadas na sessão. |
| **ZONA 02 · Palco de Análise, Fluxo e Decisão** *(Centro)* | **Correlacionar e Decidir** | Concentra a trilha de navegação (*breadcrumbs*), o paralelo **Fatos Concretos vs. Dados Calculados**, a dupla visualização de rede/volume sincronizada à linha do tempo, os **6 Quesitos Pré-Respondidos**, o livro-razão auditável e a mesa de decisão granular. |
| **ZONA 03 · Inspetor de Nó & Sinais** *(Direita)* | **Inspecionar e Pivotar sem Perder o Foco** | Clicar em qualquer conta no grafo, Sankey, linha do tempo ou tabela carrega sua ficha cadastral e retenção local nesta coluna lateral — permitindo **pivotar a investigação em 1 clique** (`Investigar Conta ➔`) sem perder o fio da meada. |

---

## 3. Separação Epistemológica: Dados Concretos vs. Dados Calculados

Para dar transparência total ao analista (e solidez a um eventual Relatório de Inteligência Financeira ou resposta judicial), toda informação exibe sua natureza:

- **`[■ Dados Concretos · Fatos do Ledger]`** *( Superfície neutra sólida )*:
  - Cadastro bruto (`ID`, `Titular`, `PF/PJ`, `Instituição`, `Data de abertura`), somas exatas de créditos/débitos em 24h, histórico anterior de 30 dias, extrato transação a transação e contestações MED registradas pelas vítimas.
- **`[ƒ Dados Calculados · Inferências Periciais]`** *( Superfície blueprint índigo + tooltip `ƒ(x)` com a fórmula matemática )*:
  - **Score Ponderado (Sentinela):** contribuição exata em pontos (`intensidade × peso / soma_pesos`).
  - **Dwell Time / Latência de Drenagem:** intervalo mínimo entre entrada e saída subsequente ($\Delta t_{\min}$) e tempo médio de permanência ponderado por Real via pareamento **FIFO**.
  - **Coeficiente de Variação das Entradas ($CV = \sigma / \mu$):** separa matematicamente um **rateio legítimo** (`ACC-900020`, 6 Pix idênticos de R$ 720,00 → $CV = 0\%$) de uma **arrecadação de golpe** (`ACC-900001`, 16 Pix díspares de 14 bancos → $CV > 35\%$).
  - **Recuperabilidade em Cascata MED 2.0 (Regra de Conservação / LIBR):** calcula quanto do rastro permanece retido na conta central (MED 1.0) vs. nas contas recentes de 1º e 2º salto (MED 2.0).
  - **Propagação de Contaminação a Montante:** detecta quando uma conta de 1º ou 2º salto (`ACC-900002` ou `ACC-900004`), mesmo tendo score isolado abaixo de 60 (pois não recebeu de 14 bancos diretamente), foi abastecida por uma conta coletora fraudulenta!

---

## 4. Os 4 Princípios de UX Investigativa Aplicados

### Princípio 1 — Visões Coordenadas (*Brushing & Linking*)
Qualquer clique em um **Sinal de Risco**, em **"Correlacionar no fluxo"** dentro de um Quesito, em uma **linha do Livro-Razão** ou em um **marcador da Linha do Tempo** ativa um filtro visual transversal: nós, fitas, eventos cronológicos e linhas correspondentes ganham destaque imediato enquanto o ruído ao redor é suavizado (`opacity: 0.2`), com um selo claro no topo para limpar o destaque.

### Princípio 2 — Dupla Visualização + Linha do Tempo Sincronizada
Permitimos alternar instantaneamente entre dois modelos visuais complementares:
1. **⬡ Grafo Estruturado de Vínculos e Camadas (`viz-graph.js`):**
   - *Ponto forte:* clareza topológica. Organiza contas da esquerda para a direita por camada causal (`Origem -2` → `Origem -1` → `Conta em Foco` → `1º Salto` → `2º Salto`). Cada cartão mostra idade da conta, selo `⚑ MED` e uma miniharra horizontal `Verde (Retido) vs. Vermelho (Repassado)`. Agrupa automaticamente remetentes limpos quando há mais de 6 origens para evitar poluição visual, permitindo expandi-los com 1 clique.
2. **≋ Fluxo Proporcional Sankey MED 2.0 (`viz-sankey.js`):**
   - *Ponto forte:* senso imediato de proporção monetária (`altura ∝ R$`). Diferente da tentativa anterior (que escondia contas com `>= 30 dias`), exibe **100% do destino do dinheiro** — deixando óbvio na república (`ACC-900020`) a fita cinza indo para uma conta antiga estabelecida, e na conta laranja (`ACC-900001`) as fitas vermelhas fatiadas desaguando em nós verdes de **Saldo Preservável** em cada salto.
3. **⏱ Linha do Tempo Forense em 3 Raias (`viz-timeline.js`):**
   - Sincronizada logo abaixo do palco visual, plota `1. Entradas`, `2. Saltos de Saída` e `3. Contestações MED`, desenhando automaticamente uma faixa tracejada amarela sobre a janela de **Dwell Time mínimo** (ex.: drenagem iniciada minutos após a última entrada e antes mesmo de as vítimas abrirem o MED).

### Princípio 3 — Inspetor Lateral e Pivoteamento com Trilha (*Breadcrumbs*)
Ao clicar em `ACC-900002` e acionar **Investigar Conta ➔** (ou dar duplo clique no nó), a bancada pivota para `ACC-900002` registrando a trilha `ACC-900001 ▸ ACC-900002 ▸ ACC-900004` no topo da Zona 02. Assim o perito navega até o "cofre" final da quadrilha e retorna a qualquer elo anterior em um clique.

### Princípio 4 — Foco na Recuperabilidade (MED 2.0) e Ação Humana Seletiva
Na conta `ACC-900001`, bloquear apenas a conta central e o 1º salto deixaria **48% do dinheiro roubado (`R$ 21.145,87`) livre na conta de 2º salto `ACC-900004` (aberta há 4 dias)**. O motor pericial identifica essa lacuna, acrescenta a ação explícita `MED2-0004` e oferece um **Simulador de Execução Selecionada**: conforme o analista marca/desmarca checkboxes individuais de ações, o montante preservado recalcula ao vivo. Inclui ainda geração automática de minuta técnica a partir dos quesitos conferidos.

---

## 5. Os 6 Quesitos Periciais Pré-Respondidos

Em vez de um checklist genérico escondido, criamos uma grade dedicada respondendo preliminarmente às seis perguntas obrigatórias de qualquer parecer antifraude:

- **Q1 · Compatibilidade Cadastral e Histórica:** A idade da conta e os últimos 30 dias sustentam o volume?
- **Q2 · Padrão de Entrada (Fan-In):** Golpe pulverizado multi-banco, rateio de cotas fixas ou varejo legítimo?
- **Q3 · Cinemática e Dwell Time:** Houve passagem rápida automatizada ou retenção normal?
- **Q4 · Saltos de Dispersão:** Os destinatários são contas recém-abertas operando em cascata ou contas antigas?
- **Q5 · Materialidade & MED:** Existem contestações formais diretas ou em saltos anteriores da cadeia?
- **Q6 · Viabilidade de Recuperação:** Onde o dinheiro parou e quanto o bloqueio em cascata MED 2.0 recupera a mais que o MED 1.0?

---

## 6. Estética "Precision Forensic Ledger"

- **Tipografia:** `IBM Plex Sans` para leitura rápida de interface e `IBM Plex Mono` (`tabular-nums`) em todos os valores monetários, scores, percentuais, IDs e durações para alinhamento ocular imediato.
- **Semântica Estrita de Cores:**
  - **Azul Cobalto (`#2563eb`):** Entradas e fluxo de origem.
  - **Carmim (`#dc2626`):** Risco crítico, repasse para contas recentes (`< 30d`) e contestações MED.
  - **Âmbar (`#d97706`):** Atenção cautelar, anomalias intermediárias e destaque de *dwell time*.
  - **Esmeralda (`#059669`):** Saldo retido passível de preservação (MED 1.0 / MED 2.0).
  - **Ardósia (`#64748b`):** Contas estabelecidas (`>= 90d`) e fatos neutros.
  - **Índigo (`#4f46e5`):** Camada epistemológica de cálculos e correlação ativa.
- **Duplo Tema Operacional:** **Claro Pericial** (padrão de altíssima legibilidade para auditoria detalhada) e **Escuro SOC** (conforto visual para salas de monitoramento contínuo).
