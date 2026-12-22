import { describe, expect, it } from 'vitest';
import { destructiveWarning, lineAndColumn, splitStatements, statementAt, statementKind } from '../src/sql/statements';

const texts = (sql: string): string[] => splitStatements(sql).map((s) => s.text);

describe('splitStatements', () => {
  it('ignora ponto e vírgula em strings, comentários e identificadores', () => {
    expect(texts(`SELECT ';' -- a;b\n, "x;y" /* ; */; SELECT 2`)).toEqual([
      `SELECT ';' -- a;b\n, "x;y" /* ; */;`,
      'SELECT 2',
    ]);
  });

  it('mantém o corpo de um TRIGGER inteiro, mesmo com CASE ... END', () => {
    const trigger = 'CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET x = CASE WHEN 1 THEN 2 END; DELETE FROM b; END;';
    expect(texts(`${trigger} SELECT 1;`)).toEqual([trigger, 'SELECT 1;']);
  });

  it('descarta trechos vazios ou só com comentário', () => {
    expect(texts(';; -- nada\n ; /* fim */')).toEqual([]);
  });

  it('não trava com literal aberto', () => {
    expect(texts("SELECT 'abc")).toEqual(["SELECT 'abc"]);
  });
});

describe('statementAt', () => {
  const sql = 'SELECT 1;\n\nSELECT 2; \n';
  it('acha a instrução sob o cursor', () => {
    expect(statementAt(sql, 3)?.text).toBe('SELECT 1;');
    expect(statementAt(sql, 21)?.text).toBe('SELECT 2;');
  });
  it('em um comentário, usa a instrução seguinte', () => {
    expect(statementAt('-- lista\nSELECT 1;\nSELECT 2;', 0)?.text).toBe('SELECT 1;');
  });
  it('devolve null em linha vazia', () => {
    expect(statementAt(sql, 10)).toBeNull();
  });
});

describe('statementKind', () => {
  it.each([
    ['select 1', 'query'],
    ['WITH a AS (SELECT 1) SELECT * FROM a', 'query'],
    ['create unique index i on t(a)', 'index-ddl'],
    ['DROP INDEX i', 'index-ddl'],
    ['PRAGMA user_version = 3', 'other'],
    ['EXPLAIN SELECT 1', 'other'],
  ])('%s -> %s', (sql, kind) => expect(statementKind(sql)).toBe(kind));
});

describe('destructiveWarning', () => {
  it.each(['DROP TABLE a', 'delete from a', 'DELETE FROM a -- WHERE 1', 'WITH x AS (SELECT 1 WHERE 1) DELETE FROM a'])(
    'avisa: %s',
    (sql) => expect(destructiveWarning(sql)).not.toBeNull(),
  );
  it.each(['DELETE FROM a WHERE id = 1', 'SELECT * FROM a', "SELECT 'DROP TABLE a'", 'WITH x AS (SELECT 1) SELECT * FROM x'])(
    'não avisa: %s',
    (sql) => expect(destructiveWarning(sql)).toBeNull(),
  );
});

it('lineAndColumn conta a partir de 1', () => {
  expect(lineAndColumn('ab\ncd', 4)).toEqual({ line: 2, column: 2 });
});
