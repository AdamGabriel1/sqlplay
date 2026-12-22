export interface CsvTable {
  columns: string[];
  types: Array<'INTEGER' | 'REAL' | 'TEXT'>;
  /** Campo vazio vira NULL. */
  rows: Array<Array<string | number | null>>;
}

const INTEGER = /^-?(?:0|[1-9]\d*)$/;
const REAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** Excel em português costuma salvar em Windows-1252 e com ";". */
export function decodeCsv(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function detectDelimiter(text: string): string {
  const header = /^(?:"(?:[^"]|"")*"|[^\r\n"])*/.exec(text)![0].replace(/"(?:[^"]|"")*"/g, '');
  const count = (d: string): number => header.split(d).length;
  return [',', ';', '\t'].reduce((best, d) => (count(d) > count(best) ? d : best));
}

function readRecords(text: string): string[][] {
  const delimiter = detectDelimiter(text);
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  const endRecord = (): void => {
    record.push(field);
    field = '';
    if (record.length > 1 || record[0] !== '') records.push(record);
    record = [];
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === delimiter) {
      record.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      endRecord();
    } else field += char;
  }
  if (quoted) throw new Error('O CSV termina com aspas abertas.');
  if (field !== '' || record.length > 0) endRecord();
  return records;
}

/** Nomes únicos: "a", "a_2"... O SQLite não diferencia maiúsculas em nomes. */
export function uniqueName(name: string, taken: Set<string>): string {
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${name}_${n}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

/** A primeira linha é o cabeçalho. Só vira número a coluna em que todo valor é número. */
export function parseCsv(text: string): CsvTable {
  const [header, ...records] = readRecords(text);
  if (!header) throw new Error('O arquivo CSV está vazio.');
  const taken = new Set<string>();
  const columns = header.map((name, i) => uniqueName(name.trim() || `coluna_${i + 1}`, taken));

  const wide = records.findIndex((r) => r.length > columns.length);
  if (wide >= 0) throw new Error(`O registro ${wide + 2} do CSV tem ${records[wide]!.length} campos, mas o cabeçalho tem ${columns.length}.`);

  const types = columns.map((_, i) => {
    const values = records.map((r) => r[i] ?? '').filter((v) => v !== '');
    if (values.length === 0) return 'TEXT';
    if (values.every((v) => INTEGER.test(v) && Number.isSafeInteger(Number(v)))) return 'INTEGER';
    // Inteiros longos demais (códigos, chaves) ficam como texto para não perder dígitos.
    return values.every((v) => REAL.test(v) && !(INTEGER.test(v) && !Number.isSafeInteger(Number(v)))) ? 'REAL' : 'TEXT';
  });
  const rows = records.map((r) =>
    columns.map((_, i) => {
      const value = r[i] ?? '';
      if (value === '') return null;
      return types[i] === 'TEXT' ? value : Number(value);
    }),
  );
  return { columns, types, rows };
}

export function tableNameFromFile(filename: string): string {
  const name = filename.replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N}_]+/gu, '_').replace(/^_+|_+$/g, '') || 'importado';
  return /^\d|^sqlite_/i.test(name) ? `t_${name}` : name;
}
