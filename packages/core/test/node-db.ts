// The phone's side of the sync on node:sqlite, for the tests here and in the desktop app.
import { DatabaseSync } from 'node:sqlite';
import { migrate, type InTransaction, type SyncDb } from '../src/index.ts';

export function openDb(path = ':memory:') {
  const raw = new DatabaseSync(path);
  const db: SyncDb = {
    execAsync: async (sql) => raw.exec(sql),
    runAsync: async (sql, params) => raw.prepare(sql).run(...params),
    getAllAsync: async <T>(sql: string, params: never[]) => raw.prepare(sql).all(...params) as T[],
    getFirstAsync: async <T>(sql: string, params: never[]) => (raw.prepare(sql).get(...params) ?? null) as T | null,
  };
  const runner = {
    exec: async (sql: string) => raw.exec(sql),
    version: async () => (raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
  };
  const inTransaction: InTransaction = async (work) => {
    raw.exec('BEGIN');
    try {
      const out = await work();
      raw.exec('COMMIT');
      return out;
    } catch (e) {
      raw.exec('ROLLBACK');
      throw e;
    }
  };
  return { raw, db, inTransaction, migrate: () => migrate(runner) };
}
