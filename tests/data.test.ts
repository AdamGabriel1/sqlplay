import { describe, expect, it, vi } from 'vitest';
import { addToHistory, HISTORY_LIMIT } from '../src/ui/history';
import { decodeCsv, parseCsv, tableNameFromFile } from '../src/worker/csv';
import { createDispatcher } from '../src/worker/dispatcher';
import { SAMPLE_COUNTS, seedIfNew } from '../src/worker/sample';
import { createEngine } from './helpers';

describe('banco de exemplo', () => {
  const value = (engine: ReturnType<typeof createEngine>, sql: string): unknown => engine.db.selectValue(sql);

  it('é determinístico e tem o tamanho esperado', () => {
    const fingerprint = "SELECT group_concat(total) || (SELECT group_concat(nome || cidade) FROM clientes) FROM pedidos";
    const [a, b] = [createEngine(), createEngine()];
    seedIfNew(a.db);
    seedIfNew(b.db);
    expect(value(a, fingerprint)).toBe(value(b, fingerprint));
    expect(value(a, 'SELECT count(*) FROM pedidos')).toBe(SAMPLE_COUNTS.pedidos);
    expect(value(a, 'SELECT count(*) FROM pedidos WHERE cliente_id = 10')).toBeGreaterThan(0);
    expect(value(a, 'SELECT count(*) FROM pedidos WHERE total <= 0 OR total IS NULL')).toBe(0);
  });

  it('não volta sozinho quando o usuário apaga tudo', () => {
    const engine = createEngine();
    seedIfNew(engine.db);
    engine.run('DROP TABLE itens_pedido; DROP TABLE pedidos; DROP TABLE clientes; DROP TABLE produtos;');
    seedIfNew(engine.db);
    expect(engine.schema()).toEqual([]);
  });

  it('reset funciona até com transação aberta e remove o que foi criado', () => {
    const engine = createEngine();
    engine.run('CREATE TABLE minha(x); BEGIN; INSERT INTO minha VALUES (1);');
    expect(engine.reset().map((t) => t.name)).toEqual(['clientes', 'itens_pedido', 'pedidos', 'produtos']);
    expect(engine.run('SELECT count(*) FROM clientes').results[0]!.rows).toEqual([[SAMPLE_COUNTS.clientes]]);
  });
});

describe('CSV', () => {
  it('lê aspas, quebras de linha, CRLF e vazios', () => {
    expect(parseCsv('nome,obs\r\n"a ""b"", c","l1\nl2"\r\nd,\r\n')).toEqual({
      columns: ['nome', 'obs'],
      types: ['TEXT', 'TEXT'],
      rows: [['a "b", c', 'l1\nl2'], ['d', null]],
    });
  });
  it('infere tipos sem estragar códigos', () => {
    const { types, columns } = parseCsv('id;preco;cep;chave;ID\n1;1.5;01234;12345678901234567890;x\n2;3;99999;1;y');
    expect(types).toEqual(['INTEGER', 'REAL', 'TEXT', 'TEXT', 'TEXT']);
    expect(columns).toEqual(['id', 'preco', 'cep', 'chave', 'ID_2']);
  });
  it('recusa arquivo vazio, aspas abertas e linha com campos demais', () => {
    expect(() => parseCsv('')).toThrow('vazio');
    expect(() => parseCsv('a\n"b')).toThrow('aspas abertas');
    expect(() => parseCsv('a,b\n1,2\n1,2,3')).toThrow('registro 3');
  });
  it('decodifica Windows-1252 e remove o BOM', () => {
    expect(decodeCsv(new Uint8Array([0x4d, 0x61, 0x75, 0xe9, 0x73]).buffer)).toBe('Maués');
    expect(decodeCsv(new TextEncoder().encode('\ufeffa').buffer as ArrayBuffer)).toBe('a');
  });
  it('gera nome de tabela válido', () => {
    expect(['Vendas 2024.csv', '2024.csv', '???.csv'].map(tableNameFromFile)).toEqual(['Vendas_2024', 't_2024', 'importado']);
  });

  it('importa pelo dispatcher sem sobrescrever tabela existente', async () => {
    const engine = createEngine('CREATE TABLE vendas(x)');
    const dispatch = createDispatcher(async () => ({ engine, info: { storage: 'memory', sqliteVersion: 'x' } }));
    await dispatch({ id: 1, request: { type: 'init', cancelFlag: null } });
    const file = new File(['item,valor\nCafé,10\nMel,20'], 'vendas.csv');
    expect(await dispatch({ id: 2, request: { type: 'import-csv', file } })).toMatchObject({ ok: true, result: { table: 'vendas_2', rowCount: 2 } });
    expect(engine.run('SELECT item, valor FROM vendas_2').results[0]!.rows).toEqual([['Café', 10], ['Mel', 20]]);
  });
});

it('histórico guarda as 50 mais recentes, sem repetir', () => {
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { setItem });
  let history: string[] = [];
  for (let i = 0; i < 60; i++) history = addToHistory(history, `SELECT ${i}`);
  history = addToHistory(history, 'SELECT 30');
  expect(history).toHaveLength(HISTORY_LIMIT);
  expect(history.slice(0, 2)).toEqual(['SELECT 30', 'SELECT 59']);
  expect(history.filter((s) => s === 'SELECT 30')).toHaveLength(1);
  expect(JSON.parse(setItem.mock.lastCall![1] as string)).toEqual(history);
  vi.unstubAllGlobals();
});
