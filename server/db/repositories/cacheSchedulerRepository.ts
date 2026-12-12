import type {
  MacroResearchResponse,
  SchedulerConfig,
  SchedulerLogEntry,
  StockResearchResponse,
} from '../../../src/types/market.ts';
import type { SqliteDatabase } from '../sqliteAdapter.ts';

export interface ResearchCacheEntryRow<T = unknown> {
  cacheKey: string;
  kind: 'macro' | 'stock';
  symbol: string | null;
  searchedDate: string | null;
  expiresAt: number;
  savedAt: string;
  data: T;
}

export interface PersistedSchedulerStateRow {
  config: SchedulerConfig;
  lastKbCrawlDate: string | null;
  lastGitHubPushDate: string | null;
  lastGitHubPushAt: string | null;
}

export class CacheSchedulerRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  // ---- Fundamental Audits (formerly .fundamental-intel.json) ----

  public countFundamentalAudits(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM fundamental_audits');
    return Number(row?.cnt ?? 0);
  }

  public getFundamentalAudit(symbol: string): StockResearchResponse | null {
    const row = this.db.get<{ payload_json: string }>(
      'SELECT payload_json FROM fundamental_audits WHERE symbol = ?',
      [symbol.trim().toUpperCase()]
    );
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(row.payload_json) as StockResearchResponse;
    } catch {
      return null;
    }
  }

  public loadAllFundamentalAudits(): Record<string, StockResearchResponse> {
    const rows = this.db.query<{ symbol: string; payload_json: string }>(
      'SELECT symbol, payload_json FROM fundamental_audits ORDER BY symbol ASC'
    );
    const out: Record<string, StockResearchResponse> = {};
    for (const r of rows) {
      try {
        out[r.symbol] = JSON.parse(r.payload_json) as StockResearchResponse;
      } catch {
        // skip
      }
    }
    return out;
  }

  public upsertFundamentalAudit(audit: StockResearchResponse): void {
    const sym = audit.symbol.trim().toUpperCase();
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO fundamental_audits (
        symbol, retrieved_at, verdict, payload_json, updated_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET
        retrieved_at = excluded.retrieved_at,
        verdict = excluded.verdict,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at`,
      [
        sym,
        audit.generatedAt || now,
        audit.recommendation ?? null,
        JSON.stringify(audit),
        now,
      ]
    );
    this.db.bumpMetaVersion('fundamental_audits');
  }

  public upsertFundamentalAuditsBatch(audits: StockResearchResponse[]): void {
    if (audits.length === 0) return;
    this.db.transaction(() => {
      for (const a of audits) {
        this.upsertFundamentalAudit(a);
      }
    });
  }

  // ---- Macro Snapshots (formerly .macro-rates-cache.json) ----

  public getMacroSnapshot(snapshotKey = 'latest'): MacroResearchResponse | null {
    const row = this.db.get<{ payload_json: string }>(
      'SELECT payload_json FROM macro_snapshots WHERE snapshot_key = ?',
      [snapshotKey]
    );
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(row.payload_json) as MacroResearchResponse;
    } catch {
      return null;
    }
  }

  public saveMacroSnapshot(macro: MacroResearchResponse, snapshotKey = 'latest'): void {
    this.db.run(
      `INSERT INTO macro_snapshots (snapshot_key, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(snapshot_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [snapshotKey, JSON.stringify(macro), new Date().toISOString()]
    );
  }

  // ---- Research AI Cache (formerly .research-cache.json) ----

  public loadResearchCacheEntries(kind?: 'macro' | 'stock'): ResearchCacheEntryRow[] {
    const rows = kind
      ? this.db.query<{
          cache_key: string;
          kind: 'macro' | 'stock';
          symbol: string | null;
          searched_date: string | null;
          expires_at: number;
          saved_at: string;
          payload_json: string;
        }>('SELECT * FROM research_ai_cache WHERE kind = ? ORDER BY saved_at DESC', [kind])
      : this.db.query<{
          cache_key: string;
          kind: 'macro' | 'stock';
          symbol: string | null;
          searched_date: string | null;
          expires_at: number;
          saved_at: string;
          payload_json: string;
        }>('SELECT * FROM research_ai_cache ORDER BY saved_at DESC');

    const out: ResearchCacheEntryRow[] = [];
    for (const r of rows) {
      try {
        out.push({
          cacheKey: r.cache_key,
          kind: r.kind,
          symbol: r.symbol,
          searchedDate: r.searched_date,
          expiresAt: r.expires_at,
          savedAt: r.saved_at,
          data: JSON.parse(r.payload_json),
        });
      } catch {
        // skip
      }
    }
    return out;
  }

  public upsertResearchCacheEntry(entry: ResearchCacheEntryRow): void {
    this.db.run(
      `INSERT INTO research_ai_cache (
        cache_key, kind, symbol, searched_date, expires_at, saved_at, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        kind = excluded.kind,
        symbol = excluded.symbol,
        searched_date = excluded.searched_date,
        expires_at = excluded.expires_at,
        saved_at = excluded.saved_at,
        payload_json = excluded.payload_json`,
      [
        entry.cacheKey,
        entry.kind,
        entry.symbol ? entry.symbol.trim().toUpperCase() : null,
        entry.searchedDate ?? null,
        entry.expiresAt,
        entry.savedAt,
        JSON.stringify(entry.data),
      ]
    );
  }

  public upsertResearchCacheBatch(entries: ResearchCacheEntryRow[]): void {
    if (entries.length === 0) return;
    this.db.transaction(() => {
      for (const e of entries) {
        this.upsertResearchCacheEntry(e);
      }
    });
  }

  // ---- Scheduler State & Logs (formerly scheduler.json) ----

  public getSchedulerState(stateKey = 'default'): PersistedSchedulerStateRow | null {
    const row = this.db.get<{
      config_json: string;
      last_kb_crawl_date: string | null;
      last_github_push_date: string | null;
      last_github_push_at: string | null;
    }>('SELECT * FROM scheduler_state WHERE state_key = ?', [stateKey]);
    if (!row) return null;
    try {
      return {
        config: JSON.parse(row.config_json) as SchedulerConfig,
        lastKbCrawlDate: row.last_kb_crawl_date,
        lastGitHubPushDate: row.last_github_push_date,
        lastGitHubPushAt: row.last_github_push_at,
      };
    } catch {
      return null;
    }
  }

  public saveSchedulerState(state: PersistedSchedulerStateRow, stateKey = 'default'): void {
    this.db.run(
      `INSERT INTO scheduler_state (
        state_key, config_json, last_kb_crawl_date, last_github_push_date, last_github_push_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(state_key) DO UPDATE SET
        config_json = excluded.config_json,
        last_kb_crawl_date = excluded.last_kb_crawl_date,
        last_github_push_date = excluded.last_github_push_date,
        last_github_push_at = excluded.last_github_push_at,
        updated_at = excluded.updated_at`,
      [
        stateKey,
        JSON.stringify(state.config),
        state.lastKbCrawlDate ?? null,
        state.lastGitHubPushDate ?? null,
        state.lastGitHubPushAt ?? null,
        new Date().toISOString(),
      ]
    );
  }

  public listSchedulerLogs(limit = 60): SchedulerLogEntry[] {
    const rows = this.db.query<{
      id: string;
      timestamp: string;
      trigger: SchedulerLogEntry['trigger'];
      status: SchedulerLogEntry['status'];
      trading_date: string | null;
      rows_saved: number;
      duration_ms: number;
      message: string;
    }>('SELECT * FROM scheduler_logs ORDER BY timestamp DESC LIMIT ?', [limit]);

    return rows.map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      trigger: r.trigger,
      status: r.status,
      tradingDate: r.trading_date,
      rowsSaved: r.rows_saved,
      durationMs: r.duration_ms,
      message: r.message,
    }));
  }

  public appendSchedulerLog(entry: SchedulerLogEntry): void {
    this.db.run(
      `INSERT INTO scheduler_logs (
        id, timestamp, trigger, status, trading_date, rows_saved, duration_ms, message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        timestamp = excluded.timestamp,
        trigger = excluded.trigger,
        status = excluded.status,
        trading_date = excluded.trading_date,
        rows_saved = excluded.rows_saved,
        duration_ms = excluded.duration_ms,
        message = excluded.message`,
      [
        entry.id,
        entry.timestamp,
        entry.trigger,
        entry.status,
        entry.tradingDate ?? null,
        entry.rowsSaved,
        entry.durationMs,
        entry.message,
      ]
    );
  }

  public upsertSchedulerLogsBatch(entries: SchedulerLogEntry[]): void {
    if (entries.length === 0) return;
    this.db.transaction(() => {
      for (const e of entries) {
        this.appendSchedulerLog(e);
      }
    });
  }
}
