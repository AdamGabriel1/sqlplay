import type { PlanRow } from '../plan/types';

export type Cell = string | number | bigint | null | Uint8Array;

export type StorageMode = 'opfs' | 'memory';

export interface ColumnInfo {
  name: string;
  type: string;
  primaryKey: boolean;
  notNull: boolean;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
}

export interface TableInfo {
  name: string;
  kind: 'table' | 'view';
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  /** null para views e tabelas que não puderam ser contadas. */
  rowCount: number | null;
}

export interface BytecodeRow {
  addr: number;
  opcode: string;
  p1: number;
  p2: number;
  p3: number;
  p4: string;
  p5: number;
}

export interface PlanComparison {
  /** "index": criou/removeu índice. "rerun": a mesma consulta foi repetida e o plano mudou. */
  reason: 'index' | 'rerun';
  sql: string;
  before: PlanRow[];
  after: PlanRow[];
}

export interface StatementResult {
  sql: string;
  columns: string[];
  rows: Cell[][];
  /** True quando a leitura parou no limite de linhas. */
  truncated: boolean;
  durationMs: number;
  changes: number;
  /** Avanços em varreduras completas de tabela (SQLITE_STMTSTATUS_FULLSCAN_STEP). */
  fullScanSteps: number;
  /** Instruções da máquina virtual do SQLite (SQLITE_STMTSTATUS_VM_STEP). */
  vmSteps: number;
  /** null quando a instrução não tem plano (DDL, PRAGMA...). */
  plan: PlanRow[] | null;
  bytecode: BytecodeRow[];
  comparison: PlanComparison | null;
}

export interface SqlError {
  message: string;
  /** Posição do erro no SQL enviado (UTF-16); null se o SQLite não informar. */
  offset: number | null;
  /** Instrução que falhou. */
  sql: string;
}

export interface InitRequest {
  type: 'init';
  /** Posição 0 diferente de zero pede o cancelamento. null sem isolamento de origem. */
  cancelFlag: Int32Array<SharedArrayBuffer> | null;
}
export interface RunRequest {
  type: 'run';
  sql: string;
}
export interface ResetRequest {
  type: 'reset';
}
export interface ImportCsvRequest {
  type: 'import-csv';
  file: File;
}
export type WorkerRequest = InitRequest | RunRequest | ResetRequest | ImportCsvRequest;

export interface InitResult {
  storage: StorageMode;
  sqliteVersion: string;
  schema: TableInfo[];
}
export interface RunResult {
  results: StatementResult[];
  error: SqlError | null;
  /** null quando nada pode ter mudado no banco. */
  schema: TableInfo[] | null;
}
export interface ResetResult {
  schema: TableInfo[];
}
export interface ImportCsvResult {
  table: string;
  rowCount: number;
  schema: TableInfo[];
}

/** Resposta de cada tipo de requisição. */
export interface ResultByType {
  init: InitResult;
  run: RunResult;
  reset: ResetResult;
  'import-csv': ImportCsvResult;
}

export type RequestEnvelope = { id: number; request: WorkerRequest };
export type ResponseEnvelope =
  | { id: number; ok: true; result: ResultByType[WorkerRequest['type']] }
  | { id: number; ok: false; error: string };
