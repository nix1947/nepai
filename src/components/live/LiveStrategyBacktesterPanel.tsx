import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Layers, Play, Target, TrendingUp } from 'lucide-react';
import type {
  BacktestStrategyId,
  SetupAccuracySummary,
  StrategyBacktestResult,
  StrategyComparisonResponse,
} from '../../types/liveMarket';
import { formatInt, formatNum } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LiveStrategyBacktesterPanelProps {
  setupAccuracy: SetupAccuracySummary | null;
  theme: LiveThemeTokens;
  onOpenDeepDive: (symbol: string) => void;
}

const STRATEGY_OPTIONS: Array<{ id: BacktestStrategyId; label: string }> = [
  { id: 'orb_high_close', label: 'High-Close Momentum & VWAP Thrust' },
  { id: 'breakout_20d_rvol', label: '20-Day Resistance Breakout + RVOL' },
  { id: 'vwap_ema_pullback', label: 'Uptrend Pullback to EMA20 / VWAP' },
  { id: 'stealth_accum', label: 'Stealth Accumulation / Churn' },
  { id: 'oversold_support_bounce', label: 'Oversold RSI Reversal Bounce' },
];

export const LiveStrategyBacktesterPanel: React.FC<LiveStrategyBacktesterPanelProps> = ({
  setupAccuracy,
  theme,
  onOpenDeepDive,
}) => {
  const [strategyId, setStrategyId] = useState<BacktestStrategyId>('orb_high_close');
  const [lookbackSessions, setLookbackSessions] = useState(60);
  const [holdingDays, setHoldingDays] = useState(3);
  const [stopLossPct, setStopLossPct] = useState(3.5);
  const [takeProfitPct, setTakeProfitPct] = useState(7.0);
  const [minRvol, setMinRvol] = useState(1.3);
  const [slippagePct, setSlippagePct] = useState(0.15);
  const [cgtRatePct, setCgtRatePct] = useState<7.5 | 5>(7.5);
  const [maxPositions, setMaxPositions] = useState(5);

  const [singleResult, setSingleResult] = useState<StrategyBacktestResult | null>(null);
  const [comparison, setComparison] = useState<StrategyComparisonResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildPayload = useCallback(
    (mode: 'single' | 'compare') => ({
      mode,
      strategyId,
      lookbackSessions,
      holdingDays,
      stopLossPct,
      takeProfitPct,
      minRvol,
      minTurnoverNpr: 2_000_000,
      slippagePct,
      cgtRatePct,
      initialCapitalNpr: 500_000,
      maxPositions,
    }),
    [
      strategyId,
      lookbackSessions,
      holdingDays,
      stopLossPct,
      takeProfitPct,
      minRvol,
      slippagePct,
      cgtRatePct,
      maxPositions,
    ]
  );

  const runBacktest = useCallback(
    async (mode: 'single' | 'compare') => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch('/api/live/backtest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildPayload(mode)),
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body?.error || 'Backtest failed');
        if (mode === 'compare') {
          const cmp = body as StrategyComparisonResponse;
          setComparison(cmp);
          const matching = cmp.strategies.find((s) => s.strategyId === strategyId) ?? cmp.strategies[0];
          if (matching) setSingleResult(matching);
        } else {
          setSingleResult(body as StrategyBacktestResult);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Backtest request failed');
      } finally {
        setLoading(false);
      }
    },
    [buildPayload, strategyId]
  );

  useEffect(() => {
    void runBacktest('compare');
  }, []);

  const equitySvg = useMemo(() => {
    const pts = singleResult?.equityCurve ?? [];
    if (pts.length < 2) return null;
    const width = 760;
    const height = 170;
    const vals = pts.map((p) => p.equityNpr);
    const minVal = Math.min(...vals);
    const maxVal = Math.max(...vals);
    const span = Math.max(1, maxVal - minVal);
    const coords = pts.map((p, idx) => {
      const x = (idx / (pts.length - 1)) * width;
      const y = height - 14 - ((p.equityNpr - minVal) / span) * (height - 28);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return {
      width,
      height,
      polyline: coords.join(' '),
      minVal,
      maxVal,
      firstDate: pts[0].date,
      lastDate: pts[pts.length - 1].date,
    };
  }, [singleResult]);

  return (
    <div className="space-y-5">
      {/* 1. Causal Historical Strategy Backtester & Comparison */}
      <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
          <div className="flex items-center gap-2">
            <BarChart3 className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
            <div>
              <h2 className={`font-display text-base font-bold ${theme.headingText}`}>
                Causal NEPSE Strategy Backtester &amp; After-Cost Comparison
              </h2>
              <p className={`text-xs ${theme.mutedText}`}>
                Tests strategy rules causally across archived NEPSE sessions after deducting brokerage slabs, 0.015% SEBON, Rs 25 DP, CGT, slippage, and upper-circuit lock skips. Past edge does not guarantee future profit.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void runBacktest('single')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded border whitespace-nowrap ${theme.subSurface} ${theme.accentText} ${theme.subSurfaceHover}`}
            >
              <Play className="w-3.5 h-3.5" />
              <span>Run Strategy</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void runBacktest('compare')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded whitespace-nowrap ${theme.accentButton}`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{loading ? 'Simulating…' : 'Compare All 5'}</span>
            </button>
          </div>
        </div>

        {/* Parameters Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 text-xs">
          <label className="col-span-2 space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>Active Strategy</span>
            <select
              value={strategyId}
              onChange={(e) => setStrategyId(e.target.value as BacktestStrategyId)}
              className={`w-full px-2.5 py-1.5 rounded border text-xs ${theme.inputBg}`}
            >
              {STRATEGY_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>Sessions</span>
            <input
              type="number"
              min={25}
              max={240}
              value={lookbackSessions}
              onChange={(e) => setLookbackSessions(Number(e.target.value) || 60)}
              className={`w-full px-2 py-1.5 rounded border font-mono ${theme.inputBg}`}
            />
          </label>
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>Max Hold (D)</span>
            <input
              type="number"
              min={1}
              max={15}
              value={holdingDays}
              onChange={(e) => setHoldingDays(Number(e.target.value) || 3)}
              className={`w-full px-2 py-1.5 rounded border font-mono ${theme.inputBg}`}
            />
          </label>
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>SL / TP (%)</span>
            <div className="flex gap-1">
              <input
                type="number"
                step="0.5"
                value={stopLossPct}
                onChange={(e) => setStopLossPct(Number(e.target.value) || 3.5)}
                className={`w-1/2 px-1.5 py-1.5 rounded border font-mono ${theme.inputBg}`}
              />
              <input
                type="number"
                step="0.5"
                value={takeProfitPct}
                onChange={(e) => setTakeProfitPct(Number(e.target.value) || 7.0)}
                className={`w-1/2 px-1.5 py-1.5 rounded border font-mono ${theme.inputBg}`}
              />
            </div>
          </label>
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>Min RVOL / Slots</span>
            <div className="flex gap-1">
              <input
                type="number"
                step="0.1"
                value={minRvol}
                onChange={(e) => setMinRvol(Number(e.target.value) || 1.3)}
                className={`w-1/2 px-1.5 py-1.5 rounded border font-mono ${theme.inputBg}`}
              />
              <input
                type="number"
                min={1}
                max={12}
                value={maxPositions}
                onChange={(e) => setMaxPositions(Number(e.target.value) || 5)}
                className={`w-1/2 px-1.5 py-1.5 rounded border font-mono ${theme.inputBg}`}
              />
            </div>
          </label>
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>Slippage (%)</span>
            <input
              type="number"
              step="0.05"
              value={slippagePct}
              onChange={(e) => setSlippagePct(Number(e.target.value) || 0)}
              className={`w-full px-2 py-1.5 rounded border font-mono ${theme.inputBg}`}
            />
          </label>
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>CGT Rate</span>
            <select
              value={cgtRatePct}
              onChange={(e) => setCgtRatePct(Number(e.target.value) === 5 ? 5 : 7.5)}
              className={`w-full px-2 py-1.5 rounded border font-mono ${theme.inputBg}`}
            >
              <option value={7.5}>7.5% ST</option>
              <option value={5}>5.0% LT</option>
            </select>
          </label>
        </div>

        {error && <div className={`text-xs ${theme.negativeText}`}>{error}</div>}

        {/* Side-by-Side Comparison Matrix */}
        {comparison && comparison.strategies.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className={`font-semibold ${theme.headingText}`}>
                Strategy Comparison Matrix (Click any row to inspect equity curve &amp; trades)
              </span>
              {comparison.bestByExpectancy && (
                <span className={`font-mono text-[11px] ${theme.positiveText}`}>
                  Highest Expectancy:{' '}
                  {STRATEGY_OPTIONS.find((s) => s.id === comparison.bestByExpectancy)?.label}
                </span>
              )}
            </div>
            <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                    <th className="py-2 px-3 font-medium">Strategy</th>
                    <th className="py-2 px-3 font-medium text-right">Trades</th>
                    <th className="py-2 px-3 font-medium text-right">Win Rate</th>
                    <th className="py-2 px-3 font-medium text-right">Avg Win / Loss</th>
                    <th className="py-2 px-3 font-medium text-right">Expectancy</th>
                    <th className="py-2 px-3 font-medium text-right">Net Return</th>
                    <th className="py-2 px-3 font-medium text-right">Profit Factor</th>
                    <th className="py-2 px-3 font-medium text-right">Max DD</th>
                    <th className="py-2 px-3 font-medium text-right">Fees + CGT</th>
                  </tr>
                </thead>
                <tbody className={`divide-y font-mono tabular-nums ${theme.divider}`}>
                  {comparison.strategies.map((st) => {
                    const active = singleResult?.strategyId === st.strategyId;
                    return (
                      <tr
                        key={st.strategyId}
                        onClick={() => {
                          setStrategyId(st.strategyId);
                          setSingleResult(st);
                        }}
                        className={`cursor-pointer ${
                          active ? theme.activeChip : theme.tableRowHover
                        }`}
                      >
                        <td className={`py-2 px-3 font-sans font-semibold ${theme.headingText}`}>
                          {st.strategyName}
                        </td>
                        <td className="py-2 px-3 text-right">{st.totalTrades}</td>
                        <td
                          className={`py-2 px-3 text-right ${
                            st.winRatePct >= 50 ? theme.positiveText : theme.warningText
                          }`}
                        >
                          {st.winRatePct.toFixed(1)}%
                        </td>
                        <td className="py-2 px-3 text-right">
                          <span className={theme.positiveText}>+{st.avgWinPct.toFixed(2)}%</span> /{' '}
                          <span className={theme.negativeText}>-{st.avgLossPct.toFixed(2)}%</span>
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-semibold ${
                            st.avgNetReturnPct >= 0 ? theme.positiveText : theme.negativeText
                          }`}
                        >
                          {st.avgNetReturnPct >= 0 ? '+' : ''}
                          {st.avgNetReturnPct.toFixed(2)}%
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-bold ${
                            st.totalNetReturnPct >= 0 ? theme.positiveText : theme.negativeText
                          }`}
                        >
                          {st.totalNetReturnPct >= 0 ? '+' : ''}
                          {st.totalNetReturnPct.toFixed(2)}%
                        </td>
                        <td className="py-2 px-3 text-right">
                          {st.profitFactor !== null ? st.profitFactor.toFixed(2) : '∞'}
                        </td>
                        <td className={`py-2 px-3 text-right ${theme.negativeText}`}>
                          -{st.maxDrawdownPct.toFixed(2)}%
                        </td>
                        <td className={`py-2 px-3 text-right ${theme.mutedText}`}>
                          Rs {formatInt(Math.round(st.totalFeesPaidNpr + st.totalCgtPaidNpr))}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Selected Strategy Equity Curve & Trade List */}
        {singleResult && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
              <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Window ({singleResult.sessionsEvaluated}D)</div>
                <div className={`font-mono text-xs font-bold mt-1 ${theme.headingText}`}>
                  {singleResult.evaluatedFrom} → {singleResult.evaluatedTo}
                </div>
              </div>
              <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Ending Equity</div>
                <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
                  Rs {formatInt(Math.round(singleResult.endingEquityNpr))}
                </div>
              </div>
              <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Total Net Return</div>
                <div
                  className={`font-mono text-base font-bold tabular-nums mt-0.5 ${
                    singleResult.totalNetReturnPct >= 0 ? theme.positiveText : theme.negativeText
                  }`}
                >
                  {singleResult.totalNetReturnPct >= 0 ? '+' : ''}
                  {singleResult.totalNetReturnPct.toFixed(2)}%
                </div>
              </div>
              <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Sharpe-Like Ratio</div>
                <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.accentText}`}>
                  {singleResult.sharpeLikeRatio !== null ? singleResult.sharpeLikeRatio.toFixed(2) : '—'}
                </div>
              </div>
              <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Max Drawdown</div>
                <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.negativeText}`}>
                  -{singleResult.maxDrawdownPct.toFixed(2)}%
                </div>
              </div>
            </div>

            {equitySvg && (
              <div className={`p-3.5 rounded-lg border space-y-2 ${theme.subSurface}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className={`inline-flex items-center gap-1.5 font-semibold ${theme.headingText}`}>
                    <TrendingUp className={`w-3.5 h-3.5 ${theme.positiveText}`} />
                    <span>After-Cost Portfolio Equity Curve — {singleResult.strategyName}</span>
                  </span>
                  <span className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
                    Range Rs {formatInt(Math.round(equitySvg.minVal))} – Rs {formatInt(Math.round(equitySvg.maxVal))}
                  </span>
                </div>
                <svg
                  viewBox={`0 0 ${equitySvg.width} ${equitySvg.height}`}
                  className="w-full h-40 overflow-visible"
                >
                  <polyline
                    fill="none"
                    stroke={singleResult.totalNetReturnPct >= 0 ? '#10b981' : '#f43f5e'}
                    strokeWidth="2.2"
                    points={equitySvg.polyline}
                  />
                </svg>
                <div className={`flex justify-between font-mono text-[10px] ${theme.mutedText}`}>
                  <span>{equitySvg.firstDate}</span>
                  <span>{equitySvg.lastDate}</span>
                </div>
              </div>
            )}

            {/* Simulated Trades Table */}
            <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                    <th className="py-2 px-3 font-medium">Symbol</th>
                    <th className="py-2 px-3 font-medium">Entry → Exit Date</th>
                    <th className="py-2 px-3 font-medium text-right">Entry → Exit Price</th>
                    <th className="py-2 px-3 font-medium text-right">Gross / Net %</th>
                    <th className="py-2 px-3 font-medium text-right">Net P&amp;L</th>
                    <th className="py-2 px-3 font-medium">Exit Reason</th>
                  </tr>
                </thead>
                <tbody className={`divide-y font-mono tabular-nums ${theme.divider}`}>
                  {singleResult.trades.length === 0 ? (
                    <tr>
                      <td colSpan={6} className={`py-5 text-center font-sans ${theme.mutedText}`}>
                        No trades triggered under these thresholds in the selected window.
                      </td>
                    </tr>
                  ) : (
                    singleResult.trades.slice(0, 25).map((t, i) => (
                      <tr key={`${t.symbol}-${t.entryDate}-${i}`} className={theme.tableRowHover}>
                        <td className="py-1.5 px-3">
                          <button
                            type="button"
                            onClick={() => onOpenDeepDive(t.symbol)}
                            className={`font-bold hover:underline ${theme.accentText}`}
                          >
                            {t.symbol}
                          </button>
                          <span className={`ml-1.5 text-[10px] ${theme.mutedText}`}>
                            ({t.rvolAtEntry.toFixed(1)}x)
                          </span>
                        </td>
                        <td className="py-1.5 px-3">
                          {t.entryDate} → {t.exitDate}
                        </td>
                        <td className="py-1.5 px-3 text-right">
                          Rs {formatNum(t.entryPrice, 1)} → Rs {formatNum(t.exitPrice, 1)}
                        </td>
                        <td className="py-1.5 px-3 text-right">
                          <span className={theme.mutedText}>
                            {t.grossReturnPct >= 0 ? '+' : ''}
                            {t.grossReturnPct.toFixed(2)}%
                          </span>{' '}
                          /{' '}
                          <span className={t.netReturnPct >= 0 ? theme.positiveText : theme.negativeText}>
                            {t.netReturnPct >= 0 ? '+' : ''}
                            {t.netReturnPct.toFixed(2)}%
                          </span>
                        </td>
                        <td
                          className={`py-1.5 px-3 text-right font-semibold ${
                            t.netPnlNpr >= 0 ? theme.positiveText : theme.negativeText
                          }`}
                        >
                          {t.netPnlNpr >= 0 ? '+' : ''}Rs {formatInt(Math.round(t.netPnlNpr))}
                        </td>
                        <td className={`py-1.5 px-3 font-sans ${theme.mutedText}`}>{t.exitReason}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* 2. Continuous Live Setup Accuracy & Outcome Tracking */}
      {setupAccuracy && (
        <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
          <div className="flex items-center gap-2">
            <Target className={`w-4 h-4 shrink-0 ${theme.positiveText}`} />
            <div>
              <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
                Continuous Setup Outcome &amp; Adaptive Edge Tracker
              </h3>
              <p className={`text-xs ${theme.mutedText}`}>
                Tracks every Confirmed &amp; Early-Warning setup forward against real subsequent NEPSE price movement (MFE, MAE, Target 1 vs Stop Hit).
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
            <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
              <div className={`text-[11px] ${theme.mutedText}`}>Setups Tracked</div>
              <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
                {formatInt(setupAccuracy.totalTracked)}
              </div>
              <div className={`text-[10px] font-mono ${theme.mutedText}`}>
                {setupAccuracy.resolvedCount} resolved
              </div>
            </div>
            <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
              <div className={`text-[11px] ${theme.mutedText}`}>Setup Win Rate</div>
              <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.positiveText}`}>
                {setupAccuracy.winRatePct.toFixed(1)}%
              </div>
            </div>
            <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
              <div className={`text-[11px] ${theme.mutedText}`}>Avg Net Follow-Through</div>
              <div
                className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${
                  setupAccuracy.avgNetReturnPct >= 0 ? theme.positiveText : theme.negativeText
                }`}
              >
                {setupAccuracy.avgNetReturnPct >= 0 ? '+' : ''}
                {setupAccuracy.avgNetReturnPct.toFixed(2)}%
              </div>
            </div>
            <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
              <div className={`text-[11px] ${theme.mutedText}`}>Avg MFE (Max Gain)</div>
              <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.positiveText}`}>
                +{setupAccuracy.avgMfePct.toFixed(2)}%
              </div>
            </div>
            <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
              <div className={`text-[11px] ${theme.mutedText}`}>Avg MAE (Max Adverse)</div>
              <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.negativeText}`}>
                {setupAccuracy.avgMaePct.toFixed(2)}%
              </div>
            </div>
          </div>

          {setupAccuracy.recentEntries.length > 0 && (
            <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                    <th className="py-2 px-3 font-medium">Ticker / Date</th>
                    <th className="py-2 px-3 font-medium">Setup &amp; Tier</th>
                    <th className="py-2 px-3 font-medium text-right">Entry → Current</th>
                    <th className="py-2 px-3 font-medium text-right">SL / T1</th>
                    <th className="py-2 px-3 font-medium text-right">MFE / MAE</th>
                    <th className="py-2 px-3 font-medium">Outcome</th>
                  </tr>
                </thead>
                <tbody className={`divide-y font-mono tabular-nums ${theme.divider}`}>
                  {setupAccuracy.recentEntries.slice(0, 20).map((e) => (
                    <tr key={e.id} className={theme.tableRowHover}>
                      <td className="py-2 px-3">
                        <button
                          type="button"
                          onClick={() => onOpenDeepDive(e.symbol)}
                          className={`font-bold hover:underline ${theme.accentText}`}
                        >
                          {e.symbol}
                        </button>
                        <div className={`text-[10px] ${theme.mutedText}`}>{e.tradingDate}</div>
                      </td>
                      <td className={`py-2 px-3 font-sans ${theme.bodyText}`}>
                        <div>{e.signalType}</div>
                        <div className={`text-[10px] ${theme.mutedText}`}>{e.confirmationTier}</div>
                      </td>
                      <td className="py-2 px-3 text-right">
                        Rs {formatNum(e.entryPrice, 1)} →{' '}
                        {e.currentPrice ? `Rs ${formatNum(e.currentPrice, 1)}` : '—'}
                      </td>
                      <td className="py-2 px-3 text-right">
                        {formatNum(e.stopLoss, 1)} / {formatNum(e.target1, 1)}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <span className={theme.positiveText}>+{e.mfePct.toFixed(1)}%</span> /{' '}
                        <span className={theme.negativeText}>{e.maePct.toFixed(1)}%</span>
                      </td>
                      <td className="py-2 px-3 font-sans font-medium">
                        <span
                          className={
                            e.outcome === 'Target 1 Hit' || e.outcome === 'Favorable Drift'
                              ? theme.positiveText
                              : e.outcome === 'Stop Hit' || e.outcome === 'Adverse Drift'
                                ? theme.negativeText
                                : theme.mutedText
                          }
                        >
                          {e.outcome}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
