import { analyzePlan } from '../analysis/analyze';
import { parsePlan } from '../plan/parse';
import { destructiveWarning, lineAndColumn, splitStatements } from '../sql/statements';
import type { RunResult, StatementResult, TableInfo } from '../worker/protocol';
import { createPlanExport } from '../export/plan-json';
import { DatabaseClient } from './client';
import { confirmDialog, download, h, plural } from './dom';
import { SqlEditor, type Fragment } from './editor';
import { addToHistory, loadHistory } from './history';
import { renderPlan } from './plan-view';
import { renderResult } from './results';
import { renderSchema } from './schema-panel';

const FIRST_QUERY = `-- Ctrl/Cmd + Enter executa a consulta sob o cursor
SELECT * FROM pedidos WHERE cliente_id = 10;

-- Crie o índice e veja o plano da consulta acima mudar
CREATE INDEX idx_pedidos_cliente ON pedidos(cliente_id);

-- Os cinco clientes que mais compraram
SELECT c.nome, c.cidade, sum(p.total) AS total
FROM clientes c
JOIN pedidos p ON p.cliente_id = c.id
WHERE p.status <> 'cancelado'
GROUP BY c.id
ORDER BY total DESC
LIMIT 5;
`;

export function startApp(root: HTMLElement): void {
  const client = new DatabaseClient();
  let busy = true;
  let schema: TableInfo[] = [];
  let history = loadHistory();
  let sqliteVersion = '';

  const storage = h('p', { className: 'storage' }, 'Abrindo o banco…');
  const editorHost = h('div', { className: 'editor' });
  const runButton = h('button', { type: 'button', className: 'primary', onclick: () => void run('current') }, 'Executar');
  const runAllButton = h('button', { type: 'button', onclick: () => void run('all') }, 'Executar tudo');
  const cancelButton = h('button', { type: 'button', hidden: true, onclick: () => client.cancel() }, 'Cancelar');
  const status = h('p', { className: 'status', role: 'status' });
  const output = h('section', { className: 'output', ariaLabel: 'Resultado' });
  const planBody = h('div', { className: 'plan-body' }, h('p', { className: 'empty' }, 'Execute uma consulta para ver o caminho que o SQLite escolheu.'));

  const resetButton = h('button', { type: 'button', onclick: () => void reset() }, 'Restaurar exemplo');
  const fileInput = h('input', { type: 'file', accept: '.csv,.tsv,text/csv', hidden: true, onchange: () => void importCsv() });
  const importButton = h('button', { type: 'button', onclick: () => fileInput.click() }, 'Importar CSV');
  const schemaList = h('div', { className: 'schema' });
  const historyList = h('ol', { className: 'history' });

  const exportButton = h('button', { type: 'button', hidden: true }, 'Exportar JSON');

  root.append(
    h('header', { className: 'top' }, h('h1', {}, 'sqlplay'), storage, resetButton),
    h(
      'aside',
      { className: 'side' },
      h('section', { ariaLabel: 'Tabelas' }, h('h2', {}, 'Tabelas'), schemaList, importButton, fileInput),
      h('section', { ariaLabel: 'Histórico' }, h('h2', {}, 'Histórico'), historyList),
    ),
    h(
      'main',
      { className: 'work' },
      h('section', { ariaLabel: 'Consulta' }, editorHost, h('div', { className: 'toolbar' }, runButton, runAllButton, cancelButton, status)),
      output,
    ),
    h('section', { className: 'plan', ariaLabel: 'Plano de execução' }, h('div', { className: 'plan-head' }, h('h2', {}, 'Plano de execução'), exportButton), planBody),
  );
  const editor = new SqlEditor(editorHost, FIRST_QUERY, (scope) => void run(scope));

  function setBusy(value: boolean, message = ''): void {
    busy = value;
    for (const button of [runButton, runAllButton, resetButton, importButton]) button.disabled = value;
    cancelButton.hidden = !value || !client.canCancel;
    status.textContent = message;
  }

  function renderHistory(): void {
    historyList.replaceChildren(
      ...(history.length
        ? history.map((sql) => h('li', {}, h('button', { type: 'button', title: sql, onclick: () => editor.append(sql) }, sql.replace(/\s+/g, ' '))))
        : [h('li', { className: 'empty' }, 'As consultas que você executar aparecem aqui.')]),
    );
  }

  /** Bloqueia novas execuções enquanto a tarefa roda e mostra a mensagem final. */
  async function working(message: string, task: () => Promise<string>): Promise<void> {
    setBusy(true, message);
    let done = '';
    try {
      done = await task();
    } catch (cause) {
      showFailure(cause);
    }
    setBusy(false, done);
  }

  async function reset(): Promise<void> {
    const body = h('p', {}, 'Todas as tabelas, índices e dados que você criou serão apagados. Não dá para desfazer.');
    if (!(await confirmDialog('Restaurar os dados de exemplo?', [body], 'Restaurar exemplo'))) return;
    await working('Restaurando o exemplo…', async () => {
      setSchema((await client.send({ type: 'reset' })).schema);
      return 'Exemplo restaurado.';
    });
  }

  async function importCsv(): Promise<void> {
    const file = fileInput.files?.[0];
    if (!file) return;
    await working(`Importando ${file.name}…`, async () => {
      const { table, rowCount, schema: tables } = await client.send({ type: 'import-csv', file });
      setSchema(tables);
      return `Tabela ${table} criada com ${plural(rowCount, 'linha', 'linhas')}.`;
    });
    fileInput.value = ''; // Permite escolher o mesmo arquivo de novo.
  }

  async function run(scope: 'current' | 'all'): Promise<void> {
    if (busy) return;
    const fragment = editor.fragment(scope);
    const statements = splitStatements(fragment.sql);
    if (statements.length === 0) {
      status.textContent = 'Escreva uma consulta antes de executar.';
      return;
    }
    if (!(await confirmDestructive(statements.map((s) => s.text)))) return;
    await working('Executando…', async () => {
      showRun(await client.send({ type: 'run', sql: fragment.sql }), fragment);
      return '';
    });
  }

  async function confirmDestructive(statements: string[]): Promise<boolean> {
    const risky = statements.flatMap((text) => {
      const warning = destructiveWarning(text);
      return warning ? [h('p', {}, warning), h('pre', {}, text)] : [];
    });
    return risky.length === 0 || confirmDialog('Executar mesmo assim?', risky, 'Executar');
  }

  function showFailure(cause: unknown): void {
    output.replaceChildren(h('p', { className: 'error', role: 'alert' }, cause instanceof Error ? cause.message : String(cause)));
  }

  function setSchema(tables: TableInfo[]): void {
    schema = tables;
    editor.setSchema(tables);
    renderSchema(schemaList, tables);
  }

  function showPlan(result: StatementResult): void {
    const rowCounts = new Map(schema.flatMap((t) => (t.rowCount === null ? [] : [[t.name.toLowerCase(), t.rowCount] as const])));
    const alerts = result.plan ? analyzePlan({ plan: parsePlan(result.plan), sql: result.sql, rowCounts }) : [];
    planBody.replaceChildren(...renderPlan({ result, alerts }));
    exportButton.hidden = !result.plan;
    exportButton.onclick = () => {
      const data = createPlanExport({ result, alerts, schema, sqliteVersion, now: new Date() });
      download('plano.json', JSON.stringify(data, null, 2), 'application/json');
    };
  }

  function showRun({ results, error, schema: newSchema }: RunResult, fragment: Fragment): void {
    if (newSchema) setSchema(newSchema);
    for (const { sql } of error ? [...results, error] : results) history = addToHistory(history, sql);
    renderHistory();
    const panel = h('div');
    const tabs = results.map((result, i) =>
      h('button', { type: 'button', title: result.sql, onclick: () => select(i) }, h('b', {}, String(i + 1)), ` ${summary(result.sql)}`),
    );
    const select = (index: number): void => {
      tabs.forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === index)));
      panel.replaceChildren(renderResult(results[index]!));
      showPlan(results[index]!);
    };
    output.replaceChildren(
      ...(error ? [renderError(error, fragment)] : []),
      ...(tabs.length > 1 ? [h('div', { className: 'statement-tabs', role: 'group', ariaLabel: 'Instruções executadas' }, ...tabs)] : []),
      panel,
    );
    if (results.length > 0) select(results.length - 1);
  }

  function renderError(error: NonNullable<RunResult['error']>, fragment: Fragment): HTMLElement {
    const box = h('div', { className: 'error', role: 'alert' }, h('p', {}, error.message));
    if (error.offset !== null) {
      const offset = fragment.start + error.offset;
      const { line, column } = lineAndColumn(editor.text, offset);
      box.append(h('button', { type: 'button', onclick: () => editor.goTo(offset) }, `Ir para linha ${line}, coluna ${column}`));
    }
    return box;
  }

  renderHistory();
  setBusy(true);
  cancelButton.hidden = true;
  client.init().then(
    ({ storage: mode, sqliteVersion: version, schema: tables }) => {
      sqliteVersion = version;
      storage.textContent = `SQLite ${version}, ${mode === 'opfs' ? 'salvo neste navegador' : 'só na memória: some ao fechar a aba'}`;
      setSchema(tables);
      setBusy(false);
      // O usuário pode ter apagado a tabela em uma visita anterior.
      if (tables.some((t) => t.name === 'pedidos')) void run('current');
    },
    (cause: unknown) => {
      storage.textContent = 'Banco indisponível';
      showFailure(cause);
    },
  );
}

export const summary = (sql: StatementResult['sql']): string => {
  const line = sql.replace(/\s+/g, ' ');
  return line.length > 32 ? `${line.slice(0, 31)}…` : line;
};
