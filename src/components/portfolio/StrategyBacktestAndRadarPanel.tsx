import React, { useMemo, useState } from 'react';
import {
  Activity,
  BarChart2,
  Bot,
  Compass,
  Flame,
  Layers,
  Play,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import type { LiveDailyMarketReport } from '../../types/liveMarket';
import type {
  AdvancedBacktestComparisonResponse,
  AdvancedBacktestResult,
  AdvancedBacktestStrategyId,
  TradeDeskIntelligenceResponse,
} from '../../types/tradeDeskIntel';

interface StrategyBacktestAndRadarPanelProps {
  intel: TradeDeskIntelligenceResponse | null;
  aiReport: LiveDailyMarketReport | null;
  loadingAiReport: boolean;
  onGenerateAiReport: () => Promise<void>;
  onInspectSymbol: (symbol: string) => void;
}

type RadarSubTab = 'scanners' | 'rs_sector' | 'backtest' | 'ai_brief';

const STRATEGY_OPTIONS: Array<{ id: AdvancedBacktestStrategyId; label: string }> = [
  { id: 'triple_lock_win_max', label: 'Win-Rate Triple-Lock + 50% T1 Ratchet' },
  { id: 'support_consol_2_3_breakout', label: 'Support & Long-Consol 2–3% Breakout (Alpha)' },
  { id: 'accum_explosive_breakout', label: 'Accumulation → Explosive Breakout (Optimized)' },
  { id: 'downtrend_reversal_confirmed', label: 'Downtrend → Bullish Reversal (Stage-2)' },
  { id: 'nepse_alpha_outperformer', label: 'NEPSE Alpha Outperformer (Upside-Capture RS)' },
  { id: 'consolidated_coil_breakout', label: 'Consolidated Volatility-Coil Breakout' },
  { id: 'floorsheet_accum_breakout', label: 'Floorsheet Accumulation + Breakout' },
  { id: 'breakout_20d_rvol', label: '20-Day Resistance Breakout + RVOL' },
  { id: 'orb_high_close', label: 'High-Close Momentum & VWAP Thrust' },
  { id: 'vwap_ema_pullback', label: 'Uptrend Pullback to EMA20 / VWAP' },
  { id: 'stealth_accum', label: 'Stealth Accumulation / Controlled Churn' },
  { id: 'oversold_support_bounce', label: 'Oversold RSI Reversal Bounce' },
];

function fmtSigned(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}%`;
}

export const StrategyBacktestAndRadarPanel: React.FC<StrategyBacktestAndRadarPanelProps> = ({
  intel,
  aiReport,
  loadingAiReport,
  onGenerateAiReport,
  onInspectSymbol,
}) => {
  const [subTab, setSubTab] = useState<RadarSubTab>('scanners');

  // Walk-forward backtester controls
  const [strategyId, setStrategyId] = useState<AdvancedBacktestStrategyId>('triple_lock_win_max');
  const [lookbackSessions, setLookbackSessions] = useState(95);
  const [holdingDays, setHoldingDays] = useState(15);
  const [stopLossPct, setStopLossPct] = useState(7.0);
  const [takeProfitPct, setTakeProfitPct] = useState(16.0);
  const [enableScaleOutLock, setEnableScaleOutLock] = useState(true);
  const [backtestResult, setBacktestResult] = useState<AdvancedBacktestResult | null>(null);
  const [compareResult, setCompareResult] = useState<AdvancedBacktestComparisonResponse | null>(null);
  const [runningBt, setRunningBt] = useState(false);
  const [btError, setBtError] = useState<string | null>(null);

  const runBacktest = async (mode: 'single' | 'compare') => {
    setRunningBt(true);
    setBtError(null);
    try {
      const resp = await fetch('/api/backtest/advanced', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          strategyId,
          lookbackSessions,
          holdingDays,
          stopLossPct,
          takeProfitPct,
          enableScaleOutLock,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Backtest failed');
      if (mode === 'compare') {
        const comp = json as AdvancedBacktestComparisonResponse;
        setCompareResult(comp);
        const match = comp.strategies.find((s) => s.strategyId === strategyId) ?? comp.strategies[0];
        if (match) setBacktestResult(match);
      } else {
        setBacktestResult(json as AdvancedBacktestResult);
      }
    } catch (err) {
      setBtError(err instanceof Error ? err.message : 'Backtest execution failed');
    } finally {
      setRunningBt(false);
    }
  };

  const smartMoney = useMemo(() => intel?.smartMoneyRadar ?? [], [intel]);
  const preBreakout = useMemo(() => intel?.preBreakoutScanner ?? [], [intel]);
  const dryUp = useMemo(() => intel?.volumeDryUpExpansionScanner ?? [], [intel]);
  const falseTraps = useMemo(() => intel?.falseBreakoutTraps ?? [], [intel]);
  const patterns = useMemo(() => intel?.patternMatches ?? [], [intel]);

  return (
    <div className="space-y-4">
      {/* Navigation */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5 text-xs">
          {[
            { id: 'scanners' as const, label: 'Quant Scanners & Smart Money Radar', icon: Compass },
            { id: 'rs_sector' as const, label: 'RS Leaderboard & Sector Rotation', icon: BarChart2 },
            { id: 'backtest' as const, label: 'Walk-Forward Strategy Backtester', icon: Activity },
            { id: 'ai_brief' as const, label: 'Saved AI Daily Market Brief', icon: Bot },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded border font-medium whitespace-nowrap shrink-0 ${
                  subTab === t.id
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                    : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 1. Scanners & Radar */}
      {subTab === 'scanners' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Smart Money Radar */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Flame className="w-4 h-4 text-amber-500" />
                  <span>Smart Money Accumulation Radar</span>
                </h4>
                <span className="text-xs font-mono text-slate-500">{smartMoney.length} scrips</span>
              </div>
              {smartMoney.length === 0 ? (
                <p className="text-xs text-slate-500">No floorsheet smart-money anomalies flagged in window.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {smartMoney.slice(0, 8).map((item) => (
                    <div key={item.symbol} className="py-2 space-y-1">
                      <div className="flex items-center justify-between font-mono tabular-nums">
                        <div>
                          <button
                            type="button"
                            onClick={() => onInspectSymbol(item.symbol)}
                            className="font-bold text-slate-900 dark:text-slate-100 hover:text-blue-600 mr-2"
                          >
                            {item.symbol}
                          </button>
                          <span className="font-sans text-slate-500">{item.signalLabel}</span>
                        </div>
                        <span className="font-semibold text-blue-600 dark:text-blue-400">
                          Conviction {item.convictionScore}/100 · NAS {item.nasWindowAvg.toFixed(0)}
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-400">{item.explanation}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Pre-Breakout Coil Scanner */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-blue-500" />
                  <span>Pre-Breakout Coil &amp; Resistance Squeeze</span>
                </h4>
                <span className="text-xs font-mono text-slate-500">{preBreakout.length} scrips</span>
              </div>
              {preBreakout.length === 0 ? (
                <p className="text-xs text-slate-500">No tight ATR-coil setups approaching 20D highs.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {preBreakout.slice(0, 8).map((item) => (
                    <div key={item.symbol} className="py-2 space-y-1">
                      <div className="flex items-center justify-between font-mono tabular-nums">
                        <button
                          type="button"
                          onClick={() => onInspectSymbol(item.symbol)}
                          className="font-bold text-slate-900 dark:text-slate-100 hover:text-blue-600"
                        >
                          {item.symbol} (NPR {item.ltp.toFixed(1)})
                        </button>
                        <span>
                          VCR {item.volatilityContractionRatio?.toFixed(2) ?? '—'} · RVOL {item.rvol20.toFixed(2)}x · Score{' '}
                          {item.consolidatedScore}
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-400">{item.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Volume Dry-Up -> Expansion */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4 text-emerald-500" />
                  <span>Volume Dry-Up → Expansion Scanner</span>
                </h4>
                <span className="text-xs font-mono text-slate-500">{dryUp.length} hits</span>
              </div>
              {dryUp.length === 0 ? (
                <p className="text-xs text-slate-500">No multi-day dry-up-to-expansion triggers today.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {dryUp.slice(0, 8).map((item) => (
                    <div key={item.symbol} className="py-2 space-y-1">
                      <div className="flex items-center justify-between font-mono tabular-nums">
                        <button
                          type="button"
                          onClick={() => onInspectSymbol(item.symbol)}
                          className="font-bold text-slate-900 dark:text-slate-100 hover:text-blue-600"
                        >
                          {item.symbol} ({item.changePct >= 0 ? '+' : ''}
                          {item.changePct.toFixed(2)}%)
                        </button>
                        <span className="text-emerald-600 dark:text-emerald-400">
                          Prior Dry {item.dryUpRatio?.toFixed(2) ?? '—'}x → RVOL {item.rvol20.toFixed(2)}x
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-400">{item.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* False Breakout Traps */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-rose-500" />
                  <span>False Breakout &amp; Distribution Traps</span>
                </h4>
                <span className="text-xs font-mono text-slate-500">{falseTraps.length} alerts</span>
              </div>
              {falseTraps.length === 0 ? (
                <p className="text-xs text-slate-500">No failed breakout / wick rejection traps detected.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {falseTraps.slice(0, 8).map((item) => (
                    <div key={item.symbol} className="py-2 space-y-1">
                      <div className="flex items-center justify-between font-mono tabular-nums">
                        <button
                          type="button"
                          onClick={() => onInspectSymbol(item.symbol)}
                          className="font-bold text-rose-600 dark:text-rose-400 hover:underline"
                        >
                          {item.symbol} ({item.breakoutClassification})
                        </button>
                        <span>
                          RVOL {item.rvol20.toFixed(2)}x · {item.changePct.toFixed(2)}%
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-400">{item.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Historical 10D Cosine Similarity Matches */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2.5">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              10-Day Price/Volume Trajectory Pattern Matches (Cosine Similarity)
            </h4>
            {patterns.length === 0 ? (
              <p className="text-xs text-slate-500">Need &gt;= 25 archived sessions to compute analog pattern matches.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Symbol</th>
                      <th className="py-2 px-2">Matched Analog Window</th>
                      <th className="py-2 px-2 text-right">Similarity</th>
                      <th className="py-2 px-2 text-right">Fwd +5D</th>
                      <th className="py-2 px-2 text-right">Fwd +10D</th>
                      <th className="py-2 pl-2">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                    {patterns.map((pm, i) => (
                      <tr key={`${pm.symbol}-${i}`}>
                        <td className="py-2 pr-3 font-bold">
                          <button
                            type="button"
                            onClick={() => onInspectSymbol(pm.symbol)}
                            className="hover:text-blue-600"
                          >
                            {pm.symbol}
                          </button>
                        </td>
                        <td className="py-2 px-2 text-slate-500">
                          {pm.matchedStartDate} → {pm.matchedEndDate}
                        </td>
                        <td className="py-2 px-2 text-right font-semibold text-blue-600 dark:text-blue-400">
                          {pm.similarityScore.toFixed(1)}%
                        </td>
                        <td
                          className={`py-2 px-2 text-right ${
                            (pm.subsequent5dReturnPct ?? 0) >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {pm.subsequent5dReturnPct !== null ? `${pm.subsequent5dReturnPct.toFixed(1)}%` : '—'}
                        </td>
                        <td
                          className={`py-2 px-2 text-right ${
                            (pm.subsequent10dReturnPct ?? 0) >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {pm.subsequent10dReturnPct !== null ? `${pm.subsequent10dReturnPct.toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-2 pl-2 font-sans text-slate-600 dark:text-slate-300">{pm.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2. RS Leaderboard & Sector Rotation */}
      {subTab === 'rs_sector' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Relative Strength (RS) vs NEPSE 20D Leaderboard
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-2">#</th>
                    <th className="py-2 px-2">Symbol</th>
                    <th className="py-2 px-2 text-right">LTP</th>
                    <th className="py-2 px-2 text-right">5D / 20D</th>
                    <th className="py-2 px-2 text-right">RS20 Alpha</th>
                    <th className="py-2 px-2 text-right">UDV / UpCap</th>
                    <th className="py-2 pl-2 text-right">Alpha / Cons</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                  {(intel?.rsLeaderboard ?? []).map((row) => (
                    <tr key={row.symbol}>
                      <td className="py-1.5 pr-2 text-slate-400">{row.rank}</td>
                      <td className="py-1.5 px-2">
                        <button
                          type="button"
                          onClick={() => onInspectSymbol(row.symbol)}
                          className="font-bold text-slate-900 dark:text-slate-100 hover:text-blue-600"
                        >
                          {row.symbol}
                        </button>
                        <div className="text-[11px] font-sans text-slate-500">{row.sector}</div>
                      </td>
                      <td className="py-1.5 px-2 text-right">{row.ltp.toFixed(1)}</td>
                      <td className="py-1.5 px-2 text-right">
                        {row.ret5dPct !== null ? `${row.ret5dPct.toFixed(1)}%` : '—'} /{' '}
                        {row.ret20dPct !== null ? `${row.ret20dPct.toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-right font-semibold text-emerald-600 dark:text-emerald-400">
                        {row.rsVsNepse20dPct !== null ? fmtSigned(row.rsVsNepse20dPct, 1) : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-600 dark:text-slate-300">
                        {row.upDownVol20Ratio !== null && row.upDownVol20Ratio !== undefined
                          ? `${row.upDownVol20Ratio.toFixed(2)}x`
                          : '—'}{' '}
                        /{' '}
                        {row.upsideCaptureRatio !== null && row.upsideCaptureRatio !== undefined
                          ? `${row.upsideCaptureRatio.toFixed(2)}x`
                          : '—'}
                      </td>
                      <td className="py-1.5 pl-2 text-right font-semibold text-blue-600 dark:text-blue-400">
                        {row.alphaOutperformerScore ?? '—'} / {row.consolidatedScore}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              NEPSE Sector Rotation &amp; Turnover Share Matrix
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-2">Sector</th>
                    <th className="py-2 px-2 text-right">Breadth</th>
                    <th className="py-2 px-2 text-right">Turn (Cr)</th>
                    <th className="py-2 px-2 text-right">Share (Δ5D)</th>
                    <th className="py-2 pl-2">Phase / Top</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                  {(intel?.sectorRotation ?? []).map((sec) => (
                    <tr key={sec.sector}>
                      <td className="py-1.5 pr-2 font-sans font-semibold text-slate-800 dark:text-slate-200">
                        {sec.sector}
                      </td>
                      <td className="py-1.5 px-2 text-right">
                        {sec.advancers}↑/{sec.decliners}↓
                      </td>
                      <td className="py-1.5 px-2 text-right">{sec.turnoverCr.toFixed(1)}</td>
                      <td className="py-1.5 px-2 text-right">
                        {sec.turnoverSharePct.toFixed(1)}% (
                        <span
                          className={
                            sec.shareDelta5dPct >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }
                        >
                          {sec.shareDelta5dPct >= 0 ? '+' : ''}
                          {sec.shareDelta5dPct.toFixed(1)}
                        </span>
                        )
                      </td>
                      <td className="py-1.5 pl-2 font-sans text-slate-600 dark:text-slate-300">
                        {sec.rotationPhase}
                        {sec.topSymbol ? ` · ${sec.topSymbol}` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 3. Walk-Forward Causal Strategy Backtester */}
      {subTab === 'backtest' && (
        <div className="space-y-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Walk-Forward Causal Strategy Backtester (8 NEPSE Strategies · Benchmark-Adjusted Alpha)
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Separates raw profit from true excess alpha over matched NEPSE windows, +5% huge-margin beat rate, and NEPSE Uptrend window win rate.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setStrategyId('support_consol_2_3_breakout');
                    setLookbackSessions(100);
                    setHoldingDays(15);
                    setStopLossPct(7.0);
                    setTakeProfitPct(22.0);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <span>Support + 2–3% Preset</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStrategyId('triple_lock_win_max');
                    setLookbackSessions(95);
                    setHoldingDays(15);
                    setStopLossPct(7.0);
                    setTakeProfitPct(16.0);
                    setEnableScaleOutLock(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/70 dark:hover:bg-emerald-900/40 font-medium"
                >
                  <span>Triple-Lock WinMax Preset</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStrategyId('nepse_alpha_outperformer');
                    setLookbackSessions(100);
                    setHoldingDays(15);
                    setStopLossPct(7.0);
                    setTakeProfitPct(22.0);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <span>15D Alpha Swing Preset</span>
                </button>
                <button
                  type="button"
                  disabled={runningBt}
                  onClick={() => void runBacktest('single')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{runningBt ? 'Running...' : 'Run Backtest'}</span>
                </button>
                <button
                  type="button"
                  disabled={runningBt}
                  onClick={() => void runBacktest('compare')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  <span>Compare All 12 (Alpha &amp; OOS)</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs pt-2 border-t border-slate-100 dark:border-slate-800">
              <label className="col-span-2 sm:col-span-1 space-y-1">
                <span className="text-slate-500 block">Strategy</span>
                <select
                  value={strategyId}
                  onChange={(e) => setStrategyId(e.target.value as AdvancedBacktestStrategyId)}
                  className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  {STRATEGY_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 block">Lookback Sessions</span>
                <input
                  type="number"
                  min={25}
                  max={240}
                  value={lookbackSessions}
                  onChange={(e) => setLookbackSessions(Number(e.target.value) || 100)}
                  className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 block">Max Hold (Days)</span>
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={holdingDays}
                  onChange={(e) => setHoldingDays(Number(e.target.value) || 15)}
                  className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 block">Stop Loss (%)</span>
                <input
                  type="number"
                  step="0.5"
                  value={stopLossPct}
                  onChange={(e) => setStopLossPct(Number(e.target.value) || 7)}
                  className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 block">Take Profit (%)</span>
                <input
                  type="number"
                  step="0.5"
                  value={takeProfitPct}
                  onChange={(e) => setTakeProfitPct(Number(e.target.value) || 16)}
                  className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                />
              </label>
            </div>
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={enableScaleOutLock}
                  onChange={(e) => setEnableScaleOutLock(e.target.checked)}
                  className="rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-500"
                />
                <span className="font-medium">
                  50% T1 Scale-Out + Breakeven Stop Ratchet
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  (Takes 50% profit at +4.5%/+5% T1 and raises stop above cost)
                </span>
              </label>
            </div>
          </div>

          {btError && (
            <div className="border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 rounded-lg p-3 text-xs">
              {btError}
            </div>
          )}

          {compareResult && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h5 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  All 12 Strategies Walk-Forward Benchmark &amp; Out-of-Sample Comparison
                </h5>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  NEPSE Equal-Weight Benchmark:{' '}
                  <strong
                    className={
                      compareResult.benchmarkTotalReturnPct >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }
                  >
                    {fmtSigned(compareResult.benchmarkTotalReturnPct, 2)}
                  </strong>
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Strategy</th>
                      <th className="py-2 px-2 text-right">Trades</th>
                      <th className="py-2 px-2 text-right">Raw Win %</th>
                      <th className="py-2 px-2 text-right">Beat NEPSE %</th>
                      <th className="py-2 px-2 text-right">+5% Beat %</th>
                      <th className="py-2 px-2 text-right">Avg Alpha</th>
                      <th className="py-2 px-2 text-right">Uptrend Beat %</th>
                      <th className="py-2 px-2 text-right">OOS Alpha / Ret</th>
                      <th className="py-2 pl-2 text-right">Max DD</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                    {compareResult.strategies.map((s) => (
                      <tr
                        key={s.strategyId}
                        onClick={() => setBacktestResult(s)}
                        className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <td className="py-2 pr-3 font-sans font-medium">
                          {s.strategyName}{' '}
                          {compareResult.bestAlphaOutOfSampleStrategyId === s.strategyId ? (
                            <span className="text-emerald-600 dark:text-emerald-400 font-mono text-[11px]">
                              [Best Alpha]
                            </span>
                          ) : null}{' '}
                          {compareResult.bestOutOfSampleStrategyId === s.strategyId ? (
                            <span className="text-blue-600 dark:text-blue-400 font-mono text-[11px]">
                              [Best OOS]
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2 px-2 text-right">{s.totalTrades}</td>
                        <td className="py-2 px-2 text-right">{s.winRatePct.toFixed(1)}%</td>
                        <td
                          className={`py-2 px-2 text-right font-semibold ${
                            s.beatNepseWinRatePct >= 55
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {s.beatNepseWinRatePct.toFixed(1)}%
                        </td>
                        <td className="py-2 px-2 text-right text-blue-600 dark:text-blue-400">
                          {s.hugeMarginBeatRatePct.toFixed(1)}%
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-semibold ${
                            s.avgAlphaVsNepsePct >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {fmtSigned(s.avgAlphaVsNepsePct, 2)}
                        </td>
                        <td className="py-2 px-2 text-right">
                          {s.uptrendWindowStats.trades > 0
                            ? `${s.uptrendWindowStats.beatNepseWinRatePct.toFixed(0)}% (${fmtSigned(s.uptrendWindowStats.avgAlphaVsNepsePct, 1)})`
                            : '—'}
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-semibold ${
                            s.outOfSampleStats.avgAlphaVsNepsePct >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {fmtSigned(s.outOfSampleStats.avgAlphaVsNepsePct, 2)} /{' '}
                          {fmtSigned(s.outOfSampleStats.totalNetReturnPct, 1)}
                        </td>
                        <td className="py-2 pl-2 text-right">{s.maxDrawdownPct.toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {backtestResult && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h5 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {backtestResult.strategyName}
                  </h5>
                  <p className="text-xs text-slate-500">
                    {backtestResult.evaluatedFrom} → {backtestResult.evaluatedTo} ({backtestResult.sessionsEvaluated} sessions) ·{' '}
                    {backtestResult.description}
                  </p>
                </div>
                <div className="text-xs font-mono tabular-nums text-right space-y-0.5">
                  <div>
                    Strategy Total Return:{' '}
                    <strong
                      className={
                        backtestResult.totalNetReturnPct >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }
                    >
                      {fmtSigned(backtestResult.totalNetReturnPct, 2)}
                    </strong>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    NEPSE Benchmark: {fmtSigned(backtestResult.benchmarkTotalReturnPct, 2)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs font-mono tabular-nums border-t border-slate-100 dark:border-slate-800 pt-3">
                <div>
                  <div className="text-[11px] font-sans text-slate-500">Beat-NEPSE Win %</div>
                  <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                    {backtestResult.beatNepseWinRatePct.toFixed(1)}% ({backtestResult.totalTrades})
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Raw WR {backtestResult.winRatePct.toFixed(1)}%
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-slate-500">+5% Huge-Margin %</div>
                  <div className="font-semibold text-blue-600 dark:text-blue-400">
                    {backtestResult.hugeMarginBeatRatePct.toFixed(1)}%
                  </div>
                  <div className="text-[10px] text-slate-500">
                    PF {backtestResult.profitFactor !== null ? backtestResult.profitFactor.toFixed(2) : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-slate-500">Avg / Med Alpha</div>
                  <div
                    className={`font-semibold ${
                      backtestResult.avgAlphaVsNepsePct >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {fmtSigned(backtestResult.avgAlphaVsNepsePct, 2)} / {fmtSigned(backtestResult.medianAlphaVsNepsePct, 2)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Bench avg {fmtSigned(backtestResult.benchmarkAvgReturnPct, 2)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-slate-500">OOS Beat / Alpha</div>
                  <div className="font-semibold">
                    {backtestResult.outOfSampleStats.beatNepseWinRatePct.toFixed(0)}% /{' '}
                    {fmtSigned(backtestResult.outOfSampleStats.avgAlphaVsNepsePct, 2)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    IS Ret {fmtSigned(backtestResult.inSampleStats.totalNetReturnPct, 1)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-slate-500">SL / TP Hit %</div>
                  <div className="font-semibold">
                    {backtestResult.stopLossHitRatePct.toFixed(0)}% / {backtestResult.targetHitRatePct.toFixed(0)}%
                  </div>
                  <div className="text-[10px] text-slate-500">
                    False BO {backtestResult.falseBreakoutRatePct.toFixed(1)}%
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-slate-500">Avg Hold / Max DD</div>
                  <div className="font-semibold">
                    {backtestResult.avgHoldingDays.toFixed(1)}d / {backtestResult.maxDrawdownPct.toFixed(1)}%
                  </div>
                  {backtestResult.scaleOutLockApplied && (
                    <div className="text-[10px] text-emerald-600 dark:text-emerald-400">
                      T1 Lock {(backtestResult.scaleOutHitRatePct ?? 0).toFixed(0)}%
                    </div>
                  )}
                </div>
              </div>

              {/* NEPSE Uptrend Window Spotlight */}
              <div className="border border-slate-200 dark:border-slate-800 rounded p-3 bg-slate-50 dark:bg-slate-950 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    NEPSE Uptrend Windows Spotlight (Matched NEPSE Return &gt; 0%)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Isolates rising NEPSE windows so pure market beta is stripped out and true outperformance is measured.
                  </div>
                </div>
                <div className="flex flex-wrap gap-4 font-mono tabular-nums">
                  <div>
                    <span className="text-slate-500 block text-[10px] font-sans">Trades</span>
                    <strong>{backtestResult.uptrendWindowStats.trades}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[10px] font-sans">Beat-NEPSE WR</span>
                    <strong className="text-emerald-600 dark:text-emerald-400">
                      {backtestResult.uptrendWindowStats.beatNepseWinRatePct.toFixed(1)}%
                    </strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[10px] font-sans">+5% Huge Margin</span>
                    <strong className="text-blue-600 dark:text-blue-400">
                      {backtestResult.uptrendWindowStats.hugeMarginBeatRatePct.toFixed(1)}%
                    </strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[10px] font-sans">Stock Avg vs NEPSE Avg</span>
                    <strong>
                      {fmtSigned(backtestResult.uptrendWindowStats.avgNetReturnPct, 2)} vs{' '}
                      {fmtSigned(backtestResult.uptrendWindowStats.avgBenchmarkReturnPct, 2)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[10px] font-sans">Uptrend Alpha</span>
                    <strong
                      className={
                        backtestResult.uptrendWindowStats.avgAlphaVsNepsePct >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }
                    >
                      {fmtSigned(backtestResult.uptrendWindowStats.avgAlphaVsNepsePct, 2)}
                    </strong>
                  </div>
                </div>
              </div>

              {/* Regime Table */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs font-mono tabular-nums">
                {backtestResult.regimePerformance.map((reg) => (
                  <div
                    key={reg.regime}
                    className="border border-slate-200 dark:border-slate-800 rounded p-2.5 bg-slate-50 dark:bg-slate-950"
                  >
                    <div className="font-sans font-semibold text-slate-800 dark:text-slate-200">
                      {reg.regime} Regime ({reg.trades} trades)
                    </div>
                    <div className="mt-1 text-slate-600 dark:text-slate-300">
                      Beat-NEPSE {reg.beatNepseWinRatePct.toFixed(1)}% · Raw WR {reg.winRatePct.toFixed(1)}%
                    </div>
                    <div className="text-slate-500">
                      Alpha {fmtSigned(reg.avgAlphaVsNepsePct, 2)} · Net {fmtSigned(reg.avgNetReturnPct, 2)}
                    </div>
                  </div>
                ))}
              </div>

              {/* Recent Trade Audit Table with NEPSE Benchmark Comparison */}
              {backtestResult.trades.length > 0 && (
                <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800 pt-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2">
                    Recent Causal Trades vs Matched NEPSE Benchmark
                  </div>
                  <table className="w-full text-xs text-left">
                    <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-1.5 pr-2">Symbol</th>
                        <th className="py-1.5 px-2">Window</th>
                        <th className="py-1.5 px-2 text-right">Stock Net %</th>
                        <th className="py-1.5 px-2 text-right">NEPSE %</th>
                        <th className="py-1.5 px-2 text-right">Excess Alpha</th>
                        <th className="py-1.5 pl-2">Exit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                      {backtestResult.trades.slice(0, 15).map((tr, idx) => (
                        <tr key={`${tr.symbol}-${tr.entryDate}-${idx}`}>
                          <td className="py-1.5 pr-2 font-bold">
                            <button
                              type="button"
                              onClick={() => onInspectSymbol(tr.symbol)}
                              className="hover:text-blue-600"
                            >
                              {tr.symbol}
                            </button>
                          </td>
                          <td className="py-1.5 px-2 text-slate-500">
                            {tr.entryDate} → {tr.exitDate} ({tr.holdingDays}D)
                          </td>
                          <td
                            className={`py-1.5 px-2 text-right font-semibold ${
                              tr.netReturnPct >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {fmtSigned(tr.netReturnPct, 2)}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-500">
                            {fmtSigned(tr.nepseReturnPct, 2)}
                          </td>
                          <td
                            className={`py-1.5 px-2 text-right font-semibold ${
                              tr.hugeMarginBeat
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : tr.beatNepse
                                  ? 'text-blue-600 dark:text-blue-400'
                                  : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {fmtSigned(tr.alphaVsNepsePct, 2)}
                          </td>
                          <td className="py-1.5 pl-2 font-sans text-slate-600 dark:text-slate-300">
                            {tr.exitReason}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. Saved AI Daily Market Summary */}
      {subTab === 'ai_brief' && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Bot className="w-4 h-4 text-blue-500" />
                <span>Saved AI Daily Market Intelligence Brief</span>
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Persisted automatically in SQLite (`daily_ai_market_briefs`) each time a daily brief is generated.
              </p>
            </div>
            <button
              type="button"
              disabled={loadingAiReport}
              onClick={() => void onGenerateAiReport()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAiReport ? 'animate-spin' : ''}`} />
              <span>{loadingAiReport ? 'Generating...' : 'Generate & Save New Brief'}</span>
            </button>
          </div>

          {!aiReport ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              No AI Daily Brief saved yet. Click &quot;Generate &amp; Save New Brief&quot; to create and store today&apos;s market synthesis.
            </p>
          ) : (
            <div className="space-y-3 border-t border-slate-100 dark:border-slate-800 pt-3">
              <div className="text-xs font-mono text-slate-500">
                Session {aiReport.tradingDate} · Observed {aiReport.observedAt} · Mode [{aiReport.dataMode}]
              </div>
              <h5 className="text-base font-bold text-slate-900 dark:text-slate-100">{aiReport.headline}</h5>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">{aiReport.regimeSummary}</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {aiReport.sections.map((sec, idx) => (
                  <div
                    key={idx}
                    className="border border-slate-200 dark:border-slate-800 rounded p-3 bg-slate-50 dark:bg-slate-950 space-y-1"
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{sec.title}</div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{sec.body}</p>
                  </div>
                ))}
              </div>
              {aiReport.leadingStocks.length > 0 && (
                <div className="text-xs text-slate-600 dark:text-slate-300">
                  <strong>Leading Symbols:</strong>{' '}
                  {aiReport.leadingStocks.map((sym, i) => (
                    <React.Fragment key={sym}>
                      {i > 0 ? ' · ' : ''}
                      <button
                        type="button"
                        onClick={() => onInspectSymbol(sym)}
                        className="font-mono font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        {sym}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
