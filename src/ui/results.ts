import { cellText, toCsv } from '../export/csv';
import type { Cell, StatementResult } from '../worker/protocol';
import { download, formatInteger, formatMs, h, plural } from './dom';
import { compareCells } from './sort';

const PAGE_SIZE = 100;

function metrics(result: StatementResult): HTMLElement {
  const count = result.columns.length
    ? `${plural(result.rows.length, 'linha', 'linhas')}${result.truncated ? ' (limite atingido)' : ''}`
    : result.changes
      ? plural(result.changes, 'linha alterada', 'linhas alteradas')
      : 'Concluída';
  const metric = (label: string, value: string, title: string): HTMLElement => h('div', { title }, h('dt', {}, label), h('dd', {}, value));
  return h(
    'dl',
    { className: 'metrics' },
    metric('Retorno', count, 'Linhas devolvidas ou alteradas'),
    metric('Tempo', formatMs(result.durationMs), 'Preparar, executar e ler as linhas dentro do Worker'),
    metric('Linhas varridas', formatInteger(result.fullScanSteps), 'Avanços em varreduras completas de tabela. Linhas achadas por índice não entram nesta conta.'),
    metric('Passos da VM', formatInteger(result.vmSteps), 'Instruções executadas pela máquina virtual do SQLite: a medida mais estável do trabalho feito'),
  );
}

/** Tabela paginada e ordenável com o retorno de uma instrução. */
export function renderResult(result: StatementResult): HTMLElement {
  const root = h('div', { className: 'result' }, metrics(result));
  if (result.columns.length === 0) return root;

  let rows: Cell[][] = result.rows;
  let sort: { column: number; direction: 1 | -1 } | null = null;
  let page = 0;
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));

  const headers = result.columns.map((name, column) =>
    h('th', { scope: 'col' }, h('button', { type: 'button', onclick: () => sortBy(column) }, name)),
  );
  const body = h('tbody');
  const position = h('span', { className: 'page-position' });
  const previous = h('button', { type: 'button', onclick: () => goTo(page - 1) }, 'Anterior');
  const next = h('button', { type: 'button', onclick: () => goTo(page + 1) }, 'Próxima');
  const scroller = h(
    'div',
    { className: 'table-scroll', tabIndex: 0, role: 'region', ariaLabel: 'Linhas do resultado' },
    h('table', {}, h('thead', {}, h('tr', {}, ...headers)), body),
  );

  function renderCell(cell: Cell): HTMLElement {
    if (cell === null) return h('td', { className: 'null' }, 'NULL');
    return h('td', { className: typeof cell === 'string' ? '' : 'number' }, cellText(cell));
  }

  function goTo(target: number): void {
    page = target;
    const from = page * PAGE_SIZE;
    const visible = rows.slice(from, from + PAGE_SIZE);
    body.replaceChildren(...visible.map((row) => h('tr', {}, ...row.map(renderCell))));
    position.textContent = rows.length ? `${formatInteger(from + 1)} a ${formatInteger(from + visible.length)} de ${formatInteger(rows.length)}` : 'Nenhuma linha';
    previous.disabled = page === 0;
    next.disabled = page >= pageCount - 1;
    scroller.scrollTop = 0;
  }

  /** Crescente, decrescente e de volta à ordem original. */
  function sortBy(column: number): void {
    if (sort?.column !== column) sort = { column, direction: 1 };
    else sort = sort.direction === 1 ? { column, direction: -1 } : null;
    const active = sort;
    rows = active ? result.rows.toSorted((a, b) => active.direction * compareCells(a[active.column]!, b[active.column]!)) : result.rows;
    headers.forEach((th, i) => {
      th.ariaSort = active?.column === i ? (active.direction === 1 ? 'ascending' : 'descending') : 'none';
    });
    goTo(0);
  }

  const exportCsv = h(
    'button',
    // O BOM faz o Excel reconhecer os acentos.
    { type: 'button', onclick: () => download('resultado.csv', '\ufeff' + toCsv(result.columns, rows), 'text/csv;charset=utf-8') },
    'Baixar CSV',
  );
  if (result.truncated) {
    root.append(h('p', { className: 'notice' }, `A leitura parou em ${formatInteger(rows.length)} linhas para não esgotar a memória. Tempo e métricas valem só até esse ponto. Use LIMIT ou um filtro.`));
  }
  root.append(scroller, h('div', { className: 'pager' }, previous, position, next, exportCsv));
  goTo(0);
  return root;
}
