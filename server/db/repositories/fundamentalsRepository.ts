import type {
  CompanyFinancialSnapshot,
  SavedFinancialIndexItem,
} from '../../financialScraper.ts';
import type {
  CompanyKnowledgeBaseEntry,
  CorporateActionRecord,
  LockInEventRecord,
  QuarterCode,
  QuarterlyStatementRecord,
  RegulatoryKbNotice,
  SectorGroup,
} from '../../../src/types/fundamental.ts';
import type { SqliteDatabase } from '../sqliteAdapter.ts';

export interface StoredCompanyLedger {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  updatedAt: string;
  records: QuarterlyStatementRecord[];
  officialSources: Array<{ title: string; uri: string; category: string }>;
}

export interface CompanyIntelSnapshotRow {
  symbol: string;
  shareSansar: unknown | null;
  articlesCache: unknown | null;
  nepseAlpha: unknown | null;
  distilled: unknown | null;
  updatedAt: string;
}

export interface KnowledgeArchiveManifestRow {
  docId: string;
  symbol: string;
  docType: string;
  title: string;
  sourceUrl: string | null;
  sha256: string | null;
  archivedAt: string;
  payload: Record<string, unknown>;
}

export class FundamentalsRepository {
  public readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  public getMetaVersion(scope = 'fundamentals'): number {
    return this.db.getMetaVersion(scope);
  }

  // ---- ShareSansar Financial Snapshots ----

  public countFinancialSnapshots(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM financial_snapshots');
    return Number(row?.cnt ?? 0);
  }

  public getFinancialSnapshot(symbol: string): CompanyFinancialSnapshot | null {
    const clean = symbol.trim().toUpperCase();
    const row = this.db.get<{
      symbol: string;
      company_name: string;
      sector: string;
      company_id: string;
      scraped_at: string;
      source_url: string;
      periods_json: string;
      tabs_json: string;
    }>('SELECT * FROM financial_snapshots WHERE symbol = ?', [clean]);
    if (!row) return null;
    try {
      return {
        symbol: row.symbol,
        companyName: row.company_name,
        sector: row.sector,
        companyId: row.company_id,
        scrapedAt: row.scraped_at,
        sourceUrl: row.source_url,
        periods: JSON.parse(row.periods_json),
        tabs: JSON.parse(row.tabs_json),
      };
    } catch {
      return null;
    }
  }

  public upsertFinancialSnapshot(snap: CompanyFinancialSnapshot): void {
    const clean = snap.symbol.trim().toUpperCase();
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO financial_snapshots (
        symbol, company_name, sector, company_id, scraped_at, source_url, periods_json, tabs_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET
        company_name = excluded.company_name,
        sector = excluded.sector,
        company_id = excluded.company_id,
        scraped_at = excluded.scraped_at,
        source_url = excluded.source_url,
        periods_json = excluded.periods_json,
        tabs_json = excluded.tabs_json,
        updated_at = excluded.updated_at`,
      [
        clean,
        snap.companyName || clean,
        snap.sector || 'Others',
        snap.companyId || '',
        snap.scrapedAt || now,
        snap.sourceUrl || '',
        JSON.stringify(snap.periods || []),
        JSON.stringify(snap.tabs || []),
        now,
      ]
    );
    this.db.bumpMetaVersion('fundamentals');
  }

  public listFinancialIndex(): SavedFinancialIndexItem[] {
    const rows = this.db.query<{
      symbol: string;
      company_name: string;
      sector: string;
      scraped_at: string;
      periods_json: string;
      tabs_json: string;
    }>('SELECT symbol, company_name, sector, scraped_at, periods_json, tabs_json FROM financial_snapshots ORDER BY symbol ASC');

    return rows.map((r) => {
      let periods: string[] = [];
      let tabTitles: string[] = [];
      try {
        periods = JSON.parse(r.periods_json);
      } catch {
        periods = [];
      }
      try {
        const tabs = JSON.parse(r.tabs_json) as Array<{ title?: string }>;
        tabTitles = Array.isArray(tabs) ? tabs.map((t) => String(t.title || '')) : [];
      } catch {
        tabTitles = [];
      }
      return {
        symbol: r.symbol,
        companyName: r.company_name,
        sector: r.sector,
        scrapedAt: r.scraped_at,
        periods,
        tabTitles,
        jsonFile: `data/financial/${r.symbol}.json`,
        csvFile: `data/financial/${r.symbol}.csv`,
      };
    });
  }

  // ---- Fundamental Vault Ledgers & Statements ----

  public countLedgers(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM fundamental_ledgers');
    return Number(row?.cnt ?? 0);
  }

  public countStatements(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM fundamental_statements');
    return Number(row?.cnt ?? 0);
  }

  public upsertLedger(ledger: StoredCompanyLedger): void {
    const sym = ledger.symbol.trim().toUpperCase();
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO fundamental_ledgers (
          symbol, company_name, sector, sector_group, updated_at, official_sources_json
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(symbol) DO UPDATE SET
          company_name = excluded.company_name,
          sector = excluded.sector,
          sector_group = excluded.sector_group,
          updated_at = excluded.updated_at,
          official_sources_json = excluded.official_sources_json`,
        [
          sym,
          ledger.companyName || sym,
          ledger.sector || 'Others',
          ledger.sectorGroup || 'Other',
          ledger.updatedAt || new Date().toISOString(),
          JSON.stringify(ledger.officialSources || []),
        ]
      );

      for (const rec of ledger.records || []) {
        const m = rec.metrics;
        this.db.run(
          `INSERT INTO fundamental_statements (
            id, symbol, fiscal_year, quarter, period_label, sort_key,
            publication_date, collection_date, data_source, source_url, validation_status,
            eps, net_profit, revenue, operating_profit, roe_pct, roa_pct, bvps,
            net_worth, total_assets, debt_to_equity, npl_pct, car_pct, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(symbol, fiscal_year, quarter) DO UPDATE SET
            id = excluded.id,
            period_label = excluded.period_label,
            sort_key = excluded.sort_key,
            publication_date = excluded.publication_date,
            collection_date = excluded.collection_date,
            data_source = excluded.data_source,
            source_url = excluded.source_url,
            validation_status = excluded.validation_status,
            eps = excluded.eps,
            net_profit = excluded.net_profit,
            revenue = excluded.revenue,
            operating_profit = excluded.operating_profit,
            roe_pct = excluded.roe_pct,
            roa_pct = excluded.roa_pct,
            bvps = excluded.bvps,
            net_worth = excluded.net_worth,
            total_assets = excluded.total_assets,
            debt_to_equity = excluded.debt_to_equity,
            npl_pct = excluded.npl_pct,
            car_pct = excluded.car_pct,
            payload_json = excluded.payload_json`,
          [
            rec.id,
            sym,
            rec.fiscalYear,
            rec.quarter,
            rec.periodLabel,
            rec.sortKey,
            rec.publicationDate ?? null,
            rec.collectionDate,
            rec.dataSource,
            rec.sourceUrl ?? null,
            rec.validationStatus,
            m?.eps?.value ?? null,
            m?.netProfit?.value ?? null,
            m?.revenue?.value ?? null,
            m?.operatingProfit?.value ?? null,
            m?.roePct?.value ?? null,
            m?.roaPct?.value ?? null,
            m?.bvps?.value ?? null,
            m?.netWorth?.value ?? null,
            m?.totalAssets?.value ?? null,
            m?.debtToEquity?.value ?? null,
            m?.nplPct?.value ?? null,
            m?.carPct?.value ?? null,
            JSON.stringify(rec),
          ]
        );
      }
    });
    this.db.bumpMetaVersion('fundamentals');
  }

  public upsertLedgersBatch(ledgers: StoredCompanyLedger[]): void {
    if (ledgers.length === 0) return;
    const now = new Date().toISOString();
    this.db.transaction(() => {
      for (const ledger of ledgers) {
        const sym = ledger.symbol.trim().toUpperCase();
        this.db.run(
          `INSERT INTO fundamental_ledgers (
            symbol, company_name, sector, sector_group, updated_at, official_sources_json
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(symbol) DO UPDATE SET
            company_name = excluded.company_name,
            sector = excluded.sector,
            sector_group = excluded.sector_group,
            updated_at = excluded.updated_at,
            official_sources_json = excluded.official_sources_json`,
          [
            sym,
            ledger.companyName || sym,
            ledger.sector || 'Others',
            ledger.sectorGroup || 'Other',
            ledger.updatedAt || now,
            JSON.stringify(ledger.officialSources || []),
          ]
        );

        for (const rec of ledger.records || []) {
          const m = rec.metrics;
          this.db.run(
            `INSERT INTO fundamental_statements (
              id, symbol, fiscal_year, quarter, period_label, sort_key,
              publication_date, collection_date, data_source, source_url, validation_status,
              eps, net_profit, revenue, operating_profit, roe_pct, roa_pct, bvps,
              net_worth, total_assets, debt_to_equity, npl_pct, car_pct, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(symbol, fiscal_year, quarter) DO UPDATE SET
              id = excluded.id,
              period_label = excluded.period_label,
              sort_key = excluded.sort_key,
              publication_date = excluded.publication_date,
              collection_date = excluded.collection_date,
              data_source = excluded.data_source,
              source_url = excluded.source_url,
              validation_status = excluded.validation_status,
              eps = excluded.eps,
              net_profit = excluded.net_profit,
              revenue = excluded.revenue,
              operating_profit = excluded.operating_profit,
              roe_pct = excluded.roe_pct,
              roa_pct = excluded.roa_pct,
              bvps = excluded.bvps,
              net_worth = excluded.net_worth,
              total_assets = excluded.total_assets,
              debt_to_equity = excluded.debt_to_equity,
              npl_pct = excluded.npl_pct,
              car_pct = excluded.car_pct,
              payload_json = excluded.payload_json`,
            [
              rec.id,
              sym,
              rec.fiscalYear,
              rec.quarter,
              rec.periodLabel,
              rec.sortKey,
              rec.publicationDate ?? null,
              rec.collectionDate,
              rec.dataSource,
              rec.sourceUrl ?? null,
              rec.validationStatus,
              m?.eps?.value ?? null,
              m?.netProfit?.value ?? null,
              m?.revenue?.value ?? null,
              m?.operatingProfit?.value ?? null,
              m?.roePct?.value ?? null,
              m?.roaPct?.value ?? null,
              m?.bvps?.value ?? null,
              m?.netWorth?.value ?? null,
              m?.totalAssets?.value ?? null,
              m?.debtToEquity?.value ?? null,
              m?.nplPct?.value ?? null,
              m?.carPct?.value ?? null,
              JSON.stringify(rec),
            ]
          );
        }
      }
    });
    this.db.bumpMetaVersion('fundamentals');
  }

  public getLedger(symbol: string): StoredCompanyLedger | null {
    const sym = symbol.trim().toUpperCase();
    const head = this.db.get<{
      symbol: string;
      company_name: string;
      sector: string;
      sector_group: SectorGroup;
      updated_at: string;
      official_sources_json: string;
    }>('SELECT * FROM fundamental_ledgers WHERE symbol = ?', [sym]);
    if (!head) return null;

    const stmtRows = this.db.query<{ payload_json: string }>(
      'SELECT payload_json FROM fundamental_statements WHERE symbol = ? ORDER BY sort_key DESC',
      [sym]
    );
    const records: QuarterlyStatementRecord[] = [];
    for (const r of stmtRows) {
      try {
        records.push(JSON.parse(r.payload_json) as QuarterlyStatementRecord);
      } catch {
        // skip corrupt row
      }
    }
    let officialSources: Array<{ title: string; uri: string; category: string }> = [];
    try {
      officialSources = JSON.parse(head.official_sources_json);
    } catch {
      officialSources = [];
    }

    return {
      symbol: head.symbol,
      companyName: head.company_name,
      sector: head.sector,
      sectorGroup: head.sector_group,
      updatedAt: head.updated_at,
      records,
      officialSources,
    };
  }

  public getAllLedgers(): StoredCompanyLedger[] {
    const heads = this.db.query<{
      symbol: string;
      company_name: string;
      sector: string;
      sector_group: SectorGroup;
      updated_at: string;
      official_sources_json: string;
    }>('SELECT * FROM fundamental_ledgers ORDER BY symbol ASC');

    if (heads.length === 0) return [];

    const allStmts = this.db.query<{ symbol: string; payload_json: string }>(
      'SELECT symbol, payload_json FROM fundamental_statements ORDER BY symbol ASC, sort_key DESC'
    );
    const bySym = new Map<string, QuarterlyStatementRecord[]>();
    for (const s of allStmts) {
      try {
        const rec = JSON.parse(s.payload_json) as QuarterlyStatementRecord;
        const arr = bySym.get(s.symbol);
        if (arr) arr.push(rec);
        else bySym.set(s.symbol, [rec]);
      } catch {
        // ignore corrupt payload
      }
    }

    return heads.map((h) => {
      let officialSources: Array<{ title: string; uri: string; category: string }> = [];
      try {
        officialSources = JSON.parse(h.official_sources_json);
      } catch {
        officialSources = [];
      }
      return {
        symbol: h.symbol,
        companyName: h.company_name,
        sector: h.sector,
        sectorGroup: h.sector_group,
        updatedAt: h.updated_at,
        records: bySym.get(h.symbol) ?? [],
        officialSources,
      };
    });
  }

  public hasQuarterData(symbol: string, fiscalYear: string, quarter: QuarterCode): boolean {
    const row = this.db.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM fundamental_statements
       WHERE symbol = ? AND fiscal_year = ? AND quarter = ? AND data_source != 'Cached Audit'
         AND (eps IS NOT NULL OR net_profit IS NOT NULL OR net_worth IS NOT NULL OR total_assets IS NOT NULL OR revenue IS NOT NULL)`,
      [symbol.trim().toUpperCase(), fiscalYear, quarter]
    );
    return Number(row?.cnt ?? 0) > 0;
  }

  public queryStatementsPaginated(opts: {
    symbol?: string;
    fiscalYear?: string;
    quarter?: string;
    page?: number;
    limit?: number;
  }): {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    rows: QuarterlyStatementRecord[];
  } {
    const page = Math.max(1, Math.floor(opts.page ?? 1));
    const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50)));
    const offset = (page - 1) * limit;

    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts.symbol) {
      clauses.push('symbol = ?');
      params.push(opts.symbol.trim().toUpperCase());
    }
    if (opts.fiscalYear) {
      clauses.push('fiscal_year = ?');
      params.push(opts.fiscalYear.trim());
    }
    if (opts.quarter) {
      clauses.push('quarter = ?');
      params.push(opts.quarter.trim());
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = this.db.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM fundamental_statements ${where}`,
      params
    );
    const total = Number(countRow?.cnt ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    const dataRows = this.db.query<{ payload_json: string }>(
      `SELECT payload_json FROM fundamental_statements ${where}
       ORDER BY sort_key DESC, symbol ASC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const rows: QuarterlyStatementRecord[] = [];
    for (const r of dataRows) {
      try {
        rows.push(JSON.parse(r.payload_json) as QuarterlyStatementRecord);
      } catch {
        // skip
      }
    }

    return { total, page, limit, totalPages, rows };
  }

  // ---- Fundamental Monitor State & KV ----

  public getMonitorState<T>(stateKey: string): T | null {
    const row = this.db.get<{ payload_json: string }>(
      'SELECT payload_json FROM fundamental_monitor_state WHERE state_key = ?',
      [stateKey]
    );
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(row.payload_json) as T;
    } catch {
      return null;
    }
  }

  public setMonitorState(stateKey: string, payload: unknown): void {
    this.db.run(
      `INSERT INTO fundamental_monitor_state (state_key, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(state_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [stateKey, JSON.stringify(payload), new Date().toISOString()]
    );
  }

  // ---- Regulatory KB (Notices, Company KB, Corporate Actions, Lock-In) ----

  public countRegulatoryNotices(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM regulatory_notices');
    return Number(row?.cnt ?? 0);
  }

  public countRegulatoryCompanies(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM regulatory_company_kb');
    return Number(row?.cnt ?? 0);
  }

  public listRegulatoryNotices(limit = 500): RegulatoryKbNotice[] {
    const rows = this.db.query<{ payload_json: string }>(
      'SELECT payload_json FROM regulatory_notices ORDER BY published_date DESC, retrieved_at DESC LIMIT ?',
      [limit]
    );
    const out: RegulatoryKbNotice[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.payload_json) as RegulatoryKbNotice);
      } catch {
        // ignore
      }
    }
    return out;
  }

  public upsertRegulatoryNotices(notices: RegulatoryKbNotice[]): void {
    if (notices.length === 0) return;
    this.db.transaction(() => {
      for (const n of notices) {
        this.db.run(
          `INSERT INTO regulatory_notices (
            id, agency, title, published_date, summary, url, symbols_json, impact, retrieved_at, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            agency = excluded.agency,
            title = excluded.title,
            published_date = excluded.published_date,
            summary = excluded.summary,
            url = excluded.url,
            symbols_json = excluded.symbols_json,
            impact = excluded.impact,
            retrieved_at = excluded.retrieved_at,
            payload_json = excluded.payload_json`,
          [
            n.id,
            n.agency,
            n.title,
            n.publishedDate ?? null,
            n.summary ?? '',
            n.url ?? null,
            JSON.stringify(n.symbols || []),
            n.impact || 'Neutral',
            n.retrievedAt || new Date().toISOString(),
            JSON.stringify(n),
          ]
        );
      }
    });
    this.db.bumpMetaVersion('regulatory_kb');
  }

  public listCompanyKbEntries(): Record<string, CompanyKnowledgeBaseEntry> {
    const rows = this.db.query<{ symbol: string; payload_json: string }>(
      'SELECT symbol, payload_json FROM regulatory_company_kb ORDER BY symbol ASC'
    );
    const out: Record<string, CompanyKnowledgeBaseEntry> = {};
    for (const r of rows) {
      try {
        out[r.symbol] = JSON.parse(r.payload_json) as CompanyKnowledgeBaseEntry;
      } catch {
        // ignore
      }
    }
    return out;
  }

  public upsertCompanyKbEntries(entries: CompanyKnowledgeBaseEntry[]): void {
    if (entries.length === 0) return;
    const now = new Date().toISOString();
    this.db.transaction(() => {
      for (const e of entries) {
        const sym = e.symbol.trim().toUpperCase();
        this.db.run(
          `INSERT INTO regulatory_company_kb (
            symbol, company_name, sector, sector_group, rating_grade, regulatory_standing, updated_at, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(symbol) DO UPDATE SET
            company_name = excluded.company_name,
            sector = excluded.sector,
            sector_group = excluded.sector_group,
            rating_grade = excluded.rating_grade,
            regulatory_standing = excluded.regulatory_standing,
            updated_at = excluded.updated_at,
            payload_json = excluded.payload_json`,
          [
            sym,
            e.companyName || sym,
            e.sector || 'Others',
            e.sectorGroup || 'Other',
            e.creditRating?.ratingGrade ?? null,
            e.regulatoryStanding || 'Standard Compliance',
            now,
            JSON.stringify(e),
          ]
        );
      }
    });
    this.db.bumpMetaVersion('regulatory_kb');
  }

  public listCorporateActions(symbol?: string): CorporateActionRecord[] {
    const rows = symbol
      ? this.db.query<{ payload_json: string }>(
          'SELECT payload_json FROM corporate_actions WHERE symbol = ? ORDER BY book_closure_date DESC, announcement_date DESC',
          [symbol.trim().toUpperCase()]
        )
      : this.db.query<{ payload_json: string }>(
          'SELECT payload_json FROM corporate_actions ORDER BY book_closure_date DESC, announcement_date DESC'
        );
    const out: CorporateActionRecord[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.payload_json) as CorporateActionRecord);
      } catch {
        // ignore
      }
    }
    return out;
  }

  public upsertCorporateActions(actions: CorporateActionRecord[]): void {
    if (actions.length === 0) return;
    this.db.transaction(() => {
      for (const ca of actions) {
        this.db.run(
          `INSERT INTO corporate_actions (
            id, symbol, company_name, fiscal_year, action_type, book_closure_date, announcement_date, headline, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            symbol = excluded.symbol,
            company_name = excluded.company_name,
            fiscal_year = excluded.fiscal_year,
            action_type = excluded.action_type,
            book_closure_date = excluded.book_closure_date,
            announcement_date = excluded.announcement_date,
            headline = excluded.headline,
            payload_json = excluded.payload_json`,
          [
            ca.id,
            ca.symbol.trim().toUpperCase(),
            ca.companyName || ca.symbol,
            ca.fiscalYear ?? null,
            ca.actionType,
            ca.bookClosureDate ?? null,
            ca.exDate ?? ca.agmDate ?? null,
            ca.headline || '',
            JSON.stringify(ca),
          ]
        );
      }
    });
    this.db.bumpMetaVersion('regulatory_kb');
  }

  public listLockInEvents(symbol?: string): LockInEventRecord[] {
    const rows = symbol
      ? this.db.query<{ payload_json: string }>(
          'SELECT payload_json FROM lock_in_events WHERE symbol = ? ORDER BY unlock_date ASC',
          [symbol.trim().toUpperCase()]
        )
      : this.db.query<{ payload_json: string }>(
          'SELECT payload_json FROM lock_in_events ORDER BY unlock_date ASC'
        );
    const out: LockInEventRecord[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.payload_json) as LockInEventRecord);
      } catch {
        // ignore
      }
    }
    return out;
  }

  public upsertLockInEvents(events: LockInEventRecord[]): void {
    if (events.length === 0) return;
    this.db.transaction(() => {
      for (const li of events) {
        this.db.run(
          `INSERT INTO lock_in_events (
            id, symbol, company_name, unlock_date, category, headline, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            symbol = excluded.symbol,
            company_name = excluded.company_name,
            unlock_date = excluded.unlock_date,
            category = excluded.category,
            headline = excluded.headline,
            payload_json = excluded.payload_json`,
          [
            li.id,
            li.symbol.trim().toUpperCase(),
            li.companyName || li.symbol,
            li.unlockDate,
            li.shareholderCategory || 'Other',
            li.headline || '',
            JSON.stringify(li),
          ]
        );
      }
    });
    this.db.bumpMetaVersion('regulatory_kb');
  }

  // ---- Company Intel Snapshots ----

  public countCompanyIntel(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM company_intel_snapshots');
    return Number(row?.cnt ?? 0);
  }

  public getCompanyIntel(symbol: string): CompanyIntelSnapshotRow | null {
    const row = this.db.get<{
      symbol: string;
      share_sansar_json: string | null;
      articles_cache_json: string | null;
      nepse_alpha_json: string | null;
      distilled_json: string | null;
      updated_at: string;
    }>('SELECT * FROM company_intel_snapshots WHERE symbol = ?', [symbol.trim().toUpperCase()]);
    if (!row) return null;
    const parseOpt = (s: string | null) => {
      if (!s) return null;
      try {
        return JSON.parse(s);
      } catch {
        return null;
      }
    };
    return {
      symbol: row.symbol,
      shareSansar: parseOpt(row.share_sansar_json),
      articlesCache: parseOpt(row.articles_cache_json),
      nepseAlpha: parseOpt(row.nepse_alpha_json),
      distilled: parseOpt(row.distilled_json),
      updatedAt: row.updated_at,
    };
  }

  public upsertCompanyIntel(
    symbol: string,
    patch: {
      shareSansar?: unknown;
      articlesCache?: unknown;
      nepseAlpha?: unknown;
      distilled?: unknown;
      updatedAt?: string;
    }
  ): void {
    const sym = symbol.trim().toUpperCase();
    const existing = this.getCompanyIntel(sym);
    const now = patch.updatedAt || new Date().toISOString();
    const toJson = (v: unknown) => (v !== undefined && v !== null ? JSON.stringify(v) : null);

    const shareSansar = patch.shareSansar !== undefined ? patch.shareSansar : existing?.shareSansar ?? null;
    const articlesCache =
      patch.articlesCache !== undefined ? patch.articlesCache : existing?.articlesCache ?? null;
    const nepseAlpha = patch.nepseAlpha !== undefined ? patch.nepseAlpha : existing?.nepseAlpha ?? null;
    const distilled = patch.distilled !== undefined ? patch.distilled : existing?.distilled ?? null;

    this.db.run(
      `INSERT INTO company_intel_snapshots (
        symbol, share_sansar_json, articles_cache_json, nepse_alpha_json, distilled_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET
        share_sansar_json = excluded.share_sansar_json,
        articles_cache_json = excluded.articles_cache_json,
        nepse_alpha_json = excluded.nepse_alpha_json,
        distilled_json = excluded.distilled_json,
        updated_at = excluded.updated_at`,
      [sym, toJson(shareSansar), toJson(articlesCache), toJson(nepseAlpha), toJson(distilled), now]
    );
  }

  public listAllCompanyIntel(): CompanyIntelSnapshotRow[] {
    const rows = this.db.query<{
      symbol: string;
      share_sansar_json: string | null;
      articles_cache_json: string | null;
      nepse_alpha_json: string | null;
      distilled_json: string | null;
      updated_at: string;
    }>('SELECT * FROM company_intel_snapshots ORDER BY symbol ASC');
    const parseOpt = (s: string | null) => {
      if (!s) return null;
      try {
        return JSON.parse(s);
      } catch {
        return null;
      }
    };
    return rows.map((row) => ({
      symbol: row.symbol,
      shareSansar: parseOpt(row.share_sansar_json),
      articlesCache: parseOpt(row.articles_cache_json),
      nepseAlpha: parseOpt(row.nepse_alpha_json),
      distilled: parseOpt(row.distilled_json),
      updatedAt: row.updated_at,
    }));
  }

  // ---- Knowledge Archive Manifest & Misc ----

  public listKnowledgeArchiveManifest(symbol?: string): KnowledgeArchiveManifestRow[] {
    const rows = symbol
      ? this.db.query<{
          doc_id: string;
          symbol: string;
          doc_type: string;
          title: string;
          source_url: string | null;
          sha256: string | null;
          archived_at: string;
          payload_json: string;
        }>('SELECT * FROM knowledge_archive_manifest WHERE symbol = ? ORDER BY archived_at DESC', [
          symbol.trim().toUpperCase(),
        ])
      : this.db.query<{
          doc_id: string;
          symbol: string;
          doc_type: string;
          title: string;
          source_url: string | null;
          sha256: string | null;
          archived_at: string;
          payload_json: string;
        }>('SELECT * FROM knowledge_archive_manifest ORDER BY archived_at DESC');

    return rows.map((r) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(r.payload_json);
      } catch {
        payload = {};
      }
      return {
        docId: r.doc_id,
        symbol: r.symbol,
        docType: r.doc_type,
        title: r.title,
        sourceUrl: r.source_url,
        sha256: r.sha256,
        archivedAt: r.archived_at,
        payload,
      };
    });
  }

  public upsertKnowledgeArchiveManifest(docs: KnowledgeArchiveManifestRow[]): void {
    if (docs.length === 0) return;
    this.db.transaction(() => {
      for (const d of docs) {
        this.db.run(
          `INSERT INTO knowledge_archive_manifest (
            doc_id, symbol, doc_type, title, source_url, sha256, archived_at, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(doc_id) DO UPDATE SET
            symbol = excluded.symbol,
            doc_type = excluded.doc_type,
            title = excluded.title,
            source_url = excluded.source_url,
            sha256 = excluded.sha256,
            archived_at = excluded.archived_at,
            payload_json = excluded.payload_json`,
          [
            d.docId,
            d.symbol.trim().toUpperCase(),
            d.docType,
            d.title,
            d.sourceUrl ?? null,
            d.sha256 ?? null,
            d.archivedAt || new Date().toISOString(),
            JSON.stringify(d.payload || {}),
          ]
        );
      }
    });
  }

  public getArchiveMisc<T>(storeKey: string): T | null {
    const row = this.db.get<{ payload_json: string }>(
      'SELECT payload_json FROM knowledge_archive_misc WHERE store_key = ?',
      [storeKey]
    );
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(row.payload_json) as T;
    } catch {
      return null;
    }
  }

  public setArchiveMisc(storeKey: string, payload: unknown): void {
    this.db.run(
      `INSERT INTO knowledge_archive_misc (store_key, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(store_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [storeKey, JSON.stringify(payload), new Date().toISOString()]
    );
  }
}
