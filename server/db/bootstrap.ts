import {
  closeAllSqliteDbs,
  closeSqliteDb,
  getRawSqliteHandle,
  resolveDataDirForProjectRoot,
  type SqliteDatabase,
} from './sqliteAdapter.ts';
import { runMigrations } from './migrations/index.ts';

const ALLOWED_COUNT_TABLES = new Set([
  'symbols',
  'daily_prices',
  'daily_market_aggregates',
  'daily_symbol_indicators',
  'today_price_snapshots',
  'floorsheet_sessions',
  'floorsheet_contracts',
  'floorsheet_stock_summaries',
  'floorsheet_broker_summaries',
  'floorsheet_collection_logs',
  'floorsheet_alerts',
  'phase2_market_memory',
  'financial_snapshots',
  'fundamental_ledgers',
  'fundamental_statements',
  'fundamental_monitor_state',
  'regulatory_notices',
  'regulatory_company_kb',
  'corporate_actions',
  'lock_in_events',
  'company_intel_snapshots',
  'knowledge_archive_manifest',
  'knowledge_archive_misc',
  'valuation_company_metadata',
  'valuation_fy_records',
  'valuation_history',
  'valuation_registry_state',
  'regulatory_archive_docs',
  'regulatory_daily_reports',
  'regulatory_run_history',
  'intraday_ticks',
  'intraday_kv_state',
  'paper_trading_accounts',
  'paper_open_positions',
  'paper_closed_trades',
  'paper_equity_history',
  'live_signal_ledger',
  'fundamental_audits',
  'macro_snapshots',
  'research_ai_cache',
  'scheduler_state',
  'scheduler_logs',
  'paper_portfolio_profiles',
  'recommendation_signal_snapshots',
  'paper_approval_queue',
  'portfolio_audit_logs',
  'daily_ai_market_briefs',
  'phase5_companies',
  'phase5_company_aliases',
  'phase5_source_documents',
  'phase5_document_versions',
  'phase5_company_news',
  'phase5_financial_statements',
  'phase5_corporate_actions',
  'phase5_knowledge_facts',
  'phase5_unmatched_queue',
  'phase5_collection_runs',
  'phase5_source_cursors',
  'phase5_source_health',
  'phase5_event_studies',
  'phase5_sync_watermarks',
]);

export function getAppDb(dataDir: string): SqliteDatabase {
  const db = getRawSqliteHandle(dataDir);
  runMigrations(db);
  return db;
}

export function getAppDbForProjectRoot(projectRoot: string): SqliteDatabase {
  return getAppDb(resolveDataDirForProjectRoot(projectRoot));
}

export function countTableRows(db: SqliteDatabase, tableName: string): number {
  if (!ALLOWED_COUNT_TABLES.has(tableName)) {
    throw new Error(`Invalid table name: ${tableName}`);
  }
  const row = db.get<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM ${tableName}`);
  return Number(row?.cnt ?? 0);
}

export function closeAppDb(dataDir: string): void {
  closeSqliteDb(dataDir);
}

export function closeAllAppDbs(): void {
  closeAllSqliteDbs();
}
