import type { SqliteDatabase } from '../sqliteAdapter.ts';
import type { MigrationDefinition } from '../types.ts';
import { migration001InitialSchema } from './001_initial_schema.ts';
import { migration002TradeDeskIntelligence } from './002_trade_desk_intelligence.ts';
import { migration003Phase5UnifiedSchema } from './003_phase5_unified_schema.ts';

export const ALL_MIGRATIONS: MigrationDefinition[] = [
  migration001InitialSchema,
  migration002TradeDeskIntelligence,
  migration003Phase5UnifiedSchema,
];

export function runMigrations(db: SqliteDatabase): {
  currentVersion: number;
  appliedThisRun: number[];
} {
  if (db.isMigrated()) {
    return {
      currentVersion: ALL_MIGRATIONS[ALL_MIGRATIONS.length - 1]?.version ?? 0,
      appliedThisRun: [],
    };
  }

  if (db.isReadOnly()) {
    let latest = ALL_MIGRATIONS[ALL_MIGRATIONS.length - 1]?.version ?? 0;
    try {
      const appliedRows = db.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version ASC');
      if (appliedRows.length > 0) {
        latest = Math.max(...appliedRows.map((r) => Number(r.version)));
      }
    } catch {
      // schema_migrations may not exist on legacy read-only snapshots
    }
    db.markMigrated();
    return { currentVersion: latest, appliedThisRun: [] };
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version ASC');
  const appliedSet = new Set(appliedRows.map((r) => Number(r.version)));
  const appliedThisRun: number[] = [];

  for (const mig of ALL_MIGRATIONS) {
    if (appliedSet.has(mig.version)) continue;
    db.transaction(() => {
      mig.up(db);
      db.run(
        `INSERT INTO schema_migrations (version, name, applied_at)
         VALUES (?, ?, ?)
         ON CONFLICT(version) DO NOTHING`,
        [mig.version, mig.name, new Date().toISOString()]
      );
    });
    appliedThisRun.push(mig.version);
  }

  db.markMigrated();
  const latest = ALL_MIGRATIONS[ALL_MIGRATIONS.length - 1]?.version ?? 0;
  return { currentVersion: latest, appliedThisRun };
}
