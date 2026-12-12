import type { MigrationDefinition } from '../types.ts';

export const migration003Phase5UnifiedSchema: MigrationDefinition = {
  version: 3,
  name: 'phase5_unified_archive_schema',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS phase5_companies (
        symbol TEXT PRIMARY KEY,
        company_name TEXT NOT NULL,
        sector TEXT NOT NULL,
        sector_group TEXT NOT NULL,
        listed_status TEXT NOT NULL DEFAULT 'Active',
        earliest_record_date TEXT,
        latest_record_date TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS phase5_company_aliases (
        alias_normalized TEXT PRIMARY KEY,
        alias_raw TEXT NOT NULL,
        symbol TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 1.0,
        source TEXT NOT NULL,
        verified_by_human INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_p5_alias_symbol ON phase5_company_aliases(symbol);

      CREATE TABLE IF NOT EXISTS phase5_source_documents (
        doc_id TEXT PRIMARY KEY,
        source_portal TEXT NOT NULL,
        category TEXT NOT NULL,
        symbol TEXT,
        company_name TEXT,
        match_confidence REAL NOT NULL DEFAULT 0,
        match_status TEXT NOT NULL,
        source_url TEXT NOT NULL,
        title TEXT NOT NULL,
        published_date_ad TEXT,
        fiscal_year TEXT,
        quarter TEXT,
        content_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        raw_file_path TEXT,
        extracted_text_path TEXT,
        extracted_table_path TEXT,
        attachment_urls_json TEXT NOT NULL DEFAULT '[]',
        version_number INTEGER NOT NULL DEFAULT 1,
        first_seen_at TEXT NOT NULL,
        last_checked_at TEXT NOT NULL,
        last_changed_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_p5_sdoc_symbol ON phase5_source_documents(symbol);
      CREATE INDEX IF NOT EXISTS idx_p5_sdoc_url ON phase5_source_documents(source_url);
      CREATE INDEX IF NOT EXISTS idx_p5_sdoc_portal ON phase5_source_documents(source_portal);

      CREATE TABLE IF NOT EXISTS phase5_document_versions (
        version_id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        version_number INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        snapshot_path TEXT,
        change_summary TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_p5_dver_doc ON phase5_document_versions(doc_id);

      CREATE TABLE IF NOT EXISTS phase5_company_news (
        news_id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        source_portal TEXT NOT NULL,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        published_date_ad TEXT,
        source_url TEXT NOT NULL,
        summary TEXT NOT NULL,
        provenance TEXT NOT NULL,
        importance_score INTEGER NOT NULL DEFAULT 50,
        sentiment_bias TEXT NOT NULL DEFAULT 'Neutral',
        tags_json TEXT NOT NULL DEFAULT '[]',
        attachment_urls_json TEXT NOT NULL DEFAULT '[]',
        content_hash TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_p5_news_symbol ON phase5_company_news(symbol);
      CREATE INDEX IF NOT EXISTS idx_p5_news_date ON phase5_company_news(published_date_ad);

      CREATE TABLE IF NOT EXISTS phase5_financial_statements (
        statement_id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        source_portal TEXT NOT NULL,
        fiscal_year TEXT NOT NULL,
        quarter TEXT NOT NULL,
        period_label TEXT NOT NULL,
        statement_scope TEXT NOT NULL DEFAULT 'Unknown',
        period_basis TEXT NOT NULL DEFAULT 'Unknown',
        extraction_method TEXT NOT NULL DEFAULT 'Reported',
        restated INTEGER NOT NULL DEFAULT 0,
        version_number INTEGER NOT NULL DEFAULT 1,
        publication_date TEXT,
        source_url TEXT,
        content_hash TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        notes_json TEXT NOT NULL DEFAULT '[]',
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_p5_fstmt_symbol ON phase5_financial_statements(symbol);

      CREATE TABLE IF NOT EXISTS phase5_corporate_actions (
        action_id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        source_portal TEXT NOT NULL,
        action_type TEXT NOT NULL,
        fiscal_year TEXT,
        announced_date_ad TEXT,
        book_closure_date_ad TEXT,
        meeting_date_ad TEXT,
        bonus_pct REAL,
        cash_pct REAL,
        right_ratio_pct REAL,
        issue_units REAL,
        headline TEXT NOT NULL,
        source_url TEXT,
        provenance TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_p5_cact_symbol ON phase5_corporate_actions(symbol);

      CREATE TABLE IF NOT EXISTS phase5_knowledge_facts (
        fact_id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        topic TEXT NOT NULL,
        statement TEXT NOT NULL,
        provenance TEXT NOT NULL,
        confidence INTEGER NOT NULL DEFAULT 75,
        source_portal TEXT NOT NULL,
        source_url TEXT,
        doc_id TEXT,
        as_of_date TEXT,
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_p5_kfact_symbol ON phase5_knowledge_facts(symbol);

      CREATE TABLE IF NOT EXISTS phase5_unmatched_queue (
        queue_id TEXT PRIMARY KEY,
        source_portal TEXT NOT NULL,
        category TEXT NOT NULL,
        source_url TEXT NOT NULL,
        title TEXT NOT NULL,
        detected_company_name TEXT,
        candidate_symbols_json TEXT NOT NULL DEFAULT '[]',
        reason TEXT NOT NULL,
        published_date_ad TEXT,
        excerpt TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        resolved_symbol TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_p5_unmatched_status ON phase5_unmatched_queue(status);

      CREATE TABLE IF NOT EXISTS phase5_collection_runs (
        run_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        trigger TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        sources_attempted_json TEXT NOT NULL,
        documents_discovered INTEGER NOT NULL DEFAULT 0,
        documents_archived INTEGER NOT NULL DEFAULT 0,
        documents_updated INTEGER NOT NULL DEFAULT 0,
        documents_skipped_unchanged INTEGER NOT NULL DEFAULT 0,
        unmatched_queued INTEGER NOT NULL DEFAULT 0,
        failures_count INTEGER NOT NULL DEFAULT 0,
        source_stats_json TEXT NOT NULL DEFAULT '{}',
        notes_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS phase5_source_cursors (
        cursor_key TEXT PRIMARY KEY,
        source_portal TEXT NOT NULL,
        section TEXT NOT NULL,
        last_page INTEGER NOT NULL DEFAULT 0,
        last_url TEXT,
        completed INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS phase5_source_health (
        source_portal TEXT PRIMARY KEY,
        base_url TEXT NOT NULL,
        last_run_at TEXT,
        last_success_at TEXT,
        status TEXT NOT NULL DEFAULT 'Idle',
        total_documents INTEGER NOT NULL DEFAULT 0,
        total_failures INTEGER NOT NULL DEFAULT 0,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        backoff_until TEXT,
        last_http_status INTEGER,
        last_error TEXT,
        cursor_page INTEGER NOT NULL DEFAULT 0,
        cursor_completed INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS phase5_event_studies (
        study_id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        event_category TEXT NOT NULL,
        title TEXT NOT NULL,
        event_date_ad TEXT NOT NULL,
        baseline_anchor_date TEXT,
        first_reaction_session TEXT,
        source_portal TEXT NOT NULL,
        source_url TEXT,
        horizons_json TEXT NOT NULL,
        strictly_causal_verified INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_p5_estudy_symbol ON phase5_event_studies(symbol);

      CREATE TABLE IF NOT EXISTS phase5_sync_watermarks (
        entity_key TEXT PRIMARY KEY,
        mtime_ms REAL NOT NULL,
        synced_at TEXT NOT NULL
      );
    `);
  },
};
