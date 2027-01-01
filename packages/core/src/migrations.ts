import { BASELINE_SQL, MIGRATION_SQL } from './sql.generated.ts';

export const SCHEMA_VERSION = 3;

export interface SqlRunner {
  exec(sql: string): Promise<unknown>;
  /** PRAGMA user_version: 0 on a new or v1 database. */
  version(): Promise<number>;
}

/** Creates or upgrades a clinic database. Each migration lands completely or not at all. */
export async function migrate(db: SqlRunner): Promise<void> {
  await db.exec(BASELINE_SQL);
  // Not schema_meta: v1 builds rewrite it on every open, which would make an upgrade run twice.
  const current = (await db.version()) || 1;
  if (current > SCHEMA_VERSION) {
    throw new Error('These records were saved by a newer version of Similia. Update the app.');
  }
  for (let v = current + 1; v <= SCHEMA_VERSION; v++) {
    try {
      await db.exec(`BEGIN;\n${MIGRATION_SQL[v]}\nPRAGMA user_version = ${v};\nCOMMIT;`);
    } catch (e) {
      await db.exec('ROLLBACK').catch(() => {});
      throw e;
    }
  }
}
