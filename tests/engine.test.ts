import { describe, expect, it } from 'vitest';
import { createDispatcher } from '../src/worker/dispatcher';
import { MAX_ROWS } from '../src/worker/engine';
import { createEngine } from './helpers';

const PEDIDOS = `
  CREATE TABLE pedidos(id INTEGER PRIMARY KEY, cliente_id INTEGER, total REAL);
  WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
  INSERT INTO pedidos SELECT i, i % 20, i * 1.5 FROM n;`;
const QUERY = 'SELECT * FROM pedidos WHERE cliente_id = 10';

describe('Engine.run', () => {
  it('devolve linhas, plano e métricas', () => {
    const { results, error, schema } = createEngine(PEDIDOS).run(QUERY);
    expect(error).toBeNull();
    expect(schema).toBeNull();
    expect(results[0]).toMatchObject({ columns: ['id', 'cliente_id', 'total'], truncated: false });
    expect(results[0]!.rows).toHaveLength(10);
    expect(results[0]!.rows[0]).toEqual([10, 10, 15]);
    expect(results[0]!.plan!.map((r) => r.detail)).toEqual(['SCAN pedidos']);
    expect(results[0]!.fullScanSteps).toBe(199);
    expect(results[0]!.bytecode.some((r) => r.opcode === 'OpenRead')).toBe(true);
  });

  it('executa várias instruções em ordem', () => {
    const { results } = createEngine().run('CREATE TABLE a(x); INSERT INTO a VALUES (1), (2); SELECT sum(x) FROM a;');
    expect(results.map((r) => r.rows)).toEqual([[], [], [[3]]]);
    expect(results[1]!.changes).toBe(2);
  });

  it('compara o plano ao criar um índice e ao repetir a consulta', () => {
    const engine = createEngine(PEDIDOS);
    engine.run(QUERY);
    const created = engine.run('CREATE INDEX idx_cliente ON pedidos(cliente_id)');
    const expected = {
      before: [{ detail: 'SCAN pedidos' }],
      after: [{ detail: 'SEARCH pedidos USING INDEX idx_cliente (cliente_id=?)' }],
    };
    expect(created.results[0]!.comparison).toMatchObject({ reason: 'index', ...expected });
    expect(created.schema![0]!.indexes).toEqual([{ name: 'idx_cliente', columns: ['cliente_id'], unique: false }]);
    expect(engine.run(`${QUERY};`).results[0]!.comparison).toMatchObject({ reason: 'rerun', ...expected });
    expect(engine.run(QUERY).results[0]!.comparison).toBeNull();
  });

  it('informa a posição do erro, contando acentos corretamente', () => {
    const sql = "SELECT 1;\nSELECT 'ação' frm x y";
    const { results, error } = createEngine().run(sql);
    expect(results).toHaveLength(1);
    expect(error!.message).toBe('near "x": syntax error');
    expect(error!.offset).toBe(sql.indexOf('x y'));
  });

  it('para no limite de linhas', () => {
    const sql = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT i FROM n`;
    const result = createEngine().run(sql).results[0]!;
    expect(result.rows).toHaveLength(MAX_ROWS);
    expect(result.truncated).toBe(true);
  });

  it('interrompe uma consulta sem fim quando o cancelamento é pedido', () => {
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const engine = createEngine('', flag);
    flag[0] = 1;
    const { error } = engine.run('WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n');
    expect(error!.message).toMatch(/interrupt/i);
    expect(engine.run('SELECT 1').results[0]!.rows).toEqual([[1]]);
  });
});

describe('dispatcher do Worker', () => {
  const info = { storage: 'memory', sqliteVersion: 'x' } as const;

  it('responde ao erro de sintaxe e continua atendendo', async () => {
    const dispatch = createDispatcher(async () => ({ engine: createEngine(PEDIDOS), info }));
    await dispatch({ id: 1, request: { type: 'init', cancelFlag: null } });
    const bad = await dispatch({ id: 2, request: { type: 'run', sql: 'SELEC 1' } });
    expect(bad).toMatchObject({ id: 2, ok: true, result: { error: { message: 'near "SELEC": syntax error', offset: 0 } } });
    const good = await dispatch({ id: 3, request: { type: 'run', sql: 'SELECT count(*) FROM pedidos' } });
    expect(good).toMatchObject({ id: 3, ok: true, result: { error: null, results: [{ rows: [[200]] }] } });
  });

  it('transforma exceção em resposta de erro', async () => {
    const dispatch = createDispatcher(async () => Promise.reject(new Error('sem banco')));
    expect(await dispatch({ id: 1, request: { type: 'init', cancelFlag: null } })).toEqual({ id: 1, ok: false, error: 'sem banco' });
    expect(await dispatch({ id: 2, request: { type: 'run', sql: 'SELECT 1' } })).toMatchObject({ ok: false });
  });
});
