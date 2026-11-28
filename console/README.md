# SafeOne · Console Investigativo de Fraudes e PLD (v2.0)

Bancada analítica para perícia de **contas laranjas, contas de passagem e saltos de dispersão (MED 2.0)**, mantendo **100% de paridade numérica** com as ferramentas dos agentes publicados no **watsonx Orchestrate** (`orchestrate/safeone_tools.py`).

Consulte [DESIGN_PERICIAL.md](./DESIGN_PERICIAL.md) para a justificativa detalhada de cada escolha ergonômica, visual e pericial.

## Executar localmente

Na raiz do repositório:

```bash
pip install -r requirements.txt
uvicorn console.server:app --reload --port 8090
```

> **Nota:** Se o pacote `ibm-watsonx-orchestrate` estiver instalado no ambiente, o console o utiliza diretamente; caso contrário, o motor pericial aplica um adaptador leve em memória sem alterar `orchestrate/safeone_tools.py`.

Acesse `http://localhost:8090` (ou navegue direto para uma conta via hash, ex.: `http://localhost:8090/#ACC-900001`).

## Executar testes

```bash
python -m unittest discover -s console -p "test_*.py" -v
```

## Roteiro rápido de validação pericial

1. **`ACC-900001` (Rede de Contas Laranjas · Score 100):**
   - Compare o bloco **Dados Concretos** vs. **Dados Calculados** (*Dwell Time*, *Pass-through* de 90% e salto de recuperação de `R$ 4.405,38` no MED 1.0 para `R$ 44.053,90` na Cascata MED 2.0).
   - Alterne entre **⬡ Grafo de Vínculos** e **≋ Fluxo Proporcional Sankey**, observando a **Linha do Tempo Sincronizada** logo abaixo.
   - Nos **Quesitos Pré-Respondidos (Q1–Q6)**, clique em **Correlacionar no fluxo** para iluminar as provas correspondentes.
   - Clique no nó `ACC-900002` ou `ACC-900004` e use **Investigar Conta ➔** no Inspetor Lateral (Zona 03) para ver a **propagação de contaminação a montante** e a trilha de pivoteamento no topo.
2. **`ACC-900020` (República de Estudantes · Falso Positivo · Score 65):**
   - Observe como `Q2` aponta imediatamente **Padrão de Rateio (CV = 0% · 6 cotas fixas de R$ 720,00)** e saída única para conta antiga estabelecida, permitindo rejeitar o caso e calibrar os pesos do aprendizado (`65,0 → 63,2`).
3. **`ACC-900010` (Padaria Bom Grão PJ · Operação Legítima · Score 42):**
   - Use a aba **Consulta Livre** (filtro `PJ` ou atalho rápido) para verificar a estabilidade histórica de 30 dias frente às entradas pulverizadas de varejo.
4. **Copiloto SafeOne (`💬 Agente SafeOne`):**
   - Abra a gaveta lateral para copiar comandos contextualizados da conta em foco ou conectar o webchat ao vivo preenchendo `console/static/config.js`.
