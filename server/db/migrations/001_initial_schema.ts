import type { MigrationDefinition } from '../types.ts';

export const migration001InitialSchema: MigrationDefinition = {
  version: 1,
  name: 'initial_nepse_unified_schema',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS app_kv_meta (
        key TEXT PRIMARY KEY,
        value_json TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS symbols (
        symbol TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        sector TEXT NOT NULL DEFAULT 'Other',
        is_equity INTEGER NOT NULL DEFAULT 1,
        last_date TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_prices (
        trading_date TEXT NOT NULL,
        symbol TEXT NOT NULL REFERENCES symbols(symbol) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        conf REAL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        ltp REAL NOT NULL,
        close_ltp REAL,
        close_ltp_pct REAL,
        vwap REAL,
        volume INTEGER NOT NULL DEFAULT 0,
        prev_close REAL NOT NULL,
        turnover REAL NOT NULL DEFAULT 0,
        trans INTEGER NOT NULL DEFAULT 0,
        diff REAL NOT NULL DEFAULT 0,
        price_range REAL,
        diff_pct REAL NOT NULL DEFAULT 0,
        range_pct REAL,
        vwap_pct REAL,
        d120 REAL,
        d180 REAL,
        w52_high REAL,
        w52_low REAL,
        PRIMARY KEY (trading_date, symbol)
      );
      CREATE INDEX IF NOT EXISTS idx_daily_prices_symbol_date ON daily_prices(symbol, trading_date);
      CREATE INDEX IF NOT EXISTS idx_daily_prices_date_turnover ON daily_prices(trading_date, turnover DESC);
      CREATE INDEX IF NOT EXISTS idx_daily_prices_date_diff ON daily_prices(trading_date, diff_pct DESC);

      CREATE TABLE IF NOT EXISTS daily_market_aggregates (
        trading_date TEXT PRIMARY KEY,
        turnover REAL NOT NULL,
        volume INTEGER NOT NULL,
        companies INTEGER NOT NULL,
        advancers INTEGER NOT NULL,
        decliners INTEGER NOT NULL,
        unchanged INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_symbol_indicators (
        trading_date TEXT NOT NULL,
        symbol TEXT NOT NULL REFERENCES symbols(symbol) ON DELETE CASCADE,
        avg_vol_20 REAL,
        avg_turn_20 REAL,
        sma20 REAL,
        sma50 REAL,
        rsi14 REAL,
        atr14 REAL,
        ret_5d REAL,
        ret_20d REAL,
        up_down_vol_ratio_20 REAL,
        close_pos_pct REAL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (trading_date, symbol)
      );
      CREATE INDEX IF NOT EXISTS idx_daily_ind_symbol_date ON daily_symbol_indicators(symbol, trading_date);

      CREATE TABLE IF NOT EXISTS today_price_snapshots (
        trading_date TEXT PRIMARY KEY,
        fetched_at TEXT NOT NULL,
        source TEXT NOT NULL,
        source_url TEXT,
        market_status TEXT NOT NULL,
        total_market_cap_npr REAL,
        row_count INTEGER NOT NULL,
        rows_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS floorsheet_sessions (
        trading_date TEXT PRIMARY KEY,
        collected_at TEXT NOT NULL,
        source TEXT NOT NULL,
        source_url TEXT,
        raw_row_count INTEGER NOT NULL,
        valid_row_count INTEGER NOT NULL,
        duplicate_contract_count INTEGER NOT NULL,
        rejected_row_count INTEGER NOT NULL,
        missing_fields_count INTEGER NOT NULL,
        missing_fields_notes_json TEXT NOT NULL,
        status TEXT NOT NULL,
        total_volume INTEGER NOT NULL,
        total_turnover REAL NOT NULL,
        total_transactions INTEGER NOT NULL,
        unique_symbols INTEGER NOT NULL,
        unique_buy_brokers INTEGER NOT NULL,
        unique_sell_brokers INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS floorsheet_contracts (
        trading_date TEXT NOT NULL REFERENCES floorsheet_sessions(trading_date) ON DELETE CASCADE,
        contract_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        buyer_broker_id TEXT NOT NULL,
        seller_broker_id TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        rate REAL NOT NULL,
        amount REAL NOT NULL,
        traded_at TEXT,
        PRIMARY KEY (trading_date, contract_id)
      );
      CREATE INDEX IF NOT EXISTS idx_fs_contracts_date_sym ON floorsheet_contracts(trading_date, symbol, amount DESC);
      CREATE INDEX IF NOT EXISTS idx_fs_contracts_date_buyer ON floorsheet_contracts(trading_date, buyer_broker_id);
      CREATE INDEX IF NOT EXISTS idx_fs_contracts_date_seller ON floorsheet_contracts(trading_date, seller_broker_id);
      CREATE INDEX IF NOT EXISTS idx_fs_contracts_sym_date ON floorsheet_contracts(symbol, trading_date);

      CREATE TABLE IF NOT EXISTS floorsheet_stock_summaries (
        trading_date TEXT NOT NULL REFERENCES floorsheet_sessions(trading_date) ON DELETE CASCADE,
        symbol TEXT NOT NULL,
        company_name TEXT NOT NULL,
        sector TEXT NOT NULL,
        ltp REAL NOT NULL,
        change_pct REAL,
        total_qty INTEGER NOT NULL,
        total_value REAL NOT NULL,
        tx_count INTEGER NOT NULL,
        active_buy_brokers INTEGER NOT NULL,
        active_sell_brokers INTEGER NOT NULL,
        net_top5_flow_value REAL NOT NULL,
        bnf_norm REAL NOT NULL,
        nas REAL NOT NULL,
        bsi REAL NOT NULL,
        bci REAL NOT NULL,
        smap REAL NOT NULL,
        vwbf REAL NOT NULL,
        uas REAL NOT NULL,
        drs REAL NOT NULL,
        pvbc REAL NOT NULL,
        top3_buyer_pct REAL NOT NULL,
        top5_buyer_pct REAL NOT NULL,
        top10_buyer_pct REAL NOT NULL,
        top3_seller_pct REAL NOT NULL,
        top5_seller_pct REAL NOT NULL,
        top10_seller_pct REAL NOT NULL,
        buyer_hhi INTEGER NOT NULL,
        seller_hhi INTEGER NOT NULL,
        self_match_tx_count INTEGER NOT NULL,
        self_match_qty INTEGER NOT NULL,
        self_match_value REAL NOT NULL,
        large_block_value_pct REAL NOT NULL,
        payload_json TEXT NOT NULL,
        large_contracts_json TEXT NOT NULL,
        repeated_brokers_json TEXT NOT NULL,
        PRIMARY KEY (trading_date, symbol)
      );
      CREATE INDEX IF NOT EXISTS idx_fs_stock_sum_date_val ON floorsheet_stock_summaries(trading_date, total_value DESC);
      CREATE INDEX IF NOT EXISTS idx_fs_stock_sum_date_nas ON floorsheet_stock_summaries(trading_date, nas DESC);
      CREATE INDEX IF NOT EXISTS idx_fs_stock_sum_date_drs ON floorsheet_stock_summaries(trading_date, drs DESC);
      CREATE INDEX IF NOT EXISTS idx_fs_stock_sum_sym_date ON floorsheet_stock_summaries(symbol, trading_date);

      CREATE TABLE IF NOT EXISTS floorsheet_broker_summaries (
        trading_date TEXT NOT NULL REFERENCES floorsheet_sessions(trading_date) ON DELETE CASCADE,
        broker_id TEXT NOT NULL,
        buy_qty INTEGER NOT NULL,
        buy_value REAL NOT NULL,
        sell_qty INTEGER NOT NULL,
        sell_value REAL NOT NULL,
        net_qty INTEGER NOT NULL,
        net_value REAL NOT NULL,
        total_turnover REAL NOT NULL,
        tx_count INTEGER NOT NULL,
        securities_traded_count INTEGER NOT NULL,
        self_match_tx_count INTEGER NOT NULL,
        self_match_qty INTEGER NOT NULL,
        self_match_value REAL NOT NULL,
        matched_turnover_pct REAL NOT NULL,
        positions_json TEXT NOT NULL,
        top_bought_json TEXT NOT NULL,
        top_sold_json TEXT NOT NULL,
        PRIMARY KEY (trading_date, broker_id)
      );
      CREATE INDEX IF NOT EXISTS idx_fs_broker_sum_date_net ON floorsheet_broker_summaries(trading_date, net_value DESC);
      CREATE INDEX IF NOT EXISTS idx_fs_broker_sum_id_date ON floorsheet_broker_summaries(broker_id, trading_date);

      CREATE TABLE IF NOT EXISTS floorsheet_collection_logs (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        trading_date TEXT,
        rows_saved INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        message TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_fs_logs_ts ON floorsheet_collection_logs(timestamp DESC);

      CREATE TABLE IF NOT EXISTS floorsheet_alerts (
        id TEXT PRIMARY KEY,
        alert_type TEXT NOT NULL,
        trading_date TEXT NOT NULL,
        symbol TEXT,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_fs_alerts_type_date ON floorsheet_alerts(alert_type, trading_date DESC);

      CREATE TABLE IF NOT EXISTS phase2_market_memory (
        memory_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS financial_snapshots (
        symbol TEXT PRIMARY KEY,
        company_name TEXT NOT NULL,
        sector TEXT NOT NULL,
        company_id TEXT NOT NULL,
        scraped_at TEXT NOT NULL,
        source_url TEXT NOT NULL,
        periods_json TEXT NOT NULL,
        tabs_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS fundamental_ledgers (
        symbol TEXT PRIMARY KEY,
        company_name TEXT NOT NULL,
        sector TEXT NOT NULL,
        sector_group TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        official_sources_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS fundamental_statements (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL REFERENCES fundamental_ledgers(symbol) ON DELETE CASCADE,
        fiscal_year TEXT NOT NULL,
        quarter TEXT NOT NULL,
        period_label TEXT NOT NULL,
        sort_key INTEGER NOT NULL,
        publication_date TEXT,
        collection_date TEXT NOT NULL,
        data_source TEXT NOT NULL,
        source_url TEXT,
        validation_status TEXT NOT NULL,
        eps REAL,
        net_profit REAL,
        revenue REAL,
        operating_profit REAL,
        roe_pct REAL,
        roa_pct REAL,
        bvps REAL,
        net_worth REAL,
        total_assets REAL,
        debt_to_equity REAL,
        npl_pct REAL,
        car_pct REAL,
        payload_json TEXT NOT NULL,
        UNIQUE (symbol, fiscal_year, quarter)
      );
      CREATE INDEX IF NOT EXISTS idx_fund_stmt_sym_sort ON fundamental_statements(symbol, sort_key DESC);
      CREATE INDEX IF NOT EXISTS idx_fund_stmt_fy_q ON fundamental_statements(fiscal_year, quarter);

      CREATE TABLE IF NOT EXISTS fundamental_monitor_state (
        state_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS regulatory_notices (
        id TEXT PRIMARY KEY,
        agency TEXT NOT NULL,
        title TEXT NOT NULL,
        published_date TEXT,
        summary TEXT NOT NULL,
        url TEXT,
        symbols_json TEXT NOT NULL,
        impact TEXT NOT NULL,
        retrieved_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reg_notices_agency_date ON regulatory_notices(agency, published_date DESC);

      CREATE TABLE IF NOT EXISTS regulatory_company_kb (
        symbol TEXT PRIMARY KEY,
        company_name TEXT NOT NULL,
        sector TEXT NOT NULL,
        sector_group TEXT NOT NULL,
        rating_grade TEXT,
        regulatory_standing TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS corporate_actions (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        company_name TEXT NOT NULL,
        fiscal_year TEXT,
        action_type TEXT NOT NULL,
        book_closure_date TEXT,
        announcement_date TEXT,
        headline TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_corp_actions_sym ON corporate_actions(symbol, book_closure_date DESC);

      CREATE TABLE IF NOT EXISTS lock_in_events (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        company_name TEXT NOT NULL,
        unlock_date TEXT NOT NULL,
        category TEXT NOT NULL,
        headline TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_lock_in_sym_date ON lock_in_events(symbol, unlock_date);

      CREATE TABLE IF NOT EXISTS company_intel_snapshots (
        symbol TEXT PRIMARY KEY,
        share_sansar_json TEXT,
        articles_cache_json TEXT,
        nepse_alpha_json TEXT,
        distilled_json TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS knowledge_archive_manifest (
        doc_id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        doc_type TEXT NOT NULL,
        title TEXT NOT NULL,
        source_url TEXT,
        sha256 TEXT,
        archived_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ka_manifest_sym ON knowledge_archive_manifest(symbol, doc_type);

      CREATE TABLE IF NOT EXISTS knowledge_archive_misc (
        store_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS valuation_company_metadata (
        symbol TEXT PRIMARY KEY,
        company_name TEXT NOT NULL,
        sector TEXT NOT NULL,
        sector_group TEXT NOT NULL,
        latest_available_fy TEXT,
        updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS valuation_fy_records (
        symbol TEXT NOT NULL,
        fiscal_year TEXT NOT NULL,
        fy_slug TEXT NOT NULL,
        summary_json TEXT,
        valuation_json TEXT,
        statements_json TEXT,
        intelligence_json TEXT,
        sources_json TEXT,
        markdown_note TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (symbol, fiscal_year)
      );
      CREATE INDEX IF NOT EXISTS idx_val_fy_slug ON valuation_fy_records(symbol, fy_slug);

      CREATE TABLE IF NOT EXISTS valuation_history (
        symbol TEXT NOT NULL,
        snapshot_id TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (symbol, snapshot_id)
      );

      CREATE TABLE IF NOT EXISTS valuation_registry_state (
        state_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS regulatory_archive_docs (
        doc_id TEXT PRIMARY KEY,
        agency_code TEXT NOT NULL,
        published_date_ad TEXT,
        market_impact_score REAL,
        title TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reg_arch_docs_date ON regulatory_archive_docs(published_date_ad DESC, agency_code);

      CREATE TABLE IF NOT EXISTS regulatory_daily_reports (
        report_date TEXT PRIMARY KEY,
        generated_at TEXT NOT NULL,
        headline TEXT,
        markdown_content TEXT,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS regulatory_run_history (
        run_id TEXT PRIMARY KEY,
        report_date TEXT NOT NULL,
        started_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reg_run_hist_date ON regulatory_run_history(report_date DESC, started_at DESC);

      CREATE TABLE IF NOT EXISTS intraday_ticks (
        trading_date TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        nepse_index REAL,
        total_turnover REAL NOT NULL,
        total_volume INTEGER NOT NULL,
        total_transactions INTEGER NOT NULL,
        advancers INTEGER NOT NULL,
        decliners INTEGER NOT NULL,
        unchanged INTEGER NOT NULL,
        stocks_json TEXT NOT NULL,
        PRIMARY KEY (trading_date, timestamp)
      );
      CREATE INDEX IF NOT EXISTS idx_intraday_ticks_date_ts ON intraday_ticks(trading_date, timestamp);

      CREATE TABLE IF NOT EXISTS intraday_kv_state (
        state_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paper_trading_accounts (
        account_id TEXT PRIMARY KEY,
        starting_capital_npr REAL NOT NULL,
        cash_balance_npr REAL NOT NULL,
        risk_config_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paper_open_positions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES paper_trading_accounts(account_id) ON DELETE CASCADE,
        symbol TEXT NOT NULL,
        shares INTEGER NOT NULL,
        entry_price REAL NOT NULL,
        opened_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_paper_open_acc ON paper_open_positions(account_id, symbol);

      CREATE TABLE IF NOT EXISTS paper_closed_trades (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES paper_trading_accounts(account_id) ON DELETE CASCADE,
        symbol TEXT NOT NULL,
        shares INTEGER NOT NULL,
        entry_price REAL NOT NULL,
        exit_price REAL NOT NULL,
        net_pnl_npr REAL NOT NULL,
        closed_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_paper_closed_acc ON paper_closed_trades(account_id, closed_at DESC);

      CREATE TABLE IF NOT EXISTS paper_equity_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL REFERENCES paper_trading_accounts(account_id) ON DELETE CASCADE,
        timestamp TEXT NOT NULL,
        equity_npr REAL NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_paper_eq_acc_ts ON paper_equity_history(account_id, id DESC);

      CREATE TABLE IF NOT EXISTS live_signal_ledger (
        id TEXT PRIMARY KEY,
        trading_date TEXT NOT NULL,
        symbol TEXT NOT NULL,
        category TEXT NOT NULL,
        entry_price REAL NOT NULL,
        score REAL NOT NULL,
        timestamp TEXT NOT NULL,
        UNIQUE (trading_date, symbol, category)
      );
      CREATE INDEX IF NOT EXISTS idx_live_signal_date ON live_signal_ledger(trading_date DESC, timestamp DESC);

      CREATE TABLE IF NOT EXISTS fundamental_audits (
        symbol TEXT PRIMARY KEY,
        retrieved_at TEXT NOT NULL,
        verdict TEXT,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS macro_snapshots (
        snapshot_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS research_ai_cache (
        cache_key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        symbol TEXT,
        searched_date TEXT,
        expires_at INTEGER NOT NULL,
        saved_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_research_cache_kind_sym ON research_ai_cache(kind, symbol, saved_at DESC);

      CREATE TABLE IF NOT EXISTS scheduler_state (
        state_key TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        last_kb_crawl_date TEXT,
        last_github_push_date TEXT,
        last_github_push_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scheduler_logs (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        trading_date TEXT,
        rows_saved INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        message TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_scheduler_logs_ts ON scheduler_logs(timestamp DESC);
    `);
  },
};
