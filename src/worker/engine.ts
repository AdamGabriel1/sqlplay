import type { Database, Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import type { PlanRow } from '../plan/types';
import { splitStatements, statementKind } from '../sql/statements';
import { tokenize } from '../sql/tokenizer';
import { parseCsv, tableNameFromFile, uniqueName } from './csv';
import type { BytecodeRow, Cell, ImportCsvResult, PlanComparison, RunResult, SqlError, StatementResult, TableInfo } from './protocol';
import { seedSample } from './sample';

export const MAX_ROWS = 50_000;
const PROGRESS_OPS = 10_000;

export const quoteIdentifier = (name: string): string => `"${name.replaceAll('"', '""')}"`;

interface RecordedPlan {
  sql: string;
  plan: PlanRow[];
}

/** Executa SQL em um banco já aberto. Não conhece Worker nem DOM. */
export class Engine {
  /** Último plano de cada consulta, para comparar quando ela for repetida. */
  private readonly plans = new Map<string, RecordedPlan>();
  private lastQuery: RecordedPlan | null = null;

  constructor(
    private readonly sqlite3: Sqlite3Static,
    readonly db: Database,
    cancelFlag: Int32Array<SharedArrayBuffer> | null = null,
  ) {
    if (cancelFlag) {
      sqlite3.capi.sqlite3_progress_handler(db, PROGRESS_OPS, () => Atomics.exchange(cancelFlag, 0, 0), 0);
    }
  }

  /** Executa as instruções em ordem e para na primeira que falhar. */
  run(sql: string): RunResult {
    const results: StatementResult[] = [];
    let error: SqlError | null = null;
    let mayHaveChanged = false;

    for (const statement of splitStatements(sql)) {
      try {
        const { result, readOnly } = this.runStatement(statement.text);
        results.push(result);
        mayHaveChanged ||= !readOnly || result.plan === null;
      } catch (cause) {
        const local = this.errorOffset(statement.text);
        error = {
          message: errorMessage(cause),
          offset: local === null ? null : statement.start + local,
          sql: statement.text,
        };
        mayHaveChanged = true;
        break;
      }
    }
    return { results, error, schema: mayHaveChanged ? this.schema() : null };
  }

  schema(): TableInfo[] {
    const objects = this.db.selectObjects(
      "SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type, name",
    );
    return objects.map((object) => {
      const name = String(object['name']);
      const kind = object['type'] === 'view' ? 'view' : 'table';
      return {
        name,
        kind,
        columns: this.columnsOf(name),
        indexes: this.indexesOf(name),
        rowCount: kind === 'table' ? this.countRows(name) : null,
      };
    });
  }

  /** Esvazia o banco e recria os dados de exemplo. */
  reset(): TableInfo[] {
    const { capi } = this.sqlite3;
    if (capi.sqlite3_get_autocommit(this.db) === 0) this.db.exec('ROLLBACK');
    // Forma documentada pelo SQLite para apagar tudo sem trocar o arquivo.
    this.db.checkRc(capi.sqlite3_db_config(this.db, capi.SQLITE_DBCONFIG_RESET_DATABASE, 1, 0));
    try {
      this.db.exec('VACUUM');
    } finally {
      capi.sqlite3_db_config(this.db, capi.SQLITE_DBCONFIG_RESET_DATABASE, 0, 0);
    }
    this.plans.clear();
    this.lastQuery = null;
    seedSample(this.db);
    return this.schema();
  }

  /** Cria uma tabela nova com o conteúdo do CSV: entra tudo ou nada. */
  importCsv(filename: string, text: string): ImportCsvResult {
    const { columns, types, rows } = parseCsv(text);
    const existing = this.db.selectValues('SELECT lower(name) FROM sqlite_schema').map(String);
    const table = uniqueName(tableNameFromFile(filename), new Set(existing));
    const definition = columns.map((name, i) => `${quoteIdentifier(name)} ${types[i]}`).join(', ');
    // SAVEPOINT em vez de BEGIN: o usuário pode ter uma transação aberta.
    this.db.savepoint(() => {
      this.db.exec(`CREATE TABLE ${quoteIdentifier(table)} (${definition})`);
      const stmt = this.db.prepare(`INSERT INTO ${quoteIdentifier(table)} VALUES (${columns.map(() => '?').join(', ')})`);
      try {
        for (const row of rows) stmt.bind(row).stepReset();
      } finally {
        stmt.finalize();
      }
    });
    return { table, rowCount: rows.length, schema: this.schema() };
  }

  private columnsOf(table: string): TableInfo['columns'] {
    try {
      return this.db
        .selectObjects('SELECT name, type, pk, "notnull" AS nn FROM pragma_table_info(?)', [table])
        .map((c) => ({
          name: String(c['name']),
          type: String(c['type']),
          primaryKey: Number(c['pk']) > 0,
          notNull: Number(c['nn']) === 1,
        }));
    } catch {
      return []; // View que aponta para uma tabela já removida.
    }
  }

  private indexesOf(table: string): TableInfo['indexes'] {
    return this.db
      .selectObjects('SELECT name, "unique" AS uniq FROM pragma_index_list(?) ORDER BY name', [table])
      .map((index) => {
        const name = String(index['name']);
        const columns = this.db.selectValues('SELECT name FROM pragma_index_info(?) ORDER BY seqno', [name]);
        return { name, unique: Number(index['uniq']) === 1, columns: columns.map((c) => (c === null ? '(expressão)' : String(c))) };
      });
  }

  // shortcut: conta todas as linhas a cada mudança; se bancos de milhões de linhas ficarem lentos, contar sob demanda.
  private countRows(table: string): number | null {
    try {
      return Number(this.db.selectValue(`SELECT count(*) FROM ${quoteIdentifier(table)}`));
    } catch {
      return null;
    }
  }

  private runStatement(sql: string): { result: StatementResult; readOnly: boolean } {
    const { capi } = this.sqlite3;
    const kind = statementKind(sql);
    // O plano vem antes da execução: é a decisão tomada com o banco como ele está agora.
    const plan = kind === 'query' ? this.explainPlan(sql) : null;
    const bytecode = plan ? this.explainBytecode(sql) : [];

    const changesBefore = Number(this.db.changes(true));
    const rows: Cell[][] = [];
    let truncated = false;
    const startedAt = performance.now();
    const stmt = this.db.prepare(sql);
    let result: StatementResult;
    let readOnly: boolean;
    try {
      const columns = stmt.columnCount > 0 ? stmt.getColumnNames([]) : [];
      while (stmt.step()) {
        if (rows.length === MAX_ROWS) {
          truncated = true;
          break;
        }
        rows.push(stmt.get([]) as Cell[]);
      }
      const durationMs = performance.now() - startedAt;
      readOnly = capi.sqlite3_stmt_readonly(stmt) !== 0;
      result = {
        sql,
        columns,
        rows,
        truncated,
        durationMs,
        changes: 0,
        fullScanSteps: capi.sqlite3_stmt_status(stmt, capi.SQLITE_STMTSTATUS_FULLSCAN_STEP, 0),
        vmSteps: capi.sqlite3_stmt_status(stmt, capi.SQLITE_STMTSTATUS_VM_STEP, 0),
        plan,
        bytecode,
        comparison: null,
      };
    } finally {
      stmt.finalize();
    }
    result.changes = Number(this.db.changes(true)) - changesBefore;
    result.comparison = kind === 'index-ddl' ? this.compareAfterIndex() : this.compareWithPrevious(sql, plan);
    return { result, readOnly };
  }

  private compareAfterIndex(): PlanComparison | null {
    if (!this.lastQuery) return null;
    const { sql, plan: before } = this.lastQuery;
    const after = this.explainPlan(sql);
    // before === after também interessa: mostra que o índice não ajudou aquela consulta.
    return after ? { reason: 'index', sql, before, after } : null;
  }

  private compareWithPrevious(sql: string, plan: PlanRow[] | null): PlanComparison | null {
    if (!plan?.length) return null;
    const key = tokenize(sql).filter((t) => t.text !== ';').map((t) => t.text).join(' ');
    const previous = this.plans.get(key);
    const recorded = { sql, plan };
    this.plans.set(key, recorded);
    this.lastQuery = recorded;
    if (!previous || samePlan(previous.plan, plan)) return null;
    return { reason: 'rerun', sql, before: previous.plan, after: plan };
  }

  /** null se o SQLite recusar o EXPLAIN; nesse caso a execução normal mostra o erro com a posição certa. */
  private explainPlan(sql: string): PlanRow[] | null {
    try {
      return this.db
        .selectArrays(`EXPLAIN QUERY PLAN ${sql}`)
        .map(([id, parent, , detail]) => ({ id: Number(id), parent: Number(parent), detail: String(detail) }));
    } catch {
      return null;
    }
  }

  private explainBytecode(sql: string): BytecodeRow[] {
    return this.db.selectArrays(`EXPLAIN ${sql}`).map(([addr, opcode, p1, p2, p3, p4, p5]) => ({
      addr: Number(addr),
      opcode: String(opcode),
      p1: Number(p1),
      p2: Number(p2),
      p3: Number(p3),
      p4: String(p4 ?? ''),
      p5: Number(p5),
    }));
  }

  /** O SQLite informa a posição em bytes UTF-8; o editor trabalha em UTF-16. */
  private errorOffset(sql: string): number | null {
    const bytes = this.sqlite3.capi.sqlite3_error_offset(this.db);
    if (bytes < 0) return null;
    return new TextDecoder().decode(new TextEncoder().encode(sql).subarray(0, bytes)).length;
  }
}

/** Compara a forma e os textos; os ids são endereços de bytecode e mudam sem o plano mudar. */
export function samePlan(a: PlanRow[], b: PlanRow[]): boolean {
  const shape = (rows: PlanRow[]): string =>
    JSON.stringify(rows.map((r) => [rows.findIndex((p) => p.id === r.parent), r.detail]));
  return shape(a) === shape(b);
}

export function errorMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.replace(/^SQLITE_\w+: sqlite3 result code \d+: /, '');
}
