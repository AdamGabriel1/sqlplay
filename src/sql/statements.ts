import { isWord, tokenize, type Token } from './tokenizer';

export interface Statement {
  text: string;
  /** Posição no texto original, em unidades UTF-16. */
  start: number;
  end: number;
}

function isTrigger(tokens: Token[]): boolean {
  if (!isWord(tokens[0], 'CREATE')) return false;
  return isWord(tokens[isWord(tokens[1], 'TEMP', 'TEMPORARY') ? 2 : 1], 'TRIGGER');
}

/** Divide um script em instruções. O corpo de CREATE TRIGGER só termina em "; END;". */
export function splitStatements(sql: string): Statement[] {
  const result: Statement[] = [];
  let current: Token[] = [];

  const flush = (): void => {
    const first = current[0];
    const last = current.at(-1);
    if (first && last) {
      result.push({ text: sql.slice(first.start, last.end), start: first.start, end: last.end });
    }
    current = [];
  };

  for (const token of tokenize(sql)) {
    const isSemicolon = token.type === 'op' && token.text === ';';
    if (isSemicolon && current.length === 0) continue;
    current.push(token);
    if (!isSemicolon) continue;
    const closesTrigger = isWord(current.at(-2), 'END') && current.at(-3)?.text === ';';
    if (!isTrigger(current) || closesTrigger) flush();
  }
  flush();
  return result;
}

/**
 * Instrução sob o cursor. Vale também na mesma linha, depois do ponto e vírgula, e em um
 * comentário, que se refere à instrução seguinte. Em linha vazia, devolve null.
 */
export function statementAt(sql: string, cursor: number): Statement | null {
  const statements = splitStatements(sql);
  const inside = statements.find((s) => cursor >= s.start && cursor <= s.end);
  if (inside) return inside;
  const before = statements.findLast((s) => s.end < cursor);
  if (before && !sql.slice(before.end, cursor).includes('\n')) return before;
  const lineEnd = sql.indexOf('\n', cursor);
  const line = sql.slice(sql.lastIndexOf('\n', cursor - 1) + 1, lineEnd < 0 ? undefined : lineEnd);
  return line.trim() ? (statements.find((s) => s.start > cursor) ?? null) : null;
}

export type StatementKind = 'query' | 'index-ddl' | 'other';

/**
 * "query" = instrução para a qual pedimos o plano. PRAGMA fica de fora de propósito:
 * alguns PRAGMAs têm efeito já na compilação, então nem o EXPLAIN deles é inofensivo.
 */
export function statementKind(sql: string): StatementKind {
  const t = tokenize(sql);
  if (isWord(t[0], 'SELECT', 'WITH', 'VALUES', 'INSERT', 'REPLACE', 'UPDATE', 'DELETE')) return 'query';
  if (isWord(t[0], 'DROP') && isWord(t[1], 'INDEX')) return 'index-ddl';
  if (isWord(t[0], 'CREATE') && isWord(t[isWord(t[1], 'UNIQUE') ? 2 : 1], 'INDEX')) return 'index-ddl';
  return 'other';
}

/** Descreve o risco de um DROP ou de um DELETE sem WHERE; null se não houver. */
export function destructiveWarning(sql: string): string | null {
  const tokens = tokenize(sql);
  if (isWord(tokens[0], 'DROP')) return 'DROP apaga o objeto e o conteúdo dele.';
  if (!isWord(tokens[0], 'DELETE', 'WITH')) return null;

  let depth = 0;
  let isDelete = false;
  for (const token of tokens) {
    if (token.text === '(') depth++;
    else if (token.text === ')') depth--;
    else if (depth > 0) continue;
    else if (isWord(token, 'DELETE')) isDelete = true;
    else if (isDelete && isWord(token, 'WHERE')) return null;
  }
  return isDelete ? 'DELETE sem WHERE apaga todas as linhas da tabela.' : null;
}

/** Linha e coluna (a partir de 1) de uma posição do texto. */
export function lineAndColumn(text: string, offset: number): { line: number; column: number } {
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length, column: lines.at(-1)!.length + 1 };
}
