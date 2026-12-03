import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock, Crosshair, ShieldAlert, TrendingUp } from 'lucide-react';
import { createWatchlistColumn, DataTable, type ColumnDef } from '../components/DataTable';
import { useWatchlist } from '../hooks/useWatchlist';
import type {
  FloorSheetTradingRecommendation,
  TradingIntelligenceResponse,
  TradingSignalAction,
} from '../types/floorsheet';
import { formatDateTimeLocal, formatNum, formatPct } from '../utils/format';

interface TradingIntelligenceViewProps {
  onInspectStockFloorSheet: (symbol: string, date?: string) => void;
  onInspectPriceChart?: (symbol: string) => void;
}

const SIGNALS: Array<TradingSignalAction | 'ALL'> = ['ALL', 'BUY', 'WATCHLIST', 'SELL', 'HOLD'];

export const TradingIntelligenceView: React.FC<TradingIntelligenceViewProps> = ({
  onInspectStockFloorSheet,
  onInspectPriceChart,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [signalFilter, setSignalFilter] = useState<TradingSignalAction | 'ALL'>('ALL');
  const [data, setData] = useState<TradingIntelligenceResponse | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [activeSubView, setActiveSubView] = useState<'signals' | 'backtest'>('signals');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const { watchlist, hasSymbol, toggleSymbol } = useWatchlist();

  const loadSignals = useCallback(async (date?: string) => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams();
      if (date) q.set('date', date);
      const res = await fetch(`/api/floorsheet/trading-intelligence?${q.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      const typed = json as TradingIntelligenceResponse;
      setData(typed);
      if (!date) setSelectedDate(typed.date);
      setSelectedSymbol((prev) => prev || typed.recommendations[0]?.symbol || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load trading intelligence');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSignals(selectedDate || undefined);
  }, [selectedDate, loadSignals]);

  const filteredRecs = useMemo(() => {
    if (!data) return [];
    if (signalFilter === 'ALL') return data.recommendations;
    return data.recommendations.filter((r) => r.signal === signalFilter);
  }, [data, signalFilter]);

  const activeRec = useMemo(() => {
    if (!data || !selectedSymbol) return null;
    return data.recommendations.find((r) => r.symbol === selectedSymbol) ?? null;
  }, [data, selectedSymbol]);

  const columns: ColumnDef<FloorSheetTradingRecommendation>[] = [
    createWatchlistColumn<FloorSheetTradingRecommendation>({
      getSymbol: (r) => r.symbol,
      hasSymbol,
      toggleSymbol,
    }),
    {
      key: 'symbol',
      label: 'Symbol',
      sortValue: (r) => r.symbol,
      render: (r) => (
        <div>
          <span className="font-bold text-slate-900 dark:text-slate-100">{r.symbol}</span>
          <span className="ml-1.5 text-[11px] text-slate-400">{r.sector}</span>
        </div>
      ),
    },
    {
      key: 'signal',
      label: 'Signal',
      sortValue: (r) => r.signal,
      render: (r) => (
        <span
          className={`text-xs font-bold ${
            r.signal === 'BUY'
              ? 'text-emerald-600 dark:text-emerald-400'
              : r.signal === 'SELL'
                ? 'text-rose-600 dark:text-rose-400'
                : r.signal === 'WATCHLIST'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-slate-500'
          }`}
        >
          {r.signal}
        </span>
      ),
    },
    {
      key: 'confidenceScore',
      label: 'Conf',
      align: 'right',
      sortValue: (r) => r.confidenceScore,
      render: (r) => <span className="font-mono font-semibold">{r.confidenceScore.toFixed(0)}%</span>,
    },
    {
      key: 'closePrice',
      label: 'Close',
      align: 'right',
      sortValue: (r) => r.closePrice,
      render: (r) => <span className="font-mono tabular-nums">{formatNum(r.closePrice, 1)}</span>,
    },
    {
      key: 'marketCapCr',
      label: 'MCap (Cr)',
      align: 'right',
      sortValue: (r) => r.marketCapCr ?? -1,
      render: (r) =>
        r.marketCapCr !== null && r.marketCapCr !== undefined ? (
          <span className="font-mono tabular-nums text-xs text-slate-600 dark:text-slate-300">
            {Math.round(r.marketCapCr).toLocaleString()}
            {r.marketCapTier ? ` · ${r.marketCapTier}` : ''}
          </span>
        ) : (
          <span className="text-slate-400">–</span>
        ),
    },
    {
      key: 'stopLoss',
      label: 'Stop',
      align: 'right',
      sortValue: (r) => r.stopLoss,
      render: (r) => <span className="font-mono text-rose-600 dark:text-rose-400">{formatNum(r.stopLoss, 1)}</span>,
    },
    {
      key: 'target1',
      label: 'Target 1',
      align: 'right',
      sortValue: (r) => r.target1,
      render: (r) => <span className="font-mono text-emerald-600 dark:text-emerald-400">{formatNum(r.target1, 1)}</span>,
    },
    {
      key: 'riskRewardRatio',
      label: 'R:R',
      align: 'right',
      sortValue: (r) => r.riskRewardRatio,
      render: (r) => <span className="font-mono">{r.riskRewardRatio.toFixed(2)}x</span>,
    },
    {
      key: 'rsi14',
      label: 'RSI',
      align: 'right',
      sortValue: (r) => r.indicators.rsi14 ?? -1,
      render: (r) => (
        <span className="font-mono">{r.indicators.rsi14 !== null ? r.indicators.rsi14.toFixed(1) : '–'}</span>
      ),
    },
    {
      key: 'bnf',
      label: 'BNF',
      align: 'right',
      sortValue: (r) => r.floorMetrics.bnf,
      render: (r) => (
        <span
          className={`font-mono ${
            r.floorMetrics.bnf >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          {r.floorMetrics.bnf >= 0 ? '+' : ''}
          {r.floorMetrics.bnf.toFixed(1)}
        </span>
      ),
    },
    {
      key: 'pvbc',
      label: 'PVBC',
      align: 'right',
      sortValue: (r) => r.floorMetrics.pvbc,
      render: (r) => <span className="font-mono">{r.floorMetrics.pvbc.toFixed(0)}</span>,
    },
  ];

  if (loading && !data) {
    return (
      <div className="p-8 text-center text-sm text-slate-500">
        Computing integrated price + floor sheet recommendations and causal backtest…
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 text-sm text-rose-600 dark:text-rose-400">
        {error}
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-6">
      {/* Header & Honest Data Mode Banner */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Trading Intelligence & Causal Floor Sheet Backtester
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Synthesizes Price Action, Volume, EOD Session VWAP, SMA20/120, RSI(14), Support/Resistance, and Floor Sheet Broker Flow (BNF/NAS/BSI/BCI/DRS/PVBC).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data.availableDates.length > 0 && (
              <select
                value={selectedDate || data.date}
                onChange={(e) => setSelectedDate(e.target.value)}
                aria-label="Trading Intelligence Date"
                className="px-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-800 dark:text-slate-200"
              >
                {[...data.availableDates].reverse().map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => setActiveSubView('signals')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                activeSubView === 'signals'
                  ? 'bg-slate-900 text-white border-slate-900 dark:bg-emerald-600 dark:border-emerald-600'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              Signals & Trade Plans ({data.summary.totalAnalyzed})
            </button>
            <button
              type="button"
              onClick={() => setActiveSubView('backtest')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                activeSubView === 'backtest'
                  ? 'bg-slate-900 text-white border-slate-900 dark:bg-emerald-600 dark:border-emerald-600'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              Causal Backtest Scorecard
            </button>
          </div>
        </div>

        {/* Strict EOD vs Live provenance banner */}
        <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-2">
          <Clock className="w-4 h-4 shrink-0 text-slate-500" />
          <span>
            <strong className="font-mono">
              {data.dataMode === 'LIVE_INTRADAY' ? 'LIVE INTRADAY SESSION' : 'EOD-DERIVED SNAPSHOT'}
            </strong>{' '}
            · {data.dataFreshnessNote}
          </span>
        </div>
      </div>

      {/* Summary Counts */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500">BUY Setups</div>
          <div className="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">
            {data.summary.buyCount}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500">WATCHLIST Setups</div>
          <div className="text-2xl font-bold font-mono text-amber-600 dark:text-amber-400 mt-1">
            {data.summary.watchlistCount}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500">SELL / Exit Pressure</div>
          <div className="text-2xl font-bold font-mono text-rose-600 dark:text-rose-400 mt-1">
            {data.summary.sellCount}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500">HOLD / Neutral</div>
          <div className="text-2xl font-bold font-mono text-slate-700 dark:text-slate-200 mt-1">
            {data.summary.holdCount}
          </div>
        </div>
      </div>

      {activeSubView === 'signals' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Table */}
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap gap-1.5">
              {SIGNALS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSignalFilter(s)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium border ${
                    signalFilter === s
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-emerald-600 dark:border-emerald-600'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>

            <DataTable
              rows={filteredRecs}
              columns={columns}
              rowKey={(r) => r.symbol}
              selectedKey={selectedSymbol}
              onRowClick={(r) => setSelectedSymbol(r.symbol)}
              searchKeys={['symbol', 'securityName', 'sector']}
              watchlistFilter={{ watchlist, getSymbol: (r) => r.symbol }}
              exportFilename={`nepse-trading-signals-${data.date}.csv`}
              maxHeightClass="max-h-[560px]"
            />
          </div>

          {/* Detail Trade Plan Panel */}
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            {activeRec ? (
              <>
                <div className="flex items-start justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                        {activeRec.symbol}
                      </h3>
                      <span
                        className={`text-xs font-bold ${
                          activeRec.signal === 'BUY'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : activeRec.signal === 'SELL'
                              ? 'text-rose-600 dark:text-rose-400'
                              : activeRec.signal === 'WATCHLIST'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-500'
                        }`}
                      >
                        · {activeRec.signal} ({activeRec.confidenceScore.toFixed(0)}%)
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {activeRec.securityName} · {activeRec.dataMode === 'LIVE_INTRADAY' ? 'Live' : 'EOD Derived'} as of{' '}
                      {formatDateTimeLocal(activeRec.asOfTimestamp)}
                      {activeRec.marketCapCr
                        ? ` · MCap Rs ${formatNum(activeRec.marketCapCr, 1)} Cr${activeRec.marketCapTier ? ` (${activeRec.marketCapTier})` : ''}`
                        : ''}
                      {activeRec.turnoverPctOfMcap !== null && activeRec.turnoverPctOfMcap !== undefined
                        ? ` · ${activeRec.turnoverPctOfMcap.toFixed(2)}% Turn/Cap`
                        : ''}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => onInspectStockFloorSheet(activeRec.symbol, activeRec.date)}
                      className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs font-medium"
                    >
                      Floor Sheet
                    </button>
                    {onInspectPriceChart && (
                      <button
                        type="button"
                        onClick={() => onInspectPriceChart(activeRec.symbol)}
                        className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs font-medium"
                      >
                        Chart
                      </button>
                    )}
                  </div>
                </div>

                {/* Price Parameters Grid */}
                <div className="grid grid-cols-2 gap-3 text-xs font-mono">
                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-2.5">
                    <div className="text-slate-500">Entry Zone</div>
                    <div className="font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                      Rs {formatNum(activeRec.entryZone.low, 1)} – {formatNum(activeRec.entryZone.high, 1)}
                    </div>
                  </div>
                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-2.5">
                    <div className="text-slate-500">Stop-Loss / R:R</div>
                    <div className="font-bold text-rose-600 dark:text-rose-400 mt-0.5">
                      Rs {formatNum(activeRec.stopLoss, 1)} ({activeRec.riskRewardRatio.toFixed(2)}R)
                    </div>
                  </div>
                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-2.5">
                    <div className="text-slate-500">Target 1</div>
                    <div className="font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                      Rs {formatNum(activeRec.target1, 1)}
                    </div>
                  </div>
                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-2.5">
                    <div className="text-slate-500">Target 2</div>
                    <div className="font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                      Rs {formatNum(activeRec.target2, 1)}
                    </div>
                  </div>
                </div>

                {/* Technical & Broker Explanation */}
                <div className="space-y-2 text-xs">
                  <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                    <Crosshair className="w-3.5 h-3.5 text-emerald-600" />
                    Broker Activity Explanation
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    {activeRec.brokerActivityExplanation}
                  </p>
                </div>

                <div className="space-y-1.5 text-xs">
                  <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                    <TrendingUp className="w-3.5 h-3.5 text-slate-500" />
                    Supporting Metrics
                  </div>
                  <ul className="list-disc list-inside space-y-0.5 text-slate-600 dark:text-slate-300">
                    {activeRec.supportingMetrics.map((m, i) => (
                      <li key={i}>{m}</li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-1.5 text-xs">
                  <div className="font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5" />
                    Reasons Against the Trade
                  </div>
                  <ul className="list-disc list-inside space-y-0.5 text-slate-600 dark:text-slate-300">
                    {activeRec.reasonsAgainstTrade.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-1.5 text-xs">
                  <div className="font-semibold text-amber-600 dark:text-amber-400">
                    Signal Invalidation Conditions
                  </div>
                  <ul className="list-disc list-inside space-y-0.5 text-slate-600 dark:text-slate-300">
                    {activeRec.invalidationConditions.map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                  </ul>
                </div>
              </>
            ) : (
              <p className="text-xs text-slate-500">Select a stock row to inspect the complete trade plan.</p>
            )}
          </div>
        </div>
      ) : (
        /* Causal Backtest Scorecard */
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Walk-Forward Causal Backtest Results ({data.backtest.holdingDays}d max horizon)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {data.backtest.lookaheadPreventionNote}
              </p>
              <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
                {data.backtest.limitationsNote}
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs font-mono">
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
                <div className="text-slate-500 font-sans">Win Rate / Acc.</div>
                <div className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {data.backtest.winRatePct !== null ? `${data.backtest.winRatePct.toFixed(1)}%` : '–'}
                </div>
              </div>
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
                <div className="text-slate-500 font-sans">Avg Net Return</div>
                <div className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {formatPct(data.backtest.avgReturnPct)}
                </div>
              </div>
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
                <div className="text-slate-500 font-sans">Profit Factor</div>
                <div className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {data.backtest.profitFactor !== null ? data.backtest.profitFactor.toFixed(2) : '–'}
                </div>
              </div>
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
                <div className="text-slate-500 font-sans">Max Drawdown</div>
                <div className="text-lg font-bold text-rose-600 dark:text-rose-400 mt-1">
                  {data.backtest.maxDrawdownPct !== null ? `${data.backtest.maxDrawdownPct.toFixed(2)}%` : '–'}
                </div>
              </div>
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
                <div className="text-slate-500 font-sans">Realized R:R</div>
                <div className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {data.backtest.avgRiskReward !== null ? `${data.backtest.avgRiskReward.toFixed(2)}x` : '–'}
                </div>
              </div>
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
                <div className="text-slate-500 font-sans">Trades Tested</div>
                <div className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {data.backtest.totalSignals} ({data.backtest.floorsheetDatesTested} FS days)
                </div>
              </div>
            </div>

            {data.backtest.byCondition.length > 0 && (
              <div>
                <h4 className="text-xs font-bold text-slate-700 dark:text-slate-200 mb-2">
                  Performance by Market Breadth Regime
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
                  {data.backtest.byCondition.map((c) => (
                    <div
                      key={c.condition}
                      className="border border-slate-200 dark:border-slate-800 rounded-lg p-3"
                    >
                      <div className="font-sans font-semibold text-slate-800 dark:text-slate-200">
                        {c.condition}
                      </div>
                      <div className="mt-1 text-slate-600 dark:text-slate-300">
                        {c.trades} trades · Win {c.winRatePct?.toFixed(1) ?? '–'}% · Avg{' '}
                        {formatPct(c.avgReturnPct)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {data.backtest.sampleTrades.length > 0 && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
              <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Recent Causal Walk-Forward Trades
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left font-mono">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Symbol</th>
                      <th className="py-2 px-3">Signal</th>
                      <th className="py-2 px-3">Signal Date</th>
                      <th className="py-2 px-3">Entry → Exit</th>
                      <th className="py-2 px-3 text-right">Entry</th>
                      <th className="py-2 px-3 text-right">Exit</th>
                      <th className="py-2 px-3 text-right">Net Ret %</th>
                      <th className="py-2 pl-3">Basis</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.backtest.sampleTrades.map((t, i) => (
                      <tr key={`${t.symbol}-${t.signalDate}-${i}`} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-1.5 pr-3 font-bold">{t.symbol}</td>
                        <td className="py-1.5 px-3">{t.signal}</td>
                        <td className="py-1.5 px-3">{t.signalDate}</td>
                        <td className="py-1.5 px-3">{t.entryDate} → {t.exitDate}</td>
                        <td className="py-1.5 px-3 text-right">{formatNum(t.entryPrice, 1)}</td>
                        <td className="py-1.5 px-3 text-right">{formatNum(t.exitPrice, 1)}</td>
                        <td
                          className={`py-1.5 px-3 text-right font-semibold ${
                            t.returnPct > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {formatPct(t.returnPct)}
                        </td>
                        <td className="py-1.5 pl-3 text-slate-500">{t.basis}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
