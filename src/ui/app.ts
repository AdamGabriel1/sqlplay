import { analyzePlan } from '../analysis/analyze';
import { parsePlan } from '../plan/parse';
import { destructiveWarning, lineAndColumn, splitStatements } from '../sql/statements';
import type { RunResult, StatementResult, TableInfo } from '../worker/protocol';
import { DatabaseClient } from './client';
import { confirmDialog, h } from './dom';
import { SqlEditor, type Fragment } from './editor';
import { renderPlan } from './plan-view';
import { renderResult } from './results';

const FIRST_QUERY = 'SELECT 1;\n';

export function startApp(root: HTMLElement): void {
  const client = new DatabaseClient();
  let busy = true;
  let schema: TableInfo[] = [];

  const storage = h('p', { className: 'storage' }, 'Abrindo o banco…');
  const editorHost = h('div', { className: 'editor' });
  const runButton = h('button', { type: 'button', className: 'primary', onclick: () => void run('current') }, 'Executar');
  const runAllButton = h('button', { type: 'button', onclick: () => void run('all') }, 'Executar tudo');
  const cancelButton = h('button', { type: 'button', hidden: true, onclick: () => client.cancel() }, 'Cancelar');
  const status = h('p', { className: 'status', role: 'status' });
  const output = h('section', { className: 'output', ariaLabel: 'Resultado' });
  const planBody = h('div', { className: 'plan-body' }, h('p', { className: 'empty' }, 'Execute uma consulta para ver o caminho que o SQLite escolheu.'));

  root.append(
    h('header', { className: 'top' }, h('h1', {}, 'sqlplay'), storage),
    h(
      'main',
      { className: 'work' },
      h('section', { ariaLabel: 'Consulta' }, editorHost, h('div', { className: 'toolbar' }, runButton, runAllButton, cancelButton, status)),
      output,
    ),
    h('section', { className: 'plan', ariaLabel: 'Plano de execução' }, h('h2', {}, 'Plano de execução'), planBody),
  );
  const editor = new SqlEditor(editorHost, FIRST_QUERY, (scope) => void run(scope));

  function setBusy(value: boolean, message = ''): void {
    busy = value;
    runButton.disabled = runAllButton.disabled = value;
    cancelButton.hidden = !value || !client.canCancel;
    status.textContent = message;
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
    setBusy(true, 'Executando…');
    try {
      showRun(await client.send({ type: 'run', sql: fragment.sql }), fragment);
    } catch (cause) {
      showFailure(cause);
    } finally {
      setBusy(false);
    }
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
  }

  function showPlan(result: StatementResult): void {
    const rowCounts = new Map(schema.flatMap((t) => (t.rowCount === null ? [] : [[t.name.toLowerCase(), t.rowCount] as const])));
    const alerts = result.plan ? analyzePlan({ plan: parsePlan(result.plan), sql: result.sql, rowCounts }) : [];
    planBody.replaceChildren(...renderPlan({ result, alerts }));
  }

  function showRun({ results, error, schema: newSchema }: RunResult, fragment: Fragment): void {
    if (newSchema) setSchema(newSchema);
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

  client.init().then(
    ({ storage: mode, sqliteVersion, schema: tables }) => {
      storage.textContent = `SQLite ${sqliteVersion}, ${mode === 'opfs' ? 'salvo neste navegador' : 'só na memória: some ao fechar a aba'}`;
      setSchema(tables);
      setBusy(false);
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
