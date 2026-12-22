import type { AlertRule } from '../analysis/analyze';
import type { PlanKind, PlanNode } from '../plan/types';
import { resolveTable, selectScopes } from '../sql/sources';
import { FORMAT, SCHEMA_VERSION, type PlanExport } from './plan-json';

/** Uma etapa do plano, já em lista e com o nome real da tabela no lugar do apelido. */
export interface QueryLensStep {
  order: number;
  depth: number;
  access: PlanKind;
  table: string | null;
  index: string | null;
  automaticIndex: boolean;
  condition: string | null;
  text: string;
}

/**
 * Entrada proposta para o QueryLens. O formato interno dele não estava disponível quando este
 * adaptador foi escrito; se for diferente, só toQueryLensInput precisa mudar.
 */
export interface QueryLensInput {
  dialect: 'sqlite';
  sql: string;
  durationMs: number;
  steps: QueryLensStep[];
  findings: Array<{ rule: AlertRule; step: number; message: string }>;
  tables: Array<{ name: string; rowCount: number | null; columns: string[]; indexes: Array<{ name: string; columns: string[]; unique: boolean }> }>;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Lê um arquivo exportado, recusando outro formato ou uma versão desconhecida. */
export function readPlanExport(json: string): PlanExport {
  const data: unknown = JSON.parse(json);
  if (!isObject(data) || data['format'] !== FORMAT) throw new Error(`O arquivo não está no formato ${FORMAT}.`);
  if (data['schemaVersion'] !== SCHEMA_VERSION) {
    throw new Error(`schemaVersion ${String(data['schemaVersion'])} não é suportada; este leitor entende a ${SCHEMA_VERSION}.`);
  }
  const { query, plan, metrics, alerts, tables } = data;
  const valid =
    isObject(query) && typeof query['sql'] === 'string' &&
    isObject(plan) && Array.isArray(plan['rows']) && Array.isArray(plan['tree']) &&
    isObject(metrics) && typeof metrics['durationMs'] === 'number' &&
    Array.isArray(alerts) && Array.isArray(tables);
  if (!valid) throw new Error('O arquivo está incompleto: faltam campos obrigatórios.');
  // Formato e versão conferidos acima; os itens das listas seguem o contrato da versão 1.
  return data as unknown as PlanExport;
}

export function toQueryLensInput(source: PlanExport): QueryLensInput {
  const scopes = selectScopes(source.query.sql);
  const steps: QueryLensStep[] = [];
  const orderById = new Map<number, number>();
  const visit = (nodes: readonly PlanNode[], depth: number): void => {
    for (const node of nodes) {
      orderById.set(node.id, steps.length);
      steps.push({
        order: steps.length,
        depth,
        access: node.kind,
        table: node.table && resolveTable(node.table, scopes),
        index: node.index,
        automaticIndex: node.automaticIndex,
        condition: node.condition,
        text: node.detail,
      });
      visit(node.children, depth + 1);
    }
  };
  visit(source.plan.tree, 0);

  return {
    dialect: 'sqlite',
    sql: source.query.sql,
    durationMs: source.metrics.durationMs,
    steps,
    findings: source.alerts.map((a) => ({ rule: a.rule, step: orderById.get(a.nodeId) ?? 0, message: a.message })),
    tables: source.tables.map((t) => ({ name: t.name, rowCount: t.rowCount, columns: t.columns.map((c) => c.name), indexes: t.indexes })),
  };
}
