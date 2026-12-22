import { describe, expect, it } from 'vitest';
import { analyzePlan, type AlertRule } from '../src/analysis/analyze';
import { parsePlan } from '../src/plan/parse';
import { selectScopes } from '../src/sql/sources';
import { createEngine } from './helpers';

const rowCounts = new Map([['clientes', 500], ['pedidos', 5000]]);
const engine = createEngine(`
  CREATE TABLE clientes(id INTEGER PRIMARY KEY, nome TEXT);
  CREATE TABLE pedidos(id INTEGER PRIMARY KEY, cliente_id INTEGER, total REAL, data TEXT);
  CREATE INDEX idx_data ON pedidos(data);`);

/** Regras disparadas com o plano que o SQLite dá de verdade para a consulta. */
function rules(sql: string): AlertRule[] {
  const { results, error } = engine.run(sql);
  if (error) throw new Error(error.message);
  return analyzePlan({ plan: parsePlan(results[0]!.plan!), sql, rowCounts }).map((a) => a.rule);
}

describe('large-scan', () => {
  it('alerta em tabela grande, também por apelido', () => {
    expect(rules('SELECT * FROM pedidos WHERE total > 5')).toEqual(['large-scan']);
    expect(rules('SELECT * FROM pedidos AS p WHERE p.total > 5')).toEqual(['large-scan']);
  });
  it('não alerta em tabela pequena nem em busca por índice', () => {
    expect(rules('SELECT * FROM clientes')).toEqual([]);
    expect(rules("SELECT * FROM pedidos WHERE data = '2024-01-01'")).toEqual([]);
  });
});

describe('sort-without-index', () => {
  it('alerta quando o ORDER BY usa árvore temporária', () => {
    expect(rules('SELECT * FROM clientes ORDER BY nome')).toEqual(['sort-without-index']);
  });
  it('não alerta com índice na ordem, em GROUP BY nem em UNION', () => {
    expect(rules('SELECT nome FROM clientes UNION SELECT nome FROM clientes')).toEqual([]);
    expect(rules('SELECT * FROM pedidos ORDER BY data')).toEqual([]);
    expect(rules('SELECT nome, count(*) FROM clientes GROUP BY nome')).toEqual([]);
  });
});

describe('cartesian-join', () => {
  it.each([
    'SELECT * FROM clientes, pedidos',
    'SELECT * FROM clientes c JOIN pedidos p',
    'SELECT * FROM clientes c JOIN pedidos p WHERE p.total > 5 AND c.nome = 1',
    'SELECT * FROM clientes JOIN pedidos ON 1 = 1',
    'SELECT * FROM clientes c JOIN (SELECT total FROM pedidos LIMIT 5) x',
  ])('alerta: %s', (sql) => expect(rules(sql)).toContain('cartesian-join'));

  it.each([
    'SELECT * FROM clientes c JOIN pedidos p ON p.cliente_id = c.id',
    'SELECT * FROM clientes c, pedidos p WHERE lower(c.nome) = lower(p.data)',
    'SELECT * FROM clientes c, pedidos p WHERE (c.nome < p.data)',
    'SELECT * FROM clientes JOIN pedidos USING (id)',
    'SELECT * FROM clientes NATURAL JOIN pedidos',
    "SELECT * FROM pedidos p, json_each(p.data) j",
    'SELECT * FROM clientes WHERE id IN (SELECT cliente_id FROM pedidos)',
    'SELECT * FROM clientes UNION SELECT id, data FROM pedidos',
  ])('não alerta: %s', (sql) => expect(rules(sql)).not.toContain('cartesian-join'));

  it('estima o tamanho e aponta para o laço interno', () => {
    const sql = 'SELECT * FROM clientes, pedidos';
    const plan = parsePlan([{ id: 3, parent: 0, detail: 'SCAN clientes' }, { id: 5, parent: 0, detail: 'SCAN pedidos' }]);
    const alert = analyzePlan({ plan, sql, rowCounts })[0]!;
    expect(alert).toMatchObject({ rule: 'cartesian-join', severity: 'critical', nodeId: 5 });
    expect(alert.message).toContain('2.500.000');
  });
});

describe('selectScopes', () => {
  it('lê apelidos, nomes com aspas, esquema e subconsultas', () => {
    const sql = `SELECT a, (SELECT max(x) FROM t3) FROM main."minha tabela" AS m LEFT JOIN t2 ON t2.id = m.id, (SELECT 1) s WHERE s.k = m.k`;
    expect(selectScopes(sql)).toEqual([
      { sources: [{ table: 'minha tabela', alias: 'm' }, { table: 't2', alias: null }, { table: null, alias: 's' }], links: 2 },
      { sources: [{ table: 't3', alias: null }], links: 0 },
      { sources: [], links: 0 },
    ]);
  });
  it('não confunde a vírgula do SELECT ou da ordenação com fontes', () => {
    expect(selectScopes('SELECT a, b FROM t GROUP BY a, b ORDER BY a, b')).toEqual([{ sources: [{ table: 't', alias: null }], links: 0 }]);
  });
});
