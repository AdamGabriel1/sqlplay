import { describe, expect, it } from 'vitest';
import { explainNode } from '../src/plan/explain';
import { flattenPlan, parseDetail, parsePlan } from '../src/plan/parse';
import type { PlanRow } from '../src/plan/types';

// Saídas reais do SQLite 3.55.0 (pacote 3.55.0-build1), copiadas de EXPLAIN QUERY PLAN.
const row = (id: number, parent: number, detail: string): PlanRow => ({ id, parent, detail });

describe('parsePlan', () => {
  it('SCAN de tabela', () => {
    expect(parsePlan([row(2, 0, 'SCAN pedidos')])).toEqual([
      {
        id: 2,
        detail: 'SCAN pedidos',
        kind: 'scan',
        operation: 'scan',
        table: 'pedidos',
        index: null,
        automaticIndex: false,
        condition: null,
        purpose: null,
        children: [],
      },
    ]);
  });

  it('SCAN seguido de USE TEMP B-TREE', () => {
    const nodes = parsePlan([row(3, 0, 'SCAN pedidos'), row(13, 0, 'USE TEMP B-TREE FOR ORDER BY')]);
    expect(nodes.map((n) => [n.kind, n.purpose])).toEqual([
      ['scan', null],
      ['temp-btree', 'ORDER BY'],
    ]);
  });

  it('subconsulta aninhada em dois níveis', () => {
    const [search, list] = parsePlan([
      row(2, 0, 'SEARCH clientes USING INTEGER PRIMARY KEY (rowid=?)'),
      row(6, 0, 'LIST SUBQUERY 2'),
      row(8, 6, 'SCAN pedidos'),
      row(15, 6, 'SCALAR SUBQUERY 1'),
      row(20, 15, 'SCAN pedidos'),
    ]);
    expect(search!.children).toEqual([]);
    expect(list!.kind).toBe('subquery');
    expect(list!.children.map((n) => n.detail)).toEqual(['SCAN pedidos', 'SCALAR SUBQUERY 1']);
    expect(list!.children[1]!.children[0]!.id).toBe(20);
  });

  it('flattenPlan mantém a ordem do SQLite', () => {
    const rows = [row(1, 0, 'COMPOUND QUERY'), row(2, 1, 'LEFT-MOST SUBQUERY'), row(4, 2, 'SCAN clientes'), row(9, 1, 'UNION ALL')];
    expect(flattenPlan(parsePlan(rows)).map((n) => n.id)).toEqual([1, 2, 4, 9]);
  });
});

describe('parseDetail', () => {
  it.each([
    ['SEARCH pedidos USING INDEX idx_c (cliente_id=?)', { kind: 'search', table: 'pedidos', index: 'idx_c', condition: 'cliente_id=?' }],
    ['SEARCH pedidos USING COVERING INDEX idx_c (cliente_id=?)', { kind: 'covering', operation: 'search', index: 'idx_c' }],
    ['SCAN pedidos USING COVERING INDEX idx_t', { kind: 'covering', operation: 'scan', index: 'idx_t' }],
    ['SCAN pedidos USING INDEX idx_t', { kind: 'scan-index', table: 'pedidos', index: 'idx_t' }],
    ['SEARCH pedidos USING INTEGER PRIMARY KEY (rowid=?)', { kind: 'search', index: null, condition: 'rowid=?' }],
    ['SEARCH p USING INDEX idx_c (cliente_id=?) LEFT-JOIN', { kind: 'search', table: 'p', condition: 'cliente_id=?' }],
    ['SEARCH p USING AUTOMATIC COVERING INDEX (cliente_id=?) LEFT-JOIN', { kind: 'covering', table: 'p', index: null, automaticIndex: true, condition: 'cliente_id=?' }],
    ['SEARCH p EXISTS USING AUTOMATIC PARTIAL COVERING INDEX (cliente_id=?)', { kind: 'covering', table: 'p', automaticIndex: true }],
    ['SCAN (subquery-2)', { kind: 'scan', table: '(subquery-2)' }],
    ['SCAN json_each VIRTUAL TABLE INDEX 1:', { kind: 'other', table: 'json_each' }],
    ['SCAN CONSTANT ROW', { kind: 'other', operation: null, table: null }],
    ['SCAN 3-ROW VALUES CLAUSE', { kind: 'other', table: null }],
    ['SCAN p LEFT-JOIN', { kind: 'scan', table: 'p' }],
    ['CORRELATED SCALAR SUBQUERY 1', { kind: 'subquery' }],
    ['CO-ROUTINE (subquery-2)', { kind: 'subquery' }],
    ['BLOOM FILTER ON p (cliente_id=?)', { kind: 'other', table: null }],
    ['TEXTO DE UMA VERSÃO FUTURA', { kind: 'other', detail: 'TEXTO DE UMA VERSÃO FUTURA' }],
  ])('%s', (detail, expected) => expect(parseDetail(detail)).toMatchObject(expected));
});

it('toda etapa conhecida tem explicação, sem "null" no texto', () => {
  const details = ['SCAN a', 'SCAN a USING INDEX i', 'SEARCH a', 'SEARCH a USING AUTOMATIC COVERING INDEX (x=?)', 'MULTI-INDEX OR', 'INDEX 1', 'MERGE (UNION)', 'LEFT', 'RIGHT', 'SETUP', 'RECURSIVE STEP', 'MATERIALIZE x', 'CREATE BLOOM FILTER', 'RIGHT-JOIN a', 'SCAN 3-ROW VALUES CLAUSE', 'USING ROWID SEARCH ON TABLE a FOR IN-OPERATOR', 'USE TEMP B-TREE FOR DISTINCT'];
  for (const detail of details) {
    const text = explainNode({ id: 1, ...parseDetail(detail), children: [] });
    expect(text, detail).not.toMatch(/null|undefined|sem explicação/);
  }
});
