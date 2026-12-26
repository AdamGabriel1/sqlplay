# sqlplay

Playground de SQL que roda inteiro no navegador. Você escreve a consulta, executa e vê três coisas: o resultado, o caminho que o SQLite escolheu (plano de execução) e quanto trabalho ele teve. Serve para aprender otimização e para investigar consultas lentas.

Não há backend. Os dados ficam no seu navegador.

## Como rodar

Requer Node.js 22 ou mais novo.

```sh
npm install
npm run dev        # abre a aplicação com o banco de exemplo
npm test           # testes unitários e de integração
npm run build      # checagem de tipos e versão de produção em dist/
npm run preview    # serve dist/ com os headers corretos
```

Testes de ponta a ponta, opcionais: `npx playwright install chromium` uma vez e depois `npm run test:e2e`.

## Primeiros passos

1. Com o cursor em `SELECT * FROM pedidos WHERE cliente_id = 10`, aperte `Ctrl/Cmd + Enter`. O plano mostra `SCAN pedidos`.
2. Execute o `CREATE INDEX` que está logo abaixo. O painel mostra o plano da consulta anterior antes e depois do índice.
3. Repita a consulta: agora ela usa `SEARCH ... USING INDEX`.

| Atalho | O que executa |
| --- | --- |
| `Ctrl/Cmd + Enter` | A seleção. Sem seleção, a instrução sob o cursor. Com o cursor em uma linha vazia, o script todo |
| `Ctrl/Cmd + Shift + Enter` | O script todo |

## Como uma consulta é executada

1. A interface envia o SQL ao Worker em uma mensagem tipada (`src/worker/protocol.ts`).
2. O Worker divide o texto em instruções e trata uma por vez, parando no primeiro erro.
3. Para `SELECT`, `WITH`, `VALUES`, `INSERT`, `REPLACE`, `UPDATE` e `DELETE`, ele roda `EXPLAIN QUERY PLAN` e `EXPLAIN` **antes** da execução. As outras instruções não têm plano.
4. A instrução é executada e medida.
5. A interface monta a árvore (`src/plan`), aplica as regras de alerta (`src/analysis`) e desenha.

As métricas:

- **Tempo**: preparar, executar e copiar as linhas dentro do Worker. Varia entre execuções; a primeira costuma ser mais lenta.
- **Linhas varridas**: avanços em varreduras completas (`SQLITE_STMTSTATUS_FULLSCAN_STEP`). A primeira linha não conta como avanço, então uma tabela de 5.000 linhas mostra 4.999. **Linhas achadas por índice não entram**: esta versão do pacote não expõe `sqlite3_stmt_scanstatus`, que daria o número por etapa.
- **Passos da VM**: instruções da máquina virtual do SQLite. É a melhor medida para comparar duas versões de uma consulta, porque não depende da velocidade do computador.

## Alertas

| Regra | Quando dispara |
| --- | --- |
| `large-scan` | `SCAN` sem índice em tabela com 1.000 linhas ou mais |
| `sort-without-index` | `USE TEMP B-TREE` para um `ORDER BY` |
| `cartesian-join` | Junção em que faltam condições ligando as tabelas |

O plano do SQLite omite as condições de junção e mostra apelidos no lugar das tabelas. Por isso `cartesian-join` e a tradução de apelidos leem o SQL de forma aproximada (`src/sql/sources.ts`). Trate esse alerta como um "confira", não como certeza.

## Limites

- Cada resultado para em 50.000 linhas. Tempo e métricas valem até esse ponto.
- O banco inteiro e o CSV importado precisam caber na memória da aba durante a importação.
- `Cancelar` precisa de isolamento de origem (veja abaixo). Sem ele, a única saída para uma consulta sem fim é recarregar a página.
- O SQLite não informa a posição de todos os erros. "No such table", por exemplo, pode vir sem linha e coluna.
- A comparação após criar ou remover um índice considera a última consulta executada.
- No CSV, a primeira linha é o cabeçalho, o separador pode ser vírgula, ponto e vírgula ou tabulação, e campo vazio vira `NULL`. Números com vírgula decimal (`12,50`) entram como texto.
- Duas abas abertas usam o mesmo banco salvo. Uma aba só percebe mudanças de tabelas feitas na outra ao recarregar ou alterar algo.
- O histórico (50 consultas) fica em texto puro no `localStorage`.

## Onde os dados ficam

Com suporte a OPFS, o banco é salvo no navegador e continua lá na próxima visita. Sem suporte, fica na memória e some ao fechar a aba. O cabeçalho da aplicação diz qual dos dois está em uso. "Restaurar exemplo" apaga tudo e recria os dados iniciais, que são sempre os mesmos.

### Headers em produção

O OPFS usado aqui e o botão `Cancelar` dependem de `SharedArrayBuffer`, que o navegador só libera com estes headers em **todas** as respostas, incluindo os arquivos do Worker:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

O Vite já os envia em `dev` e `preview`. Em produção, configure o servidor. Exemplo para nginx:

```nginx
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Cross-Origin-Embedder-Policy "require-corp" always;
```

Também é preciso servir por HTTPS (ou `localhost`) e entregar `.wasm` como `application/wasm`. Hospedagens que não permitem definir headers funcionam, mas só com banco em memória.

## Contrato do JSON de exportação

"Exportar JSON" grava a consulta, o plano, as métricas, os alertas e o esquema das tabelas citadas. **Os valores das linhas não vão no arquivo**, mas o texto do SQL vai, com os valores que você escreveu nele.

```jsonc
{
  "format": "sqlplay.plan",
  "schemaVersion": 1,
  "exportedAt": "2026-01-31T12:00:00.000Z",
  "engine": { "name": "sqlite", "version": "3.55.0" },
  "query": { "sql": "SELECT * FROM pedidos WHERE cliente_id = 10" },
  "metrics": {
    "durationMs": 1.2,
    "rowsReturned": 5,
    "truncated": false,       // true se parou no limite de linhas
    "changes": 0,             // linhas alteradas por INSERT, UPDATE ou DELETE
    "fullScanSteps": 4999,
    "vmSteps": 15042
  },
  "plan": {
    "rows": [{ "id": 2, "parent": 0, "detail": "SCAN pedidos" }],  // como o SQLite devolveu
    "tree": [{
      "id": 2,
      "detail": "SCAN pedidos",
      "kind": "scan",         // scan | scan-index | search | covering | temp-btree | subquery | other
      "operation": "scan",    // scan | search | null
      "table": "pedidos",     // nome ou apelido, como no plano; ou null
      "index": null,
      "automaticIndex": false,
      "condition": null,      // por exemplo "cliente_id=?"
      "purpose": null,        // em temp-btree, por exemplo "ORDER BY"
      "children": []
    }]
  },
  "alerts": [{
    "rule": "large-scan",     // large-scan | sort-without-index | cartesian-join
    "severity": "warning",    // warning | critical
    "nodeId": 2,              // id de um nó da árvore
    "title": "...",
    "message": "..."
  }],
  "tables": [{
    "name": "pedidos",
    "kind": "table",          // table | view
    "rowCount": 5000,         // ou null
    "columns": [{ "name": "id", "type": "INTEGER", "primaryKey": true, "notNull": false }],
    "indexes": [{ "name": "idx", "columns": ["cliente_id"], "unique": false }]
  }]
}
```

Compatibilidade: campos novos podem surgir na mesma versão, então ignore os que não conhecer. Remover, renomear ou mudar o sentido de um campo aumenta `schemaVersion`. `kind` e `detail` podem ganhar valores novos em versões futuras do SQLite.

### QueryLens

`src/export/querylens.ts` traz duas funções puras, sem dependência do navegador:

- `readPlanExport(json)` valida o formato e a versão e devolve o objeto tipado.
- `toQueryLensInput(plano)` transforma a árvore em uma lista de etapas, troca apelidos pelos nomes das tabelas e liga cada alerta à sua etapa.

O formato de entrada do QueryLens não estava disponível durante o desenvolvimento, então `QueryLensInput` é uma **proposta**. Se o projeto esperar outra forma, só `toQueryLensInput` muda.

## Organização

| Pasta | Conteúdo |
| --- | --- |
| `src/worker` | Worker, motor de execução, dados de exemplo e CSV. Sem DOM |
| `src/plan` | Texto do `EXPLAIN QUERY PLAN` para árvore, e as explicações. Puro |
| `src/analysis` | Regras de alerta. Puro |
| `src/sql` | Divisão de instruções e leitura aproximada do SQL, usadas pela interface, pelo Worker e pelas regras. Puro |
| `src/export` | JSON versionado, adaptador para o QueryLens e CSV |
| `src/ui` | Editor, resultados, plano, esquema e histórico |

## Dependências

| Pacote | Por que está aqui |
| --- | --- |
| `@sqlite.org/sqlite-wasm` | O SQLite oficial em WebAssembly |
| `codemirror`, `@codemirror/state`, `@codemirror/view` | Editor com numeração de linhas, e as APIs de configuração e atalhos |
| `@codemirror/lang-sql` | Destaque de sintaxe e sugestões com as tabelas do banco |
| `@codemirror/language`, `@lezer/highlight` | Cores do destaque com contraste adequado |
| `@codemirror/autocomplete` | Fechar a lista de sugestões ao executar |
| `vite`, `typescript`, `vitest` | Servidor, build, tipos e testes |
| `@playwright/test` | Testes no navegador: OPFS, Worker e cancelamento não existem no Node |
| `@types/node` | Tipos usados nos testes |

Os pacotes auxiliares do CodeMirror já vêm com `codemirror`; estão declarados porque o código os importa diretamente.

## Decisões

- **TypeScript com DOM, sem Preact.** São poucas telas e quase nenhum estado compartilhado.
- **VFS `opfs`, e não `opfs-sahpool`.** O primeiro permite duas abas no mesmo banco; o segundo é mais rápido, mas exclusivo de uma conexão.
- **Detecção de OPFS por `sqlite3.oo1.OpfsDb`.** Na versão 3.55 a propriedade `sqlite3.opfs` é removida ao fim da inicialização, então a checagem `'opfs' in sqlite3` dá sempre falso.
- **Sem plano para `PRAGMA`.** Alguns têm efeito já na compilação, e nem o `EXPLAIN` seria inofensivo.

## Licença

MIT. Veja [LICENSE](LICENSE).
