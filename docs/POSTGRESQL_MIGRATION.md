# PostgreSQL Migration Guide

This application is architected so **SQLite** serves as the high-speed embedded primary database today while isolating all SQL queries, schema definitions, and storage types inside `/server/db/` to make migrating to **PostgreSQL** straightforward.

---

## 1. Current Layered Architecture

All database access flows through a strict separation of concerns:

```
API Routes (server.ts)
        │
        ▼
Business Engines (MarketStore, FloorSheetStore, FundamentalVault, RiskEngine, LiveTrading, etc.)
        │   (Zero raw SQL in business modules or Express routes)
        ▼
Domain Repositories (/server/db/repositories/)
  ├── marketRepository.ts
  ├── floorSheetRepository.ts
  ├── fundamentalsRepository.ts
  ├── knowledgeValuationRepository.ts
  ├── liveTradingRepository.ts
  ├── cacheSchedulerRepository.ts
  └── index.ts
        │
        ▼
Database Adapter Contract (/server/db/types.ts -> DbAdapter)
  └── SqliteDatabase (/server/db/sqliteAdapter.ts, backed by Node built-in `node:sqlite`)
```

Because business logic calls typed repository methods (`saveDayRows`, `getMultiSymbolHistory`, `upsertSession`, `queryContractsPaginated`, `queryStatementsPaginated`, etc.) rather than writing SQL directly, migrating to PostgreSQL only requires changes inside `/server/db/`.

---

## 2. Step-by-Step PostgreSQL Adapter Migration

### Step 1: Install the Open-Source PostgreSQL Client
Use the standard open-source `pg` driver:
```bash
npm install pg
npm install -D @types/pg
```

### Step 2: Implement `PostgresAdapter` Implementing `DbAdapter`
Notice in `/server/db/types.ts`, `DbAdapter.engine` already declares `'sqlite' | 'postgres'`. Because `node-postgres` (`pg.Pool`) is asynchronous while `node:sqlite` (`DatabaseSync`) is synchronous:

1. Convert `DbAdapter` methods (`query`, `get`, `run`, `exec`, `transaction`, `close`) in `/server/db/types.ts` to return `Promise<...>` (or provide async overloads during transition).
2. Convert repository methods in `/server/db/repositories/*` and their callers in `/server/*` and `/server.ts` to `async / await`.
3. Create `/server/db/postgresAdapter.ts`:
   - Configure `pg.Pool` with `DATABASE_URL`, `max: 20`, `idleTimeoutMillis: 30_000`, `connectionTimeoutMillis: 10_000`.
   - Convert positional `?` SQL placeholders to PostgreSQL `$1, $2, ...` placeholders automatically inside `PostgresAdapter` (skipping string literals), or write shared dialect helpers.
   - Implement `transaction(fn)` using `client = await pool.connect()`, `BEGIN`, `COMMIT`, and `ROLLBACK` in `finally { client.release(); }`.

### Step 3: Update `/server/db/bootstrap.ts`
Switch `getAppDb(...)` based on `process.env.DATABASE_URL` or `process.env.DB_ENGINE === 'postgres'`:
- If `DB_ENGINE=postgres`, initialize `PostgresAdapter(process.env.DATABASE_URL)` and run migrations.
- Otherwise, keep using `SqliteDatabase` (`nepse.sqlite`).

---

## 3. SQLite-to-PostgreSQL DDL & SQL Dialect Mapping

All tables live in `/server/db/migrations/001_initial_schema.ts` and are versioned in `schema_migrations`.

### Data Type Mapping

| Domain Usage | SQLite Type (`001_initial_schema.ts`) | Recommended PostgreSQL Type | Notes |
| --- | --- | --- | --- |
| Tickers, IDs, ISO Dates (`YYYY-MM-DD`) | `TEXT` | `TEXT` or `DATE` (`YYYY-MM-DD` stays `TEXT`/`DATE`) | Keeping `TEXT` (`YYYY-MM-DD`) preserves string formatting with zero timezone drift |
| Timestamps (ISO-8601) | `TEXT` | `TIMESTAMPTZ` or `TEXT` | `TIMESTAMPTZ` supports native range queries |
| Share Volumes, Counts, `sort_key` | `INTEGER` | `BIGINT` | `BIGINT` prevents 32-bit overflow on large cumulative volumes |
| Booleans (`is_equity`) | `INTEGER (0/1)` | `BOOLEAN` or `SMALLINT` | Keep `SMALLINT` during initial transition for 100% SQL parity |
| Prices, Turnover, Financial Metrics | `REAL` | `DOUBLE PRECISION` or `NUMERIC(18, 4)` | `NUMERIC` recommended for exact NPR ledger math |
| Auto-increment ID (`paper_equity_history`) | `INTEGER PRIMARY KEY AUTOINCREMENT` | `BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY` | Only auto-increment PK in the schema |
| Structured Blobs (`*_json`) | `TEXT` | `JSONB` | Enables optional GIN indexing on JSON payloads |

### SQL Syntax Parity Notes
1. **UPSERT (`ON CONFLICT ... DO UPDATE`)**: Already written using PostgreSQL-compatible `ON CONFLICT(col1, col2) DO UPDATE SET col = excluded.col`. Works natively in PostgreSQL 9.5+!
2. **Conditional Updates (`COALESCE`)**: `COALESCE(excluded.summary_json, valuation_fy_records.summary_json)` is valid ANSI SQL / PostgreSQL.
3. **Composite Indexes**: All composite indexes in `001_initial_schema.ts` (`CREATE INDEX IF NOT EXISTS ... ON table(col1, col2 DESC)`) are valid PostgreSQL DDL.
4. **`PRAGMA` Statements**: SQLite `PRAGMA` calls live solely inside `/server/db/sqliteAdapter.ts` (`configurePragmas`, `checkpointWal`). None exist in repositories or business engines. Equivalent PostgreSQL settings go in `postgresql.conf` or `pg.Pool` (`shared_buffers`, `work_mem`, `effective_cache_size`, `synchronous_commit`).

---

## 4. Schema Versioning & Migrations

Schema versions are tracked in the `schema_migrations` table managed by `/server/db/migrations/index.ts`:
- Migration `1`: `initial_nepse_unified_schema` (creates all application tables and composite indexes).
- When adding future tables or columns, register `002_<name>.ts` in `ALL_MIGRATIONS` and guard DDL via dialect checks if needed (`db.engine === 'postgres' ? ... : ...`).
- Update `scripts/sqlite_backup_sync.py` (or replace with `psycopg` / `psycopg2` adapter implementing the same helper functions) so Python collection workflows also target PostgreSQL seamlessly.

---

## 5. Data Migration Procedure (`nepse.sqlite` -> PostgreSQL)

### Option A: Automated Migration with `pgloader` (Free & Open Source)
`pgloader` transfers SQLite schemas, foreign keys, indexes, and bulk data directly into PostgreSQL inside transactions:

1. Checkpoint the SQLite WAL cleanly first:
   ```bash
   sqlite3 data/nepse.sqlite "PRAGMA wal_checkpoint(TRUNCATE);"
   ```
2. Provision the target schema via migration runner (or let `pgloader` cast types).
3. Run `pgloader`:
   ```bash
   pgloader data/nepse.sqlite postgresql://nepse_user@localhost:5432/nepse_prod
   ```

### Option B: Clean Schema + CSV/JSON Re-Ingestion
Because every collector also preserves CSV and JSON backups under `data/`, you can alternatively:
1. Create tables in PostgreSQL from the DDL in `/server/db/migrations/001_initial_schema.ts` (with the type mappings in Section 3).
2. Run the TypeScript migration script adapted for `PostgresAdapter` (`npx tsx scripts/migrateToSqlite.ts --verify`) to load CSV/JSON backups and verify identical row counts.

### Verification Checklist
Compare row counts across core tables between `data/nepse.sqlite` and PostgreSQL before cutover:
- `symbols`
- `daily_prices`
- `daily_market_aggregates`
- `daily_symbol_indicators`
- `floorsheet_sessions` & `floorsheet_contracts`
- `fundamental_ledgers` & `fundamental_statements`
- `valuation_company_metadata` & `valuation_fy_records`
- `regulatory_notices` & `regulatory_archive_docs`
- `paper_trading_accounts`, `intraday_ticks`, `research_ai_cache`, `scheduler_state`
