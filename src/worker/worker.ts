import sqlite3InitModule, { type Database, type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { createDispatcher } from './dispatcher';
import { Engine } from './engine';
import { seedIfNew } from './sample';
import type { RequestEnvelope, StorageMode } from './protocol';

const DB_FILE = '/sqlplay.sqlite3';

function openDatabase(sqlite3: Sqlite3Static): { db: Database; storage: StorageMode } {
  // Na 3.55, sqlite3.opfs é removido após a inicialização; a classe só existe se o VFS carregou.
  if ('OpfsDb' in sqlite3.oo1) {
    try {
      const db = new sqlite3.oo1.OpfsDb(DB_FILE, 'c');
      db.selectValue('SELECT count(*) FROM sqlite_schema'); // Falha aqui se o arquivo estiver inacessível.
      return { db, storage: 'opfs' };
    } catch (cause) {
      console.warn('OPFS indisponível; usando banco em memória.', cause);
    }
  }
  return { db: new sqlite3.oo1.DB(':memory:', 'c'), storage: 'memory' };
}

const dispatch = createDispatcher(async ({ cancelFlag }) => {
  const sqlite3 = await sqlite3InitModule();
  const { db, storage } = openDatabase(sqlite3);
  seedIfNew(db);
  return {
    engine: new Engine(sqlite3, db, cancelFlag),
    info: { storage, sqliteVersion: sqlite3.version.libVersion },
  };
});

self.addEventListener('message', (event: MessageEvent<RequestEnvelope>) => {
  void dispatch(event.data).then((response) => self.postMessage(response));
});
