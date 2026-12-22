import type { Cell } from '../worker/protocol';

const rank = (cell: Cell): number =>
  cell === null ? 0 : typeof cell === 'number' || typeof cell === 'bigint' ? 1 : typeof cell === 'string' ? 2 : 3;

const collator = new Intl.Collator('pt-BR');

/** Mesma ordem entre tipos que o SQLite usa: NULL, números, texto, BLOB. */
export function compareCells(a: Cell, b: Cell): number {
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) return byRank;
  if (typeof a === 'string' && typeof b === 'string') return collator.compare(a, b);
  if (a === null || b === null || a instanceof Uint8Array || b instanceof Uint8Array) return 0;
  return a < b ? -1 : a > b ? 1 : 0;
}
