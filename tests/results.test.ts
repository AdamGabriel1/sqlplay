import { expect, it } from 'vitest';
import { toCsv } from '../src/export/csv';
import { compareCells } from '../src/ui/sort';

it('toCsv escapa aspas, vírgulas e quebras de linha', () => {
  const rows = [['a,"b"', 1.5, null], ['x\ny', 12345678901234567890n, new Uint8Array([1, 255])]];
  expect(toCsv(['t', 'n', 'b'], rows)).toBe(`t,n,b\r\n"a,""b""",1.5,\r\n"x\ny",12345678901234567890,X'01ff'\r\n`);
});

it('compareCells ordena NULL, número e texto', () => {
  expect(['b', 10, null, 'á', 9n, 2].toSorted(compareCells)).toEqual([null, 2, 9n, 10, 'á', 'b']);
});
