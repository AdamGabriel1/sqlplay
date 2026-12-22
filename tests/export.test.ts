import { describe, expect, it } from 'vitest';
import { analyzePlan } from '../src/analysis/analyze';
import { createPlanExport } from '../src/export/plan-json';
import { readPlanExport, toQueryLensInput } from '../src/export/querylens';
import { parsePlan } from '../src/plan/parse';
import { createEngine } from './helpers';

function exportOf(sql: string): string {
  const engine = createEngine(`
    CREATE TABLE clientes(id INTEGER PRIMARY KEY, nome TEXT);
    CREATE TABLE pedidos(id INTEGER PRIMARY KEY, cliente_id INTEGER);
    CREATE TABLE outra(x);
    INSERT INTO clientes VALUES (1, 'segredo');`);
  const result = engine.run(sql).results[0]!;
  const alerts = analyzePlan({ plan: parsePlan(result.plan!), sql, rowCounts: new Map([['clientes', 5000]]) });
  return JSON.stringify(createPlanExport({ result, alerts, schema: engine.schema(), sqliteVersion: '3.55.0', now: new Date(0) }));
}

describe('exportação do plano', () => {
  it('mantém o contrato da versão 1', () => {
    const data = readPlanExport(exportOf('SELECT nome FROM clientes c ORDER BY nome'));
    expect(Object.keys(data)).toEqual(['format', 'schemaVersion', 'exportedAt', 'engine', 'query', 'metrics', 'plan', 'alerts', 'tables']);
    expect(data).toMatchObject({
      format: 'sqlplay.plan',
      schemaVersion: 1,
      exportedAt: '1970-01-01T00:00:00.000Z',
      engine: { name: 'sqlite', version: '3.55.0' },
      metrics: { rowsReturned: 1, truncated: false },
    });
    expect(Object.keys(data.plan.rows[0]!)).toEqual(['id', 'parent', 'detail']);
    expect(Object.keys(data.plan.tree[0]!).sort()).toEqual(
      ['automaticIndex', 'children', 'condition', 'detail', 'id', 'index', 'kind', 'operation', 'purpose', 'table'],
    );
    expect(data.tables.map((t) => t.name)).toEqual(['clientes']);
  });

  it('não leva os dados das linhas', () => {
    expect(exportOf('SELECT nome FROM clientes')).not.toContain('segredo');
  });

  it('recusa outro formato, outra versão e arquivo incompleto', () => {
    expect(() => readPlanExport('[]')).toThrow('formato');
    expect(() => readPlanExport('{"format":"sqlplay.plan","schemaVersion":2}')).toThrow('schemaVersion 2');
    expect(() => readPlanExport('{"format":"sqlplay.plan","schemaVersion":1}')).toThrow('incompleto');
  });

  it('adapta para o QueryLens com profundidade, tabela real e achados ligados à etapa', () => {
    const input = toQueryLensInput(readPlanExport(exportOf('SELECT * FROM pedidos p WHERE cliente_id IN (SELECT id FROM clientes c WHERE c.nome = 1)')));
    expect(input.steps.map((s) => [s.depth, s.access, s.table])).toEqual([
      [0, 'scan', 'pedidos'],
      [0, 'subquery', null],
      [1, 'scan', 'clientes'],
      [1, 'other', null],
    ]);
    expect(input.findings).toMatchObject([{ rule: 'large-scan', step: 2 }]);
  });
});
