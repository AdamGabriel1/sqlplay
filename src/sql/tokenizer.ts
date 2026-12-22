export type TokenType = 'word' | 'quoted' | 'string' | 'number' | 'op';

export interface Token {
  type: TokenType;
  text: string;
  start: number;
  end: number;
}

const PATTERNS: ReadonlyArray<[TokenType | 'skip', RegExp]> = [
  ['skip', /\s+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y],
  ['string', /[xX]?'(?:[^']|'')*(?:'|$)/y],
  ['quoted', /"(?:[^"]|"")*(?:"|$)|`(?:[^`]|``)*(?:`|$)|\[[^\]]*(?:\]|$)/y],
  ['number', /(?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y],
  ['word', /[\p{L}_$][\p{L}\p{N}_$]*/uy],
  ['op', /<>|<=|>=|==|!=|\|\||<<|>>|->>|->|[\s\S]/y],
];

/** Tokeniza SQL descartando espaços e comentários. Nunca lança erro: literais abertos vão até o fim. */
export function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos < sql.length) {
    for (const [type, regex] of PATTERNS) {
      regex.lastIndex = pos;
      const text = regex.exec(sql)?.[0];
      if (!text) continue;
      if (type !== 'skip') tokens.push({ type, text, start: pos, end: pos + text.length });
      pos += text.length;
      break;
    }
  }
  return tokens;
}

/** True se o token for a palavra-chave indicada (sem aspas, sem diferenciar maiúsculas). */
export function isWord(token: Token | undefined, ...words: string[]): boolean {
  return token?.type === 'word' && words.includes(token.text.toUpperCase());
}

/** Nome do identificador sem as aspas. */
export function identifierName(token: Token): string {
  if (token.type !== 'quoted') return token.text;
  const quote = token.text[0]!;
  const inner = token.text.slice(1, -1);
  return quote === '[' ? inner : inner.replaceAll(quote + quote, quote);
}
