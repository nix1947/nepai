import type { DailyAggregate, PriceRow } from '../../../src/types/market.ts';
import { getNepseSector } from '../../sectors.ts';
import type { SqliteDatabase } from '../sqliteAdapter.ts';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DIGIT_RE = /\d/;

export interface DailySymbolIndicatorRow {
  tradingDate: string;
  symbol: string;
  avgVol20: number | null;
  avgTurn20: number | null;
  sma20: number | null;
  sma50: number | null;
  rsi14: number | null;
  atr14: number | null;
  ret5d: number | null;
  ret20d: number | null;
  upDownVolRatio20: number | null;
  closePosPct: number | null;
}

interface RawDailyPriceRow {
  trading_date: string;
  symbol: string;
  name: string;
  conf: number | null;
  open: number;
  high: number;
  low: number;
  close: number;
  ltp: number;
  close_ltp: number | null;
  close_ltp_pct: number | null;
  vwap: number | null;
  volume: number;
  prev_close: number;
  turnover: number;
  trans: number;
  diff: number;
  price_range: number | null;
  diff_pct: number;
  range_pct: number | null;
  vwap_pct: number | null;
  d120: number | null;
  d180: number | null;
  w52_high: number | null;
  w52_low: number | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clip(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function mapRow(r: RawDailyPriceRow): PriceRow {
  return {
    date: r.trading_date,
    symbol: r.symbol,
    name: r.name,
    conf: r.conf,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    ltp: r.ltp,
    close_ltp: r.close_ltp,
    close_ltp_pct: r.close_ltp_pct,
    vwap: r.vwap,
    volume: r.volume,
    prev_close: r.prev_close,
    turnover: r.turnover,
    trans: r.trans,
    diff: r.diff,
    price_range: r.price_range,
    diff_pct: r.diff_pct,
    range_pct: r.range_pct,
    vwap_pct: r.vwap_pct,
    d120: r.d120,
    d180: r.d180,
    w52_high: r.w52_high,
    w52_low: r.w52_low,
  };
}

const PRICE_SORT_COLS = new Set([
  'symbol',
  'close',
  'ltp',
  'volume',
  'turnover',
  'trans',
  'diff_pct',
]);

export class MarketRepository {
  private readonly db: SqliteDatabase;
  private multiHistoryCache: {
    version: number;
    entries: Map<string, Map<string, PriceRow[]>>;
  } | null = null;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  public getMetaVersion(): number {
    return this.db.getMetaVersion('market');
  }

  public getAvailableDates(): string[] {
    const rows = this.db.query<{ trading_date: string }>(
      'SELECT trading_date FROM daily_market_aggregates ORDER BY trading_date ASC'
    );
    if (rows.length > 0) {
      return rows.map((r) => r.trading_date);
    }
    return this.db
      .query<{ trading_date: string }>(
        'SELECT DISTINCT trading_date FROM daily_prices ORDER BY trading_date ASC'
      )
      .map((r) => r.trading_date);
  }

  public hasDate(tradingDate: string): boolean {
    if (!DATE_RE.test(tradingDate)) return false;
    const row = this.db.get<{ one: number }>(
      'SELECT 1 AS one FROM daily_prices WHERE trading_date = ? LIMIT 1',
      [tradingDate]
    );
    return Boolean(row);
  }

  public getDayPrices(tradingDate: string, equityOnly = false): PriceRow[] {
    if (!DATE_RE.test(tradingDate)) return [];
    if (equityOnly) {
      const rows = this.db.query<RawDailyPriceRow>(
        `SELECT dp.*
         FROM daily_prices dp
         JOIN symbols s ON s.symbol = dp.symbol
         WHERE dp.trading_date = ? AND s.is_equity = 1 AND dp.close >= 50`,
        [tradingDate]
      );
      return rows.map(mapRow);
    }
    const rows = this.db.query<RawDailyPriceRow>(
      'SELECT * FROM daily_prices WHERE trading_date = ?',
      [tradingDate]
    );
    return rows.map(mapRow);
  }

  public getSymbolHistory(symbol: string, endDate?: string, days?: number): PriceRow[] {
    const sym = symbol.trim().toUpperCase();
    if (!sym) return [];
    const hasEnd = Boolean(endDate && DATE_RE.test(endDate));
    if (days && days > 0) {
      const limit = Math.max(1, Math.min(5000, Math.round(days)));
      const rows = hasEnd
        ? this.db.query<RawDailyPriceRow>(
            `SELECT * FROM (
               SELECT * FROM daily_prices
               WHERE symbol = ? AND trading_date <= ?
               ORDER BY trading_date DESC
               LIMIT ?
             ) sub ORDER BY trading_date ASC`,
            [sym, endDate!, limit]
          )
        : this.db.query<RawDailyPriceRow>(
            `SELECT * FROM (
               SELECT * FROM daily_prices
               WHERE symbol = ?
               ORDER BY trading_date DESC
               LIMIT ?
             ) sub ORDER BY trading_date ASC`,
            [sym, limit]
          );
      return rows.map(mapRow);
    }

    const rows = hasEnd
      ? this.db.query<RawDailyPriceRow>(
          'SELECT * FROM daily_prices WHERE symbol = ? AND trading_date <= ? ORDER BY trading_date ASC',
          [sym, endDate!]
        )
      : this.db.query<RawDailyPriceRow>(
          'SELECT * FROM daily_prices WHERE symbol = ? ORDER BY trading_date ASC',
          [sym]
        );
    return rows.map(mapRow);
  }

  public getPricesByDateRange(
    startDate: string,
    endDate: string,
    equityOnly = false
  ): PriceRow[] {
    if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate) || startDate > endDate) return [];
    const rows = equityOnly
      ? this.db.query<RawDailyPriceRow>(
          `SELECT dp.*
           FROM daily_prices dp
           JOIN symbols s ON s.symbol = dp.symbol
           WHERE dp.trading_date >= ? AND dp.trading_date <= ?
             AND s.is_equity = 1 AND dp.close >= 50
           ORDER BY dp.trading_date ASC, dp.symbol ASC`,
          [startDate, endDate]
        )
      : this.db.query<RawDailyPriceRow>(
          `SELECT * FROM daily_prices
           WHERE trading_date >= ? AND trading_date <= ?
           ORDER BY trading_date ASC, symbol ASC`,
          [startDate, endDate]
        );
    return rows.map(mapRow);
  }

  public getRecentWindowPrices(
    endDate: string | undefined,
    limitDays: number,
    equityOnly = false
  ): {
    dates: string[];
    bySymbol: Map<string, PriceRow[]>;
    byDate: Map<string, PriceRow[]>;
  } {
    const cleanDays = Math.max(1, Math.min(500, Math.round(limitDays)));
    const hasEnd = Boolean(endDate && DATE_RE.test(endDate));
    const dateRows = hasEnd
      ? this.db.query<{ trading_date: string }>(
          `SELECT DISTINCT trading_date FROM daily_prices
           WHERE trading_date <= ?
           ORDER BY trading_date DESC
           LIMIT ?`,
          [endDate!, cleanDays]
        )
      : this.db.query<{ trading_date: string }>(
          `SELECT DISTINCT trading_date FROM daily_prices
           ORDER BY trading_date DESC
           LIMIT ?`,
          [cleanDays]
        );

    const dates = dateRows.map((d) => d.trading_date).reverse();
    const bySymbol = new Map<string, PriceRow[]>();
    const byDate = new Map<string, PriceRow[]>();
    if (dates.length === 0) return { dates, bySymbol, byDate };

    const minDate = dates[0];
    const maxDate = dates[dates.length - 1];
    const rows = this.getPricesByDateRange(minDate, maxDate, equityOnly);
    for (const r of rows) {
      let sArr = bySymbol.get(r.symbol);
      if (!sArr) {
        sArr = [];
        bySymbol.set(r.symbol, sArr);
      }
      sArr.push(r);

      let dArr = byDate.get(r.date);
      if (!dArr) {
        dArr = [];
        byDate.set(r.date, dArr);
      }
      dArr.push(r);
    }
    return { dates, bySymbol, byDate };
  }

  public getMultiSymbolHistory(
    symbols: string[],
    endDate?: string,
    days?: number
  ): Map<string, PriceRow[]> {
    const out = new Map<string, PriceRow[]>();
    const cleanSyms = Array.from(
      new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
    );
    if (cleanSyms.length === 0) return out;
    cleanSyms.sort();

    const hasEnd = Boolean(endDate && DATE_RE.test(endDate));
    const cleanDays = days && days > 0 ? Math.max(1, Math.min(1000, Math.round(days))) : 0;
    const version = this.getMetaVersion();
    const cacheKey = `${hasEnd ? endDate : ''}:${cleanDays}:${cleanSyms.length}:${cleanSyms[0]}:${cleanSyms[cleanSyms.length - 1]}`;
    if (this.multiHistoryCache && this.multiHistoryCache.version === version) {
      const cached = this.multiHistoryCache.entries.get(cacheKey);
      if (cached) {
        return cached;
      }
    } else {
      this.multiHistoryCache = { version, entries: new Map() };
    }

    const symSet = new Set(cleanSyms);
    let rows: RawDailyPriceRow[];
    if (cleanDays > 0) {
      const dateRows = hasEnd
        ? this.db.query<{ trading_date: string }>(
            `SELECT DISTINCT trading_date FROM daily_prices WHERE trading_date <= ? ORDER BY trading_date DESC LIMIT ?`,
            [endDate!, cleanDays]
          )
        : this.db.query<{ trading_date: string }>(
            `SELECT DISTINCT trading_date FROM daily_prices ORDER BY trading_date DESC LIMIT ?`,
            [cleanDays]
          );
      if (dateRows.length === 0) return out;
      const minDate = dateRows[dateRows.length - 1].trading_date;
      const maxDate = dateRows[0].trading_date;
      if (cleanSyms.length > 40) {
        rows = this.db.query<RawDailyPriceRow>(
          `SELECT * FROM daily_prices
           WHERE trading_date >= ? AND trading_date <= ?
           ORDER BY trading_date ASC`,
          [minDate, maxDate]
        );
      } else {
        const placeholders = cleanSyms.map(() => '?').join(', ');
        rows = this.db.query<RawDailyPriceRow>(
          `SELECT * FROM daily_prices
           WHERE symbol IN (${placeholders}) AND trading_date >= ? AND trading_date <= ?
           ORDER BY trading_date ASC`,
          [...cleanSyms, minDate, maxDate]
        );
      }
    } else if (cleanSyms.length > 40) {
      rows = hasEnd
        ? this.db.query<RawDailyPriceRow>(
            `SELECT * FROM daily_prices
             WHERE trading_date <= ?
             ORDER BY trading_date ASC`,
            [endDate!]
          )
        : this.db.query<RawDailyPriceRow>(
            `SELECT * FROM daily_prices
             ORDER BY trading_date ASC`
          );
    } else {
      const placeholders = cleanSyms.map(() => '?').join(', ');
      rows = hasEnd
        ? this.db.query<RawDailyPriceRow>(
            `SELECT * FROM daily_prices
             WHERE symbol IN (${placeholders}) AND trading_date <= ?
             ORDER BY trading_date ASC`,
            [...cleanSyms, endDate!]
          )
        : this.db.query<RawDailyPriceRow>(
            `SELECT * FROM daily_prices
             WHERE symbol IN (${placeholders})
             ORDER BY trading_date ASC`,
            cleanSyms
          );
    }

    for (const raw of rows) {
      if (!symSet.has(raw.symbol)) continue;
      let arr = out.get(raw.symbol);
      if (!arr) {
        arr = [];
        out.set(raw.symbol, arr);
      }
      arr.push(mapRow(raw));
    }

    if (this.multiHistoryCache.entries.size >= 16) {
      this.multiHistoryCache.entries.clear();
    }
    this.multiHistoryCache.entries.set(cacheKey, out);
    return out;
  }

  public queryDailyPricesPaginated(params: {
    tradingDate: string;
    equityOnly?: boolean;
    search?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }): { rows: PriceRow[]; total: number; limit: number; offset: number } {
    const { tradingDate, equityOnly = false, search = '', sortBy = 'turnover', sortDir = 'desc' } = params;
    const limit = Math.max(1, Math.min(500, Math.round(params.limit ?? 50)));
    const offset = Math.max(0, Math.round(params.offset ?? 0));
    const safeSortCol = PRICE_SORT_COLS.has(sortBy) ? sortBy : 'turnover';
    const safeDir = sortDir === 'asc' ? 'ASC' : 'DESC';

    const whereParts: string[] = ['dp.trading_date = ?'];
    const bindings: Array<string | number> = [tradingDate];
    if (equityOnly) {
      whereParts.push('s.is_equity = 1 AND dp.close >= 50');
    }
    const cleanQ = search.trim().toUpperCase();
    if (cleanQ) {
      whereParts.push('(dp.symbol LIKE ? OR UPPER(dp.name) LIKE ?)');
      bindings.push(`%${cleanQ}%`, `%${cleanQ}%`);
    }
    const whereSql = whereParts.join(' AND ');

    const cnt = this.db.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM daily_prices dp JOIN symbols s ON s.symbol = dp.symbol WHERE ${whereSql}`,
      bindings
    );
    const rows = this.db.query<RawDailyPriceRow>(
      `SELECT dp.* FROM daily_prices dp
       JOIN symbols s ON s.symbol = dp.symbol
       WHERE ${whereSql}
       ORDER BY dp.${safeSortCol} ${safeDir}
       LIMIT ? OFFSET ?`,
      [...bindings, limit, offset]
    );
    return {
      rows: rows.map(mapRow),
      total: Number(cnt?.cnt ?? 0),
      limit,
      offset,
    };
  }

  public getDailyAggregates(): DailyAggregate[] {
    const rows = this.db.query<{
      trading_date: string;
      turnover: number;
      volume: number;
      companies: number;
      advancers: number;
      decliners: number;
      unchanged: number;
    }>('SELECT * FROM daily_market_aggregates ORDER BY trading_date ASC');

    return rows.map((r) => ({
      date: r.trading_date,
      turnover: Number(r.turnover ?? 0),
      volume: Number(r.volume ?? 0),
      companies: Number(r.companies ?? 0),
      advancers: Number(r.advancers ?? 0),
      decliners: Number(r.decliners ?? 0),
      unchanged: Number(r.unchanged ?? 0),
    }));
  }

  public refreshDailyAggregate(tradingDate: string): void {
    const now = new Date().toISOString();
    const agg = this.db.get<{
      turnover: number | null;
      volume: number | null;
      companies: number;
      advancers: number | null;
      decliners: number | null;
      unchanged: number | null;
    }>(
      `SELECT
         COALESCE(SUM(turnover), 0) AS turnover,
         COALESCE(SUM(volume), 0) AS volume,
         COUNT(*) AS companies,
         COALESCE(SUM(CASE WHEN diff > 0 THEN 1 ELSE 0 END), 0) AS advancers,
         COALESCE(SUM(CASE WHEN diff < 0 THEN 1 ELSE 0 END), 0) AS decliners,
         COALESCE(SUM(CASE WHEN diff = 0 THEN 1 ELSE 0 END), 0) AS unchanged
       FROM daily_prices WHERE trading_date = ?`,
      [tradingDate]
    );

    if (!agg || agg.companies === 0) {
      this.db.run('DELETE FROM daily_market_aggregates WHERE trading_date = ?', [tradingDate]);
      return;
    }

    this.db.run(
      `INSERT INTO daily_market_aggregates
         (trading_date, turnover, volume, companies, advancers, decliners, unchanged, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(trading_date) DO UPDATE SET
         turnover = excluded.turnover,
         volume = excluded.volume,
         companies = excluded.companies,
         advancers = excluded.advancers,
         decliners = excluded.decliners,
         unchanged = excluded.unchanged,
         updated_at = excluded.updated_at`,
      [
        tradingDate,
        Number(agg.turnover ?? 0),
        Math.round(Number(agg.volume ?? 0)),
        Number(agg.companies ?? 0),
        Number(agg.advancers ?? 0),
        Number(agg.decliners ?? 0),
        Number(agg.unchanged ?? 0),
        now,
      ]
    );
  }

  public upsertDayPrices(
    tradingDate: string,
    rows: PriceRow[],
    options?: { skipIndicatorUpdate?: boolean; skipBump?: boolean }
  ): number {
    if (!DATE_RE.test(tradingDate)) {
      throw new Error(`Invalid trading date: ${tradingDate}`);
    }
    const now = new Date().toISOString();

    this.db.transaction(() => {
      const symStmt = this.db.prepare(
        `INSERT INTO symbols (symbol, name, sector, is_equity, last_date, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(symbol) DO UPDATE SET
           name = CASE WHEN length(excluded.name) > 0 THEN excluded.name ELSE symbols.name END,
           sector = CASE WHEN symbols.sector = 'Other' OR length(excluded.name) > 0 THEN excluded.sector ELSE symbols.sector END,
           last_date = CASE WHEN symbols.last_date IS NULL OR excluded.last_date > symbols.last_date THEN excluded.last_date ELSE symbols.last_date END,
           updated_at = excluded.updated_at`
      );

      const priceStmt = this.db.prepare(
        `INSERT INTO daily_prices (
           trading_date, symbol, name, conf, open, high, low, close, ltp,
           close_ltp, close_ltp_pct, vwap, volume, prev_close, turnover, trans,
           diff, price_range, diff_pct, range_pct, vwap_pct, d120, d180, w52_high, w52_low
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trading_date, symbol) DO UPDATE SET
           name = excluded.name,
           conf = excluded.conf,
           open = excluded.open,
           high = excluded.high,
           low = excluded.low,
           close = excluded.close,
           ltp = excluded.ltp,
           close_ltp = excluded.close_ltp,
           close_ltp_pct = excluded.close_ltp_pct,
           vwap = excluded.vwap,
           volume = excluded.volume,
           prev_close = excluded.prev_close,
           turnover = excluded.turnover,
           trans = excluded.trans,
           diff = excluded.diff,
           price_range = excluded.price_range,
           diff_pct = excluded.diff_pct,
           range_pct = excluded.range_pct,
           vwap_pct = excluded.vwap_pct,
           d120 = excluded.d120,
           d180 = excluded.d180,
           w52_high = excluded.w52_high,
           w52_low = excluded.w52_low`
      );

      const seen = new Set<string>();
      for (const r of rows) {
        const sym = r.symbol.trim().toUpperCase();
        if (!sym || seen.has(sym)) continue;
        seen.add(sym);

        const isEquity = DIGIT_RE.test(sym) ? 0 : 1;
        const sector = getNepseSector(sym, r.name || '');
        symStmt.run(sym, r.name || '', sector, isEquity, tradingDate, now);
        priceStmt.run(
          tradingDate,
          sym,
          r.name || '',
          r.conf ?? null,
          r.open ?? 0,
          r.high ?? 0,
          r.low ?? 0,
          r.close ?? 0,
          r.ltp ?? r.close ?? 0,
          r.close_ltp ?? null,
          r.close_ltp_pct ?? null,
          r.vwap ?? null,
          Math.round(r.volume ?? 0),
          r.prev_close ?? r.close ?? 0,
          r.turnover ?? 0,
          Math.round(r.trans ?? 0),
          r.diff ?? 0,
          r.price_range ?? null,
          r.diff_pct ?? 0,
          r.range_pct ?? null,
          r.vwap_pct ?? null,
          r.d120 ?? null,
          r.d180 ?? null,
          r.w52_high ?? null,
          r.w52_low ?? null
        );
      }

      this.refreshDailyAggregate(tradingDate);
      if (!options?.skipIndicatorUpdate) {
        this.recomputeIndicatorsForDateInternal(tradingDate, Array.from(seen));
      }
      if (!options?.skipBump) {
        this.db.bumpMetaVersion('market');
      }
    });

    return rows.length;
  }

  public deleteDate(tradingDate: string): boolean {
    if (!DATE_RE.test(tradingDate)) return false;
    let deleted = false;
    this.db.transaction(() => {
      const res = this.db.run('DELETE FROM daily_prices WHERE trading_date = ?', [tradingDate]);
      this.db.run('DELETE FROM daily_market_aggregates WHERE trading_date = ?', [tradingDate]);
      this.db.run('DELETE FROM daily_symbol_indicators WHERE trading_date = ?', [tradingDate]);
      deleted = res.changes > 0;
      if (deleted) {
        this.db.bumpMetaVersion('market');
      }
    });
    return deleted;
  }

  private computeIndicatorsFromBars(bars: RawDailyPriceRow[]): DailySymbolIndicatorRow | null {
    if (bars.length === 0) return null;
    const last = bars[bars.length - 1];
    const prior20 = bars.slice(Math.max(0, bars.length - 21), bars.length - 1);
    const avgVol20 =
      prior20.length > 0
        ? round2(prior20.reduce((s, r) => s + r.volume, 0) / prior20.length)
        : null;
    const avgTurn20 =
      prior20.length > 0
        ? round2(prior20.reduce((s, r) => s + r.turnover, 0) / prior20.length)
        : null;

    const slice20 = bars.slice(-20);
    const sma20 =
      slice20.length >= 20
        ? round2(slice20.reduce((s, r) => s + r.close, 0) / 20)
        : null;
    const slice50 = bars.slice(-50);
    const sma50 =
      slice50.length >= 50
        ? round2(slice50.reduce((s, r) => s + r.close, 0) / 50)
        : null;

    let rsi14: number | null = null;
    if (bars.length >= 15) {
      const rsiBars = bars.slice(-15);
      let gains = 0;
      let losses = 0;
      for (let i = 1; i < rsiBars.length; i++) {
        const chg = rsiBars[i].close - rsiBars[i - 1].close;
        if (chg >= 0) gains += chg;
        else losses += Math.abs(chg);
      }
      const avgGain = gains / 14;
      const avgLoss = losses / 14;
      rsi14 = avgLoss === 0 ? 100 : round2(100 - 100 / (1 + avgGain / avgLoss));
    }

    let atr14: number | null = null;
    if (bars.length >= 15) {
      const atrBars = bars.slice(-15);
      let trSum = 0;
      for (let i = 1; i < atrBars.length; i++) {
        const cur = atrBars[i];
        const prevC = atrBars[i - 1].close;
        const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prevC), Math.abs(cur.low - prevC));
        trSum += tr;
      }
      atr14 = round2(trSum / 14);
    }

    const base5 = bars.length >= 6 ? bars[bars.length - 6].close : null;
    const ret5d = base5 && base5 > 0 ? round2(((last.close - base5) / base5) * 100) : null;
    const base20 = bars.length >= 21 ? bars[bars.length - 21].close : null;
    const ret20d = base20 && base20 > 0 ? round2(((last.close - base20) / base20) * 100) : null;

    const upVol = slice20.filter((b) => b.diff > 0).reduce((s, b) => s + b.volume, 0);
    const dnVol = slice20.filter((b) => b.diff < 0).reduce((s, b) => s + b.volume, 0);
    const upDownVolRatio20 = round2(upVol / Math.max(dnVol, 1));

    const closePosPct =
      last.high > last.low
        ? round2(clip(((last.close - last.low) / (last.high - last.low)) * 100, 0, 100))
        : 50;

    return {
      tradingDate: last.trading_date,
      symbol: last.symbol,
      avgVol20,
      avgTurn20,
      sma20,
      sma50,
      rsi14,
      atr14,
      ret5d,
      ret20d,
      upDownVolRatio20,
      closePosPct,
    };
  }

  private recomputeIndicatorsForDateInternal(tradingDate: string, symbols?: string[]): void {
    const targetSyms =
      symbols && symbols.length > 0
        ? symbols
        : this.db
            .query<{ symbol: string }>('SELECT symbol FROM daily_prices WHERE trading_date = ?', [
              tradingDate,
            ])
            .map((r) => r.symbol);

    if (targetSyms.length === 0) return;

    const datesRows = this.db.query<{ trading_date: string }>(
      `SELECT DISTINCT trading_date FROM daily_prices
       WHERE trading_date <= ?
       ORDER BY trading_date DESC
       LIMIT 60`,
      [tradingDate]
    );
    const minDate = datesRows[datesRows.length - 1]?.trading_date ?? tradingDate;

    const bars = this.db.query<RawDailyPriceRow>(
      `SELECT * FROM daily_prices
       WHERE trading_date >= ? AND trading_date <= ?
       ORDER BY symbol ASC, trading_date ASC`,
      [minDate, tradingDate]
    );

    const bySym = new Map<string, RawDailyPriceRow[]>();
    const targetSet = new Set(targetSyms);
    for (const b of bars) {
      if (!targetSet.has(b.symbol)) continue;
      let arr = bySym.get(b.symbol);
      if (!arr) {
        arr = [];
        bySym.set(b.symbol, arr);
      }
      arr.push(b);
    }

    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO daily_symbol_indicators (
         trading_date, symbol, avg_vol_20, avg_turn_20, sma20, sma50, rsi14,
         atr14, ret_5d, ret_20d, up_down_vol_ratio_20, close_pos_pct, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(trading_date, symbol) DO UPDATE SET
         avg_vol_20 = excluded.avg_vol_20,
         avg_turn_20 = excluded.avg_turn_20,
         sma20 = excluded.sma20,
         sma50 = excluded.sma50,
         rsi14 = excluded.rsi14,
         atr14 = excluded.atr14,
         ret_5d = excluded.ret_5d,
         ret_20d = excluded.ret_20d,
         up_down_vol_ratio_20 = excluded.up_down_vol_ratio_20,
         close_pos_pct = excluded.close_pos_pct,
         updated_at = excluded.updated_at`
    );

    for (const symBars of bySym.values()) {
      const ind = this.computeIndicatorsFromBars(symBars);
      if (!ind) continue;
      stmt.run(
        ind.tradingDate,
        ind.symbol,
        ind.avgVol20,
        ind.avgTurn20,
        ind.sma20,
        ind.sma50,
        ind.rsi14,
        ind.atr14,
        ind.ret5d,
        ind.ret20d,
        ind.upDownVolRatio20,
        ind.closePosPct,
        now
      );
    }
  }

  public recomputeAllIndicators(): number {
    const dates = this.getAvailableDates();
    if (dates.length === 0) return 0;

    const allBars = this.db.query<RawDailyPriceRow>(
      'SELECT * FROM daily_prices ORDER BY symbol ASC, trading_date ASC'
    );
    const bySym = new Map<string, RawDailyPriceRow[]>();
    for (const b of allBars) {
      let arr = bySym.get(b.symbol);
      if (!arr) {
        arr = [];
        bySym.set(b.symbol, arr);
      }
      arr.push(b);
    }

    let inserted = 0;
    const now = new Date().toISOString();
    this.db.transaction(() => {
      const stmt = this.db.prepare(
        `INSERT INTO daily_symbol_indicators (
           trading_date, symbol, avg_vol_20, avg_turn_20, sma20, sma50, rsi14,
           atr14, ret_5d, ret_20d, up_down_vol_ratio_20, close_pos_pct, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trading_date, symbol) DO UPDATE SET
           avg_vol_20 = excluded.avg_vol_20,
           avg_turn_20 = excluded.avg_turn_20,
           sma20 = excluded.sma20,
           sma50 = excluded.sma50,
           rsi14 = excluded.rsi14,
           atr14 = excluded.atr14,
           ret_5d = excluded.ret_5d,
           ret_20d = excluded.ret_20d,
           up_down_vol_ratio_20 = excluded.up_down_vol_ratio_20,
           close_pos_pct = excluded.close_pos_pct,
           updated_at = excluded.updated_at`
      );

      for (const symBars of bySym.values()) {
        for (let i = 0; i < symBars.length; i++) {
          const windowBars = symBars.slice(Math.max(0, i - 59), i + 1);
          const ind = this.computeIndicatorsFromBars(windowBars);
          if (!ind) continue;
          stmt.run(
            ind.tradingDate,
            ind.symbol,
            ind.avgVol20,
            ind.avgTurn20,
            ind.sma20,
            ind.sma50,
            ind.rsi14,
            ind.atr14,
            ind.ret5d,
            ind.ret20d,
            ind.upDownVolRatio20,
            ind.closePosPct,
            now
          );
          inserted++;
        }
      }
    });

    return inserted;
  }

  public getDayIndicators(tradingDate: string): Map<string, DailySymbolIndicatorRow> {
    const out = new Map<string, DailySymbolIndicatorRow>();
    if (!DATE_RE.test(tradingDate)) return out;
    const rows = this.db.query<{
      trading_date: string;
      symbol: string;
      avg_vol_20: number | null;
      avg_turn_20: number | null;
      sma20: number | null;
      sma50: number | null;
      rsi14: number | null;
      atr14: number | null;
      ret_5d: number | null;
      ret_20d: number | null;
      up_down_vol_ratio_20: number | null;
      close_pos_pct: number | null;
    }>('SELECT * FROM daily_symbol_indicators WHERE trading_date = ?', [tradingDate]);

    for (const r of rows) {
      out.set(r.symbol, {
        tradingDate: r.trading_date,
        symbol: r.symbol,
        avgVol20: r.avg_vol_20,
        avgTurn20: r.avg_turn_20,
        sma20: r.sma20,
        sma50: r.sma50,
        rsi14: r.rsi14,
        atr14: r.atr14,
        ret5d: r.ret_5d,
        ret20d: r.ret_20d,
        upDownVolRatio20: r.up_down_vol_ratio_20,
        closePosPct: r.close_pos_pct,
      });
    }
    return out;
  }

  public hasTodayPriceSnapshot(tradingDate: string): boolean {
    if (!DATE_RE.test(tradingDate)) return false;
    const row = this.db.get<{ one: number }>(
      'SELECT 1 AS one FROM today_price_snapshots WHERE trading_date = ? LIMIT 1',
      [tradingDate]
    );
    return Boolean(row);
  }

  public saveTodayPriceSnapshot(payload: {
    businessDate: string;
    fetchedAt: string;
    source: string;
    sourceUrl: string | null;
    marketStatus: string;
    totalMarketCapNpr: number | null;
    rowCount: number;
    rows: PriceRow[];
  }): void {
    if (!DATE_RE.test(payload.businessDate)) return;
    this.db.run(
      `INSERT INTO today_price_snapshots (
         trading_date, fetched_at, source, source_url, market_status, total_market_cap_npr, row_count, rows_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(trading_date) DO UPDATE SET
         fetched_at = excluded.fetched_at,
         source = excluded.source,
         source_url = excluded.source_url,
         market_status = excluded.market_status,
         total_market_cap_npr = excluded.total_market_cap_npr,
         row_count = excluded.row_count,
         rows_json = excluded.rows_json`,
      [
        payload.businessDate,
        payload.fetchedAt,
        payload.source,
        payload.sourceUrl ?? null,
        payload.marketStatus,
        payload.totalMarketCapNpr ?? null,
        payload.rowCount,
        JSON.stringify(payload.rows),
      ]
    );
  }

  public loadTodayPriceSnapshot(tradingDate: string): {
    businessDate: string;
    fetchedAt: string;
    source: string;
    marketStatus: string;
    rowCount: number;
    rows: PriceRow[];
  } | null {
    if (!DATE_RE.test(tradingDate)) return null;
    const row = this.db.get<{
      trading_date: string;
      fetched_at: string;
      source: string;
      market_status: string;
      row_count: number;
      rows_json: string;
    }>('SELECT * FROM today_price_snapshots WHERE trading_date = ?', [tradingDate]);
    if (!row) return null;
    try {
      return {
        businessDate: row.trading_date,
        fetchedAt: row.fetched_at,
        source: row.source,
        marketStatus: row.market_status,
        rowCount: row.row_count,
        rows: JSON.parse(row.rows_json) as PriceRow[],
      };
    } catch {
      return null;
    }
  }
}
