import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { Engine } from '../src/worker/engine';

const sqlite3 = await sqlite3InitModule();

/** Banco novo em memória, com o SQLite WASM de verdade. */
export function createEngine(setup = '', cancelFlag: Int32Array<SharedArrayBuffer> | null = null): Engine {
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  if (setup) db.exec(setup);
  return new Engine(sqlite3, db, cancelFlag);
}
