import type { Database } from '@sqlite.org/sqlite-wasm';

const SCHEMA = `
CREATE TABLE clientes (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  cidade TEXT NOT NULL,
  uf TEXT NOT NULL,
  criado_em TEXT NOT NULL
);
CREATE TABLE produtos (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  categoria TEXT NOT NULL,
  preco REAL NOT NULL
);
CREATE TABLE pedidos (
  id INTEGER PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  data TEXT NOT NULL,
  status TEXT NOT NULL,
  total REAL NOT NULL DEFAULT 0
);
CREATE TABLE itens_pedido (
  id INTEGER PRIMARY KEY,
  pedido_id INTEGER NOT NULL REFERENCES pedidos(id),
  produto_id INTEGER NOT NULL REFERENCES produtos(id),
  quantidade INTEGER NOT NULL,
  preco_unitario REAL NOT NULL
);`;

const NOMES = ['Ana', 'Bruno', 'Carla', 'Diego', 'Elisa', 'Fábio', 'Gabriela', 'Hugo', 'Inês', 'João', 'Lívia', 'Marcos', 'Nádia', 'Otávio', 'Paula', 'Rafael', 'Sônia', 'Tiago', 'Vitória', 'Yara'];
const SOBRENOMES = ['Almeida', 'Barbosa', 'Cardoso', 'Dias', 'Esteves', 'Ferreira', 'Gomes', 'Lima', 'Melo', 'Nogueira', 'Oliveira', 'Pereira', 'Ribeiro', 'Souza', 'Teixeira'];
const CIDADES = [['Manaus', 'AM'], ['Maués', 'AM'], ['Belém', 'PA'], ['Fortaleza', 'CE'], ['Recife', 'PE'], ['Salvador', 'BA'], ['Brasília', 'DF'], ['São Paulo', 'SP'], ['Curitiba', 'PR'], ['Porto Alegre', 'RS']] as const;
const CATEGORIAS = [['Café', 14], ['Guaraná', 22], ['Chocolate', 18], ['Farinha', 9], ['Castanha', 45], ['Mel', 30], ['Tempero', 7], ['Doce', 12]] as const;
const VARIACOES = ['tradicional', 'orgânico', 'em pó', 'artesanal', 'especial'];
const STATUS = ['entregue', 'entregue', 'entregue', 'enviado', 'pago', 'cancelado'];

export const SAMPLE_COUNTS = { clientes: 500, produtos: 200, pedidos: 5000 } as const;

/** Mulberry32: gerador pseudoaleatório pequeno; a mesma seed dá sempre o mesmo banco. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Cria o banco de exemplo. pedidos.cliente_id fica sem índice de propósito, para o usuário criar. */
export function seedSample(db: Database, seed = 42): void {
  const random = createRandom(seed);
  const integer = (min: number, max: number): number => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(list: readonly T[]): T => list[integer(0, list.length - 1)]!;
  const date = (firstYear: number, days: number): string =>
    new Date(Date.UTC(firstYear, 0, 1 + integer(0, days - 1))).toISOString().slice(0, 10);

  const insertAll = (sql: string, count: number, row: (id: number) => Array<string | number>): void => {
    const stmt = db.prepare(sql);
    try {
      for (let id = 1; id <= count; id++) stmt.bind(row(id)).stepReset();
    } finally {
      stmt.finalize();
    }
  };

  db.transaction(() => {
    db.exec(SCHEMA);
    insertAll('INSERT INTO clientes VALUES (?, ?, ?, ?, ?)', SAMPLE_COUNTS.clientes, (id) => [
      id, `${pick(NOMES)} ${pick(SOBRENOMES)}`, ...pick(CIDADES), date(2022, 365),
    ]);
    const prices: number[] = [];
    insertAll('INSERT INTO produtos VALUES (?, ?, ?, ?)', SAMPLE_COUNTS.produtos, (id) => {
      const [category, base] = pick(CATEGORIAS);
      const price = Math.round(base * (0.7 + random()) * 100) / 100;
      prices.push(price);
      return [id, `${category} ${pick(VARIACOES)} ${id}`, category, price];
    });
    insertAll('INSERT INTO pedidos (id, cliente_id, data, status) VALUES (?, ?, ?, ?)', SAMPLE_COUNTS.pedidos, (id) => [
      id, integer(1, SAMPLE_COUNTS.clientes), date(2023, 730), pick(STATUS),
    ]);
    const items: Array<[number, number, number, number]> = [];
    for (let order = 1; order <= SAMPLE_COUNTS.pedidos; order++) {
      for (let n = integer(1, 4); n > 0; n--) {
        const product = integer(1, SAMPLE_COUNTS.produtos);
        items.push([order, product, integer(1, 6), prices[product - 1]!]);
      }
    }
    insertAll('INSERT INTO itens_pedido VALUES (?, ?, ?, ?, ?)', items.length, (id) => [id, ...items[id - 1]!]);
    db.exec(`
      CREATE INDEX idx_itens_pedido ON itens_pedido(pedido_id);
      UPDATE pedidos SET total = (SELECT round(sum(quantidade * preco_unitario), 2) FROM itens_pedido WHERE pedido_id = pedidos.id);
      PRAGMA user_version = 1;`);
  });
}

/** Só semeia um banco nunca usado: se o usuário apagou tudo de propósito, respeita. */
export function seedIfNew(db: Database): void {
  const isNew = db.selectValue('SELECT (SELECT user_version FROM pragma_user_version) = 0 AND NOT EXISTS (SELECT 1 FROM sqlite_schema)');
  if (Number(isNew) === 1) seedSample(db);
}
