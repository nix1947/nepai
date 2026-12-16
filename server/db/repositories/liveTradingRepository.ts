import type {
  PaperTradeClosedEntry,
  PaperTradePosition,
  RiskManagementConfig,
} from '../../../src/types/liveMarket.ts';
import type { SqliteDatabase } from '../sqliteAdapter.ts';

export interface StoredCompactIntradayTick {
  timestamp: string;
  tradingDate: string;
  nepseIndex: number | null;
  totalTurnover: number;
  totalVolume: number;
  totalTransactions: number;
  advancers: number;
  decliners: number;
  unchanged: number;
  stocks: Record<
    string,
    {
      ltp: number;
      high: number;
      low: number;
      volume: number;
      turnover: number;
      trans: number;
      changePct: number;
    }
  >;
}

export interface StoredPaperData {
  riskConfig: RiskManagementConfig;
  startingCapitalNpr: number;
  cashBalanceNpr: number;
  openPositions: PaperTradePosition[];
  closedTrades: PaperTradeClosedEntry[];
  equityHistory: Array<{ timestamp: string; equityNpr: number }>;
}

export interface StoredSignalLedgerItem {
  id: string;
  timestamp: string;
  tradingDate: string;
  symbol: string;
  category: string;
  entryPrice: number;
  score: number;
}

export class LiveTradingRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  public isReadOnly(): boolean {
    return this.db.isReadOnly();
  }

  // ---- Intraday Ticks ----

  public countIntradayTicks(tradingDate?: string): number {
    const row = tradingDate
      ? this.db.get<{ cnt: number }>(
          'SELECT COUNT(*) AS cnt FROM intraday_ticks WHERE trading_date = ?',
          [tradingDate]
        )
      : this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM intraday_ticks');
    return Number(row?.cnt ?? 0);
  }

  public listRecordedDates(): string[] {
    const rows = this.db.query<{ trading_date: string }>(
      'SELECT DISTINCT trading_date FROM intraday_ticks ORDER BY trading_date DESC'
    );
    return rows.map((r) => r.trading_date);
  }

  public appendTick(tick: StoredCompactIntradayTick): void {
    this.db.run(
      `INSERT INTO intraday_ticks (
        trading_date, timestamp, nepse_index, total_turnover, total_volume,
        total_transactions, advancers, decliners, unchanged, stocks_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(trading_date, timestamp) DO UPDATE SET
        nepse_index = excluded.nepse_index,
        total_turnover = excluded.total_turnover,
        total_volume = excluded.total_volume,
        total_transactions = excluded.total_transactions,
        advancers = excluded.advancers,
        decliners = excluded.decliners,
        unchanged = excluded.unchanged,
        stocks_json = excluded.stocks_json`,
      [
        tick.tradingDate,
        tick.timestamp,
        tick.nepseIndex ?? null,
        tick.totalTurnover,
        tick.totalVolume,
        tick.totalTransactions,
        tick.advancers,
        tick.decliners,
        tick.unchanged,
        JSON.stringify(tick.stocks || {}),
      ]
    );
  }

  public appendTicksBatch(ticks: StoredCompactIntradayTick[]): void {
    if (ticks.length === 0) return;
    this.db.transaction(() => {
      for (const tick of ticks) {
        this.appendTick(tick);
      }
    });
  }

  public loadSessionTicks(tradingDate: string, maxLines = 10_000): StoredCompactIntradayTick[] {
    const rows = this.db.query<{
      trading_date: string;
      timestamp: string;
      nepse_index: number | null;
      total_turnover: number;
      total_volume: number;
      total_transactions: number;
      advancers: number;
      decliners: number;
      unchanged: number;
      stocks_json: string;
    }>(
      `SELECT * FROM (
         SELECT * FROM intraday_ticks
         WHERE trading_date = ?
         ORDER BY timestamp DESC
         LIMIT ?
       ) sub ORDER BY timestamp ASC`,
      [tradingDate, maxLines]
    );

    const out: StoredCompactIntradayTick[] = [];
    for (const r of rows) {
      try {
        out.push({
          tradingDate: r.trading_date,
          timestamp: r.timestamp,
          nepseIndex: r.nepse_index,
          totalTurnover: r.total_turnover,
          totalVolume: r.total_volume,
          totalTransactions: r.total_transactions,
          advancers: r.advancers,
          decliners: r.decliners,
          unchanged: r.unchanged,
          stocks: JSON.parse(r.stocks_json),
        });
      } catch {
        // skip
      }
    }
    return out;
  }

  // ---- Intraday KV State (last-session, alerts-state) ----

  public getIntradayKvState<T>(stateKey: string): T | null {
    const row = this.db.get<{ payload_json: string }>(
      'SELECT payload_json FROM intraday_kv_state WHERE state_key = ?',
      [stateKey]
    );
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(row.payload_json) as T;
    } catch {
      return null;
    }
  }

  public setIntradayKvState(stateKey: string, payload: unknown): void {
    this.db.run(
      `INSERT INTO intraday_kv_state (state_key, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(state_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [stateKey, JSON.stringify(payload), new Date().toISOString()]
    );
  }

  // ---- Paper Trading Account, Positions, Closed Trades & Equity History ----

  public hasPaperAccount(accountId = 'default'): boolean {
    const row = this.db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM paper_trading_accounts WHERE account_id = ?',
      [accountId]
    );
    return Number(row?.cnt ?? 0) > 0;
  }

  public loadPaperAccount(accountId = 'default'): StoredPaperData | null {
    const acc = this.db.get<{
      starting_capital_npr: number;
      cash_balance_npr: number;
      risk_config_json: string;
    }>('SELECT * FROM paper_trading_accounts WHERE account_id = ?', [accountId]);
    if (!acc) return null;

    let riskConfig: RiskManagementConfig;
    try {
      riskConfig = JSON.parse(acc.risk_config_json) as RiskManagementConfig;
    } catch {
      return null;
    }

    const openRows = this.db.query<{ payload_json: string }>(
      'SELECT payload_json FROM paper_open_positions WHERE account_id = ? ORDER BY opened_at DESC',
      [accountId]
    );
    const openPositions: PaperTradePosition[] = [];
    for (const r of openRows) {
      try {
        openPositions.push(JSON.parse(r.payload_json) as PaperTradePosition);
      } catch {
        // skip
      }
    }

    const closedRows = this.db.query<{ payload_json: string }>(
      'SELECT payload_json FROM paper_closed_trades WHERE account_id = ? ORDER BY closed_at DESC LIMIT 300',
      [accountId]
    );
    const closedTrades: PaperTradeClosedEntry[] = [];
    for (const r of closedRows) {
      try {
        closedTrades.push(JSON.parse(r.payload_json) as PaperTradeClosedEntry);
      } catch {
        // skip
      }
    }

    const eqRows = this.db.query<{ timestamp: string; equity_npr: number }>(
      `SELECT timestamp, equity_npr FROM (
         SELECT id, timestamp, equity_npr FROM paper_equity_history
         WHERE account_id = ?
         ORDER BY id DESC LIMIT 300
       ) sub ORDER BY id ASC`,
      [accountId]
    );
    const equityHistory = eqRows.map((e) => ({
      timestamp: e.timestamp,
      equityNpr: e.equity_npr,
    }));

    return {
      riskConfig,
      startingCapitalNpr: acc.starting_capital_npr,
      cashBalanceNpr: acc.cash_balance_npr,
      openPositions,
      closedTrades,
      equityHistory,
    };
  }

  public savePaperAccount(data: StoredPaperData, accountId = 'default'): void {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO paper_trading_accounts (
          account_id, starting_capital_npr, cash_balance_npr, risk_config_json, updated_at
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(account_id) DO UPDATE SET
          starting_capital_npr = excluded.starting_capital_npr,
          cash_balance_npr = excluded.cash_balance_npr,
          risk_config_json = excluded.risk_config_json,
          updated_at = excluded.updated_at`,
        [
          accountId,
          data.startingCapitalNpr,
          data.cashBalanceNpr,
          JSON.stringify(data.riskConfig),
          now,
        ]
      );

      this.db.run('DELETE FROM paper_open_positions WHERE account_id = ?', [accountId]);
      for (const pos of data.openPositions) {
        this.db.run(
          `INSERT INTO paper_open_positions (
            id, account_id, symbol, shares, entry_price, opened_at, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            pos.id,
            accountId,
            pos.symbol,
            pos.shares,
            pos.entryPrice,
            pos.openedAt,
            JSON.stringify(pos),
          ]
        );
      }

      this.db.run('DELETE FROM paper_closed_trades WHERE account_id = ?', [accountId]);
      for (const tr of data.closedTrades.slice(0, 300)) {
        this.db.run(
          `INSERT INTO paper_closed_trades (
            id, account_id, symbol, shares, entry_price, exit_price, net_pnl_npr, closed_at, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            tr.id,
            accountId,
            tr.symbol,
            tr.shares,
            tr.entryPrice,
            tr.exitPrice,
            tr.netPnlNpr,
            tr.closedAt,
            JSON.stringify(tr),
          ]
        );
      }

      this.db.run('DELETE FROM paper_equity_history WHERE account_id = ?', [accountId]);
      for (const pt of data.equityHistory.slice(-300)) {
        this.db.run(
          'INSERT INTO paper_equity_history (account_id, timestamp, equity_npr) VALUES (?, ?, ?)',
          [accountId, pt.timestamp, pt.equityNpr]
        );
      }
    });
  }

  // ---- Live Signal Ledger ----

  public countSignalLedger(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM live_signal_ledger');
    return Number(row?.cnt ?? 0);
  }

  public loadSignalLedger(limit = 300): StoredSignalLedgerItem[] {
    const rows = this.db.query<{
      id: string;
      trading_date: string;
      symbol: string;
      category: string;
      entry_price: number;
      score: number;
      timestamp: string;
    }>(
      'SELECT * FROM live_signal_ledger ORDER BY timestamp DESC LIMIT ?',
      [limit]
    );
    return rows.map((r) => ({
      id: r.id,
      tradingDate: r.trading_date,
      symbol: r.symbol,
      category: r.category,
      entryPrice: r.entry_price,
      score: r.score,
      timestamp: r.timestamp,
    }));
  }

  public upsertSignalLedgerItem(item: StoredSignalLedgerItem): void {
    this.db.run(
      `INSERT INTO live_signal_ledger (
        id, trading_date, symbol, category, entry_price, score, timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(trading_date, symbol, category) DO UPDATE SET
        id = excluded.id,
        entry_price = excluded.entry_price,
        score = excluded.score,
        timestamp = excluded.timestamp`,
      [
        item.id,
        item.tradingDate,
        item.symbol.trim().toUpperCase(),
        item.category,
        item.entryPrice,
        item.score,
        item.timestamp,
      ]
    );
  }

  public upsertSignalLedgerBatch(items: StoredSignalLedgerItem[]): void {
    if (items.length === 0) return;
    this.db.transaction(() => {
      for (const item of items) {
        this.upsertSignalLedgerItem(item);
      }
    });
  }
}
