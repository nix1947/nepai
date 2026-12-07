import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  CalendarRange,
  Search,
} from 'lucide-react';
import type { FloorSheetDashboardResponse, StockFloorSheetSummaryRow } from '../types/floorSheet';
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

type FlowFilterMode = 'all' | 'acc' | 'dist' | 'matching';

const HISTORICAL_DAY_PRESETS = [2, 3, 5, 10, 15, 30] as const;

export const FloorSheetDashboardView: React.FC<FloorSheetDashboardViewProps> = ({
  onInspectStockFloorSheet,
  onInspectBroker,
  onInspectSymbol,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [historicalMode, setHistoricalMode] = useState<boolean>(false);
  const [daysWindow, setDaysWindow] = useState<number>(5);
  const [customDaysInput, setCustomDaysInput] = useState<string>('5');
  const [flowFilter, setFlowFilter] = useState<FlowFilterMode>('all');
  const [data, setData] = useState<FloorSheetDashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sectorFilter, setSectorFilter] = useState<string>('ALL');

  const requestSeqRef = useRef(0);

  const fetchDashboard = useCallback(
    async (opts?: { date?: string; historical?: boolean; days?: number }) => {
      const reqId = ++requestSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const targetDate = opts?.date !== undefined ? opts.date : selectedDate;
        const isHist = opts?.historical !== undefined ? opts.historical : historicalMode;
        const nDays = Math.max(1, Math.min(250, Math.floor(opts?.days ?? daysWindow)));

        const params = new URLSearchParams();
        if (targetDate) params.set('date', targetDate);
        if (isHist) params.set('days', String(nDays));
        const qs = params.toString() ? `?${params.toString()}` : '';

        const res = await fetch(`/api/floorsheet/dashboard${qs}`);
        const json = (await res.json()) as FloorSheetDashboardResponse & { error?: string };
        if (reqId !== requestSeqRef.current) return;
        if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
        setData(json);
        if (json.tradingDate && (!targetDate || targetDate !== json.tradingDate)) {
          setSelectedDate(json.tradingDate);
        }
      } catch (err) {
        if (reqId !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load floor sheet dashboard');
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [selectedDate, historicalMode, daysWindow]
  );

  useEffect(() => {
    void fetchDashboard({ date: selectedDate || undefined, historical: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleToggleHistoricalMode = (enable: boolean) => {
    setHistoricalMode(enable);
    void fetchDashboard({
      date: selectedDate || undefined,
      historical: enable,
      days: daysWindow,
    });
  };

  const handleSelectDays = (nDays: number) => {
    const clamped = Math.max(1, Math.min(250, Math.floor(nDays)));
    setHistoricalMode(true);
    setDaysWindow(clamped);
    setCustomDaysInput(String(clamped));
    void fetchDashboard({
      date: selectedDate || undefined,
      historical: true,
      days: clamped,
    });
  };

  const handleApplyCustomDays = () => {
    const parsed = Number(customDaysInput);
    if (!Number.isFinite(parsed) || parsed < 1) {
      setCustomDaysInput(String(daysWindow));
      return;
    }
    handleSelectDays(parsed);
  };

  const sectors = useMemo(() => {
    if (!data?.allStocks) return [];
    return Array.from(new Set(data.allStocks.map((s) => s.sector))).sort();
  }, [data]);

  const matchingStocks = useMemo<StockFloorSheetSummaryRow[]>(() => {
    if (!data?.allStocks) return [];
    return [...data.allStocks]
      .filter(
        (s) =>
          (s.matchingStats?.selfMatchTxCount ?? 0) > 0 ||
          (s.matchingStats?.twoWayChurnValue ?? 0) >= 100_000
      )
      .sort((a, b) => {
        const selfDiff =
          (b.matchingStats?.selfMatchValue ?? 0) - (a.matchingStats?.selfMatchValue ?? 0);
        if (selfDiff !== 0) return selfDiff;
        return (
          (b.matchingStats?.twoWayChurnValue ?? 0) - (a.matchingStats?.twoWayChurnValue ?? 0)
        );
      });
  }, [data]);

  const filteredStocks = useMemo(() => {
    if (!data?.allStocks) return [];
    const q = searchQuery.trim().toLowerCase();
    const matched = data.allStocks.filter((s) => {
      if (sectorFilter !== 'ALL' && s.sector !== sectorFilter) return false;
      if (q && !s.symbol.toLowerCase().includes(q) && !s.companyName.toLowerCase().includes(q)) {
        return false;
      }
      if (flowFilter === 'acc') {
        return s.netTop5FlowValue > 0 || s.metrics.nas >= 55;
      }
      if (flowFilter === 'dist') {
        return s.netTop5FlowValue < 0 || s.metrics.drs >= 55;
      }
      if (flowFilter === 'matching') {
        return (
          (s.matchingStats?.selfMatchTxCount ?? 0) > 0 ||
          (s.matchingStats?.twoWayChurnPct ?? 0) >= 15
        );
      }
      return true;
    });

    if (flowFilter === 'acc') {
      return [...matched].sort(
        (a, b) => b.netTop5FlowValue - a.netTop5FlowValue || b.metrics.nas - a.metrics.nas
      );
    }
    if (flowFilter === 'dist') {
      return [...matched].sort(
        (a, b) => a.netTop5FlowValue - b.netTop5FlowValue || b.metrics.drs - a.metrics.drs
      );
    }
    if (flowFilter === 'matching') {
      return [...matched].sort((a, b) => {
        const selfDiff =
          (b.matchingStats?.selfMatchValue ?? 0) - (a.matchingStats?.selfMatchValue ?? 0);
        if (selfDiff !== 0) return selfDiff;
        return (
          (b.matchingStats?.twoWayChurnValue ?? 0) - (a.matchingStats?.twoWayChurnValue ?? 0)
        );
      });
    }
    return matched;
  }, [data, searchQuery, sectorFilter, flowFilter]);

  const availableCount = data?.availableDates?.length ?? 0;
  const histWindow = data?.historicalWindow;
  const isHistoricalActive = Boolean(histWindow?.enabled && histWindow.actualDays > 1);
  const windowBadgeText = isHistoricalActive
    ? `${histWindow?.actualDays ?? daysWindow}-Day`
    : 'Session';

  const matchingBrokers = data?.topBrokersMatching ?? [];

  return (
    <div className="space-y-4">
      <FloorSheetToolbar
        title="Floor Sheet Dashboard"
        subtitle="Verified post-close NEPSE floor sheet analytics with broker IDs, N-day historical accumulation, distribution & self-cross matching."
        selectedDate={selectedDate}
        availableDates={data?.availableDates ?? []}
        validation={data?.validation ?? null}
        onDateChange={(d) => {
          setSelectedDate(d);
          void fetchDashboard({ date: d, historical: historicalMode, days: daysWindow });
        }}
        onDataUpdated={(d) => {
          if (d) setSelectedDate(d);
          void fetchDashboard({ date: d ?? '', historical: historicalMode, days: daysWindow });
        }}
      />

      {/* Historical Floor Sheet & Flow Filter Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          {/* Left: Mode Toggle + Last N Trading Days Selector */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5">
              <button
                type="button"
                onClick={() => handleToggleHistoricalMode(false)}
                className={`whitespace-nowrap shrink-0 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  !historicalMode
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Single Session
              </button>
              <button
                type="button"
                onClick={() => handleToggleHistoricalMode(true)}
                className={`whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  historicalMode
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <CalendarRange className="w-3.5 h-3.5" />
                Historical Floor Sheet
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-1 whitespace-nowrap">
                Last N Days:
              </span>
              {HISTORICAL_DAY_PRESETS.map((n) => {
                const isSelected = historicalMode && daysWindow === n;
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => handleSelectDays(n)}
                    className={`whitespace-nowrap shrink-0 px-2 py-1 rounded-md text-xs font-medium tabular-nums border transition-colors ${
                      isSelected
                        ? 'border-indigo-500 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                        : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {n}D
                  </button>
                );
              })}
              {availableCount > 1 && (
                <button
                  type="button"
                  onClick={() => handleSelectDays(availableCount)}
                  className={`whitespace-nowrap shrink-0 px-2 py-1 rounded-md text-xs font-medium tabular-nums border transition-colors ${
                    historicalMode && daysWindow >= availableCount
                      ? 'border-indigo-500 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  All ({availableCount}D)
                </button>
              )}

              <div className="inline-flex items-center gap-1 ml-1">
                <input
                  type="number"
                  min={1}
                  max={250}
                  value={customDaysInput}
                  onChange={(e) => setCustomDaysInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleApplyCustomDays();
                    }
                  }}
                  aria-label="Custom trading days count"
                  className="w-14 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="button"
                  onClick={handleApplyCustomDays}
                  className="whitespace-nowrap shrink-0 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                >
                  Apply N
                </button>
              </div>
            </div>
          </div>

          {/* Right: Flow Filter (All / Net Acc / Dist / Matching) */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
              {historicalMode ? `${histWindow?.actualDays ?? daysWindow}-Day Filter:` : 'Flow Filter:'}
            </span>
            <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'acc', label: 'Net Acc' },
                  { id: 'dist', label: 'Dist' },
                  { id: 'matching', label: 'Matching' },
                ] as const
              ).map((opt) => {
                const active = flowFilter === opt.id;
                const activeClasses =
                  opt.id === 'acc'
                    ? 'bg-emerald-600 text-white'
                    : opt.id === 'dist'
                      ? 'bg-rose-600 text-white'
                      : opt.id === 'matching'
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900';
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFlowFilter(opt.id)}
                    className={`whitespace-nowrap shrink-0 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                      active
                        ? activeClasses
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Quiet inline window metadata strip (zero pill enclosures) */}
        {histWindow && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-slate-100 dark:border-slate-800/80 pt-2 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              {histWindow.enabled
                ? `Window: ${histWindow.startDate} → ${histWindow.endDate} (${histWindow.actualDays} trading ${histWindow.actualDays === 1 ? 'session' : 'sessions'})`
                : `Single EOD Session: ${histWindow.endDate}`}
            </span>
            <span>·</span>
            <span>Broker IDs Verified (Post-Close)</span>
            <span>·</span>
            <span>
              Same-Broker Matching:{' '}
              <strong className="font-medium text-slate-700 dark:text-slate-200">
                {formatNprCompact(histWindow.totalMatchingValue)}
              </strong>{' '}
              ({histWindow.totalMatchingTransactions.toLocaleString()} tx ·{' '}
              {histWindow.matchingSharePct.toFixed(2)}% of turnover)
            </span>
            {historicalMode && histWindow.requestedDays > histWindow.actualDays && (
              <>
                <span>·</span>
                <span className="text-amber-600 dark:text-amber-400">
                  Requested {histWindow.requestedDays}D, {histWindow.actualDays} archived session(s) available up to {histWindow.endDate}
                </span>
              </>
            )}
          </div>
        )}
      </div>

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
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {windowBadgeText} Turnover
              </div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {formatNprCompact(data.marketSummary.totalTurnover)}
              </div>
              <div className="mt-1 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                {data.marketSummary.totalQty.toLocaleString()} shares
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Executed Contracts
              </div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {data.marketSummary.totalTransactions.toLocaleString()}
              </div>
              <div className="mt-1 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                {data.marketSummary.activeStocks} stocks · {data.marketSummary.activeBrokers} brokers
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Strong Accum Brokers
              </div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                {data.marketSummary.strongAccumBrokers}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Value + imbalance filtered
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Strong Dist Brokers
              </div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                {data.marketSummary.strongDistBrokers}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Net sellers over threshold
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {flowFilter === 'matching'
                  ? 'Self-Match / Churn'
                  : 'Median Market NAS / DRS'}
              </div>
              {flowFilter === 'matching' && histWindow ? (
                <>
                  <div className="mt-1 text-lg font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                    {formatNprCompact(histWindow.totalMatchingValue)}
                  </div>
                  <div className="mt-1 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                    {histWindow.totalMatchingTransactions.toLocaleString()} self-cross ·{' '}
                    {histWindow.matchingSharePct.toFixed(2)}%
                  </div>
                </>
              ) : (
                <>
                  <div className="mt-1 text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {data.marketSummary.medianNas.toFixed(1)} /{' '}
                    {data.marketSummary.medianDrs.toFixed(1)}
                  </div>
                  <div className="mt-1 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                    Net Top-5 Sum: {formatNprCompact(data.marketSummary.netTop5FlowValue, true)}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Unusual Activity Alerts (shown on All or Matching when alerts exist) */}
          {flowFilter === 'all' && data.unusualActivityAlerts.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                  Unusual {windowBadgeText} Activity ({data.unusualActivityAlerts.length})
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Concentration spikes, high UAS &amp; repeated broker prints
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

          {/* Matching & Self-Cross Section (primary view when flowFilter === 'matching', or summary when 'all' has self-cross) */}
          {(flowFilter === 'matching' ||
            (flowFilter === 'all' && matchingBrokers.length > 0)) && (
            <div
              className={`grid grid-cols-1 ${
                flowFilter === 'matching' ? 'lg:grid-cols-2' : ''
              } gap-4`}
            >
              {flowFilter === 'matching' && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <ArrowLeftRight className="w-4 h-4 text-amber-500" />
                      Top {windowBadgeText} Matching Stocks (Self-Cross &amp; Churn)
                    </h2>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Same buyer &amp; seller broker ID
                    </span>
                  </div>
                  {matchingStocks.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
                      No significant broker matching detected in this window.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                            <th className="py-2 pr-2 font-medium">Symbol</th>
                            <th className="py-2 px-2 font-medium text-right">Self-Match Val</th>
                            <th className="py-2 px-2 font-medium text-right">Match Tx</th>
                            <th className="py-2 px-2 font-medium text-right">Match %</th>
                            <th className="py-2 px-2 font-medium text-right">2-Way Churn</th>
                            <th className="py-2 pl-2 font-medium">Brokers</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                          {matchingStocks.slice(0, 15).map((s) => (
                            <tr
                              key={s.symbol}
                              onClick={() => onInspectStockFloorSheet(s.symbol, selectedDate)}
                              className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                            >
                              <td className="py-2 pr-2 font-semibold text-indigo-600 dark:text-indigo-400">
                                {s.symbol}
                              </td>
                              <td className="py-2 px-2 text-right tabular-nums font-medium text-amber-600 dark:text-amber-400">
                                {formatNprCompact(s.matchingStats?.selfMatchValue ?? 0)}
                              </td>
                              <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                                {(s.matchingStats?.selfMatchTxCount ?? 0).toLocaleString()}
                              </td>
                              <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                                {(s.matchingStats?.selfMatchPct ?? 0).toFixed(1)}%
                              </td>
                              <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                                {(s.matchingStats?.twoWayChurnPct ?? 0).toFixed(1)}%
                              </td>
                              <td className="py-2 pl-2 text-slate-600 dark:text-slate-300">
                                <div className="flex flex-wrap gap-1">
                                  {(s.matchingStats?.topMatchingBrokers ?? [])
                                    .slice(0, 3)
                                    .map((mb) => (
                                      <button
                                        key={mb.brokerId}
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onInspectBroker(mb.brokerId, selectedDate);
                                        }}
                                        className="font-mono text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline"
                                      >
                                        #{mb.brokerId}
                                      </button>
                                    ))}
                                  {(s.matchingStats?.topMatchingBrokers?.length ?? 0) === 0 && '–'}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <ArrowLeftRight className="w-4 h-4 text-amber-500" />
                    Top {windowBadgeText} Matching Brokers (Self-Cross &amp; Two-Way)
                  </h2>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Buyer Broker # = Seller Broker #
                  </span>
                </div>
                {matchingBrokers.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
                    No self-matching broker transactions detected in this window.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                          <th className="py-2 pr-2 font-medium">Broker</th>
                          <th className="py-2 px-2 font-medium text-right">Self-Match Val</th>
                          <th className="py-2 px-2 font-medium text-right">Self Tx</th>
                          <th className="py-2 px-2 font-medium text-right">2-Way Match %</th>
                          <th className="py-2 px-2 font-medium text-right">Net Flow</th>
                          <th className="py-2 pl-2 font-medium">Tier</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                        {matchingBrokers.slice(0, flowFilter === 'matching' ? 15 : 8).map((b) => (
                          <tr
                            key={b.brokerId}
                            onClick={() => onInspectBroker(b.brokerId, selectedDate)}
                            className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                          >
                            <td className="py-2 pr-2 font-semibold tabular-nums text-indigo-600 dark:text-indigo-400">
                              #{b.brokerId}
                            </td>
                            <td className="py-2 px-2 text-right tabular-nums font-medium text-amber-600 dark:text-amber-400">
                              {formatNprCompact(b.matchingStats?.selfMatchValue ?? 0)}
                            </td>
                            <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                              {(b.matchingStats?.selfMatchTxCount ?? 0).toLocaleString()}
                            </td>
                            <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                              {(b.matchingStats?.matchedTurnoverPct ?? 0).toFixed(1)}%
                            </td>
                            <td
                              className={`py-2 px-2 text-right tabular-nums font-medium ${
                                b.netValue >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {formatNprCompact(b.netValue, true)}
                            </td>
                            <td className="py-2 pl-2">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[11px] border ${tierBadgeClass(
                                  b.classification
                                )}`}
                              >
                                {b.classification}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Top Accumulated & Distributed Stocks */}
          {(flowFilter === 'all' || flowFilter === 'acc' || flowFilter === 'dist') && (
            <div
              className={`grid grid-cols-1 ${
                flowFilter === 'all' ? 'lg:grid-cols-2' : ''
              } gap-4`}
            >
              {(flowFilter === 'all' || flowFilter === 'acc') && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <ArrowUpRight className="w-4 h-4 text-emerald-500" />
                      Top {windowBadgeText} Accumulated Stocks (NAS)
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
                        {data.topAccumulatedStocks
                          .slice(0, flowFilter === 'acc' ? 15 : 10)
                          .map((s) => (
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
              )}

              {(flowFilter === 'all' || flowFilter === 'dist') && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <ArrowDownRight className="w-4 h-4 text-rose-500" />
                      Top {windowBadgeText} Distributed Stocks (DRS)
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
                        {data.topDistributedStocks
                          .slice(0, flowFilter === 'dist' ? 15 : 10)
                          .map((s) => (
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
              )}
            </div>
          )}

          {/* Top Brokers Accumulating & Distributing */}
          {(flowFilter === 'all' || flowFilter === 'acc' || flowFilter === 'dist') && (
            <div
              className={`grid grid-cols-1 ${
                flowFilter === 'all' ? 'lg:grid-cols-2' : ''
              } gap-4`}
            >
              {(flowFilter === 'all' || flowFilter === 'acc') && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Top {windowBadgeText} Accumulating Brokers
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
                        {data.topBrokersAccumulating
                          .slice(0, flowFilter === 'acc' ? 15 : 10)
                          .map((b) => (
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
                                {b.buySellRatio !== null
                                  ? `${b.buySellRatio.toFixed(2)}x`
                                  : 'Buy-only'}
                              </td>
                              <td className="py-2 px-2 text-slate-600 dark:text-slate-300">
                                {b.topBoughtStocks
                                  .slice(0, 2)
                                  .map((x) => x.symbol)
                                  .join(', ') || '–'}
                              </td>
                              <td className="py-2 pl-2">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[11px] border ${tierBadgeClass(
                                    b.classification
                                  )}`}
                                >
                                  {b.classification}
                                </span>
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {(flowFilter === 'all' || flowFilter === 'dist') && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Top {windowBadgeText} Distributing Brokers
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
                        {data.topBrokersDistributing
                          .slice(0, flowFilter === 'dist' ? 15 : 10)
                          .map((b) => (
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
                                {b.topSoldStocks
                                  .slice(0, 2)
                                  .map((x) => x.symbol)
                                  .join(', ') || '–'}
                              </td>
                              <td className="py-2 pl-2">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[11px] border ${tierBadgeClass(
                                    b.classification
                                  )}`}
                                >
                                  {b.classification}
                                </span>
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Sector Broker Flow Breakdown */}
          {flowFilter === 'all' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {windowBadgeText} Sector Broker Flow Matrix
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
                        <td className="py-2 px-2 text-right tabular-nums">
                          {sec.avgNas.toFixed(1)}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums">
                          {sec.avgBsi.toFixed(1)}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums">
                          {sec.avgDrs.toFixed(1)}
                        </td>
                        <td className="py-2 pl-2">
                          {sec.leaderSymbol && (
                            <button
                              type="button"
                              onClick={() =>
                                onInspectStockFloorSheet(sec.leaderSymbol, selectedDate)
                              }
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
          )}

          {/* All Traded Scrips Floor Sheet Summary */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {flowFilter === 'all'
                  ? `All Traded Scrips (${filteredStocks.length})`
                  : flowFilter === 'acc'
                    ? `${windowBadgeText} Net Accumulated Scrips (${filteredStocks.length})`
                    : flowFilter === 'dist'
                      ? `${windowBadgeText} Net Distributed Scrips (${filteredStocks.length})`
                      : `${windowBadgeText} Matching & Churn Scrips (${filteredStocks.length})`}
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
                    <th className="py-2 px-2 font-medium text-right">Self-Match</th>
                    <th className="py-2 px-2 font-medium text-right">Buy / Sell Brokers</th>
                    {isHistoricalActive && (
                      <th className="py-2 px-2 font-medium text-right">Days (A/D)</th>
                    )}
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
                      <td className="py-2 px-2 text-right tabular-nums text-amber-600 dark:text-amber-400">
                        {(s.matchingStats?.selfMatchValue ?? 0) > 0
                          ? `${formatNprCompact(s.matchingStats?.selfMatchValue ?? 0)} (${(
                              s.matchingStats?.selfMatchPct ?? 0
                            ).toFixed(1)}%)`
                          : '–'}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">
                        {s.activeBuyBrokers} / {s.activeSellBrokers}
                      </td>
                      {isHistoricalActive && (
                        <td className="py-2 px-2 text-right tabular-nums text-slate-600 dark:text-slate-300">
                          {s.matchingStats?.sessionsActive ?? 1}d ({s.matchingStats?.netAccumDays ?? 0}A/
                          {s.matchingStats?.netDistDays ?? 0}D)
                        </td>
                      )}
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
