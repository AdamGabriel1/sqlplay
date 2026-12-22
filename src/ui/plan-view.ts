import type { PlanAlert } from '../analysis/analyze';
import { explainNode, KIND_LABELS } from '../plan/explain';
import { flattenPlan, parsePlan } from '../plan/parse';
import type { PlanKind, PlanNode } from '../plan/types';
import type { BytecodeRow, PlanComparison, StatementResult } from '../worker/protocol';
import { h, plural } from './dom';

/** Desenho de cada estação, em uma grade de 16 × 16. A forma repete o que a cor diz. */
const ICONS: Record<PlanKind, string> = {
  scan: 'M3 4h10M3 8h10M3 12h10',
  'scan-index': 'M3 4h.01M3 8h.01M3 12h.01M7 4h6M7 8h6M7 12h6',
  search: 'M2 8h8M7 4.5 10.5 8 7 11.5M13.5 4v8',
  covering: 'M3 3h10v10H3zM5.5 8l2 2 3.5-4',
  'temp-btree': 'M5 3v10M2.5 10.5 5 13l2.5-2.5M11 13V3M8.5 5.5 11 3l2.5 2.5',
  subquery: 'M6 3C3 5 3 11 6 13M10 3c3 2 3 8 0 10',
  other: 'M8 8h.01',
};

function icon(kind: PlanKind): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[kind]);
  svg.append(path);
  return svg;
}

const label = (node: PlanNode): string => (node.automaticIndex ? 'Índice automático' : KIND_LABELS[node.kind]);

interface TreeOptions {
  alerts?: readonly PlanAlert[];
  onFocus: (node: PlanNode) => void;
}

function renderTree(nodes: readonly PlanNode[], { alerts = [], onFocus }: TreeOptions): HTMLElement {
  return h(
    'ol',
    { className: 'route' },
    ...nodes.map((node) => {
      const flagged = alerts.some((a) => a.nodeId === node.id);
      const station = h(
        'button',
        {
          type: 'button',
          className: 'station',
          title: node.detail,
          data: { node: String(node.id) },
          onclick: () => onFocus(node),
          onfocus: () => onFocus(node),
          onpointerenter: () => onFocus(node),
        },
        h('span', { className: 'stop' }, icon(node.kind)),
        h('span', { className: 'station-name' }, h('b', {}, label(node), flagged && h('span', { className: 'flag' }, 'alerta')), h('code', {}, node.detail)),
      );
      return h('li', { data: { kind: node.kind } }, station, node.children.length > 0 && renderTree(node.children, { alerts, onFocus }));
    }),
  );
}

/** Rotas do plano com um quadro fixo que explica a etapa apontada. */
function explainedTree(nodes: readonly PlanNode[], alerts: readonly PlanAlert[], initial: number | undefined): HTMLElement {
  const detail = h('div', { className: 'explanation' });
  const root = h('div');
  const focus = (node: PlanNode): void => {
    detail.dataset['kind'] = node.kind;
    detail.replaceChildren(h('h3', {}, label(node)), h('p', {}, explainNode(node)), h('p', { className: 'original' }, 'Texto do SQLite: ', h('code', {}, node.detail)));
    for (const button of root.querySelectorAll<HTMLElement>('.station')) {
      button.toggleAttribute('data-active', button.dataset['node'] === String(node.id));
    }
  };
  root.append(renderTree(nodes, { alerts, onFocus: focus }), detail);
  const all = flattenPlan(nodes);
  const first = all.find((n) => n.id === initial) ?? all[0];
  if (first) focus(first);
  return root;
}

function renderComparison(comparison: PlanComparison): HTMLElement {
  const changed = JSON.stringify(comparison.before.map((r) => r.detail)) !== JSON.stringify(comparison.after.map((r) => r.detail));
  const title = !changed
    ? 'O plano da última consulta não mudou'
    : comparison.reason === 'index'
      ? 'O plano da última consulta mudou'
      : 'O plano mudou desde a última execução';
  const side = (name: string, rows: PlanComparison['before']): HTMLElement => {
    const nodes = parsePlan(rows);
    return h('div', {}, h('h3', {}, name), explainedTree(nodes, [], undefined));
  };
  return h(
    'section',
    { className: 'comparison' },
    h('h2', {}, title),
    comparison.reason === 'index' && h('pre', {}, comparison.sql),
    changed ? h('div', { className: 'sides' }, side('Antes', comparison.before), side('Depois', comparison.after)) : h('p', {}, 'O SQLite não viu vantagem no índice para esta consulta, ou ele não cobre a coluna do filtro.'),
  );
}

function renderAlert(alert: PlanAlert): HTMLElement {
  return h('li', { className: `alert ${alert.severity}` }, h('h3', {}, alert.title), h('p', {}, alert.message));
}

function renderBytecode(rows: readonly BytecodeRow[]): HTMLElement {
  const columns = ['addr', 'opcode', 'p1', 'p2', 'p3', 'p4', 'p5'] as const;
  return h(
    'div',
    { className: 'table-scroll bytecode', tabIndex: 0, role: 'region', ariaLabel: 'Bytecode' },
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, ...columns.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, ...rows.map((row) => h('tr', {}, ...columns.map((c) => h('td', { className: typeof row[c] === 'number' ? 'number' : '' }, String(row[c])))))),
    ),
  );
}

export interface PlanViewModel {
  result: StatementResult;
  alerts: readonly PlanAlert[];
}

export function renderPlan({ result, alerts }: PlanViewModel): HTMLElement[] {
  const comparison = result.comparison ? [renderComparison(result.comparison)] : [];
  if (!result.plan) {
    return comparison.length ? comparison : [h('p', { className: 'empty' }, 'Esta instrução não tem plano. Execute um SELECT, INSERT, UPDATE ou DELETE para ver as etapas.')];
  }
  if (result.plan.length === 0) return [h('p', { className: 'empty' }, 'O SQLite não precisou percorrer nenhuma tabela.')];

  // A mesma tabela pode ser varrida em várias etapas: um aviso basta, e cada etapa fica marcada.
  const uniqueAlerts = alerts.filter((a, i) => alerts.findIndex((b) => b.title === a.title) === i);
  const tree = h(
    'div',
    {},
    explainedTree(parsePlan(result.plan), alerts, alerts[0]?.nodeId),
  );
  tree.querySelector('.route')!.after(
    h('p', { className: 'terminus' }, h('b', {}, result.columns.length ? plural(result.rows.length, 'linha devolvida', 'linhas devolvidas') : plural(result.changes, 'linha alterada', 'linhas alteradas'))),
  );
  const bytecode = renderBytecode(result.bytecode);
  bytecode.hidden = true;
  const toggle = (showBytecode: boolean): void => {
    bytecode.hidden = !showBytecode;
    tree.hidden = showBytecode;
    treeButton.ariaPressed = String(!showBytecode);
    bytecodeButton.ariaPressed = String(showBytecode);
  };
  const treeButton = h('button', { type: 'button', ariaPressed: 'true', onclick: () => toggle(false) }, 'Etapas');
  const bytecodeButton = h('button', { type: 'button', ariaPressed: 'false', onclick: () => toggle(true) }, 'Bytecode');

  return [
    ...comparison,
    ...(alerts.length ? [h('ul', { className: 'alerts', ariaLabel: 'Alertas' }, ...uniqueAlerts.map(renderAlert))] : []),
    h('div', { className: 'segmented', role: 'group', ariaLabel: 'Forma de ver o plano' }, treeButton, bytecodeButton),
    tree,
    bytecode,
  ];
}
