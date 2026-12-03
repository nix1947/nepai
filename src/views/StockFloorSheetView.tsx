import React, { useCallback, useEffect, useState } from 'react';
import { Info, Search } from 'lucide-react';
import type {
  FloorSheetDashboardResponse,
  StockFloorSheetDetailResponse,
} from '../types/floorSheet';
import {
  EmptyFloorSheetState,
  FloorSheetToolbar,
  formatNprCompact,
} from '../components/floorsheet/FloorSheetHelpers';

interface StockFloorSheetViewProps {
  initialSymbol?: string | null;
  initialDate?: string | null;
  onInspectBroker: (brokerId: string, date?: string) => void;
  onInspectSymbol: (symbol: string) => void;
}

export const StockFloorSheetView: React.FC<StockFloorSheetViewProps> = ({
  initialSymbol,
  initialDate,
  onInspectBroker,
  onInspectSymbol,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>(initialDate ?? '');
  const [symbol, setSymbol] = useState<string>(initialSymbol ?? '');
  const [symbolInput, setSymbolInput] = useState<string>(initialSymbol ?? '');
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [availableSymbols, setAvailableSymbols] = useState<string[]>([]);
  const [detail, setDetail] = useState<StockFloorSheetDetailResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadUniverseAndStock = useCallback(
    async (targetSym?: string, targetDate?: string) => {
      setLoading(true);
      setError(null);
      try {
        const dQs = targetDate ? `?date=${encodeURIComponent(targetDate)}` : '';
        const dashRes = await fetch(`/api/floorsheet/dashboard${dQs}`);
        const dash = (await dashRes.json()) as FloorSheetDashboardResponse;
        setAvailableDates(dash.availableDates ?? []);
        const syms = dash.allStocks.map((s) => s.symbol);
        setAvailableSymbols(syms);

        if (!dash.tradingDate || syms.length === 0) {
          setDetail(null);
          setLoading(false);
          return;
        }

        const resolvedDate = targetDate || dash.tradingDate;
        setSelectedDate(resolvedDate);

        const desired = (targetSym || symbol || syms[0]).trim().toUpperCase();
        const picked = syms.includes(desired) ? desired : syms[0];
        setSymbol(picked);
        setSymbolInput(picked);

        const stRes = await fetch(
          `/api/floorsheet/stock/${encodeURIComponent(picked)}?date=${encodeURIComponent(resolvedDate)}`
        );
        const stJson = (await stRes.json()) as StockFloorSheetDetailResponse & {
          error?: string;
        };
        if (!stRes.ok) throw new Error(stJson.error || `HTTP ${stRes.status}`);
        setDetail(stJson);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load stock floor sheet');
      } finally {
        setLoading(false);
      }
    },
    [symbol]
  );

  useEffect(() => {
    void loadUniverseAndStock(initialSymbol ?? undefined, initialDate ?? undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (initialSymbol && initialSymbol !== symbol) {
      void loadUniverseAndStock(initialSymbol, selectedDate || undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSymbol]);

  const handleSymbolSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = symbolInput.trim().toUpperCase();
    if (!clean) return;
    void loadUniverseAndStock(clean, selectedDate || undefined);
  };

  const st = detail?.stock;

  return (
    <div className="space-y-4">
      <FloorSheetToolbar
        title="Stock Floor Sheet & Concentration Analysis"
        subtitle="Top 5 buyer vs seller broker breakdown, HHI concentration index, trade-size proxy, historical flow trends, and all 10 floor-sheet metrics."
        selectedDate={selectedDate}
        availableDates={availableDates}
        validation={detail?.validation ?? null}
        onDateChange={(d) => {
          setSelectedDate(d);
          void loadUniverseAndStock(symbol || undefined, d);
        }}
        onDataUpdated={(d) => {
          void loadUniverseAndStock(symbol || undefined, d);
        }}
        rightExtra={
          availableSymbols.length > 0 && (
            <form onSubmit={handleSymbolSubmit} className="flex items-center gap-1.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-2" />
                <input
                  list="floorsheet-symbols"
                  value={symbolInput}
                  onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
                  placeholder="Symbol…"
                  className="w-28 pl-7 pr-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold uppercase text-slate-900 dark:text-slate-100"
                />
                <datalist id="floorsheet-symbols">
                  {availableSymbols.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </div>
              <button
                type="submit"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200"
              >
                Load
              </button>
            </form>
          )
        }
      />

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading && !detail ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
          Loading stock floor sheet breakdown…
        </div>
      ) : !detail || !st ? (
        <EmptyFloorSheetState />
      ) : (
        <>
          {/* Scrip Header + KPI Row */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {st.symbol}
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {st.companyName} · {st.sector}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3 text-xs tabular-nums">
                <span>
                  LTP:{' '}
                  <strong>{st.ltp !== null ? `Rs ${st.ltp.toFixed(1)}` : '–'}</strong>
                </span>
                {st.changePct !== null && (
                  <span
                    className={
                      st.changePct >= 0
                        ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                        : 'text-rose-600 dark:text-rose-400 font-semibold'
                    }
                  >
                    {st.changePct >= 0 ? '+' : ''}
                    {st.changePct.toFixed(2)}%
                  </span>
                )}
                <span>Traded Qty: {st.totalQty.toLocaleString()}</span>
                <span>Turnover: {formatNprCompact(st.totalValue)}</span>
                <span>Contracts: {st.txCount.toLocaleString()}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onInspectSymbol(st.symbol)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-700"
            >
              Open Chart & Price Explorer
            </button>
          </div>

          {/* Concentration & HHI + Trade-Size Proxy */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Broker Concentration & HHI
                </h3>
                <span className="px-2 py-0.5 rounded text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                  {st.concentration.concentrationFlag}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-slate-500">Top 3 / 5 / 10 Buy</div>
                  <div className="mt-0.5 font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {st.concentration.top3BuyerPct.toFixed(1)}% /{' '}
                    {st.concentration.top5BuyerPct.toFixed(1)}% /{' '}
                    {st.concentration.top10BuyerPct.toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-slate-500">Top 3 / 5 / 10 Sell</div>
                  <div className="mt-0.5 font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                    {st.concentration.top3SellerPct.toFixed(1)}% /{' '}
                    {st.concentration.top5SellerPct.toFixed(1)}% /{' '}
                    {st.concentration.top10SellerPct.toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-slate-500">Buyer / Seller HHI</div>
                  <div className="mt-0.5 font-semibold tabular-nums">
                    {st.concentration.buyerHHI.toFixed(0)} /{' '}
                    {st.concentration.sellerHHI.toFixed(0)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-slate-500">Active Buy / Sell</div>
                  <div className="mt-0.5 font-semibold tabular-nums">
                    {st.activeBuyBrokers} / {st.activeSellBrokers} brokers
                  </div>
                </div>
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-300">
                {st.concentration.contextualInterpretation}
                {st.concentration.deltaTop5BuyerPctVsPrev !== null && (
                  <span className="ml-1.5 text-slate-500 tabular-nums">
                    (Δ Top-5 Buyer vs prev:{' '}
                    {st.concentration.deltaTop5BuyerPctVsPrev >= 0 ? '+' : ''}
                    {st.concentration.deltaTop5BuyerPctVsPrev.toFixed(1)}pp)
                  </span>
                )}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Trade-Size Activity Proxy
                </h3>
                <span className="px-2 py-0.5 rounded text-xs font-medium bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                  {st.tradeSizeProxy.proxyLabel}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-slate-500">Large-Ticket %</div>
                  <div className="mt-0.5 font-semibold tabular-nums">
                    {st.tradeSizeProxy.largeBlockValuePct.toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-slate-500">Small-Ticket %</div>
                  <div className="mt-0.5 font-semibold tabular-nums">
                    {st.tradeSizeProxy.smallTicketValuePct.toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-slate-500">Avg Trade Size</div>
                  <div className="mt-0.5 font-semibold tabular-nums">
                    {formatNprCompact(st.tradeSizeProxy.avgTradeSizeNpr)}
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-amber-700 dark:text-amber-300 flex items-start gap-1.5">
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{st.tradeSizeProxy.disclaimer}</span>
              </p>
            </div>
          </div>

          {/* 10 Documented Floor Sheet Metrics Grid */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              10 Advanced Floor Sheet Metrics
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
              {[
                { code: 'BNF', val: formatNprCompact(st.metrics.bnf, true), sub: `Norm ${st.metrics.bnfNormalized.toFixed(1)}` },
                { code: 'NAS', val: `${st.metrics.nas.toFixed(1)} / 100`, sub: 'Net Accumulation' },
                { code: 'BSI', val: `${st.metrics.bsi >= 0 ? '+' : ''}${st.metrics.bsi.toFixed(1)}`, sub: 'Buyer-Seller Imbalance' },
                { code: 'BCI', val: `${st.metrics.bci.toFixed(1)} / 100`, sub: 'Concentration Index' },
                { code: 'SMAP', val: `${st.metrics.smap.toFixed(1)} / 100`, sub: 'Trade-Size Proxy' },
                { code: 'APS', val: st.metrics.aps !== null ? `${st.metrics.aps.toFixed(1)} / 100` : 'N/A (<2d)', sub: 'Multi-Day Persistence' },
                { code: 'VWBF', val: formatNprCompact(st.metrics.vwbf, true), sub: 'VW Broker Flow' },
                { code: 'UAS', val: `${st.metrics.uas.toFixed(1)} / 100`, sub: 'Unusual Activity' },
                { code: 'DRS', val: `${st.metrics.drs.toFixed(1)} / 100`, sub: 'Distribution Risk' },
                { code: 'PVBC', val: `${st.metrics.pvbc >= 0 ? '+' : ''}${st.metrics.pvbc.toFixed(1)}`, sub: 'Price-Vol-Broker Div' },
              ].map((m) => (
                <div
                  key={m.code}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2.5"
                >
                  <div className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                    {m.code}
                  </div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {m.val}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    {m.sub}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Top 5 Buying Brokers vs Top 5 Selling Brokers */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                Top 5 Buying Brokers
              </h3>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 text-left">
                    <th className="py-1.5 font-medium">Broker</th>
                    <th className="py-1.5 font-medium text-right">Qty</th>
                    <th className="py-1.5 font-medium text-right">Value</th>
                    <th className="py-1.5 font-medium text-right">Share</th>
                    <th className="py-1.5 font-medium text-right">Avg Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {st.topBuyBrokers.slice(0, 5).map((b) => (
                    <tr key={b.brokerId}>
                      <td className="py-1.5">
                        <button
                          type="button"
                          onClick={() => onInspectBroker(b.brokerId, selectedDate)}
                          className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          #{b.brokerId}
                        </button>
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        {b.qty.toLocaleString()}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        {formatNprCompact(b.value)}
                      </td>
                      <td className="py-1.5 text-right tabular-nums font-medium text-emerald-600 dark:text-emerald-400">
                        {b.sharePct.toFixed(1)}%
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        Rs {b.avgRate.toFixed(1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-rose-700 dark:text-rose-400">
                Top 5 Selling Brokers
              </h3>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 text-left">
                    <th className="py-1.5 font-medium">Broker</th>
                    <th className="py-1.5 font-medium text-right">Qty</th>
                    <th className="py-1.5 font-medium text-right">Value</th>
                    <th className="py-1.5 font-medium text-right">Share</th>
                    <th className="py-1.5 font-medium text-right">Avg Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {st.topSellBrokers.slice(0, 5).map((b) => (
                    <tr key={b.brokerId}>
                      <td className="py-1.5">
                        <button
                          type="button"
                          onClick={() => onInspectBroker(b.brokerId, selectedDate)}
                          className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          #{b.brokerId}
                        </button>
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        {b.qty.toLocaleString()}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        {formatNprCompact(b.value)}
                      </td>
                      <td className="py-1.5 text-right tabular-nums font-medium text-rose-600 dark:text-rose-400">
                        {b.sharePct.toFixed(1)}%
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        Rs {b.avgRate.toFixed(1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Historical Accumulation Trend + Large Contracts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Historical Floor Sheet Accumulation Trend
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 text-left">
                      <th className="py-1.5 font-medium">Date</th>
                      <th className="py-1.5 font-medium text-right">Turnover</th>
                      <th className="py-1.5 font-medium text-right">NAS</th>
                      <th className="py-1.5 font-medium text-right">DRS</th>
                      <th className="py-1.5 font-medium text-right">Net Top-5</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {detail.historicalTrends.map((h) => (
                      <tr key={h.date}>
                        <td className="py-1.5 tabular-nums">{h.date}</td>
                        <td className="py-1.5 text-right tabular-nums">
                          {formatNprCompact(h.totalValue)}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                          {h.nas.toFixed(0)}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-rose-600 dark:text-rose-400">
                          {h.drs.toFixed(0)}
                        </td>
                        <td
                          className={`py-1.5 text-right tabular-nums font-medium ${
                            h.netTop5FlowValue >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {formatNprCompact(h.netTop5FlowValue, true)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Largest Floor Sheet Contracts (Top 15)
              </h3>
              <div className="overflow-x-auto max-h-64">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 text-left">
                      <th className="py-1.5 font-medium">Buyer</th>
                      <th className="py-1.5 font-medium">Seller</th>
                      <th className="py-1.5 font-medium text-right">Qty</th>
                      <th className="py-1.5 font-medium text-right">Rate</th>
                      <th className="py-1.5 font-medium text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {detail.largeContracts.slice(0, 15).map((c) => (
                      <tr key={c.contractId}>
                        <td className="py-1.5">
                          <button
                            type="button"
                            onClick={() => onInspectBroker(c.buyerBrokerId, selectedDate)}
                            className="font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
                          >
                            #{c.buyerBrokerId}
                          </button>
                        </td>
                        <td className="py-1.5">
                          <button
                            type="button"
                            onClick={() => onInspectBroker(c.sellerBrokerId, selectedDate)}
                            className="font-semibold text-rose-600 dark:text-rose-400 hover:underline"
                          >
                            #{c.sellerBrokerId}
                          </button>
                        </td>
                        <td className="py-1.5 text-right tabular-nums">
                          {c.quantity.toLocaleString()}
                        </td>
                        <td className="py-1.5 text-right tabular-nums">
                          {c.rate.toFixed(1)}
                        </td>
                        <td className="py-1.5 text-right tabular-nums font-medium">
                          {formatNprCompact(c.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
