/** Linha do EXPLAIN QUERY PLAN, como o SQLite devolve. */
export interface PlanRow {
  id: number;
  parent: number;
  detail: string;
}

export type PlanKind =
  | 'scan' // percorre a tabela inteira
  | 'scan-index' // percorre um índice inteiro e busca o resto na tabela
  | 'search' // vai direto às linhas por índice ou chave primária
  | 'covering' // responde só com o índice, sem abrir a tabela
  | 'temp-btree' // estrutura temporária para ordenar, agrupar ou tirar repetidos
  | 'subquery' // subconsulta, co-rotina ou materialização
  | 'other';

export interface PlanNode {
  id: number;
  /** Texto original do SQLite. */
  detail: string;
  kind: PlanKind;
  operation: 'scan' | 'search' | null;
  /** Nome ou apelido, como aparece no plano. */
  table: string | null;
  index: string | null;
  /** Índice criado só para esta execução (AUTOMATIC INDEX). */
  automaticIndex: boolean;
  /** Condição usada na busca, por exemplo "cliente_id=?". */
  condition: string | null;
  /** Para temp-btree: "ORDER BY", "GROUP BY", "LAST TERM OF ORDER BY"... */
  purpose: string | null;
  children: PlanNode[];
}
