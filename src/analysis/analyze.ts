import { flattenPlan } from '../plan/parse';
import type { PlanNode } from '../plan/types';
import { selectScopes, type SelectScope, type Source } from '../sql/sources';

export type AlertRule = 'large-scan' | 'sort-without-index' | 'cartesian-join';

export interface PlanAlert {
  rule: AlertRule;
  severity: 'warning' | 'critical';
  /** Nó do plano a que o alerta se refere. */
  nodeId: number;
  title: string;
  message: string;
}

export interface AnalysisInput {
  plan: readonly PlanNode[];
  sql: string;
  /** Linhas por tabela, com o nome em minúsculas. */
  rowCounts: ReadonlyMap<string, number>;
}

/** A partir de quantas linhas uma varredura completa merece alerta. */
export const LARGE_TABLE_ROWS = 1000;

const format = (n: number): string => n.toLocaleString('pt-BR');
const nameOf = (source: Source): string | null => source.alias ?? source.table;

/** Tabela real por trás do nome mostrado no plano, que pode ser um apelido. */
function resolveTable(name: string, scopes: readonly SelectScope[]): string {
  const source = scopes.flatMap((s) => s.sources).find((s) => nameOf(s)?.toLowerCase() === name.toLowerCase());
  return source?.table ?? name;
}

function largeScans({ rowCounts }: AnalysisInput, nodes: readonly PlanNode[], scopes: readonly SelectScope[]): PlanAlert[] {
  return nodes.flatMap((node): PlanAlert[] => {
    if (node.kind !== 'scan' || !node.table) return [];
    const table = resolveTable(node.table, scopes);
    const rows = rowCounts.get(table.toLowerCase()) ?? 0;
    if (rows < LARGE_TABLE_ROWS) return [];
    return [{
      rule: 'large-scan',
      severity: 'warning',
      nodeId: node.id,
      title: `${table} é lida por inteiro (${format(rows)} linhas)`,
      message: 'Se a consulta filtra ou junta por uma coluna, um índice nela pode evitar a leitura completa. Se você precisa de todas as linhas, está tudo certo.',
    }];
  });
}

function sortsWithoutIndex(nodes: readonly PlanNode[]): PlanAlert[] {
  return nodes
    .filter((node) => node.purpose?.includes('ORDER BY'))
    .map((node) => ({
      rule: 'sort-without-index',
      severity: 'warning',
      nodeId: node.id,
      title: 'O ORDER BY ordena sem ajuda de índice',
      message: 'O SQLite junta as linhas e as ordena antes de devolver a primeira. Um índice que comece pelas colunas do filtro e siga com as do ORDER BY costuma dispensar essa etapa.',
    }));
}

/** Laços internos de uma junção. Achar uma única linha pela chave primária não multiplica nada. */
function innerLoops(nodes: readonly PlanNode[]): PlanNode[] {
  const loops = nodes.filter((node) => node.operation !== null);
  return [...loops.slice(1).filter((node) => node.condition !== 'rowid=?'), ...nodes.flatMap((node) => innerLoops(node.children))];
}

function cartesianJoins({ plan, rowCounts }: AnalysisInput, scopes: readonly SelectScope[]): PlanAlert[] {
  const inner = innerLoops(plan);
  return scopes.flatMap((scope): PlanAlert[] => {
    if (scope.links >= scope.sources.length - 1) return [];
    const names = scope.sources.map((s) => nameOf(s)?.toLowerCase());
    const node = inner.find((n) => names.includes(n.table?.toLowerCase()) || names.includes(undefined));
    if (!node) return [];
    const counts = scope.sources.map((s) => rowCounts.get(s.table?.toLowerCase() ?? ''));
    const known = counts.every((c) => c !== undefined);
    const size = known ? ` Aqui são até ${format(counts.reduce((a, b) => a * b, 1))} combinações.` : '';
    return [{
      rule: 'cartesian-join',
      severity: 'critical',
      nodeId: node.id,
      title: 'Provável produto cartesiano',
      message: `Falta uma condição ligando ${scope.sources.map((s) => nameOf(s) ?? 'a subconsulta').join(' e ')}, então cada linha de uma se combina com todas as da outra.${size} Confira o ON ou o WHERE.`,
    }];
  });
}

/** Regras de alerta sobre um plano. Função pura; os mais graves vêm primeiro. */
export function analyzePlan(input: AnalysisInput): PlanAlert[] {
  const nodes = flattenPlan(input.plan);
  const scopes = selectScopes(input.sql);
  return [...cartesianJoins(input, scopes), ...largeScans(input, nodes, scopes), ...sortsWithoutIndex(nodes)];
}
