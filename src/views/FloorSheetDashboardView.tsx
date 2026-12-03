import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Search,
} from 'lucide-react';
import type { FloorSheetDashboardResponse } from '../types/floorSheet';
import {
  EmptyFloorSheetState,
  FloorSheetToolbar,
  formatNprCompact,
  tierBadgeClass,
} from '../components/floorsheet/FloorSheetHelpers';

interface FloorSheetDashboardViewProps {
  onInspectStockFloorSheet: (symbol: string, date?: string) => void;
  onInspectBroker: (brokerId: string, date?: string) => void;
  onInspectSymbol: (symbol: string) => void;
}

export const FloorSheetDashboardView: React.FC<FloorSheetDashboardViewProps> = ({
  onInspectStockFloorSheet,
  onInspectBroker,
  onInspectSymbol,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [data, setData] = useState<FloorSheetDashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sectorFilter, setSectorFilter] = useState<string>('ALL');

  const fetchDashboard = useCallback(async (dateOverride?: string) => {
    setLoading(true);
    setError(null);
    try {
      const target = dateOverride !== undefined ? dateOverride : selectedDate;
      const qs = target ? `?date=${encodeURIComponent(target)}` : '';
      const res = await fetch(`/api/floorsheet/dashboard${qs}`);
      const json = (await res.json()) as FloorSheetDashboardResponse & { error?: string };
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setData(json);
      if (json.tradingDate && (!dateOverride || dateOverride !== json.tradingDate)) {
        setSelectedDate(json.tradingDate);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load floor sheet dashboard');
    } finally {
      setLoading(false);
    }
  }, [selectedDate]);

  useEffect(() => {
    void fetchDashboard(selectedDate || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sectors = useMemo(() => {
    if (!data?.allStocks) return [];
    return Array.from(new Set(data.allStocks.map((s) => s.sector))).sort();
  }, [data]);

  const filteredStocks = useMemo(() => {
    if (!data?.allStocks) return [];
    const q = searchQuery.trim().toLowerCase();
    return data.allStocks.filter((s) => {
      if (sectorFilter !== 'ALL' && s.sector !== sectorFilter) return false;
      if (q && !s.symbol.toLowerCase().includes(q) && !s.companyName.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [data, searchQuery, sectorFilter]);

  return (
    <div className="space-y-4">
      <FloorSheetToolbar
        title="Floor Sheet Dashboard"
        subtitle="Real-time EOD broker accumulation, distribution concentration, sector money flow & contract integrity across all NEPSE scrips."
        selectedDate={selectedDate}
        availableDates={data?.availableDates ?? []}
        validation={data?.validation ?? null}
        onDateChange={(d) => {
          setSelectedDate(d);
          void fetchDashboard(d);
        }}
        onDataUpdated={(d) => {
          if (d) setSelectedDate(d);
          void fetchDashboard(d ?? '');
        }}
      />

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
          Loading floor sheet analytics…
        </div>
      ) : !data || !data.tradingDate ? (
        <EmptyFloorSheetState note={data?.dataAvailabilityNote} />
      ) : (
        <>
          {data.dataAvailabilityNote && (
            <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-800 dark:text-indigo-200">
              {data.dataAvailabilityNote}
            </div>
          )}

          {/* Market Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Session Turnover</div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {formatNprCompact(data.marketSummary.totalTurnover)}
              </div>
              <div className="mt-1 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                {data.marketSummary.totalQty.toLocaleString()} shares
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Executed Contracts</div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {data.marketSummary.totalTransactions.toLocaleString()}
              </div>
              <div className="mt-1 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                {data.marketSummary.activeStocks} stocks · {data.marketSummary.activeBrokers} brokers
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Strong Accum Brokers</div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                {data.marketSummary.strongAccumBrokers}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Value + imbalance filtered
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Strong Dist Brokers</div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                {data.marketSummary.strongDistBrokers}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Net sellers over threshold
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Median Market NAS / DRS</div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {data.marketSummary.medianNas.toFixed(1)} / {data.marketSummary.medianDrs.toFixed(1)}
              </div>
              <div className="mt-1 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                Net Top-5 Sum: {formatNprCompact(data.marketSummary.netTop5FlowValue, true)}
              </div>
            </div>
          </div>

          {/* Unusual Activity Alerts */}
          {data.unusualActivityAlerts.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                  Unusual Floor Sheet Activity ({data.unusualActivityAlerts.length})
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Concentration spikes, high UAS & repeated broker prints
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {data.unusualActivityAlerts.slice(0, 9).map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onInspectStockFloorSheet(a.symbol, selectedDate)}
                    className="text-left rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 hover:border-indigo-500/50 p-3 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                        {a.symbol} · {a.kind}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${
                          a.severity === 'High'
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {a.severity}
                      </span>
                    </div>
                    <div className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-200">
                      {a.headline}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                      {a.detail}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Top Accumulated & Distributed Stocks */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <ArrowUpRight className="w-4 h-4 text-emerald-500" />
                  Top Accumulated Stocks (NAS)
                </h2>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Turnover &ge; Rs 5L
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                      <th className="py-2 pr-2 font-medium">Symbol</th>
                      <th className="py-2 px-2 font-medium text-right">Turnover</th>
                      <th className="py-2 px-2 font-medium text-right">Net Top-5</th>
                      <th className="py-2 px-2 font-medium text-right">NAS</th>
                      <th className="py-2 pl-2 font-medium text-right">Top5 Buy %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {data.topAccumulatedStocks.map((s) => (
                      <tr
                        key={s.symbol}
                        onClick={() => onInspectStockFloorSheet(s.symbol, selectedDate)}
                        className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <td className="py-2 pr-2 font-semibold text-indigo-600 dark:text-indigo-400">
                          {s.symbol}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                          {formatNprCompact(s.totalValue)}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                          {formatNprCompact(s.netTop5FlowValue, true)}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                          {s.metrics.nas.toFixed(0)}
                        </td>
                        <td className="py-2 pl-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                          {s.concentration.top5BuyerPct.toFixed(1)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <ArrowDownRight className="w-4 h-4 text-rose-500" />
                  Top Distributed Stocks (DRS)
                </h2>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Turnover &ge; Rs 5L
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                      <th className="py-2 pr-2 font-medium">Symbol</th>
                      <th className="py-2 px-2 font-medium text-right">Turnover</th>
                      <th className="py-2 px-2 font-medium text-right">Net Top-5</th>
                      <th className="py-2 px-2 font-medium text-right">DRS</th>
                      <th className="py-2 pl-2 font-medium text-right">Top5 Sell %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {data.topDistributedStocks.map((s) => (
                      <tr
                        key={s.symbol}
                        onClick={() => onInspectStockFloorSheet(s.symbol, selectedDate)}
                        className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <td className="py-2 pr-2 font-semibold text-indigo-600 dark:text-indigo-400">
                          {s.symbol}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                          {formatNprCompact(s.totalValue)}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums text-rose-600 dark:text-rose-400">
                          {formatNprCompact(s.netTop5FlowValue, true)}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums font-semibold text-rose-600 dark:text-rose-400">
                          {s.metrics.drs.toFixed(0)}
                        </td>
                        <td className="py-2 pl-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                          {s.concentration.top5SellerPct.toFixed(1)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Top Brokers Accumulating & Distributing */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Top Accumulating Brokers
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                      <th className="py-2 pr-2 font-medium">Broker</th>
                      <th className="py-2 px-2 font-medium text-right">Net Buy Value</th>
                      <th className="py-2 px-2 font-medium text-right">B/S Ratio</th>
                      <th className="py-2 px-2 font-medium">Top Bought</th>
                      <th className="py-2 pl-2 font-medium">Tier</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {data.topBrokersAccumulating.slice(0, 10).map((b) => (
                      <tr
                        key={b.brokerId}
                        onClick={() => onInspectBroker(b.brokerId, selectedDate)}
                        className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <td className="py-2 pr-2 font-semibold tabular-nums text-indigo-600 dark:text-indigo-400">
                          #{b.brokerId}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums font-medium text-emerald-600 dark:text-emerald-400">
                          {formatNprCompact(b.netValue, true)}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                          {b.buySellRatio !== null ? `${b.buySellRatio.toFixed(2)}x` : 'Buy-only'}
                        </td>
                        <td className="py-2 px-2 text-slate-600 dark:text-slate-300">
                          {b.topBoughtStocks.slice(0, 2).map((x) => x.symbol).join(', ') || '–'}
                        </td>
                        <td className="py-2 pl-2">
                          <span className={`px-1.5 py-0.5 rounded text-[11px] border ${tierBadgeClass(b.classification)}`}>
                            {b.classification}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Top Distributing Brokers
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                      <th className="py-2 pr-2 font-medium">Broker</th>
                      <th className="py-2 px-2 font-medium text-right">Net Sell Value</th>
                      <th className="py-2 px-2 font-medium text-right">B/S Ratio</th>
                      <th className="py-2 px-2 font-medium">Top Sold</th>
                      <th className="py-2 pl-2 font-medium">Tier</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {data.topBrokersDistributing.slice(0, 10).map((b) => (
                      <tr
                        key={b.brokerId}
                        onClick={() => onInspectBroker(b.brokerId, selectedDate)}
                        className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <td className="py-2 pr-2 font-semibold tabular-nums text-indigo-600 dark:text-indigo-400">
                          #{b.brokerId}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums font-medium text-rose-600 dark:text-rose-400">
                          {formatNprCompact(b.netValue, true)}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                          {b.buySellRatio !== null ? `${b.buySellRatio.toFixed(2)}x` : '–'}
                        </td>
                        <td className="py-2 px-2 text-slate-600 dark:text-slate-300">
                          {b.topSoldStocks.slice(0, 2).map((x) => x.symbol).join(', ') || '–'}
                        </td>
                        <td className="py-2 pl-2">
                          <span className={`px-1.5 py-0.5 rounded text-[11px] border ${tierBadgeClass(b.classification)}`}>
                            {b.classification}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Sector Broker Flow Breakdown */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Sector Broker Flow Matrix
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                    <th className="py-2 pr-2 font-medium">Sector</th>
                    <th className="py-2 px-2 font-medium text-right">Scrips</th>
                    <th className="py-2 px-2 font-medium text-right">Turnover</th>
                    <th className="py-2 px-2 font-medium text-right">Net Top-5 Flow</th>
                    <th className="py-2 px-2 font-medium text-right">Avg NAS</th>
                    <th className="py-2 px-2 font-medium text-right">Avg BSI</th>
                    <th className="py-2 px-2 font-medium text-right">Avg DRS</th>
                    <th className="py-2 pl-2 font-medium">Turnover Leader</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {data.sectorBrokerFlow.map((sec) => (
                    <tr key={sec.sector} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2 pr-2 font-medium text-slate-900 dark:text-slate-100">
                        {sec.sector}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums text-slate-600 dark:text-slate-300">
                        {sec.stocksTraded}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                        {formatNprCompact(sec.totalValue)}
                      </td>
                      <td
                        className={`py-2 px-2 text-right tabular-nums font-medium ${
                          sec.netTop5FlowValue >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {formatNprCompact(sec.netTop5FlowValue, true)}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">{sec.avgNas.toFixed(1)}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{sec.avgBsi.toFixed(1)}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{sec.avgDrs.toFixed(1)}</td>
                      <td className="py-2 pl-2">
                        {sec.leaderSymbol && (
                          <button
                            type="button"
                            onClick={() => onInspectStockFloorSheet(sec.leaderSymbol, selectedDate)}
                            className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                          >
                            {sec.leaderSymbol}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* All Traded Scrips Floor Sheet Summary */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                All Traded Scrips ({filteredStocks.length})
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter symbol or company…"
                    className="pl-7 pr-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 focus:outline-none"
                  />
                </div>
                <select
                  value={sectorFilter}
                  onChange={(e) => setSectorFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="ALL">All Sectors</option>
                  {sectors.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="overflow-x-auto max-h-[460px]">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                  <tr>
                    <th className="py-2 pr-2 font-medium">Symbol</th>
                    <th className="py-2 px-2 font-medium">Sector</th>
                    <th className="py-2 px-2 font-medium text-right">Turnover</th>
                    <th className="py-2 px-2 font-medium text-right">Net Top-5</th>
                    <th className="py-2 px-2 font-medium text-right">Buy / Sell Brokers</th>
                    <th className="py-2 px-2 font-medium text-right">NAS</th>
                    <th className="py-2 px-2 font-medium text-right">BSI</th>
                    <th className="py-2 px-2 font-medium text-right">DRS</th>
                    <th className="py-2 pl-2 font-medium text-right">Explore</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {filteredStocks.slice(0, 120).map((s) => (
                    <tr
                      key={s.symbol}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50"
                    >
                      <td className="py-2 pr-2">
                        <button
                          type="button"
                          onClick={() => onInspectStockFloorSheet(s.symbol, selectedDate)}
                          className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          {s.symbol}
                        </button>
                      </td>
                      <td className="py-2 px-2 text-slate-600 dark:text-slate-400">
                        {s.sector}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">
                        {formatNprCompact(s.totalValue)}
                      </td>
                      <td
                        className={`py-2 px-2 text-right tabular-nums font-medium ${
                          s.netTop5FlowValue >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {formatNprCompact(s.netTop5FlowValue, true)}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">
                        {s.activeBuyBrokers} / {s.activeSellBrokers}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums font-medium text-emerald-600 dark:text-emerald-400">
                        {s.metrics.nas.toFixed(0)}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">
                        {s.metrics.bsi.toFixed(0)}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums font-medium text-rose-600 dark:text-rose-400">
                        {s.metrics.drs.toFixed(0)}
                      </td>
                      <td className="py-2 pl-2 text-right">
                        <button
                          type="button"
                          onClick={() => onInspectSymbol(s.symbol)}
                          className="text-xs text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400"
                        >
                          Chart
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
