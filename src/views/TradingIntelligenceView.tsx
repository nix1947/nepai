import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  History,
  Radar,
  Search,
  ShieldAlert,
} from 'lucide-react';
import type {
  EarlyAccumulationRadarResponse,
  EarlyRadarPatternType,
  FloorSheetBacktestHorizon,
  FloorSheetBacktestResponse,
  TradingIntelligenceResponse,
  TradingSignalVerdict,
} from '../types/floorSheet';
import {
  EmptyFloorSheetState,
  FloorSheetToolbar,
  formatNprCompact,
} from '../components/floorsheet/FloorSheetHelpers';

interface TradingIntelligenceViewProps {
  onInspectStockFloorSheet: (symbol: string, date?: string) => void;
  onInspectSymbol: (symbol: string) => void;
}

type SubTab = 'signals' | 'radar' | 'backtest';

function verdictClass(v: TradingSignalVerdict): string {
  switch (v) {
    case 'BUY':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
    case 'SELL':
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
    case 'WATCHLIST':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
    case 'HOLD':
      return 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30';
  }
}

export const TradingIntelligenceView: React.FC<TradingIntelligenceViewProps> = ({
  onInspectStockFloorSheet,
  onInspectSymbol,
}) => {
  const [subTab, setSubTab] = useState<SubTab>('signals');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [signalFilter, setSignalFilter] = useState<'ALL' | TradingSignalVerdict>('ALL');
  const [patternFilter, setPatternFilter] = useState<'ALL' | EarlyRadarPatternType>('ALL');
  const [horizon, setHorizon] = useState<FloorSheetBacktestHorizon>(5);
  const [search, setSearch] = useState<string>('');

  const [intel, setIntel] = useState<TradingIntelligenceResponse | null>(null);
  const [radar, setRadar] = useState<EarlyAccumulationRadarResponse | null>(null);
  const [backtest, setBacktest] = useState<FloorSheetBacktestResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchAll = useCallback(
    async (dateOverride?: string, horizonOverride?: FloorSheetBacktestHorizon) => {
      setLoading(true);
      setError(null);
      try {
        const d = dateOverride !== undefined ? dateOverride : selectedDate;
        const h = horizonOverride ?? horizon;
        const qs = d ? `?date=${encodeURIComponent(d)}` : '';
        const [iRes, rRes, bRes] = await Promise.all([
          fetch(`/api/floorsheet/intelligence${qs}`),
          fetch(`/api/floorsheet/early-radar${qs}`),
          fetch(`/api/floorsheet/backtest?horizon=${h}`),
        ]);
        const iJson = (await iRes.json()) as TradingIntelligenceResponse;
        const rJson = (await rRes.json()) as EarlyAccumulationRadarResponse;
        const bJson = (await bRes.json()) as FloorSheetBacktestResponse;
        setIntel(iJson);
        setRadar(rJson);
        setBacktest(bJson);
        if (iJson.tradingDate && (!dateOverride || dateOverride !== iJson.tradingDate)) {
          setSelectedDate(iJson.tradingDate);
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed to load trading intelligence'
        );
      } finally {
        setLoading(false);
      }
    },
    [selectedDate, horizon]
  );

  useEffect(() => {
    void fetchAll(selectedDate || undefined, horizon);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filteredSignals = useMemo(() => {
    if (!intel?.signals) return [];
    const q = search.trim().toLowerCase();
    return intel.signals.filter((s) => {
      if (signalFilter !== 'ALL' && s.signal !== signalFilter) return false;
      if (q && !s.symbol.toLowerCase().includes(q) && !s.companyName.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [intel, signalFilter, search]);

  const filteredRadar = useMemo(() => {
    if (!radar?.alerts) return [];
    const q = search.trim().toLowerCase();
    return radar.alerts.filter((a) => {
      if (patternFilter !== 'ALL' && a.patternType !== patternFilter) return false;
      if (q && !a.symbol.toLowerCase().includes(q) && !a.companyName.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [radar, patternFilter, search]);

  return (
    <div className="space-y-4">
      <FloorSheetToolbar
        title="Trading Intelligence & Broker Footprint Radar"
        subtitle="Confluence signals merging broker flow (NAS/BSI/DRS/APS) + EOD OHLCV technicals + strict live-vs-EOD VWAP provenance + causal historical validation."
        selectedDate={selectedDate}
        availableDates={intel?.availableDates ?? []}
        validation={null}
        onDateChange={(d) => {
          setSelectedDate(d);
          void fetchAll(d, horizon);
        }}
        onDataUpdated={(d) => {
          if (d) setSelectedDate(d);
          void fetchAll(d ?? '', horizon);
        }}
        rightExtra={
          intel?.tradingDate && (
            <span
              className={`px-2.5 py-1 rounded-lg text-xs font-medium border ${
                intel.dataBasis === 'Live Intraday + EOD Floor Sheet'
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              Basis: {intel.dataBasis}
            </span>
          )
        }
      />

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab('signals')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${
              subTab === 'signals'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            Actionable Signals ({intel?.signals.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('radar')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${
              subTab === 'radar'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Radar className="w-3.5 h-3.5" />
            Early Accumulation Radar ({radar?.alerts.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('backtest')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${
              subTab === 'backtest'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Causal Backtesting
          </button>
        </div>

        {subTab !== 'backtest' && (
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter symbol…"
              className="pl-7 pr-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading && !intel ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
          Computing multi-factor trading intelligence…
        </div>
      ) : subTab !== 'backtest' && (!intel || !intel.tradingDate) ? (
        <EmptyFloorSheetState note={intel?.dataAvailabilityNote} />
      ) : subTab === 'signals' && intel ? (
        <div className="space-y-3">
          {intel.dataAvailabilityNote && (
            <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-800 dark:text-indigo-200">
              {intel.dataAvailabilityNote}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {(['ALL', 'BUY', 'SELL', 'WATCHLIST', 'HOLD'] as const).map((v) => {
              const cnt = v === 'ALL' ? intel.signals.length : intel.counts[v];
              return (
                <button
                  key={v}
                  type="button"
                  onClick={() => setSignalFilter(v)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium border ${
                    signalFilter === v
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                  }`}
                >
                  {v} ({cnt})
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {filteredSignals.slice(0, 40).map((s) => (
              <div
                key={s.symbol}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onInspectStockFloorSheet(s.symbol, s.tradingDate)}
                        className="text-sm font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        {s.symbol}
                      </button>
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-semibold border ${verdictClass(s.signal)}`}
                      >
                        {s.signal}
                      </span>
                      <span className="text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300">
                        Conf {s.confidenceScore.toFixed(0)}/100
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {s.sector} · Basis: {s.dataBasis} ({s.supportingMetrics.vwapBasis})
                    </div>
                  </div>
                  <div className="text-right text-xs tabular-nums">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Rs {s.ltp.toFixed(1)}
                    </div>
                    {s.changePct !== null && (
                      <div
                        className={
                          s.changePct >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }
                      >
                        {s.changePct >= 0 ? '+' : ''}
                        {s.changePct.toFixed(2)}%
                      </div>
                    )}
                  </div>
                </div>

                {s.entryZone && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2.5 tabular-nums">
                    <div>
                      <div className="text-[10px] text-slate-500">Entry Zone</div>
                      <div className="font-semibold">
                        {s.entryZone.low.toFixed(1)}–{s.entryZone.high.toFixed(1)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">Stop Loss</div>
                      <div className="font-semibold text-rose-600 dark:text-rose-400">
                        {s.stopLoss !== null ? s.stopLoss.toFixed(1) : '–'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">Targets T1 / T2</div>
                      <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                        {s.target1?.toFixed(1) ?? '–'} / {s.target2?.toFixed(1) ?? '–'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">R:R Ratio</div>
                      <div className="font-semibold">
                        {s.riskRewardRatio !== null ? `${s.riskRewardRatio.toFixed(2)}x` : '–'}
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 text-[11px] tabular-nums text-slate-600 dark:text-slate-300">
                  <span>NAS {s.supportingMetrics.nas.toFixed(0)}</span>
                  <span>· BSI {s.supportingMetrics.bsi.toFixed(0)}</span>
                  <span>· DRS {s.supportingMetrics.drs.toFixed(0)}</span>
                  <span>
                    · RSI14 {s.supportingMetrics.rsi14 !== null ? s.supportingMetrics.rsi14.toFixed(1) : '–'}
                  </span>
                  <span>
                    · VWAP Δ{' '}
                    {s.supportingMetrics.vwapPct !== null
                      ? `${s.supportingMetrics.vwapPct >= 0 ? '+' : ''}${s.supportingMetrics.vwapPct.toFixed(1)}%`
                      : '–'}
                  </span>
                </div>

                <p className="text-xs text-slate-700 dark:text-slate-300">
                  {s.brokerActivityExplanation}
                </p>

                {s.regulatoryContext &&
                  (s.regulatoryContext.activeAlertsCount > 0 ||
                    s.regulatoryContext.riskScore >= 40 ||
                    s.regulatoryContext.opportunityScore >= 50) && (
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-2.5 py-2 text-[11px] space-y-0.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          Regulatory Overlay ({s.regulatoryContext.activeAlertsCount} alert
                          {s.regulatoryContext.activeAlertsCount === 1 ? '' : 's'})
                        </span>
                        <span>
                          <span
                            className={
                              s.regulatoryContext.riskScore >= 60
                                ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                : 'text-slate-600 dark:text-slate-300'
                            }
                          >
                            Risk {s.regulatoryContext.riskScore}
                          </span>
                          {' · '}
                          <span
                            className={
                              s.regulatoryContext.opportunityScore >= 55
                                ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                : 'text-slate-600 dark:text-slate-300'
                            }
                          >
                            Opp {s.regulatoryContext.opportunityScore}
                          </span>
                          {s.regulatoryContext.upcomingDeadline
                            ? ` · Due ${s.regulatoryContext.upcomingDeadline}`
                            : ''}
                        </span>
                      </div>
                      <div className="text-slate-600 dark:text-slate-300 truncate">
                        {s.regulatoryContext.topAlertTitle || s.regulatoryContext.summary}
                      </div>
                    </div>
                  )}

                <div className="text-[11px] space-y-1 text-slate-500 dark:text-slate-400">
                  <div>
                    <strong className="text-amber-700 dark:text-amber-300">Risks / Against:</strong>{' '}
                    {s.reasonsAgainst.join(' · ')}
                  </div>
                  <div>
                    <strong className="text-slate-700 dark:text-slate-200">Invalidation:</strong>{' '}
                    {s.invalidationConditions.join(' ')}
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onInspectSymbol(s.symbol)}
                    className="text-xs text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400"
                  >
                    Open Technical Chart
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : subTab === 'radar' && radar ? (
        <div className="space-y-3">
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>
              Probabilistic Broker Footprint Scanner — highlights order-flow asymmetry and concentration shifts across {radar.sessionsAnalyzed} archived session(s). Alerts are not deterministic guarantees.
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPatternFilter('ALL')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium border ${
                patternFilter === 'ALL'
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
              }`}
            >
              All Patterns ({radar.alerts.length})
            </button>
            {(Object.keys(radar.byPattern) as EarlyRadarPatternType[]).map((pat) => (
              <button
                key={pat}
                type="button"
                onClick={() => setPatternFilter(pat)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium border ${
                  patternFilter === pat
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                }`}
              >
                {pat} ({radar.byPattern[pat]})
              </button>
            ))}
          </div>

          {filteredRadar.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
              No floor sheet alerts match the current pattern filter for {radar.tradingDate}.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {filteredRadar.map((a) => (
                <div
                  key={a.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onInspectStockFloorSheet(a.symbol, a.tradingDate)}
                          className="text-sm font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          {a.symbol}
                        </button>
                        <span className="px-2 py-0.5 rounded text-xs font-medium bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                          {a.patternType}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {a.companyName} · Strength {a.strengthScore.toFixed(0)}/100 ({a.severity})
                      </div>
                    </div>
                    <div className="text-right text-xs tabular-nums">
                      <div>Rs {a.ltp.toFixed(1)}</div>
                      <div className="text-[11px] text-slate-500">
                        {formatNprCompact(a.totalValue)}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-2 text-xs">
                    {a.evidenceMetrics.map((m) => (
                      <div
                        key={m.label}
                        className="rounded border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2"
                      >
                        <div className="text-[10px] text-slate-500">{m.label}</div>
                        <div className="font-semibold tabular-nums">{m.value}</div>
                      </div>
                    ))}
                  </div>

                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    {a.explanation}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    <strong>Invalidation:</strong> {a.invalidationConditions.join(' ')}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : backtest ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 text-indigo-500" />
                Strictly Causal Floor Sheet Backtest
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {backtest.methodologyNote}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {([1, 3, 5, 10] as FloorSheetBacktestHorizon[]).map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => {
                    setHorizon(h);
                    void fetchAll(selectedDate, h);
                  }}
                  className={`px-3 py-1 rounded-lg text-xs font-medium border ${
                    horizon === h
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  T+{h}D
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            {[
              { label: 'Evaluated Signals', val: String(backtest.totalSignalsEvaluated) },
              {
                label: 'Win Rate',
                val: backtest.winRatePct !== null ? `${backtest.winRatePct.toFixed(1)}%` : '–',
              },
              {
                label: 'Avg Return',
                val:
                  backtest.avgReturnPct !== null
                    ? `${backtest.avgReturnPct >= 0 ? '+' : ''}${backtest.avgReturnPct.toFixed(2)}%`
                    : '–',
              },
              {
                label: 'Median Return',
                val:
                  backtest.medianReturnPct !== null
                    ? `${backtest.medianReturnPct >= 0 ? '+' : ''}${backtest.medianReturnPct.toFixed(2)}%`
                    : '–',
              },
              {
                label: 'Profit Factor',
                val: backtest.profitFactor !== null ? backtest.profitFactor.toFixed(2) : '–',
              },
              {
                label: 'Max Drawdown',
                val:
                  backtest.maxDrawdownPct !== null
                    ? `${backtest.maxDrawdownPct.toFixed(2)}%`
                    : '–',
              },
            ].map((k) => (
              <div
                key={k.label}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5"
              >
                <div className="text-slate-500">{k.label}</div>
                <div className="mt-1 text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {k.val}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Performance by Market Condition (Causal Regime)
              </h3>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 text-left">
                    <th className="py-1.5 font-medium">Market Condition</th>
                    <th className="py-1.5 font-medium text-right">Trades</th>
                    <th className="py-1.5 font-medium text-right">Win Rate</th>
                    <th className="py-1.5 font-medium text-right">Avg Return</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {backtest.byMarketCondition.map((c) => (
                    <tr key={c.regime}>
                      <td className="py-1.5 font-medium">{c.regime}</td>
                      <td className="py-1.5 text-right tabular-nums">{c.trades}</td>
                      <td className="py-1.5 text-right tabular-nums">
                        {c.winRatePct !== null ? `${c.winRatePct.toFixed(1)}%` : '–'}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        {c.avgReturnPct !== null
                          ? `${c.avgReturnPct >= 0 ? '+' : ''}${c.avgReturnPct.toFixed(2)}%`
                          : '–'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Performance by Signal Type (R:R Achieved:{' '}
                {backtest.avgRiskRewardAchieved !== null
                  ? `${backtest.avgRiskRewardAchieved.toFixed(2)}x`
                  : '–'}
                )
              </h3>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 text-left">
                    <th className="py-1.5 font-medium">Signal</th>
                    <th className="py-1.5 font-medium text-right">Count</th>
                    <th className="py-1.5 font-medium text-right">Win Rate</th>
                    <th className="py-1.5 font-medium text-right">Avg Return</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(['BUY', 'SELL'] as const).map((sig) => (
                    <tr key={sig}>
                      <td className="py-1.5 font-semibold">{sig}</td>
                      <td className="py-1.5 text-right tabular-nums">
                        {backtest.bySignal[sig].count}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        {backtest.bySignal[sig].winRatePct !== null
                          ? `${backtest.bySignal[sig].winRatePct.toFixed(1)}%`
                          : '–'}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        {backtest.bySignal[sig].avgReturnPct !== null
                          ? `${backtest.bySignal[sig].avgReturnPct >= 0 ? '+' : ''}${backtest.bySignal[sig].avgReturnPct.toFixed(2)}%`
                          : '–'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {backtest.recentTrades.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Recent Evaluated Causal Trades
              </h3>
              <div className="overflow-x-auto max-h-72">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 text-left">
                      <th className="py-1.5 font-medium">Entry → Exit</th>
                      <th className="py-1.5 font-medium">Symbol</th>
                      <th className="py-1.5 font-medium">Signal</th>
                      <th className="py-1.5 font-medium">Regime</th>
                      <th className="py-1.5 font-medium text-right">Entry</th>
                      <th className="py-1.5 font-medium text-right">Exit</th>
                      <th className="py-1.5 font-medium text-right">Return</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {backtest.recentTrades.map((t, i) => (
                      <tr key={`${t.entryDate}-${t.symbol}-${i}`}>
                        <td className="py-1.5 tabular-nums text-slate-500">
                          {t.entryDate} → {t.exitDate}
                        </td>
                        <td className="py-1.5 font-semibold text-indigo-600 dark:text-indigo-400">
                          {t.symbol}
                        </td>
                        <td className="py-1.5">{t.signal}</td>
                        <td className="py-1.5 text-slate-500">{t.regime}</td>
                        <td className="py-1.5 text-right tabular-nums">
                          {t.entryPrice.toFixed(1)}
                        </td>
                        <td className="py-1.5 text-right tabular-nums">
                          {t.exitPrice.toFixed(1)}
                        </td>
                        <td
                          className={`py-1.5 text-right tabular-nums font-semibold ${
                            t.returnPct >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {t.returnPct >= 0 ? '+' : ''}
                          {t.returnPct.toFixed(2)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};
