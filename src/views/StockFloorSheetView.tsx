import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, Search } from 'lucide-react';
import { DataTable, type ColumnDef } from '../components/DataTable';
import type {
  FloorSheetContract,
  StockBrokerParticipant,
  StockFloorSheetDetailResponse,
  StockFloorSheetSummary,
} from '../types/floorsheet';
import { formatCrore, formatInt, formatNum, formatPct } from '../utils/format';

interface StockFloorSheetViewProps {
  initialSymbol?: string | null;
  initialDate?: string | null;
  equityOnly: boolean;
  onInspectPriceChart?: (symbol: string) => void;
}

export const StockFloorSheetView: React.FC<StockFloorSheetViewProps> = ({
  initialSymbol,
  initialDate,
  equityOnly,
  onInspectPriceChart,
}) => {
  const [symbolInput, setSymbolInput] = useState<string>(initialSymbol || '');
  const [selectedSymbol, setSelectedSymbol] = useState<string>(initialSymbol || '');
  const [selectedDate, setSelectedDate] = useState<string>(initialDate || '');
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [stockUniverse, setStockUniverse] = useState<StockFloorSheetSummary[]>([]);
  const [detail, setDetail] = useState<StockFloorSheetDetailResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialSymbol) {
      setSelectedSymbol(initialSymbol);
      setSymbolInput(initialSymbol);
    }
  }, [initialSymbol]);

  useEffect(() => {
    if (initialDate) {
      setSelectedDate(initialDate);
    }
  }, [initialDate]);

  const loadUniverse = useCallback(async (date?: string) => {
    try {
      const q = new URLSearchParams();
      if (date) q.set('date', date);
      q.set('equityOnly', String(equityOnly));
      const res = await fetch(`/api/floorsheet/stocks?${q.toString()}`);
      if (!res.ok) return;
      const json = (await res.json()) as {
        date: string;
        availableDates: string[];
        stocks: StockFloorSheetSummary[];
      };
      setStockUniverse(json.stocks);
      setAvailableDates(json.availableDates);
      if (!date) setSelectedDate(json.date);
      setSelectedSymbol((prev) => {
        if (prev && json.stocks.some((s) => s.symbol === prev)) return prev;
        return json.stocks[0]?.symbol || '';
      });
      setSymbolInput((prev) => prev || json.stocks[0]?.symbol || '');
    } catch {
      // handled below when loading detail
    }
  }, [equityOnly]);

  useEffect(() => {
    void loadUniverse(selectedDate || undefined);
  }, [equityOnly, selectedDate, loadUniverse]);

  const loadDetail = useCallback(async (sym: string, date?: string) => {
    if (!sym) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams();
      if (date) q.set('date', date);
      const res = await fetch(
        `/api/floorsheet/stock/${encodeURIComponent(sym)}?${q.toString()}`
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setDetail(json as StockFloorSheetDetailResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load stock floor sheet');
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedSymbol) {
      void loadDetail(selectedSymbol, selectedDate || undefined);
    } else {
      setLoading(false);
    }
  }, [selectedSymbol, selectedDate, loadDetail]);

  const handleSubmitSymbol = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = symbolInput.trim().toUpperCase();
    if (cleaned) setSelectedSymbol(cleaned);
  };

  const buyerCols: ColumnDef<StockBrokerParticipant>[] = [
    {
      key: 'brokerId',
      label: 'Buying Broker',
      sortValue: (r) => Number(r.brokerId) || 0,
      render: (r) => (
        <span className="text-xs">
          <span className="font-mono font-semibold">#{r.brokerId}</span> {r.brokerName}
        </span>
      ),
    },
    {
      key: 'buyQty',
      label: 'Buy Qty',
      align: 'right',
      sortValue: (r) => r.buyQty,
      render: (r) => <span className="font-mono">{formatInt(r.buyQty)}</span>,
    },
    {
      key: 'buyValue',
      label: 'Buy Value (L)',
      align: 'right',
      sortValue: (r) => r.buyValue,
      render: (r) => <span className="font-mono">{(r.buyValue / 1e5).toFixed(2)}</span>,
    },
    {
      key: 'buySharePct',
      label: 'Share %',
      align: 'right',
      sortValue: (r) => r.buySharePct,
      render: (r) => (
        <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
          {r.buySharePct.toFixed(1)}%
        </span>
      ),
    },
    {
      key: 'netQty',
      label: 'Net Qty',
      align: 'right',
      sortValue: (r) => r.netQty,
      render: (r) => (
        <span
          className={`font-mono ${
            r.netQty >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          {r.netQty >= 0 ? '+' : ''}
          {formatInt(r.netQty)}
        </span>
      ),
    },
  ];

  const sellerCols: ColumnDef<StockBrokerParticipant>[] = [
    {
      key: 'brokerId',
      label: 'Selling Broker',
      sortValue: (r) => Number(r.brokerId) || 0,
      render: (r) => (
        <span className="text-xs">
          <span className="font-mono font-semibold">#{r.brokerId}</span> {r.brokerName}
        </span>
      ),
    },
    {
      key: 'sellQty',
      label: 'Sell Qty',
      align: 'right',
      sortValue: (r) => r.sellQty,
      render: (r) => <span className="font-mono">{formatInt(r.sellQty)}</span>,
    },
    {
      key: 'sellValue',
      label: 'Sell Value (L)',
      align: 'right',
      sortValue: (r) => r.sellValue,
      render: (r) => <span className="font-mono">{(r.sellValue / 1e5).toFixed(2)}</span>,
    },
    {
      key: 'sellSharePct',
      label: 'Share %',
      align: 'right',
      sortValue: (r) => r.sellSharePct,
      render: (r) => (
        <span className="font-mono font-semibold text-rose-600 dark:text-rose-400">
          {r.sellSharePct.toFixed(1)}%
        </span>
      ),
    },
    {
      key: 'netQty',
      label: 'Net Qty',
      align: 'right',
      sortValue: (r) => r.netQty,
      render: (r) => (
        <span
          className={`font-mono ${
            r.netQty >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          {r.netQty >= 0 ? '+' : ''}
          {formatInt(r.netQty)}
        </span>
      ),
    },
  ];

  const contractCols: ColumnDef<FloorSheetContract>[] = [
    {
      key: 'contractId',
      label: 'Contract ID',
      sortValue: (r) => r.contractId,
      render: (r) => <span className="font-mono text-xs">{r.contractId}</span>,
    },
    {
      key: 'buyerBrokerId',
      label: 'Buyer',
      sortValue: (r) => r.buyerBrokerId,
      render: (r) => <span className="font-mono font-semibold">#{r.buyerBrokerId}</span>,
    },
    {
      key: 'sellerBrokerId',
      label: 'Seller',
      sortValue: (r) => r.sellerBrokerId,
      render: (r) => <span className="font-mono font-semibold">#{r.sellerBrokerId}</span>,
    },
    {
      key: 'quantity',
      label: 'Qty',
      align: 'right',
      sortValue: (r) => r.quantity,
      render: (r) => <span className="font-mono">{formatInt(r.quantity)}</span>,
    },
    {
      key: 'rate',
      label: 'Rate',
      align: 'right',
      sortValue: (r) => r.rate,
      render: (r) => <span className="font-mono">{formatNum(r.rate, 1)}</span>,
    },
    {
      key: 'amount',
      label: 'Amount (Rs)',
      align: 'right',
      sortValue: (r) => r.amount,
      render: (r) => <span className="font-mono font-semibold">{formatNum(r.amount, 0)}</span>,
    },
  ];

  const stock = detail?.stock;

  return (
    <div className="space-y-6">
      {/* Selector Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            Stock-Wise Floor Sheet & Concentration Analysis
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Broker dispersion, Top 3/5/10 & HHI concentration, 10 normalized flow metrics, size-tier proxies, and historical trends.
          </p>
        </div>

        <form onSubmit={handleSubmitSymbol} className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={symbolInput}
              onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
              list="floorsheet-symbols"
              placeholder="Symbol e.g. NABIL"
              className="pl-8 pr-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-slate-100 w-40"
            />
            <datalist id="floorsheet-symbols">
              {stockUniverse.map((s) => (
                <option key={s.symbol} value={s.symbol}>
                  {s.symbol} — {s.securityName}
                </option>
              ))}
            </datalist>
          </div>
          <button
            type="submit"
            className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white text-xs font-medium"
          >
            Inspect
          </button>
          {availableDates.length > 0 && (
            <select
              value={selectedDate || detail?.date || ''}
              onChange={(e) => setSelectedDate(e.target.value)}
              aria-label="Stock Floor Sheet Date"
              className="px-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-800 dark:text-slate-200"
            >
              {[...availableDates].reverse().map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          )}
          {stock && onInspectPriceChart && (
            <button
              type="button"
              onClick={() => onInspectPriceChart(stock.symbol)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              Open Price Chart
            </button>
          )}
        </form>
      </div>

      {loading && (
        <div className="p-8 text-center text-sm text-slate-500">Loading stock floor sheet…</div>
      )}

      {error && (
        <div className="bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 rounded-xl p-5 text-sm text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}

      {stock && detail && (
        <>
          {/* Summary Strip */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {stock.symbol} · {stock.securityName}
                </h3>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {stock.sector} · Date {detail.date}
                  {detail.previousDate ? ` vs ${detail.previousDate}` : ''} · VWAP Rs{' '}
                  {stock.vwap ? formatNum(stock.vwap, 2) : '–'}
                  {stock.marketCapCr
                    ? ` · MCap Rs ${formatNum(stock.marketCapCr, 1)} Cr${stock.marketCapTier ? ` (${stock.marketCapTier})` : ''}`
                    : ''}
                </div>
              </div>
              <div className="flex items-baseline gap-4 font-mono tabular-nums">
                <span className="text-2xl font-bold text-slate-900 dark:text-slate-100">
                  Rs {stock.closePrice ? formatNum(stock.closePrice, 1) : formatNum(stock.avgRate, 1)}
                </span>
                <span
                  className={`text-sm font-semibold ${
                    (stock.diffPct ?? 0) >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {formatPct(stock.diffPct)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div>
                <div className="text-[11px] text-slate-500">Total Value &amp; Cap Velocity</div>
                <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  Rs {formatCrore(stock.totalValue)} Cr
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-500">
                  {formatInt(stock.totalQty)} shares · {formatInt(stock.txCount)} tx
                  {stock.turnoverPctOfMcap !== null && stock.turnoverPctOfMcap !== undefined
                    ? ` · ${stock.turnoverPctOfMcap.toFixed(2)}% cap`
                    : ''}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Active Brokers (Buy / Sell)</div>
                <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {stock.activeBuyingBrokers} Buying / {stock.activeSellingBrokers} Selling
                </div>
                <div className="text-xs text-slate-500">
                  Ratio {(stock.activeSellingBrokers / Math.max(1, stock.activeBuyingBrokers)).toFixed(2)} seller/buyer desks
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Net Top-Broker Imbalance</div>
                <div
                  className={`text-base font-bold font-mono tabular-nums mt-0.5 ${
                    stock.netBrokerAccumulationValue >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {stock.netBrokerAccumulationValue >= 0 ? '+' : ''}
                  Rs {(stock.netBrokerAccumulationValue / 1e5).toFixed(2)} L
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-500">
                  Net {formatInt(stock.netBrokerAccumulationQty)} sh
                  {stock.netAccumPctOfMcap !== null && stock.netAccumPctOfMcap !== undefined
                    ? ` · ${stock.netAccumPctOfMcap >= 0 ? '+' : ''}${stock.netAccumPctOfMcap.toFixed(3)}% cap`
                    : ''}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Context Flag</div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  {stock.concentration.dominanceFlag || 'Broad Participation'}
                </div>
                <div className="text-[11px] text-slate-500 line-clamp-2">
                  {stock.concentration.dominanceContext}
                </div>
              </div>
            </div>
          </div>

          {/* 10 Normalized Floor Sheet Metrics */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-emerald-600" />
              10 Advanced Floor Sheet Metrics ({stock.symbol})
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {[
                { label: 'BNF (Broker Net Flow)', val: stock.metrics.bnf, signed: true },
                { label: 'NAS (Net Accum Score)', val: stock.metrics.nas, signed: false },
                { label: 'BSI (Buyer-Seller Imbal)', val: stock.metrics.bsi, signed: true },
                { label: 'BCI (Concentration Idx)', val: stock.metrics.bci, signed: false },
                { label: 'SMAP (Size-Flow Proxy)', val: stock.metrics.smap, signed: false },
                { label: 'APS (Accum Persistence)', val: stock.metrics.aps, signed: false },
                { label: 'VWBF (Vol-Wtd Flow)', val: stock.metrics.vwbf, signed: true },
                { label: 'UAS (Unusual Activity)', val: stock.metrics.uas, signed: false },
                { label: 'DRS (Distrib. Risk)', val: stock.metrics.drs, signed: false },
                { label: 'PVBC (PV-Broker Conf.)', val: stock.metrics.pvbc, signed: false },
              ].map((m) => (
                <div
                  key={m.label}
                  className="border border-slate-200 dark:border-slate-800 rounded-lg p-3"
                >
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {m.label}
                  </div>
                  <div
                    className={`text-lg font-bold font-mono mt-1 ${
                      m.val === null
                        ? 'text-slate-400'
                        : m.signed
                          ? m.val >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {m.val === null
                      ? 'Need ≥2d'
                      : `${m.signed && m.val > 0 ? '+' : ''}${m.val.toFixed(1)}`}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Concentration Metrics & Size-Tier Proxies */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Buyer vs Seller Concentration & HHI
                </h3>
                <span className="text-xs font-mono text-slate-400">
                  HHI: {stock.concentration.buyerHHI.toFixed(0)} B / {stock.concentration.sellerHHI.toFixed(0)} S
                </span>
              </div>
              <div className="space-y-3 text-xs">
                {[
                  { label: 'Top 3 Share', b: stock.concentration.buyerTop3Pct, s: stock.concentration.sellerTop3Pct },
                  { label: 'Top 5 Share', b: stock.concentration.buyerTop5Pct, s: stock.concentration.sellerTop5Pct },
                  { label: 'Top 10 Share', b: stock.concentration.buyerTop10Pct, s: stock.concentration.sellerTop10Pct },
                ].map((row) => (
                  <div key={row.label} className="space-y-1">
                    <div className="flex justify-between font-mono">
                      <span className="text-slate-600 dark:text-slate-300">{row.label}</span>
                      <span>
                        <span className="text-emerald-600 dark:text-emerald-400">
                          Buy {row.b.toFixed(1)}%
                        </span>{' '}
                        ·{' '}
                        <span className="text-rose-600 dark:text-rose-400">
                          Sell {row.s.toFixed(1)}%
                        </span>
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="h-2 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, row.b)}%` }} />
                      </div>
                      <div className="h-2 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div className="h-full bg-rose-500" style={{ width: `${Math.min(100, row.s)}%` }} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-200 dark:border-slate-800">
                Session Δ: Buyer Top-5{' '}
                {stock.concentration.buyerTop5DeltaPct !== null
                  ? `${stock.concentration.buyerTop5DeltaPct >= 0 ? '+' : ''}${stock.concentration.buyerTop5DeltaPct.toFixed(1)}%`
                  : 'n/a'}{' '}
                · Seller Top-5{' '}
                {stock.concentration.sellerTop5DeltaPct !== null
                  ? `${stock.concentration.sellerTop5DeltaPct >= 0 ? '+' : ''}${stock.concentration.sellerTop5DeltaPct.toFixed(1)}%`
                  : 'n/a'}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Execution Ticket-Size Proxy (Large vs Retail)
              </h3>
              <div className="grid grid-cols-3 gap-3 text-xs font-mono">
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
                  <div className="text-slate-500">Large Prints (≥10L)</div>
                  <div className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1">
                    {stock.sizeTiers.blockTxCount} tx
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Rs {(stock.sizeTiers.blockBuyValue / 1e5).toFixed(1)}L
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
                  <div className="text-slate-500">Mid Prints (2L–10L)</div>
                  <div className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1">
                    {stock.sizeTiers.midTxCount} tx
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Rs {(stock.sizeTiers.midValue / 1e5).toFixed(1)}L
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
                  <div className="text-slate-500">Small Prints (&lt;2L)</div>
                  <div className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1">
                    {stock.sizeTiers.retailTxCount} tx
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Rs {(stock.sizeTiers.retailBuyValue / 1e5).toFixed(1)}L
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {stock.sizeTiers.proxyDisclaimer}
              </p>
              {stock.unusualFlags.length > 0 && (
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1">
                  <div className="text-xs font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Unusual Activity Flags
                  </div>
                  {stock.unusualFlags.map((u, idx) => (
                    <div key={idx} className="text-xs text-slate-600 dark:text-slate-300">
                      • {u.title}: {u.detail}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Historical Trend across Floor Sheet Sessions */}
          {detail.historicalTrend.length > 0 && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Historical Floor Sheet Accumulation & Concentration Trend ({detail.historicalTrend.length} session{detail.historicalTrend.length === 1 ? '' : 's'})
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left font-mono">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Date</th>
                      <th className="py-2 px-3 text-right">Close</th>
                      <th className="py-2 px-3 text-right">Chg %</th>
                      <th className="py-2 px-3 text-right">Turnover (L)</th>
                      <th className="py-2 px-3 text-right">BNF</th>
                      <th className="py-2 px-3 text-right">NAS</th>
                      <th className="py-2 px-3 text-right">DRS</th>
                      <th className="py-2 pl-3 text-right">Top5 B/S %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.historicalTrend.map((pt) => (
                      <tr key={pt.date} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-1.5 pr-3">{pt.date}</td>
                        <td className="py-1.5 px-3 text-right">{pt.closePrice ? formatNum(pt.closePrice, 1) : '–'}</td>
                        <td className="py-1.5 px-3 text-right">{formatPct(pt.diffPct)}</td>
                        <td className="py-1.5 px-3 text-right">{(pt.totalValue / 1e5).toFixed(1)}</td>
                        <td
                          className={`py-1.5 px-3 text-right font-semibold ${
                            pt.bnf >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {pt.bnf >= 0 ? '+' : ''}
                          {pt.bnf.toFixed(1)}
                        </td>
                        <td className="py-1.5 px-3 text-right">{pt.nas.toFixed(0)}</td>
                        <td className="py-1.5 px-3 text-right">{pt.drs.toFixed(0)}</td>
                        <td className="py-1.5 pl-3 text-right">
                          {pt.buyerTop5Pct.toFixed(0)}% / {pt.sellerTop5Pct.toFixed(0)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Top Buying & Selling Brokers */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Buying Brokers ({detail.allBuyers.length} active · Top 5 highlighted first)
              </h3>
              <DataTable
                rows={detail.allBuyers}
                columns={buyerCols}
                rowKey={(r) => `b-${r.brokerId}`}
                maxHeightClass="max-h-80"
              />
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Selling Brokers ({detail.allSellers.length} active · Top 5 highlighted first)
              </h3>
              <DataTable
                rows={detail.allSellers}
                columns={sellerCols}
                rowKey={(r) => `s-${r.brokerId}`}
                maxHeightClass="max-h-80"
              />
            </div>
          </div>

          {/* Largest Contracts */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Largest Executed Contracts ({stock.symbol} · {detail.date})
            </h3>
            <DataTable
              rows={detail.largestContracts}
              columns={contractCols}
              rowKey={(r) => r.contractId}
              maxHeightClass="max-h-72"
            />
          </section>
        </>
      )}
    </div>
  );
};
