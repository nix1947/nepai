import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CompanyIntelDetailResponse,
  SectorGroup,
} from '../../src/types/fundamental.ts';
import type {
  Phase5AliasRecord,
  Phase5ArchiveDashboardResponse,
  Phase5CollectionRun,
  Phase5CompanyRecord,
  Phase5CorporateActionRecord,
  Phase5DocumentCategory,
  Phase5DocumentStatus,
  Phase5DocumentVersion,
  Phase5EventStudyRecord,
  Phase5FinancialStatement,
  Phase5KnowledgeFact,
  Phase5NewsItem,
  Phase5ProvenanceLevel,
  Phase5SourceDocument,
  Phase5SourceHealth,
  Phase5SourcePortal,
  Phase5UnmatchedQueueItem,
} from '../../src/types/phase5.ts';
import type {
  CompanyLedgerFile,
  FundamentalVault,
} from '../fundamental/fundamentalVault.ts';
import { classifySectorGroup } from '../fundamental/nepalCalendar.ts';
import type { RegulatoryKnowledgeBase } from '../fundamental/regulatoryKnowledgeBase.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';

export function sha256Text(text: string | Buffer): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function sanitizeSymbolForPath(raw: string): string {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._-]/g, '');
  if (!clean || clean.length > 20 || clean.includes('..')) {
    throw new Error(`Unsafe or invalid symbol: ${raw}`);
  }
  return clean;
}

export function resolveSafeArchivePath(rootDir: string, ...segments: string[]): string {
  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, ...segments);
  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path traversal rejected outside ${resolvedRoot}`);
  }
  return candidate;
}

const PORTAL_META: Record<Phase5SourcePortal, string> = {
  nepsealpha: 'https://www.nepsealpha.com/',
  sharesansar: 'https://www.sharesansar.com/',
  merolagani: 'https://merolagani.com/',
};

export class Phase5ArchiveStore {
  public readonly dataDir: string;
  public readonly archiveRootDir: string;
  public readonly sqliteDbPath: string;
  private db: DatabaseSync | null = null;
  private initialized = false;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.archiveRootDir = resolveSafeArchivePath(this.dataDir, 'phase5-archive');
    this.sqliteDbPath = resolveSafeArchivePath(this.archiveRootDir, 'phase5-intel.sqlite');
  }

  public init(): void {
    if (this.initialized && this.db) return;

    const baseDirs = [
      this.archiveRootDir,
      resolveSafeArchivePath(this.archiveRootDir, 'sources', 'nepsealpha'),
      resolveSafeArchivePath(this.archiveRootDir, 'sources', 'sharesansar'),
      resolveSafeArchivePath(this.archiveRootDir, 'sources', 'merolagani'),
      resolveSafeArchivePath(this.archiveRootDir, 'companies'),
      resolveSafeArchivePath(this.archiveRootDir, 'original_documents'),
      resolveSafeArchivePath(this.archiveRootDir, 'extracted_tables'),
      resolveSafeArchivePath(this.archiveRootDir, 'extracted_text'),
      resolveSafeArchivePath(this.archiveRootDir, 'metadata'),
      resolveSafeArchivePath(this.archiveRootDir, 'processing_logs'),
      resolveSafeArchivePath(this.archiveRootDir, 'collection_reports'),
    ];
    for (const dir of baseDirs) {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    }

    const db = new DatabaseSync(this.sqliteDbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 15000;

      CREATE TABLE IF NOT EXISTS companies (
        symbol TEXT PRIMARY KEY,
        company_name TEXT NOT NULL,
        sector TEXT NOT NULL,
        sector_group TEXT NOT NULL,
        listed_status TEXT NOT NULL DEFAULT 'Active',
        earliest_record_date TEXT,
        latest_record_date TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS company_aliases (
        alias_normalized TEXT PRIMARY KEY,
        alias_raw TEXT NOT NULL,
        symbol TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 1.0,
        source TEXT NOT NULL,
        verified_by_human INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_alias_symbol ON company_aliases(symbol);

      CREATE TABLE IF NOT EXISTS source_documents (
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
      CREATE INDEX IF NOT EXISTS idx_sdoc_symbol ON source_documents(symbol);
      CREATE INDEX IF NOT EXISTS idx_sdoc_url ON source_documents(source_url);
      CREATE INDEX IF NOT EXISTS idx_sdoc_portal ON source_documents(source_portal);

      CREATE TABLE IF NOT EXISTS document_versions (
        version_id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        version_number INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        snapshot_path TEXT,
        change_summary TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dver_doc ON document_versions(doc_id);

      CREATE TABLE IF NOT EXISTS company_news (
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
      CREATE INDEX IF NOT EXISTS idx_news_symbol ON company_news(symbol);
      CREATE INDEX IF NOT EXISTS idx_news_date ON company_news(published_date_ad);

      CREATE TABLE IF NOT EXISTS financial_statements (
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
      CREATE INDEX IF NOT EXISTS idx_fstmt_symbol ON financial_statements(symbol);

      CREATE TABLE IF NOT EXISTS corporate_actions (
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
      CREATE INDEX IF NOT EXISTS idx_cact_symbol ON corporate_actions(symbol);

      CREATE TABLE IF NOT EXISTS knowledge_facts (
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
      CREATE INDEX IF NOT EXISTS idx_kfact_symbol ON knowledge_facts(symbol);

      CREATE TABLE IF NOT EXISTS unmatched_queue (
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
      CREATE INDEX IF NOT EXISTS idx_unmatched_status ON unmatched_queue(status);

      CREATE TABLE IF NOT EXISTS collection_runs (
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

      CREATE TABLE IF NOT EXISTS source_cursors (
        cursor_key TEXT PRIMARY KEY,
        source_portal TEXT NOT NULL,
        section TEXT NOT NULL,
        last_page INTEGER NOT NULL DEFAULT 0,
        last_url TEXT,
        completed INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS source_health (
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

      CREATE TABLE IF NOT EXISTS event_studies (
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
      CREATE INDEX IF NOT EXISTS idx_estudy_symbol ON event_studies(symbol);

      CREATE TABLE IF NOT EXISTS sync_watermarks (
        entity_key TEXT PRIMARY KEY,
        mtime_ms REAL NOT NULL,
        synced_at TEXT NOT NULL
      );
    `);

    const insertHealth = db.prepare(`
      INSERT OR IGNORE INTO source_health (source_portal, base_url, status)
      VALUES (?, ?, 'Idle')
    `);
    for (const [portal, baseUrl] of Object.entries(PORTAL_META)) {
      insertHealth.run(portal, baseUrl);
    }

    // Recover any collection runs left in 'running' state by an interrupted server restart
    db.prepare(
      `UPDATE collection_runs
       SET status = 'partial', finished_at = COALESCE(finished_at, ?)
       WHERE status = 'running'`
    ).run(new Date().toISOString());

    this.db = db;
    this.initialized = true;
  }

  private getDb(): DatabaseSync {
    this.init();
    return this.db!;
  }

  public close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
      this.initialized = false;
    }
  }

  public ensureCompanyFolders(symbol: string): string {
    const clean = sanitizeSymbolForPath(symbol);
    const companyRoot = resolveSafeArchivePath(this.archiveRootDir, 'companies', clean);
    const subdirs = [
      'news',
      'financial_statements',
      'annual_reports',
      'quarterly_reports',
      'agm',
      'dividends',
      'corporate_actions',
      'ipo_fpo',
      'announcements',
      'extracted_data',
      'historical_versions',
    ];
    if (!fs.existsSync(companyRoot)) fs.mkdirSync(companyRoot, { recursive: true });
    for (const sub of subdirs) {
      const p = resolveSafeArchivePath(companyRoot, sub);
      if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
    }
    return companyRoot;
  }

  public upsertCompany(params: {
    symbol: string;
    companyName: string;
    sector?: string;
    sectorGroup?: SectorGroup;
    listedStatus?: string;
    recordDate?: string | null;
  }): void {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(params.symbol);
    const sector = params.sector || getNepseSector(sym, params.companyName);
    const sectorGroup = params.sectorGroup || classifySectorGroup(sector, params.companyName, sym).sectorGroup;
    const now = new Date().toISOString();

    const existing = db
      .prepare('SELECT earliest_record_date, latest_record_date FROM companies WHERE symbol = ?')
      .get(sym) as { earliest_record_date: string | null; latest_record_date: string | null } | undefined;

    let earliest = existing?.earliest_record_date ?? null;
    let latest = existing?.latest_record_date ?? null;
    if (params.recordDate && /^\d{4}-\d{2}-\d{2}/.test(params.recordDate)) {
      const d = params.recordDate.slice(0, 10);
      if (!earliest || d < earliest) earliest = d;
      if (!latest || d > latest) latest = d;
    }

    db.prepare(`
      INSERT INTO companies (
        symbol, company_name, sector, sector_group, listed_status,
        earliest_record_date, latest_record_date, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET
        company_name = CASE WHEN length(excluded.company_name) > length(companies.company_name) OR companies.company_name = companies.symbol THEN excluded.company_name ELSE companies.company_name END,
        sector = CASE WHEN excluded.sector != 'Unclassified' THEN excluded.sector ELSE companies.sector END,
        sector_group = CASE WHEN excluded.sector_group != 'Others' THEN excluded.sector_group ELSE companies.sector_group END,
        earliest_record_date = excluded.earliest_record_date,
        latest_record_date = excluded.latest_record_date,
        updated_at = excluded.updated_at
    `).run(sym, params.companyName || sym, sector, sectorGroup, params.listedStatus || 'Active', earliest, latest, now);
  }

  public upsertAlias(alias: Phase5AliasRecord): void {
    const db = this.getDb();
    db.prepare(`
      INSERT INTO company_aliases (
        alias_normalized, alias_raw, symbol, confidence, source, verified_by_human, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(alias_normalized) DO UPDATE SET
        symbol = CASE WHEN excluded.verified_by_human >= company_aliases.verified_by_human AND excluded.confidence >= company_aliases.confidence THEN excluded.symbol ELSE company_aliases.symbol END,
        confidence = MAX(company_aliases.confidence, excluded.confidence),
        verified_by_human = MAX(company_aliases.verified_by_human, excluded.verified_by_human)
    `).run(
      alias.aliasNormalized,
      alias.aliasRaw,
      sanitizeSymbolForPath(alias.symbol),
      alias.confidence,
      alias.source,
      alias.verifiedByHuman ? 1 : 0,
      alias.createdAt
    );
  }

  public getAllAliases(): Phase5AliasRecord[] {
    const db = this.getDb();
    const rows = db
      .prepare('SELECT alias_normalized, alias_raw, symbol, confidence, source, verified_by_human, created_at FROM company_aliases')
      .all() as Array<{
      alias_normalized: string;
      alias_raw: string;
      symbol: string;
      confidence: number;
      source: string;
      verified_by_human: number;
      created_at: string;
    }>;
    return rows.map((r) => ({
      aliasNormalized: r.alias_normalized,
      aliasRaw: r.alias_raw,
      symbol: r.symbol,
      confidence: r.confidence,
      source: r.source,
      verifiedByHuman: Boolean(r.verified_by_human),
      createdAt: r.created_at,
    }));
  }

  /**
   * Archives a raw document and maintains immutable SHA-256 version history.
   * Never overwrites or deletes historical snapshots when content changes.
   */
  public upsertSourceDocumentWithVersioning(params: {
    sourcePortal: Phase5SourcePortal;
    category: Phase5DocumentCategory;
    symbol: string | null;
    companyName: string | null;
    matchConfidence: number;
    matchStatus: 'matched' | 'unmatched_review' | 'multi_company';
    sourceUrl: string;
    title: string;
    publishedDateAd: string | null;
    fiscalYear?: string | null;
    quarter?: Phase5SourceDocument['quarter'];
    rawContent: string | Buffer;
    rawExtension: 'html' | 'json' | 'pdf' | 'txt';
    extractedText?: string | null;
    extractedTablesJson?: unknown;
    attachmentUrls?: string[];
    status?: Phase5DocumentStatus;
    changeReason?: string;
  }): { doc: Phase5SourceDocument; outcome: 'inserted' | 'updated_version' | 'unchanged' } {
    const db = this.getDb();
    const now = new Date().toISOString();
    const docId = sha256Text(`${params.sourcePortal}::${params.sourceUrl}`).slice(0, 24);
    const contentHash = sha256Text(params.rawContent);
    const cleanSymbol = params.symbol ? sanitizeSymbolForPath(params.symbol) : null;

    if (cleanSymbol) {
      this.ensureCompanyFolders(cleanSymbol);
      this.upsertCompany({
        symbol: cleanSymbol,
        companyName: params.companyName || cleanSymbol,
        recordDate: params.publishedDateAd,
      });
    }

    const existing = db
      .prepare('SELECT * FROM source_documents WHERE doc_id = ?')
      .get(docId) as
      | {
          doc_id: string;
          content_hash: string;
          status: Phase5DocumentStatus;
          version_number: number;
          raw_file_path: string | null;
          extracted_text_path: string | null;
          extracted_table_path: string | null;
          first_seen_at: string;
          last_changed_at: string;
        }
      | undefined;

    const targetStatus: Phase5DocumentStatus = params.status || 'active';

    if (existing && existing.content_hash === contentHash && existing.status === targetStatus) {
      db.prepare('UPDATE source_documents SET last_checked_at = ? WHERE doc_id = ?').run(now, docId);
      const updated = this.getSourceDocumentById(docId)!;
      return { doc: updated, outcome: 'unchanged' };
    }

    const nextVersion = existing ? existing.version_number + 1 : 1;
    const categoryFolder =
      params.category === 'annual_report'
        ? 'annual_reports'
        : params.category === 'quarterly_report'
          ? 'quarterly_reports'
          : params.category === 'financial_statement'
            ? 'financial_statements'
            : params.category === 'dividend'
              ? 'dividends'
              : params.category === 'agm'
                ? 'agm'
                : params.category === 'corporate_action'
                  ? 'corporate_actions'
                  : params.category === 'ipo_fpo' || params.category === 'debenture_bond'
                    ? 'ipo_fpo'
                    : params.category === 'news'
                      ? 'news'
                      : 'announcements';

    const slug = `${docId}_v${nextVersion}_${contentHash.slice(0, 8)}`;
    const rawFilePath = cleanSymbol
      ? resolveSafeArchivePath(
          this.archiveRootDir,
          'companies',
          cleanSymbol,
          categoryFolder,
          `${slug}.${params.rawExtension}`
        )
      : resolveSafeArchivePath(
          this.archiveRootDir,
          'original_documents',
          `${params.sourcePortal}_${slug}.${params.rawExtension}`
        );
    fs.writeFileSync(rawFilePath, params.rawContent);

    // If updating existing, preserve immutable pointer in company historical_versions/
    if (existing && cleanSymbol) {
      const histCopyPath = resolveSafeArchivePath(
        this.archiveRootDir,
        'companies',
        cleanSymbol,
        'historical_versions',
        `${docId}_v${existing.version_number}_${existing.content_hash.slice(0, 8)}.meta.json`
      );
      if (!fs.existsSync(histCopyPath)) {
        fs.writeFileSync(
          histCopyPath,
          JSON.stringify(
            {
              docId,
              supersededVersion: existing.version_number,
              previousHash: existing.content_hash,
              previousRawPath: existing.raw_file_path,
              recordedAt: now,
              reason: params.changeReason || 'Content hash changed during subsequent crawl',
            },
            null,
            2
          )
        );
      }
    }

    let extractedTextPath: string | null = existing?.extracted_text_path ?? null;
    if (params.extractedText && params.extractedText.trim()) {
      extractedTextPath = resolveSafeArchivePath(
        this.archiveRootDir,
        'extracted_text',
        `${slug}.txt`
      );
      fs.writeFileSync(extractedTextPath, params.extractedText, 'utf8');
    }

    let extractedTablePath: string | null = existing?.extracted_table_path ?? null;
    if (params.extractedTablesJson !== undefined && params.extractedTablesJson !== null) {
      extractedTablePath = resolveSafeArchivePath(
        this.archiveRootDir,
        'extracted_tables',
        `${slug}.json`
      );
      fs.writeFileSync(extractedTablePath, JSON.stringify(params.extractedTablesJson, null, 2), 'utf8');
    }

    const relRaw = path.relative(this.dataDir, rawFilePath);
    const relText = extractedTextPath ? path.relative(this.dataDir, extractedTextPath) : null;
    const relTable = extractedTablePath ? path.relative(this.dataDir, extractedTablePath) : null;

    db.prepare(`
      INSERT INTO source_documents (
        doc_id, source_portal, category, symbol, company_name, match_confidence, match_status,
        source_url, title, published_date_ad, fiscal_year, quarter, content_hash, status,
        raw_file_path, extracted_text_path, extracted_table_path, attachment_urls_json,
        version_number, first_seen_at, last_checked_at, last_changed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(doc_id) DO UPDATE SET
        symbol = COALESCE(excluded.symbol, source_documents.symbol),
        company_name = COALESCE(excluded.company_name, source_documents.company_name),
        match_confidence = MAX(source_documents.match_confidence, excluded.match_confidence),
        match_status = excluded.match_status,
        title = excluded.title,
        published_date_ad = COALESCE(excluded.published_date_ad, source_documents.published_date_ad),
        fiscal_year = COALESCE(excluded.fiscal_year, source_documents.fiscal_year),
        quarter = COALESCE(excluded.quarter, source_documents.quarter),
        content_hash = excluded.content_hash,
        status = excluded.status,
        raw_file_path = excluded.raw_file_path,
        extracted_text_path = COALESCE(excluded.extracted_text_path, source_documents.extracted_text_path),
        extracted_table_path = COALESCE(excluded.extracted_table_path, source_documents.extracted_table_path),
        attachment_urls_json = excluded.attachment_urls_json,
        version_number = excluded.version_number,
        last_checked_at = excluded.last_checked_at,
        last_changed_at = excluded.last_changed_at
    `).run(
      docId,
      params.sourcePortal,
      params.category,
      cleanSymbol ?? null,
      params.companyName ?? null,
      Number.isFinite(params.matchConfidence) ? params.matchConfidence : 0,
      params.matchStatus,
      params.sourceUrl,
      params.title || 'Untitled Document',
      params.publishedDateAd ?? null,
      params.fiscalYear ?? null,
      params.quarter ?? null,
      contentHash,
      targetStatus,
      relRaw,
      relText ?? null,
      relTable ?? null,
      JSON.stringify(params.attachmentUrls || []),
      nextVersion,
      existing?.first_seen_at || now,
      now,
      now
    );

    const versionId = `${docId}_v${nextVersion}`;
    db.prepare(`
      INSERT OR REPLACE INTO document_versions (
        version_id, doc_id, version_number, content_hash, status, snapshot_path, change_summary, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      versionId,
      docId,
      nextVersion,
      contentHash,
      targetStatus,
      relRaw,
      existing
        ? params.changeReason || `Version ${nextVersion} captured (previous hash ${existing.content_hash.slice(0, 8)})`
        : 'Initial immutable discovery snapshot',
      now
    );

    return {
      doc: this.getSourceDocumentById(docId)!,
      outcome: existing ? 'updated_version' : 'inserted',
    };
  }

  public markDocumentStatus(docId: string, status: Phase5DocumentStatus, reason: string): void {
    const db = this.getDb();
    const row = db.prepare('SELECT version_number, content_hash, raw_file_path FROM source_documents WHERE doc_id = ?').get(docId) as
      | { version_number: number; content_hash: string; raw_file_path: string | null }
      | undefined;
    if (!row) return;
    const now = new Date().toISOString();
    const nextVer = row.version_number + 1;
    db.prepare('UPDATE source_documents SET status = ?, version_number = ?, last_checked_at = ?, last_changed_at = ? WHERE doc_id = ?').run(
      status,
      nextVer,
      now,
      now,
      docId
    );
    db.prepare(`
      INSERT OR REPLACE INTO document_versions (
        version_id, doc_id, version_number, content_hash, status, snapshot_path, change_summary, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(`${docId}_v${nextVer}`, docId, nextVer, row.content_hash, status, row.raw_file_path, reason, now);
  }

  public getSourceDocumentById(docId: string): Phase5SourceDocument | null {
    const db = this.getDb();
    const r = db.prepare('SELECT * FROM source_documents WHERE doc_id = ?').get(docId) as Record<string, unknown> | undefined;
    return r ? this.mapSourceDocumentRow(r) : null;
  }

  public getDocumentVersions(docId: string): Phase5DocumentVersion[] {
    const db = this.getDb();
    const rows = db
      .prepare('SELECT * FROM document_versions WHERE doc_id = ? ORDER BY version_number DESC')
      .all(docId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      versionId: String(r.version_id),
      docId: String(r.doc_id),
      versionNumber: Number(r.version_number),
      contentHash: String(r.content_hash),
      status: String(r.status) as Phase5DocumentStatus,
      snapshotPath: r.snapshot_path ? String(r.snapshot_path) : null,
      changeSummary: String(r.change_summary),
      recordedAt: String(r.recorded_at),
    }));
  }

  private mapSourceDocumentRow(r: Record<string, unknown>): Phase5SourceDocument {
    let attachmentUrls: string[] = [];
    try {
      attachmentUrls = JSON.parse(String(r.attachment_urls_json || '[]'));
    } catch {
      attachmentUrls = [];
    }
    return {
      docId: String(r.doc_id),
      sourcePortal: String(r.source_portal) as Phase5SourcePortal,
      category: String(r.category) as Phase5DocumentCategory,
      symbol: r.symbol ? String(r.symbol) : null,
      companyName: r.company_name ? String(r.company_name) : null,
      matchConfidence: Number(r.match_confidence ?? 0),
      matchStatus: String(r.match_status) as Phase5SourceDocument['matchStatus'],
      sourceUrl: String(r.source_url),
      title: String(r.title),
      publishedDateAd: r.published_date_ad ? String(r.published_date_ad) : null,
      fiscalYear: r.fiscal_year ? String(r.fiscal_year) : null,
      quarter: (r.quarter ? String(r.quarter) : null) as Phase5SourceDocument['quarter'],
      contentHash: String(r.content_hash),
      status: String(r.status) as Phase5DocumentStatus,
      rawFilePath: r.raw_file_path ? String(r.raw_file_path) : null,
      extractedTextPath: r.extracted_text_path ? String(r.extracted_text_path) : null,
      extractedTablePath: r.extracted_table_path ? String(r.extracted_table_path) : null,
      attachmentUrls,
      versionNumber: Number(r.version_number ?? 1),
      firstSeenAt: String(r.first_seen_at),
      lastCheckedAt: String(r.last_checked_at),
      lastChangedAt: String(r.last_changed_at),
    };
  }

  public upsertNewsItem(item: Omit<Phase5NewsItem, 'newsId' | 'recordedAt'> & { newsId?: string }): Phase5NewsItem {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(item.symbol);
    const newsId =
      item.newsId ||
      sha256Text(`${sym}::${item.sourcePortal}::${item.sourceUrl}::${item.title}`).slice(0, 24);
    const now = new Date().toISOString();

    this.upsertCompany({
      symbol: sym,
      companyName: sym,
      recordDate: item.publishedDateAd,
    });

    db.prepare(`
      INSERT INTO company_news (
        news_id, doc_id, symbol, source_portal, category, title, published_date_ad,
        source_url, summary, provenance, importance_score, sentiment_bias,
        tags_json, attachment_urls_json, content_hash, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(news_id) DO UPDATE SET
        summary = CASE WHEN length(excluded.summary) > length(company_news.summary) THEN excluded.summary ELSE company_news.summary END,
        published_date_ad = COALESCE(excluded.published_date_ad, company_news.published_date_ad),
        importance_score = MAX(company_news.importance_score, excluded.importance_score),
        sentiment_bias = excluded.sentiment_bias,
        tags_json = excluded.tags_json,
        attachment_urls_json = excluded.attachment_urls_json,
        content_hash = excluded.content_hash
    `).run(
      newsId,
      item.docId,
      sym,
      item.sourcePortal,
      item.category,
      item.title || 'Untitled',
      item.publishedDateAd ?? null,
      item.sourceUrl,
      item.summary ?? '',
      item.provenance,
      Number.isFinite(item.importanceScore) ? item.importanceScore : 50,
      item.sentimentBias || 'Neutral',
      JSON.stringify(item.tags || []),
      JSON.stringify(item.attachmentUrls || []),
      item.contentHash,
      now
    );

    return {
      ...item,
      symbol: sym,
      newsId,
      recordedAt: now,
    };
  }

  public upsertFinancialStatement(
    stmt: Omit<Phase5FinancialStatement, 'statementId' | 'versionNumber' | 'recordedAt'>
  ): Phase5FinancialStatement {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(stmt.symbol);
    const now = new Date().toISOString();
    const baseKey = `${sym}::${stmt.sourcePortal}::${stmt.fiscalYear}::${stmt.quarter}::${stmt.statementScope}::${stmt.periodBasis}`;
    const statementId = sha256Text(`${baseKey}::${stmt.contentHash}`).slice(0, 24);

    const priorCountRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM financial_statements WHERE symbol = ? AND fiscal_year = ? AND quarter = ? AND statement_scope = ?`
      )
      .get(sym, stmt.fiscalYear, stmt.quarter, stmt.statementScope) as { cnt: number };

    const existsExact = db
      .prepare('SELECT version_number FROM financial_statements WHERE statement_id = ?')
      .get(statementId) as { version_number: number } | undefined;

    const versionNumber = existsExact ? existsExact.version_number : (priorCountRow?.cnt || 0) + 1;
    const restated = stmt.restated || versionNumber > 1;

    this.upsertCompany({
      symbol: sym,
      companyName: sym,
      recordDate: stmt.publicationDate,
    });

    db.prepare(`
      INSERT INTO financial_statements (
        statement_id, symbol, source_portal, fiscal_year, quarter, period_label,
        statement_scope, period_basis, extraction_method, restated, version_number,
        publication_date, source_url, content_hash, metrics_json, notes_json, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(statement_id) DO UPDATE SET
        publication_date = COALESCE(excluded.publication_date, financial_statements.publication_date),
        source_url = COALESCE(excluded.source_url, financial_statements.source_url),
        metrics_json = excluded.metrics_json,
        notes_json = excluded.notes_json
    `).run(
      statementId,
      sym,
      stmt.sourcePortal,
      stmt.fiscalYear,
      stmt.quarter,
      stmt.periodLabel,
      stmt.statementScope,
      stmt.periodBasis,
      stmt.extractionMethod,
      restated ? 1 : 0,
      versionNumber,
      stmt.publicationDate ?? null,
      stmt.sourceUrl ?? null,
      stmt.contentHash,
      JSON.stringify(stmt.metricsJson || {}),
      JSON.stringify(stmt.notes || []),
      now
    );

    return {
      ...stmt,
      symbol: sym,
      statementId,
      restated,
      versionNumber,
      recordedAt: now,
    };
  }

  public upsertCorporateAction(
    act: Omit<Phase5CorporateActionRecord, 'actionId' | 'recordedAt'>
  ): Phase5CorporateActionRecord {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(act.symbol);
    const now = new Date().toISOString();
    const actionId = sha256Text(
      `${sym}::${act.sourcePortal}::${act.actionType}::${act.fiscalYear || ''}::${act.announcedDateAd || ''}::${act.headline.slice(0, 80)}`
    ).slice(0, 24);

    this.upsertCompany({
      symbol: sym,
      companyName: sym,
      recordDate: act.announcedDateAd || act.bookClosureDateAd || act.meetingDateAd,
    });

    db.prepare(`
      INSERT INTO corporate_actions (
        action_id, symbol, source_portal, action_type, fiscal_year,
        announced_date_ad, book_closure_date_ad, meeting_date_ad,
        bonus_pct, cash_pct, right_ratio_pct, issue_units,
        headline, source_url, provenance, content_hash, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(action_id) DO UPDATE SET
        book_closure_date_ad = COALESCE(excluded.book_closure_date_ad, corporate_actions.book_closure_date_ad),
        meeting_date_ad = COALESCE(excluded.meeting_date_ad, corporate_actions.meeting_date_ad),
        bonus_pct = COALESCE(excluded.bonus_pct, corporate_actions.bonus_pct),
        cash_pct = COALESCE(excluded.cash_pct, corporate_actions.cash_pct),
        right_ratio_pct = COALESCE(excluded.right_ratio_pct, corporate_actions.right_ratio_pct),
        issue_units = COALESCE(excluded.issue_units, corporate_actions.issue_units),
        source_url = COALESCE(excluded.source_url, corporate_actions.source_url)
    `).run(
      actionId,
      sym,
      act.sourcePortal,
      act.actionType,
      act.fiscalYear ?? null,
      act.announcedDateAd ?? null,
      act.bookClosureDateAd ?? null,
      act.meetingDateAd ?? null,
      act.bonusPct ?? null,
      act.cashPct ?? null,
      act.rightRatioPct ?? null,
      act.issueUnits ?? null,
      act.headline || act.actionType,
      act.sourceUrl ?? null,
      act.provenance,
      act.contentHash,
      now
    );

    return {
      ...act,
      symbol: sym,
      actionId,
      recordedAt: now,
    };
  }

  public upsertKnowledgeFact(
    fact: Omit<Phase5KnowledgeFact, 'factId' | 'recordedAt'>
  ): Phase5KnowledgeFact {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(fact.symbol);
    const now = new Date().toISOString();
    const factId = sha256Text(`${sym}::${fact.topic}::${fact.provenance}::${fact.statement}`).slice(0, 24);

    db.prepare(`
      INSERT INTO knowledge_facts (
        fact_id, symbol, topic, statement, provenance, confidence,
        source_portal, source_url, doc_id, as_of_date, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(fact_id) DO UPDATE SET
        confidence = MAX(knowledge_facts.confidence, excluded.confidence),
        as_of_date = COALESCE(excluded.as_of_date, knowledge_facts.as_of_date),
        source_url = COALESCE(excluded.source_url, knowledge_facts.source_url)
    `).run(
      factId,
      sym,
      fact.topic,
      fact.statement,
      fact.provenance,
      Number.isFinite(fact.confidence) ? fact.confidence : 75,
      fact.sourcePortal,
      fact.sourceUrl ?? null,
      fact.docId ?? null,
      fact.asOfDate ?? null,
      now
    );

    return {
      ...fact,
      symbol: sym,
      factId,
      recordedAt: now,
    };
  }

  public enqueueUnmatched(
    item: Omit<Phase5UnmatchedQueueItem, 'queueId' | 'status' | 'resolvedSymbol' | 'createdAt' | 'resolvedAt'>
  ): Phase5UnmatchedQueueItem {
    const db = this.getDb();
    const now = new Date().toISOString();
    const queueId = sha256Text(`${item.sourcePortal}::${item.sourceUrl}::${item.title}`).slice(0, 24);

    db.prepare(`
      INSERT INTO unmatched_queue (
        queue_id, source_portal, category, source_url, title, detected_company_name,
        candidate_symbols_json, reason, published_date_ad, excerpt, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      ON CONFLICT(queue_id) DO UPDATE SET
        candidate_symbols_json = excluded.candidate_symbols_json,
        excerpt = excluded.excerpt
    `).run(
      queueId,
      item.sourcePortal,
      item.category,
      item.sourceUrl,
      item.title,
      item.detectedCompanyName,
      JSON.stringify(item.candidateSymbols || []),
      item.reason,
      item.publishedDateAd,
      item.excerpt.slice(0, 1200),
      now
    );

    return {
      ...item,
      queueId,
      status: 'pending',
      resolvedSymbol: null,
      createdAt: now,
      resolvedAt: null,
    };
  }

  public resolveUnmatchedItem(
    queueId: string,
    symbol: string | null,
    action: 'resolved' | 'ignored',
    saveAlias = true
  ): Phase5UnmatchedQueueItem | null {
    const db = this.getDb();
    const row = db.prepare('SELECT * FROM unmatched_queue WHERE queue_id = ?').get(queueId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;

    const now = new Date().toISOString();
    const cleanSymbol = action === 'resolved' && symbol ? sanitizeSymbolForPath(symbol) : null;

    db.prepare('UPDATE unmatched_queue SET status = ?, resolved_symbol = ?, resolved_at = ? WHERE queue_id = ?').run(
      action,
      cleanSymbol,
      now,
      queueId
    );

    if (cleanSymbol) {
      const detected = row.detected_company_name ? String(row.detected_company_name) : '';
      if (saveAlias && detected.trim().length >= 3) {
        const normalized = detected
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (normalized.length >= 3) {
          this.upsertAlias({
            aliasNormalized: normalized,
            aliasRaw: detected,
            symbol: cleanSymbol,
            confidence: 0.99,
            source: 'human_review',
            verifiedByHuman: true,
            createdAt: now,
          });
        }
      }

      // Attach linked source_document if present
      const docId = sha256Text(`${String(row.source_portal)}::${String(row.source_url)}`).slice(0, 24);
      db.prepare(
        `UPDATE source_documents SET symbol = ?, match_confidence = 1.0, match_status = 'matched' WHERE doc_id = ?`
      ).run(cleanSymbol, docId);
    }

    const updated = db.prepare('SELECT * FROM unmatched_queue WHERE queue_id = ?').get(queueId) as Record<
      string,
      unknown
    >;
    return this.mapUnmatchedRow(updated);
  }

  private mapUnmatchedRow(r: Record<string, unknown>): Phase5UnmatchedQueueItem {
    let candidates: Phase5UnmatchedQueueItem['candidateSymbols'] = [];
    try {
      candidates = JSON.parse(String(r.candidate_symbols_json || '[]'));
    } catch {
      candidates = [];
    }
    return {
      queueId: String(r.queue_id),
      sourcePortal: String(r.source_portal) as Phase5SourcePortal,
      category: String(r.category) as Phase5DocumentCategory,
      sourceUrl: String(r.source_url),
      title: String(r.title),
      detectedCompanyName: r.detected_company_name ? String(r.detected_company_name) : null,
      candidateSymbols: candidates,
      reason: String(r.reason),
      publishedDateAd: r.published_date_ad ? String(r.published_date_ad) : null,
      excerpt: String(r.excerpt || ''),
      status: String(r.status) as Phase5UnmatchedQueueItem['status'],
      resolvedSymbol: r.resolved_symbol ? String(r.resolved_symbol) : null,
      createdAt: String(r.created_at),
      resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    };
  }

  public getCursor(sourcePortal: Phase5SourcePortal, section: string): {
    lastPage: number;
    lastUrl: string | null;
    completed: boolean;
  } {
    const db = this.getDb();
    const key = `${sourcePortal}::${section}`;
    const r = db
      .prepare('SELECT last_page, last_url, completed FROM source_cursors WHERE cursor_key = ?')
      .get(key) as { last_page: number; last_url: string | null; completed: number } | undefined;
    if (!r) return { lastPage: 0, lastUrl: null, completed: false };
    return {
      lastPage: r.last_page,
      lastUrl: r.last_url,
      completed: Boolean(r.completed),
    };
  }

  public saveCursor(
    sourcePortal: Phase5SourcePortal,
    section: string,
    lastPage: number,
    lastUrl: string | null,
    completed: boolean
  ): void {
    const db = this.getDb();
    const key = `${sourcePortal}::${section}`;
    db.prepare(`
      INSERT INTO source_cursors (cursor_key, source_portal, section, last_page, last_url, completed, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(cursor_key) DO UPDATE SET
        last_page = excluded.last_page,
        last_url = COALESCE(excluded.last_url, source_cursors.last_url),
        completed = excluded.completed,
        updated_at = excluded.updated_at
    `).run(key, sourcePortal, section, lastPage, lastUrl, completed ? 1 : 0, new Date().toISOString());
  }

  public updateSourceHealth(params: {
    sourcePortal: Phase5SourcePortal;
    success: boolean;
    status?: Phase5SourceHealth['status'];
    httpStatus?: number | null;
    error?: string | null;
    cursorPage?: number;
    cursorCompleted?: boolean;
  }): void {
    const db = this.getDb();
    const now = new Date().toISOString();
    const cur = db
      .prepare('SELECT total_failures, consecutive_failures FROM source_health WHERE source_portal = ?')
      .get(params.sourcePortal) as { total_failures: number; consecutive_failures: number } | undefined;

    const totalDocsRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM source_documents WHERE source_portal = ?')
      .get(params.sourcePortal) as { cnt: number };

    const nextConsecutive = params.success ? 0 : (cur?.consecutive_failures || 0) + 1;
    const nextTotalFail = params.success ? cur?.total_failures || 0 : (cur?.total_failures || 0) + 1;
    const backoffMinutes = params.success ? 0 : Math.min(240, Math.pow(2, nextConsecutive) * 5);
    const backoffUntil =
      backoffMinutes > 0 ? new Date(Date.now() + backoffMinutes * 60_000).toISOString() : null;
    const nextStatus: Phase5SourceHealth['status'] =
      params.status || (params.success ? 'Healthy' : nextConsecutive >= 3 ? 'Blocked' : 'Degraded');

    db.prepare(`
      UPDATE source_health SET
        last_run_at = ?,
        last_success_at = CASE WHEN ? = 1 THEN ? ELSE last_success_at END,
        status = ?,
        total_documents = ?,
        total_failures = ?,
        consecutive_failures = ?,
        backoff_until = ?,
        last_http_status = COALESCE(?, last_http_status),
        last_error = ?,
        cursor_page = COALESCE(?, cursor_page),
        cursor_completed = COALESCE(?, cursor_completed)
      WHERE source_portal = ?
    `).run(
      now,
      params.success ? 1 : 0,
      now,
      nextStatus,
      totalDocsRow?.cnt || 0,
      nextTotalFail,
      nextConsecutive,
      backoffUntil,
      params.httpStatus ?? null,
      params.success ? null : params.error || 'Request failed',
      params.cursorPage ?? null,
      params.cursorCompleted === undefined ? null : params.cursorCompleted ? 1 : 0,
      params.sourcePortal
    );
  }

  public startCollectionRun(
    mode: Phase5CollectionRun['mode'],
    trigger: Phase5CollectionRun['trigger'],
    sources: Phase5SourcePortal[]
  ): Phase5CollectionRun {
    const db = this.getDb();
    const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const now = new Date().toISOString();
    const run: Phase5CollectionRun = {
      runId,
      mode,
      trigger,
      startedAt: now,
      finishedAt: null,
      status: 'running',
      sourcesAttempted: sources,
      documentsDiscovered: 0,
      documentsArchived: 0,
      documentsUpdated: 0,
      documentsSkippedUnchanged: 0,
      unmatchedQueued: 0,
      failuresCount: 0,
      sourceStats: {},
      notes: [],
    };
    db.prepare(`
      INSERT INTO collection_runs (
        run_id, mode, trigger, started_at, status, sources_attempted_json, source_stats_json, notes_json
      ) VALUES (?, ?, ?, ?, 'running', ?, '{}', '[]')
    `).run(runId, mode, trigger, now, JSON.stringify(sources));
    return run;
  }

  public finishCollectionRun(run: Phase5CollectionRun): void {
    const db = this.getDb();
    const finishedAt = run.finishedAt || new Date().toISOString();
    db.prepare(`
      UPDATE collection_runs SET
        finished_at = ?,
        status = ?,
        documents_discovered = ?,
        documents_archived = ?,
        documents_updated = ?,
        documents_skipped_unchanged = ?,
        unmatched_queued = ?,
        failures_count = ?,
        source_stats_json = ?,
        notes_json = ?
      WHERE run_id = ?
    `).run(
      finishedAt,
      run.status,
      run.documentsDiscovered,
      run.documentsArchived,
      run.documentsUpdated,
      run.documentsSkippedUnchanged,
      run.unmatchedQueued,
      run.failuresCount,
      JSON.stringify(run.sourceStats || {}),
      JSON.stringify(run.notes || []),
      run.runId
    );

    // Also persist markdown/json audit report in collection_reports/
    const reportPath = resolveSafeArchivePath(
      this.archiveRootDir,
      'collection_reports',
      `${run.runId}.json`
    );
    fs.writeFileSync(reportPath, JSON.stringify({ ...run, finishedAt }, null, 2));
  }

  public saveEventStudies(studies: Phase5EventStudyRecord[]): void {
    const db = this.getDb();
    const now = new Date().toISOString();
    const stmt = db.prepare(`
      INSERT INTO event_studies (
        study_id, symbol, event_category, title, event_date_ad,
        baseline_anchor_date, first_reaction_session, source_portal,
        source_url, horizons_json, strictly_causal_verified, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(study_id) DO UPDATE SET
        baseline_anchor_date = excluded.baseline_anchor_date,
        first_reaction_session = excluded.first_reaction_session,
        horizons_json = excluded.horizons_json,
        updated_at = excluded.updated_at
    `);
    for (const st of studies) {
      stmt.run(
        st.studyId,
        sanitizeSymbolForPath(st.symbol),
        st.eventCategory,
        st.title,
        st.eventDateAd,
        st.baselineAnchorDate,
        st.firstReactionSession,
        st.sourcePortal,
        st.sourceUrl,
        JSON.stringify(st.horizons),
        st.strictlyCausalVerified ? 1 : 0,
        now
      );
    }
  }

  public getCompanyNews(symbol: string, limit = 120): Phase5NewsItem[] {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(symbol);
    const rows = db
      .prepare(
        `SELECT * FROM company_news WHERE symbol = ? ORDER BY COALESCE(published_date_ad, recorded_at) DESC LIMIT ?`
      )
      .all(sym, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => {
      let tags: string[] = [];
      let attachmentUrls: string[] = [];
      try {
        tags = JSON.parse(String(r.tags_json || '[]'));
        attachmentUrls = JSON.parse(String(r.attachment_urls_json || '[]'));
      } catch {
        tags = [];
        attachmentUrls = [];
      }
      return {
        newsId: String(r.news_id),
        docId: String(r.doc_id),
        symbol: String(r.symbol),
        sourcePortal: String(r.source_portal) as Phase5SourcePortal,
        category: String(r.category) as Phase5DocumentCategory,
        title: String(r.title),
        publishedDateAd: r.published_date_ad ? String(r.published_date_ad) : null,
        sourceUrl: String(r.source_url),
        summary: String(r.summary),
        provenance: String(r.provenance) as Phase5ProvenanceLevel,
        importanceScore: Number(r.importance_score ?? 50),
        sentimentBias: String(r.sentiment_bias) as Phase5NewsItem['sentimentBias'],
        tags,
        attachmentUrls,
        contentHash: String(r.content_hash),
        recordedAt: String(r.recorded_at),
      };
    });
  }

  public getCompanyCorporateActions(symbol: string): Phase5CorporateActionRecord[] {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(symbol);
    const rows = db
      .prepare(
        `SELECT * FROM corporate_actions WHERE symbol = ? ORDER BY COALESCE(announced_date_ad, book_closure_date_ad, meeting_date_ad, recorded_at) DESC`
      )
      .all(sym) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      actionId: String(r.action_id),
      symbol: String(r.symbol),
      sourcePortal: String(r.source_portal) as Phase5CorporateActionRecord['sourcePortal'],
      actionType: String(r.action_type) as Phase5CorporateActionRecord['actionType'],
      fiscalYear: r.fiscal_year ? String(r.fiscal_year) : null,
      announcedDateAd: r.announced_date_ad ? String(r.announced_date_ad) : null,
      bookClosureDateAd: r.book_closure_date_ad ? String(r.book_closure_date_ad) : null,
      meetingDateAd: r.meeting_date_ad ? String(r.meeting_date_ad) : null,
      bonusPct: r.bonus_pct === null || r.bonus_pct === undefined ? null : Number(r.bonus_pct),
      cashPct: r.cash_pct === null || r.cash_pct === undefined ? null : Number(r.cash_pct),
      rightRatioPct:
        r.right_ratio_pct === null || r.right_ratio_pct === undefined ? null : Number(r.right_ratio_pct),
      issueUnits: r.issue_units === null || r.issue_units === undefined ? null : Number(r.issue_units),
      headline: String(r.headline),
      sourceUrl: r.source_url ? String(r.source_url) : null,
      provenance: String(r.provenance) as Phase5ProvenanceLevel,
      contentHash: String(r.content_hash),
      recordedAt: String(r.recorded_at),
    }));
  }

  public getCompanyFinancialStatements(symbol: string): Phase5FinancialStatement[] {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(symbol);
    const rows = db
      .prepare(
        `SELECT * FROM financial_statements WHERE symbol = ? ORDER BY fiscal_year DESC, quarter DESC, version_number DESC`
      )
      .all(sym) as Array<Record<string, unknown>>;
    return rows.map((r) => {
      let metricsJson: Record<string, number | null> = {};
      let notes: string[] = [];
      try {
        metricsJson = JSON.parse(String(r.metrics_json || '{}'));
        notes = JSON.parse(String(r.notes_json || '[]'));
      } catch {
        metricsJson = {};
        notes = [];
      }
      return {
        statementId: String(r.statement_id),
        symbol: String(r.symbol),
        sourcePortal: String(r.source_portal) as Phase5FinancialStatement['sourcePortal'],
        fiscalYear: String(r.fiscal_year),
        quarter: String(r.quarter) as Phase5FinancialStatement['quarter'],
        periodLabel: String(r.period_label),
        statementScope: String(r.statement_scope) as Phase5FinancialStatement['statementScope'],
        periodBasis: String(r.period_basis) as Phase5FinancialStatement['periodBasis'],
        extractionMethod: String(r.extraction_method) as Phase5FinancialStatement['extractionMethod'],
        restated: Boolean(r.restated),
        versionNumber: Number(r.version_number ?? 1),
        publicationDate: r.publication_date ? String(r.publication_date) : null,
        sourceUrl: r.source_url ? String(r.source_url) : null,
        contentHash: String(r.content_hash),
        metricsJson,
        notes,
        recordedAt: String(r.recorded_at),
      };
    });
  }

  public getCompanyKnowledgeFacts(symbol: string): Phase5KnowledgeFact[] {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(symbol);
    const rows = db
      .prepare('SELECT * FROM knowledge_facts WHERE symbol = ? ORDER BY confidence DESC, recorded_at DESC')
      .all(sym) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      factId: String(r.fact_id),
      symbol: String(r.symbol),
      topic: String(r.topic) as Phase5KnowledgeFact['topic'],
      statement: String(r.statement),
      provenance: String(r.provenance) as Phase5ProvenanceLevel,
      confidence: Number(r.confidence ?? 75),
      sourcePortal: String(r.source_portal) as Phase5KnowledgeFact['sourcePortal'],
      sourceUrl: r.source_url ? String(r.source_url) : null,
      docId: r.doc_id ? String(r.doc_id) : null,
      asOfDate: r.as_of_date ? String(r.as_of_date) : null,
      recordedAt: String(r.recorded_at),
    }));
  }

  public getCompanySourceDocuments(symbol: string, limit = 100): Phase5SourceDocument[] {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(symbol);
    const rows = db
      .prepare(
        `SELECT * FROM source_documents WHERE symbol = ? ORDER BY COALESCE(published_date_ad, last_changed_at) DESC LIMIT ?`
      )
      .all(sym, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSourceDocumentRow(r));
  }

  public getCompanyCoverage(symbol: string): Phase5CompanyRecord | null {
    const db = this.getDb();
    const sym = sanitizeSymbolForPath(symbol);
    const co = db.prepare('SELECT * FROM companies WHERE symbol = ?').get(sym) as
      | Record<string, unknown>
      | undefined;
    if (!co) return null;

    const docCounts = db
      .prepare('SELECT source_portal, COUNT(*) AS cnt FROM source_documents WHERE symbol = ? GROUP BY source_portal')
      .all(sym) as Array<{ source_portal: string; cnt: number }>;
    const coverage: Record<Phase5SourcePortal, number> = {
      nepsealpha: 0,
      sharesansar: 0,
      merolagani: 0,
    };
    let totalDocs = 0;
    for (const d of docCounts) {
      if (d.source_portal in coverage) {
        coverage[d.source_portal as Phase5SourcePortal] = d.cnt;
      }
      totalDocs += d.cnt;
    }

    const newsCnt = (db.prepare('SELECT COUNT(*) AS cnt FROM company_news WHERE symbol = ?').get(sym) as { cnt: number })
      .cnt;
    const stmtCnt = (
      db
        .prepare('SELECT COUNT(DISTINCT period_label) AS cnt FROM financial_statements WHERE symbol = ?')
        .get(sym) as { cnt: number }
    ).cnt;
    const actCnt = (
      db.prepare('SELECT COUNT(*) AS cnt FROM corporate_actions WHERE symbol = ?').get(sym) as { cnt: number }
    ).cnt;
    const factCnt = (
      db.prepare('SELECT COUNT(*) AS cnt FROM knowledge_facts WHERE symbol = ?').get(sym) as { cnt: number }
    ).cnt;

    return {
      symbol: sym,
      companyName: String(co.company_name),
      sector: String(co.sector),
      sectorGroup: String(co.sector_group) as SectorGroup,
      listedStatus: String(co.listed_status),
      earliestRecordDate: co.earliest_record_date ? String(co.earliest_record_date) : null,
      latestRecordDate: co.latest_record_date ? String(co.latest_record_date) : null,
      documentCount: totalDocs,
      newsCount: newsCnt,
      financialPeriodsCount: stmtCnt,
      corporateActionsCount: actCnt,
      knowledgeFactsCount: factCnt,
      sourceCoverage: coverage,
      updatedAt: String(co.updated_at),
    };
  }

  public getAllCompanies(): Phase5CompanyRecord[] {
    const db = this.getDb();
    const rows = db.prepare('SELECT symbol FROM companies ORDER BY symbol ASC').all() as Array<{ symbol: string }>;
    return rows
      .map((r) => this.getCompanyCoverage(r.symbol))
      .filter((c): c is Phase5CompanyRecord => Boolean(c));
  }

  public getSourceHealth(): Phase5SourceHealth[] {
    const db = this.getDb();
    const rows = db.prepare('SELECT * FROM source_health ORDER BY source_portal ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => {
      const portal = String(r.source_portal) as Phase5SourcePortal;
      const cnt = (
        db.prepare('SELECT COUNT(*) AS cnt FROM source_documents WHERE source_portal = ?').get(portal) as {
          cnt: number;
        }
      ).cnt;
      return {
        sourcePortal: portal,
        baseUrl: String(r.base_url),
        lastRunAt: r.last_run_at ? String(r.last_run_at) : null,
        lastSuccessAt: r.last_success_at ? String(r.last_success_at) : null,
        status: String(r.status) as Phase5SourceHealth['status'],
        totalDocuments: cnt,
        totalFailures: Number(r.total_failures ?? 0),
        consecutiveFailures: Number(r.consecutive_failures ?? 0),
        backoffUntil: r.backoff_until ? String(r.backoff_until) : null,
        lastHttpStatus:
          r.last_http_status === null || r.last_http_status === undefined ? null : Number(r.last_http_status),
        lastError: r.last_error ? String(r.last_error) : null,
        cursorPage: Number(r.cursor_page ?? 0),
        cursorCompleted: Boolean(r.cursor_completed),
      };
    });
  }

  public getRecentRuns(limit = 20): Phase5CollectionRun[] {
    const db = this.getDb();
    const rows = db
      .prepare('SELECT * FROM collection_runs ORDER BY started_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      runId: String(r.run_id),
      mode: String(r.mode) as Phase5CollectionRun['mode'],
      trigger: String(r.trigger) as Phase5CollectionRun['trigger'],
      startedAt: String(r.started_at),
      finishedAt: r.finished_at ? String(r.finished_at) : null,
      status: String(r.status) as Phase5CollectionRun['status'],
      sourcesAttempted: JSON.parse(String(r.sources_attempted_json || '[]')),
      documentsDiscovered: Number(r.documents_discovered ?? 0),
      documentsArchived: Number(r.documents_archived ?? 0),
      documentsUpdated: Number(r.documents_updated ?? 0),
      documentsSkippedUnchanged: Number(r.documents_skipped_unchanged ?? 0),
      unmatchedQueued: Number(r.unmatched_queued ?? 0),
      failuresCount: Number(r.failures_count ?? 0),
      sourceStats: JSON.parse(String(r.source_stats_json || '{}')),
      notes: JSON.parse(String(r.notes_json || '[]')),
    }));
  }

  public getUnmatchedQueue(statusFilter: 'pending' | 'all' = 'pending', limit = 100): Phase5UnmatchedQueueItem[] {
    const db = this.getDb();
    const rows =
      statusFilter === 'pending'
        ? (db
            .prepare(`SELECT * FROM unmatched_queue WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?`)
            .all(limit) as Array<Record<string, unknown>>)
        : (db
            .prepare(`SELECT * FROM unmatched_queue ORDER BY created_at DESC LIMIT ?`)
            .all(limit) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapUnmatchedRow(r));
  }

  public getDashboardCounts(): Phase5ArchiveDashboardResponse['totals'] {
    const db = this.getDb();
    const q = (sql: string) => (db.prepare(sql).get() as { cnt: number }).cnt;
    return {
      companiesTracked: q('SELECT COUNT(*) AS cnt FROM companies'),
      companiesWithDocuments: q('SELECT COUNT(DISTINCT symbol) AS cnt FROM source_documents WHERE symbol IS NOT NULL'),
      companiesWithFinancials: q('SELECT COUNT(DISTINCT symbol) AS cnt FROM financial_statements'),
      totalSourceDocuments: q('SELECT COUNT(*) AS cnt FROM source_documents'),
      totalDocumentVersions: q('SELECT COUNT(*) AS cnt FROM document_versions'),
      totalNewsItems: q('SELECT COUNT(*) AS cnt FROM company_news'),
      totalFinancialStatements: q('SELECT COUNT(*) AS cnt FROM financial_statements'),
      totalCorporateActions: q('SELECT COUNT(*) AS cnt FROM corporate_actions'),
      totalKnowledgeFacts: q('SELECT COUNT(*) AS cnt FROM knowledge_facts'),
      totalEventStudies: q('SELECT COUNT(*) AS cnt FROM event_studies'),
      pendingUnmatchedCount: q(`SELECT COUNT(*) AS cnt FROM unmatched_queue WHERE status = 'pending'`),
    };
  }

  /**
   * Hydrates Phase 5 SQLite + archive indexes from already-collected Phase 1-4 ledgers,
   * Knowledge Base notices/actions, and NepseAlpha/ShareSansar raw archives so prior work
   * immediately powers Phase 5 without losing or redoing prior collections.
   */
  public hydrateFromExistingRepository(params: {
    store: MarketStore;
    vault: FundamentalVault;
    kb?: RegulatoryKnowledgeBase | null;
    getCompanyIntel?: (symbol: string) => CompanyIntelDetailResponse | null;
  }): { companiesSynced: number; statementsSynced: number; actionsSynced: number; newsSynced: number } {
    this.init();
    params.vault.initIfNeeded();

    let companiesSynced = 0;
    let statementsSynced = 0;
    let actionsSynced = 0;
    let newsSynced = 0;

    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {

    // 1. Sync active listed symbols from MarketStore
    const dates = params.store.getDates();
    const latestDate = dates[dates.length - 1];
    if (latestDate) {
      for (const row of params.store.getDayPrices(latestDate, false)) {
        try {
          const sym = sanitizeSymbolForPath(row.symbol);
          this.upsertCompany({
            symbol: sym,
            companyName: row.name || sym,
          });
          companiesSynced++;
        } catch {
          // ignore malformed symbols
        }
      }
    }

    // 2. Sync FundamentalVault ledgers -> Phase 5 financial_statements + source documents
    for (const ledger of params.vault.getAllLedgers()) {
      this.syncLedgerToArchive(ledger);
      statementsSynced += ledger.records.length;
    }

    // 3. Sync RegulatoryKnowledgeBase corporateActions & company dossiers -> corporate_actions & knowledge_facts
    if (params.kb) {
      const kbData = params.kb.queryKnowledgeBase();
      for (const act of kbData.corporateActions) {
        try {
          const mappedType: Phase5CorporateActionRecord['actionType'] =
            act.actionType === 'Dividend'
              ? (act.bonusPct ?? 0) > 0 && !(act.cashPct ?? 0)
                ? 'Bonus Share'
                : 'Dividend'
              : act.actionType === 'Right Share'
                ? 'Right Share'
                : act.actionType === 'AGM'
                  ? 'AGM'
                  : act.actionType === 'Book Closure'
                    ? 'Book Closure'
                    : 'Dividend';
          this.upsertCorporateAction({
            symbol: act.symbol,
            sourcePortal: 'kb',
            actionType: mappedType,
            fiscalYear: act.fiscalYear,
            announcedDateAd: act.retrievedAt?.slice(0, 10) || null,
            bookClosureDateAd: act.bookClosureDate,
            meetingDateAd: act.agmDate,
            bonusPct: act.bonusPct,
            cashPct: act.cashPct,
            rightRatioPct: act.rightRatioPct,
            issueUnits: null,
            headline: act.headline,
            sourceUrl: act.sourceUrl,
            provenance: act.method === 'Portal Feed' ? 'Confirmed Fact' : 'Third-Party Reporting',
            contentHash: sha256Text(JSON.stringify(act)),
          });
          actionsSynced++;
        } catch {
          // skip invalid symbol entries
        }
      }

      for (const entry of kbData.companies) {
        try {
          if (entry.creditRating.ratingGrade) {
            this.upsertKnowledgeFact({
              symbol: entry.symbol,
              topic: 'Regulatory & Rating',
              statement: `Credit rating ${entry.creditRating.agency || 'Rating Agency'} ${entry.creditRating.ratingGrade} (${entry.creditRating.outlook}). ${entry.creditRating.rationale || ''}`.trim(),
              provenance: 'Confirmed Fact',
              confidence: 88,
              sourcePortal: 'vault',
              sourceUrl: entry.citations[0]?.uri || null,
              docId: null,
              asOfDate: entry.creditRating.lastRatedDate || entry.updatedAt.slice(0, 10),
            });
          }
          for (const tw of entry.tailwinds.slice(0, 4)) {
            this.upsertKnowledgeFact({
              symbol: entry.symbol,
              topic: 'Earnings Driver',
              statement: tw,
              provenance: entry.citations.length > 0 ? 'Third-Party Reporting' : 'Analyst Interpretation',
              confidence: 72,
              sourcePortal: 'vault',
              sourceUrl: entry.citations[0]?.uri || null,
              docId: null,
              asOfDate: entry.updatedAt.slice(0, 10),
            });
          }
          for (const rf of entry.riskFlags.slice(0, 4)) {
            this.upsertKnowledgeFact({
              symbol: entry.symbol,
              topic: 'Risk Factor',
              statement: rf,
              provenance: 'Third-Party Reporting',
              confidence: 75,
              sourcePortal: 'vault',
              sourceUrl: entry.citations[0]?.uri || null,
              docId: null,
              asOfDate: entry.updatedAt.slice(0, 10),
            });
          }
        } catch {
          // skip
        }
      }
    }

    // 4. Sync existing CompanyIntel archives (NepseAlpha + ShareSansar JSON snapshots already on disk)
    const ssRawDir = resolveSafeArchivePath(this.dataDir, 'knowledge-archive', 'sharesansar-raw');
    if (fs.existsSync(ssRawDir) && params.getCompanyIntel) {
      for (const entry of fs.readdirSync(ssRawDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        try {
          const sym = sanitizeSymbolForPath(entry.name);
          const intel = params.getCompanyIntel(sym);
          if (!intel) continue;
          if (intel.shareSansar) {
            const ss = intel.shareSansar;
            const feedArticles = [...(ss.news || []), ...(ss.announcements || []), ...(ss.events || [])];
            for (const art of feedArticles) {
              const url = art.url || `${ss.sourceUrl}#${art.id}`;
              const content = JSON.stringify(art);
              const { doc } = this.upsertSourceDocumentWithVersioning({
                sourcePortal: 'sharesansar',
                category:
                  art.category === 'news'
                    ? 'news'
                    : art.category === 'event'
                      ? 'corporate_action'
                      : 'announcement',
                symbol: sym,
                companyName: ss.companyName || sym,
                matchConfidence: 1.0,
                matchStatus: 'matched',
                sourceUrl: url,
                title: art.title,
                publishedDateAd: art.publishedDate || null,
                rawContent: content,
                rawExtension: 'json',
                extractedText: art.bodyText || art.title,
                attachmentUrls: art.attachedFileUrls || [],
              });
              this.upsertNewsItem({
                docId: doc.docId,
                symbol: sym,
                sourcePortal: 'sharesansar',
                category: doc.category,
                title: art.title,
                publishedDateAd: art.publishedDate || null,
                sourceUrl: url,
                summary: (art.bodyText || art.title).slice(0, 400),
                provenance:
                  art.category === 'announcement' ? 'Company Statement' : 'Third-Party Reporting',
                importanceScore: art.category === 'announcement' ? 75 : 58,
                sentimentBias: 'Neutral',
                tags: [art.category],
                attachmentUrls: art.attachedFileUrls || [],
                contentHash: doc.contentHash,
              });
              newsSynced++;
            }

            for (const div of ss.dividends || []) {
              this.upsertCorporateAction({
                symbol: sym,
                sourcePortal: 'sharesansar',
                actionType: (div.bonusPct ?? 0) > 0 && !(div.cashPct ?? 0) ? 'Bonus Share' : 'Dividend',
                fiscalYear: div.fiscalYear,
                announcedDateAd: div.announcementDate,
                bookClosureDateAd: div.bookCloseDate,
                meetingDateAd: div.distributionDate,
                bonusPct: div.bonusPct,
                cashPct: div.cashPct,
                rightRatioPct: null,
                issueUnits: null,
                headline: `FY ${div.fiscalYear || 'N/A'} Dividend: Bonus ${div.bonusPct ?? 0}% + Cash ${div.cashPct ?? 0}%`,
                sourceUrl: ss.sourceUrl,
                provenance: 'Confirmed Fact',
                contentHash: sha256Text(JSON.stringify(div)),
              });
              actionsSynced++;
            }
            for (const agm of ss.agms || []) {
              this.upsertCorporateAction({
                symbol: sym,
                sourcePortal: 'sharesansar',
                actionType: 'AGM',
                fiscalYear: null,
                announcedDateAd: agm.meetingDate,
                bookClosureDateAd: agm.bookCloseDate,
                meetingDateAd: agm.meetingDate,
                bonusPct: null,
                cashPct: null,
                rightRatioPct: null,
                issueUnits: null,
                headline: `${agm.agmLabel || agm.agm}: ${agm.agenda || 'Annual General Meeting'}`,
                sourceUrl: ss.sourceUrl,
                provenance: 'Confirmed Fact',
                contentHash: sha256Text(JSON.stringify(agm)),
              });
              actionsSynced++;
            }
          }
          if (intel.nepseAlpha && intel.nepseAlpha.sourceMode !== 'cloudflare_blocked') {
            const na = intel.nepseAlpha;
            for (const ann of na.announcements || []) {
              const { doc } = this.upsertSourceDocumentWithVersioning({
                sourcePortal: 'nepsealpha',
                category: 'announcement',
                symbol: sym,
                companyName: na.companyName || sym,
                matchConfidence: 1.0,
                matchStatus: 'matched',
                sourceUrl: ann.url || na.infoUrl,
                title: ann.title,
                publishedDateAd: ann.publishedDate || null,
                rawContent: JSON.stringify(ann),
                rawExtension: 'json',
                extractedText: ann.bodyText || ann.title,
              });
              this.upsertNewsItem({
                docId: doc.docId,
                symbol: sym,
                sourcePortal: 'nepsealpha',
                category: 'announcement',
                title: ann.title,
                publishedDateAd: ann.publishedDate || null,
                sourceUrl: ann.url || na.infoUrl,
                summary: (ann.bodyText || ann.title).slice(0, 400),
                provenance: 'Third-Party Reporting',
                importanceScore: 68,
                sentimentBias: 'Neutral',
                tags: ['nepsealpha'],
                attachmentUrls: [],
                contentHash: doc.contentHash,
              });
              newsSynced++;
            }
          }
        } catch {
          // ignore single archive error
        }
      }
    }

      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    return { companiesSynced, statementsSynced, actionsSynced, newsSynced };
  }

  /**
   * Non-blocking startup hydration: yields between micro-batches so HTTP health probes,
   * Vite dev requests, and UI APIs never stall while syncing existing archives.
   */
  public async hydrateExistingRepositoryAsync(params: {
    store: MarketStore;
    vault: FundamentalVault;
    kb?: RegulatoryKnowledgeBase | null;
    getCompanyIntel?: (symbol: string) => CompanyIntelDetailResponse | null;
    onlyMissingOnStartup?: boolean;
  }): Promise<{ companiesSynced: number; statementsSynced: number; actionsSynced: number; newsSynced: number }> {
    this.init();
    params.vault.initIfNeeded();

    const yieldTick = () => new Promise<void>((resolve) => setImmediate(resolve));
    let companiesSynced = 0;
    let statementsSynced = 0;
    let actionsSynced = 0;
    let newsSynced = 0;

    const db = this.getDb();
    const existingCounts = this.getDashboardCounts();
    const incrementalStartup =
      Boolean(params.onlyMissingOnStartup) &&
      existingCounts.totalSourceDocuments > 0 &&
      existingCounts.companiesWithFinancials > 0;

    // Track already-indexed symbol+portal pairs to avoid redundant file reads on warm restarts
    const indexedPairs = new Set<string>();
    const indexedLedgerSymbols = new Set<string>();
    if (incrementalStartup) {
      const docRows = db
        .prepare(`SELECT DISTINCT symbol, source_portal FROM source_documents WHERE symbol IS NOT NULL`)
        .all() as Array<{ symbol: string; source_portal: string }>;
      for (const r of docRows) {
        indexedPairs.add(`${r.symbol}:${r.source_portal}`);
      }
      const finRows = db
        .prepare(`SELECT DISTINCT symbol FROM financial_statements`)
        .all() as Array<{ symbol: string }>;
      for (const r of finRows) {
        indexedLedgerSymbols.add(r.symbol);
      }
    }

    // 1. Sync active listed symbols from MarketStore
    const dates = params.store.getDates();
    const latestDate = dates[dates.length - 1];
    if (latestDate) {
      const dayRows = params.store.getDayPrices(latestDate, false);
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const row of dayRows) {
          try {
            const sym = sanitizeSymbolForPath(row.symbol);
            this.upsertCompany({
              symbol: sym,
              companyName: row.name || sym,
            });
            companiesSynced++;
          } catch {
            // ignore malformed symbols
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      }
      await yieldTick();
    }

    // 2. Sync FundamentalVault ledgers in chunks of 20
    const allLedgers = params.vault.getAllLedgers();
    for (let i = 0; i < allLedgers.length; i += 20) {
      const batch = allLedgers.slice(i, i + 20);
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const ledger of batch) {
          if (incrementalStartup && indexedLedgerSymbols.has(ledger.symbol.toUpperCase())) {
            continue;
          }
          this.syncLedgerToArchive(ledger);
          statementsSynced += ledger.records.length;
        }
        db.exec('COMMIT');
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      }
      await yieldTick();
    }

    // 3. Sync RegulatoryKnowledgeBase corporateActions & facts if not already populated
    if (params.kb && (!incrementalStartup || existingCounts.totalCorporateActions === 0)) {
      const kbData = params.kb.queryKnowledgeBase();
      for (let i = 0; i < kbData.corporateActions.length; i += 50) {
        const batch = kbData.corporateActions.slice(i, i + 50);
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const act of batch) {
            try {
              const mappedType: Phase5CorporateActionRecord['actionType'] =
                act.actionType === 'Dividend'
                  ? (act.bonusPct ?? 0) > 0 && !(act.cashPct ?? 0)
                    ? 'Bonus Share'
                    : 'Dividend'
                  : act.actionType === 'Right Share'
                    ? 'Right Share'
                    : act.actionType === 'AGM'
                      ? 'AGM'
                      : act.actionType === 'Book Closure'
                        ? 'Book Closure'
                        : 'Dividend';
              this.upsertCorporateAction({
                symbol: act.symbol,
                sourcePortal: 'kb',
                actionType: mappedType,
                fiscalYear: act.fiscalYear,
                announcedDateAd: act.retrievedAt?.slice(0, 10) || null,
                bookClosureDateAd: act.bookClosureDate,
                meetingDateAd: act.agmDate,
                bonusPct: act.bonusPct,
                cashPct: act.cashPct,
                rightRatioPct: act.rightRatioPct,
                issueUnits: null,
                headline: act.headline,
                sourceUrl: act.sourceUrl,
                provenance: act.method === 'Portal Feed' ? 'Confirmed Fact' : 'Third-Party Reporting',
                contentHash: sha256Text(JSON.stringify(act)),
              });
              actionsSynced++;
            } catch {
              // skip invalid symbol entries
            }
          }
          db.exec('COMMIT');
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // ignore
          }
          throw err;
        }
        await yieldTick();
      }
    }

    // 4. Sync existing CompanyIntel archives (3 companies per event-loop tick)
    const ssRawDir = resolveSafeArchivePath(this.dataDir, 'knowledge-archive', 'sharesansar-raw');
    if (fs.existsSync(ssRawDir) && params.getCompanyIntel) {
      const dirs = fs.readdirSync(ssRawDir, { withFileTypes: true }).filter((e) => e.isDirectory());
      for (let i = 0; i < dirs.length; i += 3) {
        const batch = dirs.slice(i, i + 3);
        let touched = false;
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const entry of batch) {
            try {
              const sym = sanitizeSymbolForPath(entry.name);
              const hasSs = indexedPairs.has(`${sym}:sharesansar`);
              const hasNa = indexedPairs.has(`${sym}:nepsealpha`);
              if (incrementalStartup && hasSs) {
                continue;
              }
              const intel = params.getCompanyIntel(sym);
              if (!intel) continue;
              touched = true;
              const synced = this.ingestCompanyIntelObject(sym, intel, {
                skipShareSansar: hasSs,
                skipNepseAlpha: hasNa,
              });
              newsSynced += synced.newsSynced;
              actionsSynced += synced.actionsSynced;
            } catch {
              // ignore single archive error
            }
          }
          db.exec('COMMIT');
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // ignore
          }
          throw err;
        }
        if (touched) {
          await yieldTick();
        }
      }
    }

    return { companiesSynced, statementsSynced, actionsSynced, newsSynced };
  }

  public getAllWatermarks(): Map<string, number> {
    const db = this.getDb();
    const rows = db
      .prepare(`SELECT entity_key, mtime_ms FROM sync_watermarks`)
      .all() as Array<{ entity_key: string; mtime_ms: number }>;
    const map = new Map<string, number>();
    for (const row of rows) {
      map.set(row.entity_key, Number(row.mtime_ms));
    }
    return map;
  }

  public setWatermark(entityKey: string, mtimeMs: number): void {
    const db = this.getDb();
    db.prepare(
      `INSERT INTO sync_watermarks (entity_key, mtime_ms, synced_at)
       VALUES (?, ?, ?)
       ON CONFLICT(entity_key) DO UPDATE SET
         mtime_ms = excluded.mtime_ms,
         synced_at = excluded.synced_at`
    ).run(entityKey, mtimeMs, new Date().toISOString());
  }

  public hasIndexedPortalDocs(symbol: string, portal: Phase5SourcePortal): boolean {
    const db = this.getDb();
    const row = db
      .prepare(
        `SELECT 1 AS ok FROM source_documents WHERE symbol = ? AND source_portal = ? LIMIT 1`
      )
      .get(sanitizeSymbolForPath(symbol), portal) as { ok: number } | undefined;
    return Boolean(row?.ok);
  }

  public hasIndexedFinancials(symbol: string): boolean {
    const db = this.getDb();
    const row = db
      .prepare(`SELECT 1 AS ok FROM financial_statements WHERE symbol = ? LIMIT 1`)
      .get(sanitizeSymbolForPath(symbol)) as { ok: number } | undefined;
    return Boolean(row?.ok);
  }

  public hasAnyCompanies(): boolean {
    const db = this.getDb();
    const row = db.prepare(`SELECT 1 AS ok FROM companies LIMIT 1`).get() as { ok: number } | undefined;
    return Boolean(row?.ok);
  }

  public syncMarketCatalogToArchive(rows: Array<{ symbol: string; name?: string }>): number {
    if (rows.length === 0) return 0;
    const db = this.getDb();
    let count = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        try {
          const sym = sanitizeSymbolForPath(row.symbol);
          this.upsertCompany({
            symbol: sym,
            companyName: row.name || sym,
          });
          count++;
        } catch {
          // ignore malformed symbols
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
    return count;
  }

  public syncLedgerBatchToArchive(ledgers: CompanyLedgerFile[]): number {
    if (ledgers.length === 0) return 0;
    const db = this.getDb();
    let statementsSynced = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const ledger of ledgers) {
        this.syncLedgerToArchive(ledger);
        statementsSynced += ledger.records.length;
      }
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
    return statementsSynced;
  }

  public syncSingleCompanyIntelToArchive(
    symbol: string,
    intel: CompanyIntelDetailResponse
  ): { newsSynced: number; actionsSynced: number } {
    const sym = sanitizeSymbolForPath(symbol);
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = this.ingestCompanyIntelObject(sym, intel, {
        skipShareSansar: false,
        skipNepseAlpha: false,
      });
      db.exec('COMMIT');
      return out;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private ingestCompanyIntelObject(
    sym: string,
    intel: CompanyIntelDetailResponse,
    opts?: { skipShareSansar?: boolean; skipNepseAlpha?: boolean }
  ): { newsSynced: number; actionsSynced: number } {
    let newsSynced = 0;
    let actionsSynced = 0;

    if (intel.shareSansar && !opts?.skipShareSansar) {
      const ss = intel.shareSansar;
      const feedArticles = [...(ss.news || []), ...(ss.announcements || []), ...(ss.events || [])];
      for (const art of feedArticles) {
        const url = art.url || `${ss.sourceUrl}#${art.id}`;
        const content = JSON.stringify(art);
        const { doc } = this.upsertSourceDocumentWithVersioning({
          sourcePortal: 'sharesansar',
          category:
            art.category === 'news'
              ? 'news'
              : art.category === 'event'
                ? 'corporate_action'
                : 'announcement',
          symbol: sym,
          companyName: ss.companyName || sym,
          matchConfidence: 1.0,
          matchStatus: 'matched',
          sourceUrl: url,
          title: art.title,
          publishedDateAd: art.publishedDate || null,
          rawContent: content,
          rawExtension: 'json',
          extractedText: art.bodyText || art.title,
          attachmentUrls: art.attachedFileUrls || [],
        });
        this.upsertNewsItem({
          docId: doc.docId,
          symbol: sym,
          sourcePortal: 'sharesansar',
          category: doc.category,
          title: art.title,
          publishedDateAd: art.publishedDate || null,
          sourceUrl: url,
          summary: (art.bodyText || art.title).slice(0, 400),
          provenance:
            art.category === 'announcement' ? 'Company Statement' : 'Third-Party Reporting',
          importanceScore: art.category === 'announcement' ? 75 : 58,
          sentimentBias: 'Neutral',
          tags: [art.category],
          attachmentUrls: art.attachedFileUrls || [],
          contentHash: doc.contentHash,
        });
        newsSynced++;
      }

      for (const div of ss.dividends || []) {
        this.upsertCorporateAction({
          symbol: sym,
          sourcePortal: 'sharesansar',
          actionType: (div.bonusPct ?? 0) > 0 && !(div.cashPct ?? 0) ? 'Bonus Share' : 'Dividend',
          fiscalYear: div.fiscalYear,
          announcedDateAd: div.announcementDate,
          bookClosureDateAd: div.bookCloseDate,
          meetingDateAd: div.distributionDate,
          bonusPct: div.bonusPct,
          cashPct: div.cashPct,
          rightRatioPct: null,
          issueUnits: null,
          headline: `FY ${div.fiscalYear || 'N/A'} Dividend: Bonus ${div.bonusPct ?? 0}% + Cash ${div.cashPct ?? 0}%`,
          sourceUrl: ss.sourceUrl,
          provenance: 'Confirmed Fact',
          contentHash: sha256Text(JSON.stringify(div)),
        });
        actionsSynced++;
      }
      for (const agm of ss.agms || []) {
        this.upsertCorporateAction({
          symbol: sym,
          sourcePortal: 'sharesansar',
          actionType: 'AGM',
          fiscalYear: null,
          announcedDateAd: agm.meetingDate,
          bookClosureDateAd: agm.bookCloseDate,
          meetingDateAd: agm.meetingDate,
          bonusPct: null,
          cashPct: null,
          rightRatioPct: null,
          issueUnits: null,
          headline: `${agm.agmLabel || agm.agm}: ${agm.agenda || 'Annual General Meeting'}`,
          sourceUrl: ss.sourceUrl,
          provenance: 'Confirmed Fact',
          contentHash: sha256Text(JSON.stringify(agm)),
        });
        actionsSynced++;
      }
    }

    if (intel.nepseAlpha && intel.nepseAlpha.sourceMode !== 'cloudflare_blocked' && !opts?.skipNepseAlpha) {
      const na = intel.nepseAlpha;
      for (const ann of na.announcements || []) {
        const { doc } = this.upsertSourceDocumentWithVersioning({
          sourcePortal: 'nepsealpha',
          category: 'announcement',
          symbol: sym,
          companyName: na.companyName || sym,
          matchConfidence: 1.0,
          matchStatus: 'matched',
          sourceUrl: ann.url || na.infoUrl,
          title: ann.title,
          publishedDateAd: ann.publishedDate || null,
          rawContent: JSON.stringify(ann),
          rawExtension: 'json',
          extractedText: ann.bodyText || ann.title,
        });
        this.upsertNewsItem({
          docId: doc.docId,
          symbol: sym,
          sourcePortal: 'nepsealpha',
          category: 'announcement',
          title: ann.title,
          publishedDateAd: ann.publishedDate || null,
          sourceUrl: ann.url || na.infoUrl,
          summary: (ann.bodyText || ann.title).slice(0, 400),
          provenance: 'Third-Party Reporting',
          importanceScore: 68,
          sentimentBias: 'Neutral',
          tags: ['nepsealpha'],
          attachmentUrls: [],
          contentHash: doc.contentHash,
        });
        newsSynced++;
      }
    }

    return { newsSynced, actionsSynced };
  }

  public syncLedgerToArchive(ledger: CompanyLedgerFile): void {
    const sym = sanitizeSymbolForPath(ledger.symbol);
    this.upsertCompany({
      symbol: sym,
      companyName: ledger.companyName,
      sector: ledger.sector,
      sectorGroup: ledger.sectorGroup,
    });

    for (const rec of ledger.records) {
      const m = rec.metrics;
      const numericMetrics: Record<string, number | null> = {
        eps: m.eps.value,
        netProfit: m.netProfit.value,
        operatingProfit: m.operatingProfit.value,
        revenue: m.revenue.value,
        roePct: m.roePct.value,
        roaPct: m.roaPct.value,
        roicPct: m.roicPct.value,
        bvps: m.bvps.value,
        netWorth: m.netWorth.value,
        totalAssets: m.totalAssets.value,
        totalDebt: m.totalDebt.value,
        debtToEquity: m.debtToEquity.value,
        operatingCashFlow: m.operatingCashFlow.value,
        freeCashFlow: m.freeCashFlow.value,
        nplPct: m.nplPct.value,
        carPct: m.carPct.value,
        cdRatioPct: m.cdRatioPct.value,
        solvencyRatio: m.solvencyRatio.value,
        netPremium: m.netPremium.value,
        claimRatioPct: m.claimRatioPct.value,
        shareCapital: m.shareCapital.value,
        reserves: m.reserves.value,
        paidUpShares: m.outstandingShares.value,
      };
      const periodBasis: Phase5FinancialStatement['periodBasis'] =
        rec.quarter === 'Annual'
          ? 'Annual'
          : rec.dataQualityFlags.some((f: string) => /cumulative|ytd/i.test(f))
            ? 'Cumulative YTD'
            : 'Standalone Quarter';
      const sourcePortal: Phase5FinancialStatement['sourcePortal'] =
        rec.dataSource.toLowerCase().includes('merolagani')
          ? 'merolagani'
          : rec.dataSource.toLowerCase().includes('nepsealpha')
            ? 'nepsealpha'
            : rec.dataSource.toLowerCase().includes('sharesansar')
              ? 'sharesansar'
              : 'vault';

      this.upsertFinancialStatement({
        symbol: sym,
        sourcePortal,
        fiscalYear: rec.fiscalYear,
        quarter: rec.quarter,
        periodLabel: rec.periodLabel,
        statementScope: 'Standalone',
        periodBasis,
        extractionMethod: rec.metrics.netProfit.provenance === 'Calculated' ? 'Calculated' : 'Reported',
        restated: false,
        publicationDate: rec.publicationDate || rec.collectionDate || null,
        sourceUrl: rec.sourceUrl || null,
        contentHash: sha256Text(JSON.stringify(numericMetrics)),
        metricsJson: numericMetrics,
        notes: rec.dataQualityFlags || [],
      });
    }
  }

  public checkpointWal(): void {
    if (!this.db) return;
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Ignore if locked or already checkpointed
    }
  }
}
