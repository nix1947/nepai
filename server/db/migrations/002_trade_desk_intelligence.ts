import type { MigrationDefinition } from '../types.ts';

export const migration002TradeDeskIntelligence: MigrationDefinition = {
  version: 2,
  name: 'trade_desk_intelligence_and_multi_portfolio',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS paper_portfolio_profiles (
        account_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        strategy_focus TEXT NOT NULL,
        description TEXT NOT NULL,
        auto_execute INTEGER NOT NULL DEFAULT 0,
        require_approval INTEGER NOT NULL DEFAULT 1,
        target_tabs_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS recommendation_signal_snapshots (
        id TEXT PRIMARY KEY,
        trading_date TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        data_freshness TEXT NOT NULL,
        tab_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        sector TEXT NOT NULL,
        entry_price REAL NOT NULL,
        stop_loss REAL NOT NULL,
        target_1 REAL NOT NULL,
        target_2 REAL NOT NULL,
        consolidated_score REAL NOT NULL,
        breakout_stage TEXT NOT NULL,
        action_status TEXT NOT NULL DEFAULT 'PENDING',
        portfolio_account_id TEXT,
        resolved_at TEXT,
        resolved_price REAL,
        outcome_status TEXT NOT NULL DEFAULT 'OPEN',
        net_return_pct REAL,
        payload_json TEXT NOT NULL,
        UNIQUE (trading_date, tab_id, symbol)
      );
      CREATE INDEX IF NOT EXISTS idx_rec_sig_date_tab
        ON recommendation_signal_snapshots(trading_date DESC, tab_id);
      CREATE INDEX IF NOT EXISTS idx_rec_sig_sym_date
        ON recommendation_signal_snapshots(symbol, trading_date DESC);
      CREATE INDEX IF NOT EXISTS idx_rec_sig_outcome
        ON recommendation_signal_snapshots(outcome_status, action_status);

      CREATE TABLE IF NOT EXISTS paper_approval_queue (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        company_name TEXT NOT NULL,
        sector TEXT NOT NULL,
        tab_id TEXT NOT NULL,
        signal_snapshot_id TEXT,
        shares INTEGER NOT NULL,
        entry_price REAL NOT NULL,
        stop_loss REAL NOT NULL,
        target_1 REAL NOT NULL,
        target_2 REAL NOT NULL,
        consolidated_score REAL NOT NULL,
        rationale TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        created_at TEXT NOT NULL,
        decided_at TEXT,
        decision_note TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_paper_queue_acc_status
        ON paper_approval_queue(account_id, status, created_at DESC);

      CREATE TABLE IF NOT EXISTS portfolio_audit_logs (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        symbol TEXT,
        summary TEXT NOT NULL,
        payload_json TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_portfolio_audit_acc
        ON portfolio_audit_logs(account_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS daily_ai_market_briefs (
        id TEXT PRIMARY KEY,
        trading_date TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        data_mode TEXT NOT NULL,
        model TEXT NOT NULL,
        headline TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_briefs_date
        ON daily_ai_market_briefs(trading_date DESC, created_at DESC);
    `);
  },
};
