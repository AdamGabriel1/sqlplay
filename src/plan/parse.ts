import type { PlanKind, PlanNode, PlanRow } from './types';

const LOOP = /^(SCAN|SEARCH) (.+?)(?: EXISTS)?(?: USING (.+?)| (VIRTUAL TABLE INDEX .*))?(?: \(([^()]*(?:\([^()]*\)[^()]*)*)\))?(?: (?:LEFT|RIGHT|FULL)-JOIN)?$/;
const INDEX = /^(AUTOMATIC )?(?:PARTIAL )?(COVERING )?INDEX ?(.*)$/;
const TEMP_BTREE = /^USE TEMP B-TREE FOR (.+)$/;
const SUBQUERY = /^(?:CORRELATED )?(?:SCALAR|LIST) SUBQUERY|^CO-ROUTINE|^MATERIALIZE|^REUSE /;

type Parsed = Omit<PlanNode, 'id' | 'children'>;

export function parseDetail(detail: string): Parsed {
  const base: Parsed = {
    detail,
    kind: 'other',
    operation: null,
    table: null,
    index: null,
    automaticIndex: false,
    condition: null,
    purpose: null,
  };

  const purpose = TEMP_BTREE.exec(detail)?.[1];
  if (purpose) return { ...base, kind: 'temp-btree', purpose };
  if (SUBQUERY.test(detail)) return { ...base, kind: 'subquery' };
  if (/^SCAN (?:CONSTANT ROW$|\d+(?:-ROW| ROWS?) VALUES CLAUSE)/.test(detail)) return base;

  const loop = LOOP.exec(detail);
  if (!loop) return base;
  const [, verb, table = null, using, virtual, condition = null] = loop;
  const operation = verb === 'SCAN' ? 'scan' : 'search';
  const node: Parsed = { ...base, operation, table, condition };
  if (virtual) return node;

  const index = using ? INDEX.exec(using) : null;
  let kind: PlanKind = operation;
  if (index?.[2]) kind = 'covering';
  else if (index && operation === 'scan') kind = 'scan-index';
  return { ...node, kind, index: index?.[3] || null, automaticIndex: Boolean(index?.[1]) };
}

/** Monta a árvore. O SQLite sempre emite o pai antes do filho; pai desconhecido vira raiz. */
export function parsePlan(rows: readonly PlanRow[]): PlanNode[] {
  const roots: PlanNode[] = [];
  const byId = new Map<number, PlanNode>();
  for (const row of rows) {
    const node: PlanNode = { id: row.id, ...parseDetail(row.detail), children: [] };
    (byId.get(row.parent)?.children ?? roots).push(node);
    byId.set(row.id, node);
  }
  return roots;
}

/** Todos os nós, na ordem em que o SQLite os listou. */
export function flattenPlan(nodes: readonly PlanNode[]): PlanNode[] {
  return nodes.flatMap((node) => [node, ...flattenPlan(node.children)]);
}
