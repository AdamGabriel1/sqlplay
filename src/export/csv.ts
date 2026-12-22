import type { Cell } from '../worker/protocol';

export function cellText(cell: Cell): string {
  if (cell === null) return '';
  if (cell instanceof Uint8Array) return `X'${Array.from(cell, (b) => b.toString(16).padStart(2, '0')).join('')}'`;
  return String(cell);
}

const field = (text: string): string => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/** CSV no formato da RFC 4180. NULL vira campo vazio; BLOB vira literal hexadecimal. */
export function toCsv(columns: readonly string[], rows: readonly Cell[][]): string {
  return [columns, ...rows.map((row) => row.map(cellText))].map((line) => line.map(field).join(',') + '\r\n').join('');
}
