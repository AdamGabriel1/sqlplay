import { identifierName, isWord, tokenize, type Token } from './tokenizer';

export interface Source {
  /** null para subconsulta no FROM. */
  table: string | null;
  /** Nome pelo qual o plano e as condições se referem à fonte. */
  alias: string | null;
}

/** Um SELECT, com as fontes do FROM e quantas condições ligam uma fonte a outra. */
export interface SelectScope {
  sources: Source[];
  links: number;
}

export const nameOf = (source: Source): string | null => source.alias ?? source.table;

/** Tabela real por trás do nome mostrado no plano, que pode ser um apelido. */
export function resolveTable(name: string, scopes: readonly SelectScope[]): string {
  const source = scopes.flatMap((s) => s.sources).find((s) => nameOf(s)?.toLowerCase() === name.toLowerCase());
  return source?.table ?? name;
}

const NOT_A_COLUMN = new Set(
  'AND OR NOT IN IS NULL LIKE GLOB MATCH REGEXP BETWEEN ESCAPE CASE WHEN THEN ELSE END EXISTS COLLATE NOCASE BINARY RTRIM CAST AS ISNULL NOTNULL TRUE FALSE DISTINCT FROM INTEGER REAL TEXT NUMERIC BLOB'.split(' '),
);
const NOT_AN_ALIAS = new Set(
  'ON USING WHERE JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL GROUP ORDER HAVING LIMIT WINDOW UNION INTERSECT EXCEPT INDEXED NOT SET RETURNING'.split(' '),
);

interface Frame {
  scope: SelectScope | null;
  clause: 'from' | 'condition' | 'other';
  expectsSource: boolean;
  term: Token[];
  /** Fonte "(SELECT ...)" que originou este nível e ainda espera o apelido. */
  subquerySource: Source | null;
}

const newFrame = (subquerySource: Source | null = null): Frame => ({ scope: null, clause: 'other', expectsSource: false, term: [], subquerySource });

const isName = (token: Token | undefined): token is Token => token?.type === 'word' || token?.type === 'quoted';

/** Um termo liga fontes quando cita duas colunas que não são da mesma fonte. */
function linksSources(term: readonly Token[]): boolean {
  const columns: Array<{ qualifier: string | null; name: string }> = [];
  for (let i = 0; i < term.length; i++) {
    const token = term[i]!;
    if (!isName(token) || (token.type === 'word' && NOT_A_COLUMN.has(token.text.toUpperCase()))) continue;
    if (term[i + 1]?.text === '(') continue;
    const column = term[i + 1]?.text === '.' ? term[i + 2] : undefined;
    if (column) {
      columns.push({ qualifier: identifierName(token).toLowerCase(), name: identifierName(column).toLowerCase() });
      i += 2;
    } else {
      columns.push({ qualifier: null, name: identifierName(token).toLowerCase() });
    }
  }
  return columns.some((a, i) =>
    columns.slice(i + 1).some((b) => (a.qualifier && b.qualifier ? a.qualifier !== b.qualifier : a.name !== b.name)),
  );
}

/**
 * Leitura aproximada dos SELECTs de uma instrução. O plano do SQLite mostra apelidos e
 * omite as condições de junção; é aqui que recuperamos as duas coisas.
 */
export function selectScopes(sql: string): SelectScope[] {
  const tokens = tokenize(sql);
  const scopes: SelectScope[] = [];
  const stack: Frame[] = [newFrame()];

  const endTerm = (frame: Frame): void => {
    if (frame.scope && linksSources(frame.term)) frame.scope.links++;
    frame.term = [];
  };
  const enter = (frame: Frame, clause: Frame['clause']): void => {
    endTerm(frame);
    frame.clause = clause;
    frame.expectsSource = clause === 'from';
  };
  /** Lê "[AS] apelido" a partir de i; devolve o índice do último token consumido. */
  const readAlias = (i: number, source: Source): number => {
    const next = isWord(tokens[i], 'AS') ? i + 1 : i;
    const token = tokens[next];
    if (!isName(token) || (token.type === 'word' && NOT_AN_ALIAS.has(token.text.toUpperCase()))) return i - 1;
    source.alias = identifierName(token);
    return next;
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const frame = stack.at(-1)!;

    if (token.text === '(') {
      let source: Source | null = null;
      if (frame.scope && frame.clause === 'from' && frame.expectsSource) {
        source = { table: null, alias: null };
        frame.scope.sources.push(source);
        frame.expectsSource = false;
      }
      stack.push(newFrame(source));
      continue;
    }
    if (token.text === ')') {
      if (stack.length === 1) continue;
      endTerm(frame);
      stack.pop();
      if (frame.subquerySource) i = readAlias(i + 1, frame.subquerySource);
      continue;
    }
    if (isWord(token, 'SELECT')) {
      endTerm(frame);
      frame.scope = { sources: [], links: 0 };
      frame.clause = 'other';
      scopes.push(frame.scope);
      continue;
    }

    // Parênteses comuns, sem SELECT próprio, pertencem à condição do nível de fora.
    const owner = frame.scope ? frame : stack.findLast((f) => f.scope !== null);
    if (!owner?.scope) continue;
    const { scope } = owner;

    if (owner === frame) {
      if (isWord(token, 'FROM') && frame.clause === 'other' && scope.sources.length === 0) {
        enter(frame, 'from');
        continue;
      }
      if (isWord(token, 'WHERE')) {
        enter(frame, 'condition');
        continue;
      }
      if (isWord(token, 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'WINDOW', 'UNION', 'INTERSECT', 'EXCEPT', 'RETURNING')) {
        enter(frame, 'other');
        continue;
      }
      if (scope.sources.length > 0 && frame.clause !== 'other') {
        if (isWord(token, 'JOIN') || token.text === ',') {
          enter(frame, 'from');
          continue;
        }
        if (isWord(token, 'ON')) {
          enter(frame, 'condition');
          continue;
        }
        if (isWord(token, 'USING', 'NATURAL')) {
          scope.links++;
          continue;
        }
      }
      if (frame.clause === 'from' && frame.expectsSource && isName(token)) {
        const nameToken = tokens[i + 1]?.text === '.' ? tokens[(i += 2)] : token;
        if (!nameToken) break;
        const source: Source = { table: identifierName(nameToken), alias: null };
        scope.sources.push(source);
        frame.expectsSource = false;
        if (tokens[i + 1]?.text === '(') {
          // Função de tabela, como json_each(t.coluna): os argumentos já fazem a ligação.
          scope.links++;
          let depth = 0;
          do {
            i++;
            if (tokens[i]?.text === '(') depth++;
            if (tokens[i]?.text === ')') depth--;
          } while (depth > 0 && i < tokens.length);
        }
        i = readAlias(i + 1, source);
        continue;
      }
    }

    if (owner.clause !== 'condition') continue;
    if (isWord(token, 'AND')) endTerm(owner);
    else owner.term.push(token);
  }
  for (const frame of stack) endTerm(frame);
  return scopes;
}
