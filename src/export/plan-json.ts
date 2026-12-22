import type { PlanAlert } from '../analysis/analyze';
import { flattenPlan, parsePlan } from '../plan/parse';
import type { PlanNode, PlanRow } from '../plan/types';
import { resolveTable, selectScopes } from '../sql/sources';
import type { StatementResult, TableInfo } from '../worker/protocol';

export const FORMAT = 'sqlplay.plan';
export const SCHEMA_VERSION = 1;

/** Contrato público, documentado no README. Mudança incompatível exige novo SCHEMA_VERSION. */
export interface PlanExport {
  format: typeof FORMAT;
  schemaVersion: typeof SCHEMA_VERSION;
  exportedAt: string;
  engine: { name: 'sqlite'; version: string };
  query: { sql: string };
  metrics: {
    durationMs: number;
    rowsReturned: number;
    truncated: boolean;
    changes: number;
    fullScanSteps: number;
    vmSteps: number;
  };
  plan: { rows: PlanRow[]; tree: PlanNode[] };
  alerts: PlanAlert[];
  tables: TableInfo[];
}

export interface ExportInput {
  result: StatementResult;
  alerts: readonly PlanAlert[];
  schema: readonly TableInfo[];
  sqliteVersion: string;
  now: Date;
}

/** Os valores das linhas nunca entram no arquivo: só a consulta, o plano, as métricas e o esquema das tabelas citadas. */
export function createPlanExport({ result, alerts, schema, sqliteVersion, now }: ExportInput): PlanExport {
  const rows = result.plan ?? [];
  const tree = parsePlan(rows);
  const scopes = selectScopes(result.sql);
  const used = new Set(
    [...flattenPlan(tree).flatMap((n) => n.table ?? []), ...scopes.flatMap((s) => s.sources.flatMap((x) => x.table ?? []))].map((name) =>
      resolveTable(name, scopes).toLowerCase(),
    ),
  );
  return {
    format: FORMAT,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    engine: { name: 'sqlite', version: sqliteVersion },
    query: { sql: result.sql },
    metrics: {
      durationMs: result.durationMs,
      rowsReturned: result.rows.length,
      truncated: result.truncated,
      changes: result.changes,
      fullScanSteps: result.fullScanSteps,
      vmSteps: result.vmSteps,
    },
    plan: { rows, tree },
    alerts: [...alerts],
    tables: schema.filter((t) => used.has(t.name.toLowerCase())),
  };
}
