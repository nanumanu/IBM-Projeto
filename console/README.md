# Console do analista

Front end do SafeOne para o analista de fraudes. Mostra a fila de casos, o score com os
sinais explicados, o gráfico de para onde foi o dinheiro, as ações propostas e os botões de
decisão; depois da aprovação, os avisos e o aprendizado.

Os dados vêm das **mesmas ferramentas** que os agentes usam no watsonx Orchestrate
(`orchestrate/safeone_tools.py`), então os números são os mesmos do chat. O console não muda
as ferramentas nem os agentes publicados.

## Rodar

Na raiz do repositório, com o venv ativo:

```bash
pip install -r requirements.txt -r orchestrate/requirements.txt
uvicorn console.server:app --port 8090
```

Abra http://localhost:8090. Para ir direto a uma conta: http://localhost:8090/#ACC-900020.

Testes: `python -m pytest -q console`

## Roteiro de demonstração

1. A fila abre no **CASO-900001** (score 100). Mostre os sinais e o gráfico: o dinheiro entra
   de 14 instituições e sai para a ACC-900002 e a ACC-900003; a ACC-900002 repassa para a
   ACC-900004. Em verde, o que ainda está nas contas e pode ser preservado.
2. Digite o nome do analista e clique em **Aprovar 7 ações**. Confirme no diálogo.
3. Clique em **Redigir avisos** (1 para o titular, 4 para as vítimas) e depois em
   **Confirmar que era fraude**.
4. Abra o **CASO-900020** (república): o dinheiro vai para uma conta antiga (cinza), não para
   contas recentes. Clique em **Rejeitar** e em **Registrar falso positivo**: score 65 → 63,2.
5. Em **Avaliar outra conta**, clique em **ACC-900010 · loja**: score 42, sem caso aberto.

## Chat dos agentes dentro do console (opcional)

O botão **Conversar com o SafeOne** abre o chat do Orchestrate dentro da página quando
`static/config.js` está preenchido. Os valores vêm de:

```bash
orchestrate channels webchat embed --agent-name Untitled_Agent_1_0064CN --env live
```

A instância pode exigir a configuração de segurança do chat embutido; veja a documentação do
watsonx Orchestrate sobre *embedded web chat*. Sem a configuração, o botão explica o que fazer.

## Limitações

- As ferramentas recriam os dados a cada chamada; as decisões valem enquanto o console estiver
  no ar e não ficam gravadas.
- O console não tem login. Numa versão de produção ele ficaria atrás da autenticação do banco,
  e só a chave de analista poderia aprovar (como a API em `app/` mostra).
