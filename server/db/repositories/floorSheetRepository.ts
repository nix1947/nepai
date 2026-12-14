import type {
  BrokerIntelligenceRow,
  BrokerStockPosition,
  FloorSheetContract,
  FloorSheetSessionFile,
  FloorSheetSessionValidation,
  StockFloorSheetSummaryRow,
  StockRepeatedBrokerParticipation,
} from '../../../src/types/floorSheet.ts';
import type { SchedulerLogEntry } from '../../../src/types/market.ts';
import type { SqliteDatabase } from '../sqliteAdapter.ts';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const CONTRACT_SORT_COLS = new Set(['amount', 'quantity', 'rate', 'symbol', 'contract_id']);

interface SessionMetaRow {
  trading_date: string;
  collected_at: string;
  source: FloorSheetSessionValidation['source'];
  source_url: string | null;
  raw_row_count: number;
  valid_row_count: number;
  duplicate_contract_count: number;
  rejected_row_count: number;
  missing_fields_count: number;
  missing_fields_notes_json: string;
  status: FloorSheetSessionValidation['status'];
  total_volume: number;
  total_turnover: number;
  total_transactions: number;
  unique_symbols: number;
  unique_buy_brokers: number;
  unique_sell_brokers: number;
}

function mapSessionValidation(r: SessionMetaRow): FloorSheetSessionValidation {
  let notes: string[] = [];
  try {
    const parsed = JSON.parse(r.missing_fields_notes_json);
    if (Array.isArray(parsed)) notes = parsed;
  } catch {
    notes = [];
  }
  return {
    tradingDate: r.trading_date,
    collectedAt: r.collected_at,
    source: r.source,
    sourceUrl: r.source_url,
    rawRowCount: r.raw_row_count,
    validRowCount: r.valid_row_count,
    duplicateContractCount: r.duplicate_contract_count,
    rejectedRowCount: r.rejected_row_count,
    missingFieldsCount: r.missing_fields_count,
    missingFieldsNotes: notes,
    status: r.status,
    totalVolume: r.total_volume,
    totalTurnover: r.total_turnover,
    totalTransactions: r.total_transactions,
    uniqueSymbols: r.unique_symbols,
    uniqueBuyBrokers: r.unique_buy_brokers,
    uniqueSellBrokers: r.unique_sell_brokers,
  };
}

export interface StoredBrokerSessionSummaryRow {
  tradingDate: string;
  brokerId: string;
  buyQty: number;
  buyValue: number;
  sellQty: number;
  sellValue: number;
  netQty: number;
  netValue: number;
  totalTurnover: number;
  txCount: number;
  securitiesTradedCount: number;
  selfMatchTxCount: number;
  selfMatchQty: number;
  selfMatchValue: number;
  matchedTurnoverPct: number;
  positions: BrokerStockPosition[];
  topBoughtStocks: BrokerStockPosition[];
  topSoldStocks: BrokerStockPosition[];
}

export interface ContractBrokerFlowAgg {
  brokerId: string;
  buyQty: number;
  buyValue: number;
  sellQty: number;
  sellValue: number;
  netQty: number;
  netValue: number;
  buyDays: number;
  sellDays: number;
  netBuyDays: number;
}

export class FloorSheetRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  public getMetaVersion(): number {
    return this.db.getMetaVersion('floorsheet');
  }

  public getAvailableDates(): string[] {
    return this.db
      .query<{ trading_date: string }>(
        'SELECT trading_date FROM floorsheet_sessions ORDER BY trading_date ASC'
      )
      .map((r) => r.trading_date);
  }

  public hasDate(tradingDate: string): boolean {
    if (!DATE_RE.test(tradingDate)) return false;
    const row = this.db.get<{ one: number }>(
      'SELECT 1 AS one FROM floorsheet_sessions WHERE trading_date = ? LIMIT 1',
      [tradingDate]
    );
    return Boolean(row);
  }

  public hasCompleteSession(tradingDate: string): boolean {
    if (!DATE_RE.test(tradingDate)) return false;
    const row = this.db.get<{ one: number }>(
      `SELECT 1 AS one FROM floorsheet_sessions
       WHERE trading_date = ? AND status = 'Complete' AND total_transactions > 0
       LIMIT 1`,
      [tradingDate]
    );
    return Boolean(row);
  }

  public getSessionValidation(tradingDate: string): FloorSheetSessionValidation | null {
    if (!DATE_RE.test(tradingDate)) return null;
    const row = this.db.get<SessionMetaRow>(
      'SELECT * FROM floorsheet_sessions WHERE trading_date = ?',
      [tradingDate]
    );
    return row ? mapSessionValidation(row) : null;
  }

  public getAllSessionValidations(): FloorSheetSessionValidation[] {
    return this.db
      .query<SessionMetaRow>('SELECT * FROM floorsheet_sessions ORDER BY trading_date ASC')
      .map(mapSessionValidation);
  }

  public loadSession(tradingDate: string): FloorSheetSessionFile | null {
    const val = this.getSessionValidation(tradingDate);
    if (!val) return null;
    const contracts = this.db.query<{
      contract_id: string;
      symbol: string;
      buyer_broker_id: string;
      seller_broker_id: string;
      quantity: number;
      rate: number;
      amount: number;
      trading_date: string;
      traded_at: string | null;
    }>(
      'SELECT * FROM floorsheet_contracts WHERE trading_date = ? ORDER BY contract_id ASC',
      [tradingDate]
    );

    return {
      version: 1,
      validation: val,
      contracts: contracts.map((c) => ({
        contractId: c.contract_id,
        symbol: c.symbol,
        buyerBrokerId: c.buyer_broker_id,
        sellerBrokerId: c.seller_broker_id,
        quantity: c.quantity,
        rate: c.rate,
        amount: c.amount,
        tradingDate: c.trading_date,
        tradedAt: c.traded_at,
      })),
    };
  }

  public upsertSession(
    session: FloorSheetSessionFile,
    options?: { skipBump?: boolean }
  ): void {
    const v = session.validation;
    const now = new Date().toISOString();

    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO floorsheet_sessions (
           trading_date, collected_at, source, source_url,
           raw_row_count, valid_row_count, duplicate_contract_count, rejected_row_count,
           missing_fields_count, missing_fields_notes_json, status,
           total_volume, total_turnover, total_transactions,
           unique_symbols, unique_buy_brokers, unique_sell_brokers, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trading_date) DO UPDATE SET
           collected_at = excluded.collected_at,
           source = excluded.source,
           source_url = excluded.source_url,
           raw_row_count = excluded.raw_row_count,
           valid_row_count = excluded.valid_row_count,
           duplicate_contract_count = excluded.duplicate_contract_count,
           rejected_row_count = excluded.rejected_row_count,
           missing_fields_count = excluded.missing_fields_count,
           missing_fields_notes_json = excluded.missing_fields_notes_json,
           status = excluded.status,
           total_volume = excluded.total_volume,
           total_turnover = excluded.total_turnover,
           total_transactions = excluded.total_transactions,
           unique_symbols = excluded.unique_symbols,
           unique_buy_brokers = excluded.unique_buy_brokers,
           unique_sell_brokers = excluded.unique_sell_brokers,
           updated_at = excluded.updated_at`,
        [
          v.tradingDate,
          v.collectedAt,
          v.source,
          v.sourceUrl ?? null,
          v.rawRowCount,
          v.validRowCount,
          v.duplicateContractCount,
          v.rejectedRowCount,
          v.missingFieldsCount,
          JSON.stringify(v.missingFieldsNotes || []),
          v.status,
          Math.round(v.totalVolume),
          v.totalTurnover,
          v.totalTransactions,
          v.uniqueSymbols,
          v.uniqueBuyBrokers,
          v.uniqueSellBrokers,
          now,
        ]
      );

      const cStmt = this.db.prepare(
        `INSERT INTO floorsheet_contracts (
           trading_date, contract_id, symbol, buyer_broker_id, seller_broker_id,
           quantity, rate, amount, traded_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trading_date, contract_id) DO UPDATE SET
           symbol = excluded.symbol,
           buyer_broker_id = excluded.buyer_broker_id,
           seller_broker_id = excluded.seller_broker_id,
           quantity = excluded.quantity,
           rate = excluded.rate,
           amount = excluded.amount,
           traded_at = excluded.traded_at`
      );

      for (const c of session.contracts) {
        cStmt.run(
          v.tradingDate,
          c.contractId,
          c.symbol,
          c.buyerBrokerId,
          c.sellerBrokerId,
          Math.round(c.quantity),
          c.rate,
          c.amount,
          c.tradedAt ?? null
        );
      }

      if (!options?.skipBump) {
        this.db.bumpMetaVersion('floorsheet');
      }
    });
  }

  public queryContractsPaginated(params: {
    tradingDate: string;
    symbol?: string;
    brokerId?: string;
    minAmount?: number;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }): { rows: FloorSheetContract[]; total: number; limit: number; offset: number } {
    const limit = Math.max(1, Math.min(500, Math.round(params.limit ?? 50)));
    const offset = Math.max(0, Math.round(params.offset ?? 0));
    const safeSortCol = params.sortBy && CONTRACT_SORT_COLS.has(params.sortBy) ? params.sortBy : 'amount';
    const safeDir = params.sortDir === 'asc' ? 'ASC' : 'DESC';

    const whereParts: string[] = ['trading_date = ?'];
    const bindings: Array<string | number> = [params.tradingDate];

    if (params.symbol?.trim()) {
      whereParts.push('symbol = ?');
      bindings.push(params.symbol.trim().toUpperCase());
    }
    if (params.brokerId?.trim()) {
      const cleanBroker = params.brokerId.trim().replace(/^0+/, '') || params.brokerId.trim();
      whereParts.push('(buyer_broker_id = ? OR seller_broker_id = ?)');
      bindings.push(cleanBroker, cleanBroker);
    }
    if (typeof params.minAmount === 'number' && Number.isFinite(params.minAmount) && params.minAmount > 0) {
      whereParts.push('amount >= ?');
      bindings.push(params.minAmount);
    }

    const whereSql = whereParts.join(' AND ');
    const cnt = this.db.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM floorsheet_contracts WHERE ${whereSql}`,
      bindings
    );
    const rows = this.db.query<{
      contract_id: string;
      symbol: string;
      buyer_broker_id: string;
      seller_broker_id: string;
      quantity: number;
      rate: number;
      amount: number;
      trading_date: string;
      traded_at: string | null;
    }>(
      `SELECT * FROM floorsheet_contracts WHERE ${whereSql} ORDER BY ${safeSortCol} ${safeDir} LIMIT ? OFFSET ?`,
      [...bindings, limit, offset]
    );

    return {
      rows: rows.map((c) => ({
        contractId: c.contract_id,
        symbol: c.symbol,
        buyerBrokerId: c.buyer_broker_id,
        sellerBrokerId: c.seller_broker_id,
        quantity: c.quantity,
        rate: c.rate,
        amount: c.amount,
        tradingDate: c.trading_date,
        tradedAt: c.traded_at,
      })),
      total: Number(cnt?.cnt ?? 0),
      limit,
      offset,
    };
  }

  public hasComputedStockSummaries(tradingDate: string): boolean {
    if (!DATE_RE.test(tradingDate)) return false;
    const row = this.db.get<{ one: number }>(
      'SELECT 1 AS one FROM floorsheet_stock_summaries WHERE trading_date = ? LIMIT 1',
      [tradingDate]
    );
    return Boolean(row);
  }

  public hasComputedBrokerSummaries(tradingDate: string): boolean {
    if (!DATE_RE.test(tradingDate)) return false;
    const row = this.db.get<{ one: number }>(
      'SELECT 1 AS one FROM floorsheet_broker_summaries WHERE trading_date = ? LIMIT 1',
      [tradingDate]
    );
    return Boolean(row);
  }

  public saveSessionComputedSummaries(params: {
    tradingDate: string;
    stockRows: StockFloorSheetSummaryRow[];
    largeContractsBySymbol: Map<string, FloorSheetContract[]>;
    repeatedBrokersBySymbol: Map<string, StockRepeatedBrokerParticipation[]>;
    brokerRows: BrokerIntelligenceRow[];
    positionsByBroker?: Map<string, BrokerStockPosition[]>;
  }): void {
    const {
      tradingDate,
      stockRows,
      largeContractsBySymbol,
      repeatedBrokersBySymbol,
      brokerRows,
      positionsByBroker,
    } = params;

    this.db.transaction(() => {
      const stockStmt = this.db.prepare(
        `INSERT INTO floorsheet_stock_summaries (
           trading_date, symbol, company_name, sector, ltp, change_pct,
           total_qty, total_value, tx_count, active_buy_brokers, active_sell_brokers,
           net_top5_flow_value, bnf_norm, nas, bsi, bci, smap, vwbf, uas, drs, pvbc,
           top3_buyer_pct, top5_buyer_pct, top10_buyer_pct,
           top3_seller_pct, top5_seller_pct, top10_seller_pct,
           buyer_hhi, seller_hhi, self_match_tx_count, self_match_qty, self_match_value,
           large_block_value_pct, payload_json, large_contracts_json, repeated_brokers_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trading_date, symbol) DO UPDATE SET
           company_name = excluded.company_name,
           sector = excluded.sector,
           ltp = excluded.ltp,
           change_pct = excluded.change_pct,
           total_qty = excluded.total_qty,
           total_value = excluded.total_value,
           tx_count = excluded.tx_count,
           active_buy_brokers = excluded.active_buy_brokers,
           active_sell_brokers = excluded.active_sell_brokers,
           net_top5_flow_value = excluded.net_top5_flow_value,
           bnf_norm = excluded.bnf_norm,
           nas = excluded.nas,
           bsi = excluded.bsi,
           bci = excluded.bci,
           smap = excluded.smap,
           vwbf = excluded.vwbf,
           uas = excluded.uas,
           drs = excluded.drs,
           pvbc = excluded.pvbc,
           top3_buyer_pct = excluded.top3_buyer_pct,
           top5_buyer_pct = excluded.top5_buyer_pct,
           top10_buyer_pct = excluded.top10_buyer_pct,
           top3_seller_pct = excluded.top3_seller_pct,
           top5_seller_pct = excluded.top5_seller_pct,
           top10_seller_pct = excluded.top10_seller_pct,
           buyer_hhi = excluded.buyer_hhi,
           seller_hhi = excluded.seller_hhi,
           self_match_tx_count = excluded.self_match_tx_count,
           self_match_qty = excluded.self_match_qty,
           self_match_value = excluded.self_match_value,
           large_block_value_pct = excluded.large_block_value_pct,
           payload_json = excluded.payload_json,
           large_contracts_json = excluded.large_contracts_json,
           repeated_brokers_json = excluded.repeated_brokers_json`
      );

      for (const r of stockRows) {
        stockStmt.run(
          tradingDate,
          r.symbol,
          r.companyName,
          r.sector,
          r.ltp,
          r.changePct ?? null,
          r.totalQty,
          r.totalValue,
          r.txCount,
          r.activeBuyBrokers,
          r.activeSellBrokers,
          r.netTop5FlowValue,
          r.metrics.bnfNormalized,
          r.metrics.nas,
          r.metrics.bsi,
          r.metrics.bci,
          r.metrics.smap,
          r.metrics.vwbf,
          r.metrics.uas,
          r.metrics.drs,
          r.metrics.pvbc,
          r.concentration.top3BuyerPct,
          r.concentration.top5BuyerPct,
          r.concentration.top10BuyerPct,
          r.concentration.top3SellerPct,
          r.concentration.top5SellerPct,
          r.concentration.top10SellerPct,
          r.concentration.buyerHHI,
          r.concentration.sellerHHI,
          r.matchingStats?.selfMatchTxCount ?? 0,
          r.matchingStats?.selfMatchQty ?? 0,
          r.matchingStats?.selfMatchValue ?? 0,
          r.tradeSizeProxy.largeBlockValuePct,
          JSON.stringify(r),
          JSON.stringify(largeContractsBySymbol.get(r.symbol) ?? []),
          JSON.stringify(repeatedBrokersBySymbol.get(r.symbol) ?? [])
        );
      }

      const brokerStmt = this.db.prepare(
        `INSERT INTO floorsheet_broker_summaries (
           trading_date, broker_id, buy_qty, buy_value, sell_qty, sell_value,
           net_qty, net_value, total_turnover, tx_count, securities_traded_count,
           self_match_tx_count, self_match_qty, self_match_value, matched_turnover_pct,
           positions_json, top_bought_json, top_sold_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trading_date, broker_id) DO UPDATE SET
           buy_qty = excluded.buy_qty,
           buy_value = excluded.buy_value,
           sell_qty = excluded.sell_qty,
           sell_value = excluded.sell_value,
           net_qty = excluded.net_qty,
           net_value = excluded.net_value,
           total_turnover = excluded.total_turnover,
           tx_count = excluded.tx_count,
           securities_traded_count = excluded.securities_traded_count,
           self_match_tx_count = excluded.self_match_tx_count,
           self_match_qty = excluded.self_match_qty,
           self_match_value = excluded.self_match_value,
           matched_turnover_pct = excluded.matched_turnover_pct,
           positions_json = excluded.positions_json,
           top_bought_json = excluded.top_bought_json,
           top_sold_json = excluded.top_sold_json`
      );

      for (const b of brokerRows) {
        const positions = positionsByBroker?.get(b.brokerId) ?? [];
        brokerStmt.run(
          tradingDate,
          b.brokerId,
          b.buyQty,
          b.buyValue,
          b.sellQty,
          b.sellValue,
          b.netQty,
          b.netValue,
          b.totalTurnover,
          b.txCount,
          b.securitiesTradedCount,
          b.matchingStats?.selfMatchTxCount ?? 0,
          b.matchingStats?.selfMatchQty ?? 0,
          b.matchingStats?.selfMatchValue ?? 0,
          b.matchingStats?.matchedTurnoverPct ?? 0,
          JSON.stringify(positions),
          JSON.stringify(b.topBoughtStocks || []),
          JSON.stringify(b.topSoldStocks || [])
        );
      }
    });
  }

  public getStockSummariesForDate(tradingDate: string): {
    rows: StockFloorSheetSummaryRow[];
    largeContractsBySymbol: Map<string, FloorSheetContract[]>;
    repeatedBrokersBySymbol: Map<string, StockRepeatedBrokerParticipation[]>;
  } {
    const raw = this.db.query<{
      symbol: string;
      payload_json: string;
      large_contracts_json: string;
      repeated_brokers_json: string;
    }>(
      `SELECT symbol, payload_json, large_contracts_json, repeated_brokers_json
       FROM floorsheet_stock_summaries
       WHERE trading_date = ?
       ORDER BY total_value DESC`,
      [tradingDate]
    );

    const rows: StockFloorSheetSummaryRow[] = [];
    const largeContractsBySymbol = new Map<string, FloorSheetContract[]>();
    const repeatedBrokersBySymbol = new Map<string, StockRepeatedBrokerParticipation[]>();

    for (const r of raw) {
      try {
        rows.push(JSON.parse(r.payload_json) as StockFloorSheetSummaryRow);
        largeContractsBySymbol.set(
          r.symbol,
          JSON.parse(r.large_contracts_json || '[]') as FloorSheetContract[]
        );
        repeatedBrokersBySymbol.set(
          r.symbol,
          JSON.parse(r.repeated_brokers_json || '[]') as StockRepeatedBrokerParticipation[]
        );
      } catch {
        // skip corrupted summary row
      }
    }
    return { rows, largeContractsBySymbol, repeatedBrokersBySymbol };
  }

  public getStockSummariesForDates(dates: string[]): Map<
    string,
    {
      rows: StockFloorSheetSummaryRow[];
      largeContractsBySymbol: Map<string, FloorSheetContract[]>;
      repeatedBrokersBySymbol: Map<string, StockRepeatedBrokerParticipation[]>;
    }
  > {
    const out = new Map<
      string,
      {
        rows: StockFloorSheetSummaryRow[];
        largeContractsBySymbol: Map<string, FloorSheetContract[]>;
        repeatedBrokersBySymbol: Map<string, StockRepeatedBrokerParticipation[]>;
      }
    >();
    const cleanDates = Array.from(new Set(dates.filter((d) => DATE_RE.test(d))));
    if (cleanDates.length === 0) return out;
    const placeholders = cleanDates.map(() => '?').join(', ');
    const raw = this.db.query<{
      trading_date: string;
      symbol: string;
      payload_json: string;
      large_contracts_json: string;
      repeated_brokers_json: string;
    }>(
      `SELECT trading_date, symbol, payload_json, large_contracts_json, repeated_brokers_json
       FROM floorsheet_stock_summaries
       WHERE trading_date IN (${placeholders})
       ORDER BY trading_date ASC, total_value DESC`,
      cleanDates
    );

    for (const r of raw) {
      let bucket = out.get(r.trading_date);
      if (!bucket) {
        bucket = {
          rows: [],
          largeContractsBySymbol: new Map(),
          repeatedBrokersBySymbol: new Map(),
        };
        out.set(r.trading_date, bucket);
      }
      try {
        bucket.rows.push(JSON.parse(r.payload_json) as StockFloorSheetSummaryRow);
        bucket.largeContractsBySymbol.set(
          r.symbol,
          JSON.parse(r.large_contracts_json || '[]') as FloorSheetContract[]
        );
        bucket.repeatedBrokersBySymbol.set(
          r.symbol,
          JSON.parse(r.repeated_brokers_json || '[]') as StockRepeatedBrokerParticipation[]
        );
      } catch {
        // skip corrupted summary
      }
    }
    return out;
  }

  public getStockSummariesForSymbol(symbol: string, upToDate?: string): StockFloorSheetSummaryRow[] {
    const sym = symbol.trim().toUpperCase();
    const raw =
      upToDate && DATE_RE.test(upToDate)
        ? this.db.query<{ payload_json: string }>(
            `SELECT payload_json FROM floorsheet_stock_summaries
             WHERE symbol = ? AND trading_date <= ?
             ORDER BY trading_date ASC`,
            [sym, upToDate]
          )
        : this.db.query<{ payload_json: string }>(
            `SELECT payload_json FROM floorsheet_stock_summaries
             WHERE symbol = ?
             ORDER BY trading_date ASC`,
            [sym]
          );

    const out: StockFloorSheetSummaryRow[] = [];
    for (const r of raw) {
      try {
        out.push(JSON.parse(r.payload_json) as StockFloorSheetSummaryRow);
      } catch {
        // skip
      }
    }
    return out;
  }

  public getBrokerSummariesForDates(dates: string[]): Map<string, StoredBrokerSessionSummaryRow[]> {
    const out = new Map<string, StoredBrokerSessionSummaryRow[]>();
    const cleanDates = Array.from(new Set(dates.filter((d) => DATE_RE.test(d))));
    if (cleanDates.length === 0) return out;
    const placeholders = cleanDates.map(() => '?').join(', ');
    const rows = this.db.query<{
      trading_date: string;
      broker_id: string;
      buy_qty: number;
      buy_value: number;
      sell_qty: number;
      sell_value: number;
      net_qty: number;
      net_value: number;
      total_turnover: number;
      tx_count: number;
      securities_traded_count: number;
      self_match_tx_count: number;
      self_match_qty: number;
      self_match_value: number;
      matched_turnover_pct: number;
      positions_json: string;
      top_bought_json: string;
      top_sold_json: string;
    }>(
      `SELECT * FROM floorsheet_broker_summaries
       WHERE trading_date IN (${placeholders})
       ORDER BY trading_date ASC, ABS(net_value) DESC`,
      cleanDates
    );

    for (const r of rows) {
      let arr = out.get(r.trading_date);
      if (!arr) {
        arr = [];
        out.set(r.trading_date, arr);
      }
      arr.push({
        tradingDate: r.trading_date,
        brokerId: r.broker_id,
        buyQty: r.buy_qty,
        buyValue: r.buy_value,
        sellQty: r.sell_qty,
        sellValue: r.sell_value,
        netQty: r.net_qty,
        netValue: r.net_value,
        totalTurnover: r.total_turnover,
        txCount: r.tx_count,
        securitiesTradedCount: r.securities_traded_count,
        selfMatchTxCount: r.self_match_tx_count,
        selfMatchQty: r.self_match_qty,
        selfMatchValue: r.self_match_value,
        matchedTurnoverPct: r.matched_turnover_pct,
        positions: JSON.parse(r.positions_json || '[]') as BrokerStockPosition[],
        topBoughtStocks: JSON.parse(r.top_bought_json || '[]') as BrokerStockPosition[],
        topSoldStocks: JSON.parse(r.top_sold_json || '[]') as BrokerStockPosition[],
      });
    }
    return out;
  }

  public getBrokerSummariesForDate(tradingDate: string): StoredBrokerSessionSummaryRow[] {
    if (!DATE_RE.test(tradingDate)) return [];
    const rows = this.db.query<{
      trading_date: string;
      broker_id: string;
      buy_qty: number;
      buy_value: number;
      sell_qty: number;
      sell_value: number;
      net_qty: number;
      net_value: number;
      total_turnover: number;
      tx_count: number;
      securities_traded_count: number;
      self_match_tx_count: number;
      self_match_qty: number;
      self_match_value: number;
      matched_turnover_pct: number;
      positions_json: string;
      top_bought_json: string;
      top_sold_json: string;
    }>(
      `SELECT * FROM floorsheet_broker_summaries
       WHERE trading_date = ?
       ORDER BY ABS(net_value) DESC`,
      [tradingDate]
    );

    return rows.map((r) => ({
      tradingDate: r.trading_date,
      brokerId: r.broker_id,
      buyQty: r.buy_qty,
      buyValue: r.buy_value,
      sellQty: r.sell_qty,
      sellValue: r.sell_value,
      netQty: r.net_qty,
      netValue: r.net_value,
      totalTurnover: r.total_turnover,
      txCount: r.tx_count,
      securitiesTradedCount: r.securities_traded_count,
      selfMatchTxCount: r.self_match_tx_count,
      selfMatchQty: r.self_match_qty,
      selfMatchValue: r.self_match_value,
      matchedTurnoverPct: r.matched_turnover_pct,
      positions: JSON.parse(r.positions_json || '[]') as BrokerStockPosition[],
      topBoughtStocks: JSON.parse(r.top_bought_json || '[]') as BrokerStockPosition[],
      topSoldStocks: JSON.parse(r.top_sold_json || '[]') as BrokerStockPosition[],
    }));
  }

  public getBrokerHistory(brokerId: string, upToDate?: string): StoredBrokerSessionSummaryRow[] {
    const clean = brokerId.trim().replace(/^0+/, '') || brokerId.trim();
    const rows =
      upToDate && DATE_RE.test(upToDate)
        ? this.db.query<{
            trading_date: string;
            broker_id: string;
            buy_qty: number;
            buy_value: number;
            sell_qty: number;
            sell_value: number;
            net_qty: number;
            net_value: number;
            total_turnover: number;
            tx_count: number;
            securities_traded_count: number;
            self_match_tx_count: number;
            self_match_qty: number;
            self_match_value: number;
            matched_turnover_pct: number;
            positions_json: string;
            top_bought_json: string;
            top_sold_json: string;
          }>(
            `SELECT * FROM floorsheet_broker_summaries
             WHERE broker_id = ? AND trading_date <= ?
             ORDER BY trading_date ASC`,
            [clean, upToDate]
          )
        : this.db.query<{
            trading_date: string;
            broker_id: string;
            buy_qty: number;
            buy_value: number;
            sell_qty: number;
            sell_value: number;
            net_qty: number;
            net_value: number;
            total_turnover: number;
            tx_count: number;
            securities_traded_count: number;
            self_match_tx_count: number;
            self_match_qty: number;
            self_match_value: number;
            matched_turnover_pct: number;
            positions_json: string;
            top_bought_json: string;
            top_sold_json: string;
          }>(
            `SELECT * FROM floorsheet_broker_summaries
             WHERE broker_id = ?
             ORDER BY trading_date ASC`,
            [clean]
          );

    return rows.map((r) => ({
      tradingDate: r.trading_date,
      brokerId: r.broker_id,
      buyQty: r.buy_qty,
      buyValue: r.buy_value,
      sellQty: r.sell_qty,
      sellValue: r.sell_value,
      netQty: r.net_qty,
      netValue: r.net_value,
      totalTurnover: r.total_turnover,
      txCount: r.tx_count,
      securitiesTradedCount: r.securities_traded_count,
      selfMatchTxCount: r.self_match_tx_count,
      selfMatchQty: r.self_match_qty,
      selfMatchValue: r.self_match_value,
      matchedTurnoverPct: r.matched_turnover_pct,
      positions: JSON.parse(r.positions_json || '[]') as BrokerStockPosition[],
      topBoughtStocks: JSON.parse(r.top_bought_json || '[]') as BrokerStockPosition[],
      topSoldStocks: JSON.parse(r.top_sold_json || '[]') as BrokerStockPosition[],
    }));
  }

  public appendCollectionLog(
    entry: SchedulerLogEntry & {
      source?: string;
      businessDate?: string | null;
      targetDate?: string | null;
      contractsSaved?: number;
    }
  ): void {
    this.db.run(
      `INSERT INTO floorsheet_collection_logs (
         id, timestamp, trigger, status, trading_date, rows_saved, duration_ms, message
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         timestamp = excluded.timestamp,
         status = excluded.status,
         rows_saved = excluded.rows_saved,
         duration_ms = excluded.duration_ms,
         message = excluded.message`,
      [
        entry.id || `fslog-${Date.now()}`,
        entry.timestamp || new Date().toISOString(),
        entry.trigger || entry.source || 'sync',
        entry.status || 'success',
        entry.tradingDate ?? entry.businessDate ?? entry.targetDate ?? null,
        Number(entry.rowsSaved ?? entry.contractsSaved ?? 0),
        Number(entry.durationMs ?? 0),
        entry.message || '',
      ]
    );
  }

  public getCollectionLogs(limit = 50): SchedulerLogEntry[] {
    const cleanLimit = Math.max(1, Math.min(200, Math.round(limit)));
    return this.db
      .query<{
        id: string;
        timestamp: string;
        trigger: SchedulerLogEntry['trigger'];
        status: SchedulerLogEntry['status'];
        trading_date: string | null;
        rows_saved: number;
        duration_ms: number;
        message: string;
      }>('SELECT * FROM floorsheet_collection_logs ORDER BY timestamp DESC LIMIT ?', [cleanLimit])
      .map((r) => ({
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

  public getAlerts<T>(alertType: string, limit = 100): T[] {
    const cleanLimit = Math.max(1, Math.min(500, Math.round(limit)));
    const rows = this.db.query<{ payload_json: string }>(
      `SELECT payload_json FROM floorsheet_alerts
       WHERE alert_type = ?
       ORDER BY trading_date DESC, created_at DESC
       LIMIT ?`,
      [alertType, cleanLimit]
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

  public replaceAlerts(
    alertType: string,
    items: Array<{ id: string; tradingDate: string; symbol?: string | null; createdAt?: string }>
  ): void {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run('DELETE FROM floorsheet_alerts WHERE alert_type = ?', [alertType]);
      const stmt = this.db.prepare(
        `INSERT INTO floorsheet_alerts (id, alert_type, trading_date, symbol, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           payload_json = excluded.payload_json,
           trading_date = excluded.trading_date,
           symbol = excluded.symbol`
      );
      for (const item of items) {
        stmt.run(
          item.id,
          alertType,
          item.tradingDate || '',
          item.symbol ?? null,
          JSON.stringify(item),
          item.createdAt || now
        );
      }
    });
  }

  public upsertAlerts(
    alertType: string,
    items: Array<{ id: string; tradingDate: string; symbol?: string | null; createdAt?: string }>
  ): void {
    if (items.length === 0) return;
    const now = new Date().toISOString();
    this.db.transaction(() => {
      const stmt = this.db.prepare(
        `INSERT INTO floorsheet_alerts (id, alert_type, trading_date, symbol, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           payload_json = excluded.payload_json,
           trading_date = excluded.trading_date,
           symbol = excluded.symbol`
      );
      for (const item of items) {
        stmt.run(
          item.id,
          alertType,
          item.tradingDate || '',
          item.symbol ?? null,
          JSON.stringify(item),
          item.createdAt || now
        );
      }
    });
  }

  public getMarketMemory<T>(key = 'default'): T | null {
    const row = this.db.get<{ payload_json: string }>(
      'SELECT payload_json FROM phase2_market_memory WHERE memory_key = ?',
      [key]
    );
    if (!row) return null;
    try {
      return JSON.parse(row.payload_json) as T;
    } catch {
      return null;
    }
  }

  public saveMarketMemory(payload: unknown, key = 'default'): void {
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO phase2_market_memory (memory_key, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(memory_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [key, JSON.stringify(payload), now]
    );
  }

  public getSymbolBrokerFlowsForDates(dates: string[]): {
    hasContractData: boolean;
    bySymbol: Map<string, Map<string, ContractBrokerFlowAgg>>;
    marketBrokerTotals: Map<
      string,
      {
        buyQty: number;
        buyValue: number;
        sellQty: number;
        sellValue: number;
        activeDays: Set<string>;
        netBuyDays: Set<string>;
      }
    >;
  } {
    const cleanDates = Array.from(new Set(dates.filter((d) => DATE_RE.test(d))));
    const bySymbol = new Map<string, Map<string, ContractBrokerFlowAgg>>();
    const marketBrokerTotals = new Map<
      string,
      {
        buyQty: number;
        buyValue: number;
        sellQty: number;
        sellValue: number;
        activeDays: Set<string>;
        netBuyDays: Set<string>;
      }
    >();
    if (cleanDates.length === 0) {
      return { hasContractData: false, bySymbol, marketBrokerTotals };
    }

    const placeholders = cleanDates.map(() => '?').join(', ');
    const buyRows = this.db.query<{
      symbol: string;
      broker_id: string;
      trading_date: string;
      qty: number;
      val: number;
    }>(
      `SELECT UPPER(symbol) AS symbol, buyer_broker_id AS broker_id, trading_date,
              SUM(quantity) AS qty, SUM(amount) AS val
       FROM floorsheet_contracts
       WHERE trading_date IN (${placeholders})
       GROUP BY UPPER(symbol), buyer_broker_id, trading_date`,
      cleanDates
    );

    const sellRows = this.db.query<{
      symbol: string;
      broker_id: string;
      trading_date: string;
      qty: number;
      val: number;
    }>(
      `SELECT UPPER(symbol) AS symbol, seller_broker_id AS broker_id, trading_date,
              SUM(quantity) AS qty, SUM(amount) AS val
       FROM floorsheet_contracts
       WHERE trading_date IN (${placeholders})
       GROUP BY UPPER(symbol), seller_broker_id, trading_date`,
      cleanDates
    );

    const hasContractData = buyRows.length > 0 || sellRows.length > 0;
    if (!hasContractData) {
      return { hasContractData: false, bySymbol, marketBrokerTotals };
    }

    // Track per (symbol, broker, date) net so netBuyDays is exact
    const symBrokerDay = new Map<
      string,
      Map<
        string,
        Map<string, { buyQty: number; buyValue: number; sellQty: number; sellValue: number }>
      >
    >();

    const ensureSymBrokerDay = (symbol: string, brokerId: string, d: string) => {
      let symMap = symBrokerDay.get(symbol);
      if (!symMap) {
        symMap = new Map();
        symBrokerDay.set(symbol, symMap);
      }
      let bMap = symMap.get(brokerId);
      if (!bMap) {
        bMap = new Map();
        symMap.set(brokerId, bMap);
      }
      let cell = bMap.get(d);
      if (!cell) {
        cell = { buyQty: 0, buyValue: 0, sellQty: 0, sellValue: 0 };
        bMap.set(d, cell);
      }
      return cell;
    };

    // Track market-wide broker day net
    const marketBrokerDay = new Map<string, Map<string, { buyVal: number; sellVal: number }>>();
    const ensureMarketBroker = (brokerId: string) => {
      let mb = marketBrokerTotals.get(brokerId);
      if (!mb) {
        mb = {
          buyQty: 0,
          buyValue: 0,
          sellQty: 0,
          sellValue: 0,
          activeDays: new Set(),
          netBuyDays: new Set(),
        };
        marketBrokerTotals.set(brokerId, mb);
      }
      return mb;
    };
    const ensureMarketDay = (brokerId: string, d: string) => {
      let dMap = marketBrokerDay.get(brokerId);
      if (!dMap) {
        dMap = new Map();
        marketBrokerDay.set(brokerId, dMap);
      }
      let cur = dMap.get(d);
      if (!cur) {
        cur = { buyVal: 0, sellVal: 0 };
        dMap.set(d, cur);
      }
      return cur;
    };

    for (const r of buyRows) {
      if (!r.symbol || !r.broker_id) continue;
      const cell = ensureSymBrokerDay(r.symbol, r.broker_id, r.trading_date);
      cell.buyQty += Number(r.qty) || 0;
      cell.buyValue += Number(r.val) || 0;

      const mb = ensureMarketBroker(r.broker_id);
      mb.buyQty += Number(r.qty) || 0;
      mb.buyValue += Number(r.val) || 0;
      mb.activeDays.add(r.trading_date);
      ensureMarketDay(r.broker_id, r.trading_date).buyVal += Number(r.val) || 0;
    }

    for (const r of sellRows) {
      if (!r.symbol || !r.broker_id) continue;
      const cell = ensureSymBrokerDay(r.symbol, r.broker_id, r.trading_date);
      cell.sellQty += Number(r.qty) || 0;
      cell.sellValue += Number(r.val) || 0;

      const mb = ensureMarketBroker(r.broker_id);
      mb.sellQty += Number(r.qty) || 0;
      mb.sellValue += Number(r.val) || 0;
      mb.activeDays.add(r.trading_date);
      ensureMarketDay(r.broker_id, r.trading_date).sellVal += Number(r.val) || 0;
    }

    for (const [brokerId, dMap] of marketBrokerDay.entries()) {
      const mb = marketBrokerTotals.get(brokerId);
      if (!mb) continue;
      for (const [d, v] of dMap.entries()) {
        if (v.buyVal > v.sellVal) mb.netBuyDays.add(d);
      }
    }

    for (const [symbol, bMap] of symBrokerDay.entries()) {
      const outMap = new Map<string, ContractBrokerFlowAgg>();
      for (const [brokerId, dMap] of bMap.entries()) {
        let buyQty = 0;
        let buyValue = 0;
        let sellQty = 0;
        let sellValue = 0;
        let buyDays = 0;
        let sellDays = 0;
        let netBuyDays = 0;
        for (const v of dMap.values()) {
          buyQty += v.buyQty;
          buyValue += v.buyValue;
          sellQty += v.sellQty;
          sellValue += v.sellValue;
          if (v.buyQty > 0) buyDays++;
          if (v.sellQty > 0) sellDays++;
          if (v.buyQty > v.sellQty) netBuyDays++;
        }
        outMap.set(brokerId, {
          brokerId,
          buyQty,
          buyValue,
          sellQty,
          sellValue,
          netQty: buyQty - sellQty,
          netValue: buyValue - sellValue,
          buyDays,
          sellDays,
          netBuyDays,
        });
      }
      bySymbol.set(symbol, outMap);
    }

    return { hasContractData: true, bySymbol, marketBrokerTotals };
  }
}
