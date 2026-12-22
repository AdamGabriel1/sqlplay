/** Linha do EXPLAIN QUERY PLAN, como o SQLite devolve. */
export interface PlanRow {
  id: number;
  parent: number;
  detail: string;
}
