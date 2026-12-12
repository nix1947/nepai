import type {
  KnowledgeBaseCompanyMetadata,
  ValuationHistorySnapshot,
} from '../../../src/types/valuation.ts';
import type { SqliteDatabase } from '../sqliteAdapter.ts';

export interface ValuationFyRecordRow {
  symbol: string;
  fiscalYear: string;
  fySlug: string;
  summary: unknown | null;
  valuation: unknown | null;
  statements: unknown | null;
  intelligence: unknown | null;
  sources: unknown | null;
  markdownNote: string | null;
  updatedAt: string;
}

export interface RegulatoryArchiveDocRow {
  docId: string;
  agencyCode: string;
  publishedDateAd: string | null;
  marketImpactScore: number | null;
  title: string;
  payload: Record<string, unknown>;
  updatedAt: string;
}

export interface RegulatoryDailyReportRow {
  reportDate: string;
  generatedAt: string;
  headline: string | null;
  markdownContent: string | null;
  payload: Record<string, unknown>;
}

export class KnowledgeValuationRepository {
  public readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  // ---- Valuation Company Metadata ----

  public countValuationCompanies(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM valuation_company_metadata');
    return Number(row?.cnt ?? 0);
  }

  public hasCompanyMetadata(symbol: string): boolean {
    const row = this.db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM valuation_company_metadata WHERE symbol = ?',
      [symbol.trim().toUpperCase()]
    );
    return Number(row?.cnt ?? 0) > 0;
  }

  public getCompanyMetadata(symbol: string): KnowledgeBaseCompanyMetadata | null {
    const row = this.db.get<{ payload_json: string }>(
      'SELECT payload_json FROM valuation_company_metadata WHERE symbol = ?',
      [symbol.trim().toUpperCase()]
    );
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(row.payload_json) as KnowledgeBaseCompanyMetadata;
    } catch {
      return null;
    }
  }

  public listCompanyMetadata(): KnowledgeBaseCompanyMetadata[] {
    const rows = this.db.query<{ payload_json: string }>(
      'SELECT payload_json FROM valuation_company_metadata ORDER BY symbol ASC'
    );
    const out: KnowledgeBaseCompanyMetadata[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.payload_json) as KnowledgeBaseCompanyMetadata);
      } catch {
        // skip
      }
    }
    return out;
  }

  public upsertCompanyMetadata(meta: KnowledgeBaseCompanyMetadata): void {
    const sym = meta.symbol.trim().toUpperCase();
    this.db.run(
      `INSERT INTO valuation_company_metadata (
        symbol, company_name, sector, sector_group, latest_available_fy, updated_at, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET
        company_name = excluded.company_name,
        sector = excluded.sector,
        sector_group = excluded.sector_group,
        latest_available_fy = excluded.latest_available_fy,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json`,
      [
        sym,
        meta.companyName || sym,
        meta.sector || 'Others',
        meta.sectorGroup || 'Other',
        meta.latestAvailableFy ?? null,
        meta.lastAnalysisUpdate || new Date().toISOString(),
        JSON.stringify(meta),
      ]
    );
  }

  // ---- Valuation FY Records ----

  public getFyRecord(symbol: string, fiscalYear: string): ValuationFyRecordRow | null {
    const row = this.db.get<{
      symbol: string;
      fiscal_year: string;
      fy_slug: string;
      summary_json: string | null;
      valuation_json: string | null;
      statements_json: string | null;
      intelligence_json: string | null;
      sources_json: string | null;
      markdown_note: string | null;
      updated_at: string;
    }>('SELECT * FROM valuation_fy_records WHERE symbol = ? AND fiscal_year = ?', [
      symbol.trim().toUpperCase(),
      fiscalYear,
    ]);
    if (!row) return null;
    return this.mapFyRow(row);
  }

  public listFyRecords(symbol: string): ValuationFyRecordRow[] {
    const rows = this.db.query<{
      symbol: string;
      fiscal_year: string;
      fy_slug: string;
      summary_json: string | null;
      valuation_json: string | null;
      statements_json: string | null;
      intelligence_json: string | null;
      sources_json: string | null;
      markdown_note: string | null;
      updated_at: string;
    }>('SELECT * FROM valuation_fy_records WHERE symbol = ? ORDER BY fiscal_year DESC', [
      symbol.trim().toUpperCase(),
    ]);
    return rows.map((r) => this.mapFyRow(r));
  }

  private mapFyRow(row: {
    symbol: string;
    fiscal_year: string;
    fy_slug: string;
    summary_json: string | null;
    valuation_json: string | null;
    statements_json: string | null;
    intelligence_json: string | null;
    sources_json: string | null;
    markdown_note: string | null;
    updated_at: string;
  }): ValuationFyRecordRow {
    const p = (s: string | null) => {
      if (!s) return null;
      try {
        return JSON.parse(s);
      } catch {
        return null;
      }
    };
    return {
      symbol: row.symbol,
      fiscalYear: row.fiscal_year,
      fySlug: row.fy_slug,
      summary: p(row.summary_json),
      valuation: p(row.valuation_json),
      statements: p(row.statements_json),
      intelligence: p(row.intelligence_json),
      sources: p(row.sources_json),
      markdownNote: row.markdown_note,
      updatedAt: row.updated_at,
    };
  }

  public upsertFyRecord(rec: ValuationFyRecordRow): void {
    const sym = rec.symbol.trim().toUpperCase();
    const toJson = (v: unknown) => (v !== undefined && v !== null ? JSON.stringify(v) : null);
    this.db.run(
      `INSERT INTO valuation_fy_records (
        symbol, fiscal_year, fy_slug, summary_json, valuation_json,
        statements_json, intelligence_json, sources_json, markdown_note, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(symbol, fiscal_year) DO UPDATE SET
        fy_slug = excluded.fy_slug,
        summary_json = COALESCE(excluded.summary_json, valuation_fy_records.summary_json),
        valuation_json = COALESCE(excluded.valuation_json, valuation_fy_records.valuation_json),
        statements_json = COALESCE(excluded.statements_json, valuation_fy_records.statements_json),
        intelligence_json = COALESCE(excluded.intelligence_json, valuation_fy_records.intelligence_json),
        sources_json = COALESCE(excluded.sources_json, valuation_fy_records.sources_json),
        markdown_note = COALESCE(excluded.markdown_note, valuation_fy_records.markdown_note),
        updated_at = excluded.updated_at`,
      [
        sym,
        rec.fiscalYear,
        rec.fySlug,
        toJson(rec.summary),
        toJson(rec.valuation),
        toJson(rec.statements),
        toJson(rec.intelligence),
        toJson(rec.sources),
        rec.markdownNote ?? null,
        rec.updatedAt || new Date().toISOString(),
      ]
    );
  }

  // ---- Valuation History ----

  public getValuationHistory(symbol: string, limit = 40): ValuationHistorySnapshot[] {
    const rows = this.db.query<{ payload_json: string }>(
      'SELECT payload_json FROM valuation_history WHERE symbol = ? ORDER BY recorded_at DESC LIMIT ?',
      [symbol.trim().toUpperCase(), limit]
    );
    const out: ValuationHistorySnapshot[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.payload_json) as ValuationHistorySnapshot);
      } catch {
        // skip
      }
    }
    return out;
  }

  public upsertValuationSnapshot(symbol: string, snapshotId: string, snap: ValuationHistorySnapshot): void {
    const sym = symbol.trim().toUpperCase();
    this.db.run(
      `INSERT INTO valuation_history (symbol, snapshot_id, recorded_at, payload_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(symbol, snapshot_id) DO UPDATE SET
         recorded_at = excluded.recorded_at,
         payload_json = excluded.payload_json`,
      [sym, snapshotId, snap.date || new Date().toISOString(), JSON.stringify(snap)]
    );
  }

  // ---- Valuation Registry & Staging State ----

  public getRegistryState<T>(stateKey: string): T | null {
    const row = this.db.get<{ payload_json: string }>(
      'SELECT payload_json FROM valuation_registry_state WHERE state_key = ?',
      [stateKey]
    );
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(row.payload_json) as T;
    } catch {
      return null;
    }
  }

  public setRegistryState(stateKey: string, payload: unknown): void {
    this.db.run(
      `INSERT INTO valuation_registry_state (state_key, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(state_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [stateKey, JSON.stringify(payload), new Date().toISOString()]
    );
  }

  // ---- Phase 4 Regulatory Archive Docs, Daily Reports & Run History ----

  public countRegulatoryArchiveDocs(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM regulatory_archive_docs');
    return Number(row?.cnt ?? 0);
  }

  public listRegulatoryArchiveDocs(opts?: {
    agencyCode?: string;
    limit?: number;
  }): RegulatoryArchiveDocRow[] {
    const limit = Math.max(1, Math.min(2000, opts?.limit ?? 1000));
    const rows = opts?.agencyCode
      ? this.db.query<{
          doc_id: string;
          agency_code: string;
          published_date_ad: string | null;
          market_impact_score: number | null;
          title: string;
          payload_json: string;
          updated_at: string;
        }>(
          'SELECT * FROM regulatory_archive_docs WHERE agency_code = ? ORDER BY published_date_ad DESC, updated_at DESC LIMIT ?',
          [opts.agencyCode, limit]
        )
      : this.db.query<{
          doc_id: string;
          agency_code: string;
          published_date_ad: string | null;
          market_impact_score: number | null;
          title: string;
          payload_json: string;
          updated_at: string;
        }>('SELECT * FROM regulatory_archive_docs ORDER BY published_date_ad DESC, updated_at DESC LIMIT ?', [
          limit,
        ]);

    return rows.map((r) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(r.payload_json);
      } catch {
        payload = {};
      }
      return {
        docId: r.doc_id,
        agencyCode: r.agency_code,
        publishedDateAd: r.published_date_ad,
        marketImpactScore: r.market_impact_score,
        title: r.title,
        payload,
        updatedAt: r.updated_at,
      };
    });
  }

  public upsertRegulatoryArchiveDocs(docs: RegulatoryArchiveDocRow[]): void {
    if (docs.length === 0) return;
    this.db.transaction(() => {
      for (const d of docs) {
        this.db.run(
          `INSERT INTO regulatory_archive_docs (
            doc_id, agency_code, published_date_ad, market_impact_score, title, payload_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(doc_id) DO UPDATE SET
            agency_code = excluded.agency_code,
            published_date_ad = excluded.published_date_ad,
            market_impact_score = excluded.market_impact_score,
            title = excluded.title,
            payload_json = excluded.payload_json,
            updated_at = excluded.updated_at`,
          [
            d.docId,
            d.agencyCode,
            d.publishedDateAd ?? null,
            d.marketImpactScore ?? null,
            d.title,
            JSON.stringify(d.payload || {}),
            d.updatedAt || new Date().toISOString(),
          ]
        );
      }
    });
  }

  public listRegulatoryDailyReports(limit = 30): RegulatoryDailyReportRow[] {
    const rows = this.db.query<{
      report_date: string;
      generated_at: string;
      headline: string | null;
      markdown_content: string | null;
      payload_json: string;
    }>('SELECT * FROM regulatory_daily_reports ORDER BY report_date DESC LIMIT ?', [limit]);

    return rows.map((r) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(r.payload_json);
      } catch {
        payload = {};
      }
      return {
        reportDate: r.report_date,
        generatedAt: r.generated_at,
        headline: r.headline,
        markdownContent: r.markdown_content,
        payload,
      };
    });
  }

  public upsertRegulatoryDailyReport(report: RegulatoryDailyReportRow): void {
    this.db.run(
      `INSERT INTO regulatory_daily_reports (
        report_date, generated_at, headline, markdown_content, payload_json
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(report_date) DO UPDATE SET
        generated_at = excluded.generated_at,
        headline = excluded.headline,
        markdown_content = excluded.markdown_content,
        payload_json = excluded.payload_json`,
      [
        report.reportDate,
        report.generatedAt || new Date().toISOString(),
        report.headline ?? null,
        report.markdownContent ?? null,
        JSON.stringify(report.payload || {}),
      ]
    );
  }

  public listRegulatoryRunHistory<T = Record<string, unknown>>(limit = 30): T[] {
    const rows = this.db.query<{ payload_json: string }>(
      'SELECT payload_json FROM regulatory_run_history ORDER BY report_date DESC, started_at DESC LIMIT ?',
      [limit]
    );
    const out: T[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.payload_json) as T);
      } catch {
        // skip
      }
    }
    return out;
  }

  public upsertRegulatoryRunHistory(
    items: Array<{ runId: string; reportDate: string; startedAt: string; payload: unknown }>
  ): void {
    if (items.length === 0) return;
    this.db.transaction(() => {
      for (const item of items) {
        this.db.run(
          `INSERT INTO regulatory_run_history (run_id, report_date, started_at, payload_json)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(run_id) DO UPDATE SET
             report_date = excluded.report_date,
             started_at = excluded.started_at,
             payload_json = excluded.payload_json`,
          [item.runId, item.reportDate, item.startedAt, JSON.stringify(item.payload)]
        );
      }
    });
  }
}
