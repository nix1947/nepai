import React, { useMemo, useState } from 'react';
import {
  Activity,
  CandlestickChart,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Flame,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  TRADE_DESK_METHOD_LABELS,
  type TradeDeskMethodId,
  type TradeDeskRecommendation,
  type TradeDeskResponse,
} from '../../types/tradeDesk';

interface TodayTradeScriptsPanelProps {
  data: TradeDeskResponse | null;
  loading: boolean;
  error: string | null;
  lookbackDays: number;
  onLookbackChange: (days: number) => void;
  deployBudget: number;
  onDeployBudgetChange: (val: number) => void;
  onRefresh: (refreshLive: boolean) => void;
  onPaperBuy: (rec: TradeDeskRecommendation, overrideShares?: number) => Promise<void>;
  onAddHolding: (rec: TradeDeskRecommendation, overrideShares?: number) => void;
  onInspectSymbol: (symbol: string) => void;
  onInspectInAnalyzer: (symbol: string) => void;
  onOpenValuation: (symbol: string) => void;
}

type MethodFilter = 'all' | Exclude<TradeDeskMethodId, 'manual' | 'smart_deployer'>;

function fmtNpr(val: number | null | undefined, decimals = 0): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return val < 0 ? `-Rs ${abs}` : `Rs ${abs}`;
}

function fmtPct(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}%`;
}

export const TodayTradeScriptsPanel: React.FC<TodayTradeScriptsPanelProps> = ({
  data,
  loading,
  error,
  lookbackDays,
  onLookbackChange,
  deployBudget,
  onDeployBudgetChange,
  onRefresh,
  onPaperBuy,
  onAddHolding,
  onInspectSymbol,
  onInspectInAnalyzer,
  onOpenValuation,
}) => {
  const [methodFilter, setMethodFilter] = useState<MethodFilter>('all');
  const [minConfluence, setMinConfluence] = useState<number>(35);
  const [breakoutOnly, setBreakoutOnly] = useState<boolean>(false);
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const [buyingSymbol, setBuyingSymbol] = useState<string | null>(null);

  const scripts = useMemo(() => {
    if (!data) return [];
    const baseList =
      methodFilter === 'all'
        ? data.todaysTradingScripts
        : data.methodBreakdowns[methodFilter] ?? [];
    return baseList.filter((item) => {
      if (item.confluenceScore < minConfluence) return false;
      if (
        breakoutOnly &&
        !item.historyN.breakoutCleared &&
        (item.historyN.distToNHighPct ?? -99) < -2.5
      ) {
        return false;
      }
      return true;
    });
  }, [data, methodFilter, minConfluence, breakoutOnly]);

  // Winning-Position Spotlight Highlights
  const highlights = useMemo(() => {
    const pool = data?.todaysTradingScripts ?? [];
    if (pool.length === 0) return null;
    const topConfluence = pool[0];
    const topRvol = [...pool].sort((a, b) => b.live.rvolN - a.live.rvolN)[0];
    const bestRr = [...pool]
      .filter((s) => s.plan.netRr !== null)
      .sort((a, b) => (b.plan.netRr ?? 0) - (a.plan.netRr ?? 0))[0];
    const topVcpOrBreakout =
      pool.find((s) => s.historyN.breakoutCleared && s.historyN.vcpTightnessNote) ??
      pool.find((s) => s.historyN.breakoutCleared) ??
      pool.find((s) => s.historyN.vcpTightnessNote) ??
      null;
    const topFsEdge = [...pool]
      .filter((s) => s.floorSheetEdge.nas !== null)
      .sort((a, b) => (b.floorSheetEdge.nas ?? 0) - (a.floorSheetEdge.nas ?? 0))[0];

    return { topConfluence, topRvol, bestRr, topVcpOrBreakout, topFsEdge };
  }, [data]);

  const handleOneClickPaperBuy = async (rec: TradeDeskRecommendation) => {
    setBuyingSymbol(rec.symbol);
    try {
      await onPaperBuy(rec);
    } finally {
      setBuyingSymbol(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Market Regime & Sector Tailwind Header */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Zap className="w-4 h-4 text-amber-500 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Today&apos;s Winning Trade Scripts &mdash; Live + {lookbackDays}D Breakout &amp; Volume Confluence
              </h3>
              {data && (
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded border ${
                    data.marketRegime.label.includes('Risk-On')
                      ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                      : data.marketRegime.label.includes('Defensive')
                        ? 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300'
                        : 'border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {data.marketRegime.label}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Ranks NEPSE stocks combining intraday VWAP/momentum, {lookbackDays}-day high breakouts &amp; VCP tight coils, RSI/EMA alignment, Floor Sheet broker NAS, and Margin of Safety &mdash; auto-filtering circuit locks, lock-in overhangs, regulatory alerts, and blow-down quarters.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5">
              {[5, 10, 20, 30, 60].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => onLookbackChange(d)}
                  className={`px-2 py-1 rounded text-[11px] font-mono font-medium whitespace-nowrap ${
                    lookbackDays === d
                      ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {d}D
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-600 dark:text-slate-300">
              <span>Unit Budget</span>
              <input
                type="number"
                min={10000}
                step={10000}
                value={deployBudget}
                onChange={(e) => onDeployBudgetChange(Math.max(10000, Number(e.target.value) || 10000))}
                className="w-24 bg-transparent font-mono font-semibold text-right text-slate-900 dark:text-slate-100 focus:outline-none tabular-nums"
              />
            </label>

            <button
              type="button"
              onClick={() => onRefresh(true)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{loading ? 'Scanning…' : 'Sync Live + N-Day'}</span>
            </button>
          </div>
        </div>

        {/* Live Breadth + Leading Sectors Bar */}
        {data && (
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-[11px] text-slate-600 dark:text-slate-300">
            <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
              <span>
                Mode: <strong className="text-slate-900 dark:text-slate-100">{data.dataMode}</strong> ({data.tradingDate})
              </span>
              {data.marketRegime.nepseIndexValue !== null && (
                <span>
                  NEPSE{' '}
                  <strong className="text-slate-900 dark:text-slate-100">
                    {data.marketRegime.nepseIndexValue.toFixed(2)}
                  </strong>{' '}
                  <span
                    className={
                      (data.marketRegime.nepseChangePct ?? 0) >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }
                  >
                    {fmtPct(data.marketRegime.nepseChangePct, 2)}
                  </span>
                </span>
              )}
              <span>
                Breadth:{' '}
                <strong className="text-emerald-600 dark:text-emerald-400">{data.marketRegime.advancers}↑</strong>
                {' / '}
                <strong className="text-rose-600 dark:text-rose-400">{data.marketRegime.decliners}↓</strong>
                {' / '}
                <span>{data.marketRegime.unchanged}=</span>
              </span>
              <span>
                Turnover: <strong>Rs {data.marketRegime.totalTurnoverCr.toFixed(1)} Cr</strong>
              </span>
            </div>

            {data.marketRegime.topSectors.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="text-slate-400">Rotating In:</span>
                {data.marketRegime.topSectors.slice(0, 3).map((sec) => (
                  <span
                    key={sec.sector}
                    className="font-mono tabular-nums text-slate-700 dark:text-slate-200"
                  >
                    {sec.sector}{' '}
                    <span
                      className={
                        sec.avgChangePct >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }
                    >
                      {fmtPct(sec.avgChangePct)}
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Winning-Position Alpha Highlights */}
      {highlights && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>#1 Confluence Leader</span>
              <Sparkles className="w-3.5 h-3.5 text-blue-500" />
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <button
                type="button"
                onClick={() => onInspectSymbol(highlights.topConfluence.symbol)}
                className="font-mono font-bold text-base text-blue-600 dark:text-blue-400 hover:underline"
              >
                {highlights.topConfluence.symbol}
              </button>
              <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {highlights.topConfluence.confluenceScore.toFixed(0)}/100
              </span>
            </div>
            <div className="mt-1 text-[11px] text-slate-500 truncate">
              {highlights.topConfluence.setupLabel} · Net {highlights.topConfluence.plan.netRr ?? '—'}R
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>Volume Expansion ({lookbackDays}D)</span>
              <Flame className="w-3.5 h-3.5 text-amber-500" />
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <button
                type="button"
                onClick={() => onInspectSymbol(highlights.topRvol.symbol)}
                className="font-mono font-bold text-base text-blue-600 dark:text-blue-400 hover:underline"
              >
                {highlights.topRvol.symbol}
              </button>
              <span className="font-mono font-bold tabular-nums text-amber-600 dark:text-amber-400">
                {highlights.topRvol.live.rvolN.toFixed(2)}x RVOL
              </span>
            </div>
            <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
              {fmtPct(highlights.topRvol.live.changePct)} · Rs {highlights.topRvol.live.turnoverCr.toFixed(2)} Cr
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>Cleanest Breakout / VCP</span>
              <TrendingUp className="w-3.5 h-3.5 text-emerald-500" />
            </div>
            {highlights.topVcpOrBreakout ? (
              <>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onInspectSymbol(highlights.topVcpOrBreakout!.symbol)}
                    className="font-mono font-bold text-base text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    {highlights.topVcpOrBreakout.symbol}
                  </button>
                  <span className="font-mono text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                    {highlights.topVcpOrBreakout.historyN.breakoutCleared ? `${lookbackDays}D HIGH CLEARED` : 'VCP COIL'}
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-500 truncate">
                  {highlights.topVcpOrBreakout.historyN.vcpTightnessNote ||
                    `Above ${lookbackDays}D high Rs ${highlights.topVcpOrBreakout.historyN.prevNDayHigh ?? '—'}`}
                </div>
              </>
            ) : (
              <div className="mt-2 text-[11px] text-slate-400">No clean breakout coil detected today</div>
            )}
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>{highlights.topFsEdge ? 'Floor Sheet NAS Edge' : 'Best After-Fee R:R'}</span>
              <Activity className="w-3.5 h-3.5 text-emerald-500" />
            </div>
            {highlights.topFsEdge ? (
              <>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onInspectSymbol(highlights.topFsEdge!.symbol)}
                    className="font-mono font-bold text-base text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    {highlights.topFsEdge.symbol}
                  </button>
                  <span className="font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                    NAS {highlights.topFsEdge.floorSheetEdge.nas?.toFixed(0)}
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                  BSI {highlights.topFsEdge.floorSheetEdge.bsi?.toFixed(0)} · Top5 +{highlights.topFsEdge.floorSheetEdge.netTop5FlowCr?.toFixed(2)} Cr
                </div>
              </>
            ) : highlights.bestRr ? (
              <>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onInspectSymbol(highlights.bestRr!.symbol)}
                    className="font-mono font-bold text-base text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    {highlights.bestRr.symbol}
                  </button>
                  <span className="font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {highlights.bestRr.plan.netRr?.toFixed(2)}R Net
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                  SL Rs {highlights.bestRr.plan.stopLoss} → T1 Rs {highlights.bestRr.plan.target1}
                </div>
              </>
            ) : (
              <div className="mt-2 text-[11px] text-slate-400">—</div>
            )}
          </div>
        </div>
      )}

      {/* Method Lens & Signal Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {(
            [
              { id: 'all', label: `All Top Scripts (${data?.todaysTradingScripts.length ?? 0})` },
              {
                id: 'breakout_momentum',
                label: `${TRADE_DESK_METHOD_LABELS.breakout_momentum} (${data?.methodBreakdowns.breakout_momentum.length ?? 0})`,
              },
              {
                id: 'fundamental_breakout',
                label: `${TRADE_DESK_METHOD_LABELS.fundamental_breakout} (${data?.methodBreakdowns.fundamental_breakout.length ?? 0})`,
              },
              {
                id: 'pullback_vwap',
                label: `${TRADE_DESK_METHOD_LABELS.pullback_vwap} (${data?.methodBreakdowns.pullback_vwap.length ?? 0})`,
              },
              {
                id: 'qtr_blowup_live',
                label: `${TRADE_DESK_METHOD_LABELS.qtr_blowup_live} (${data?.methodBreakdowns.qtr_blowup_live.length ?? 0})`,
              },
            ] as Array<{ id: MethodFilter; label: string }>
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setMethodFilter(f.id)}
              className={`px-2.5 py-1.5 rounded-md border text-[11px] font-medium whitespace-nowrap transition-colors ${
                methodFilter === f.id
                  ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
          <label className="inline-flex items-center gap-1.5">
            <span>Min Score</span>
            <select
              value={minConfluence}
              onChange={(e) => setMinConfluence(Number(e.target.value))}
              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]"
            >
              <option value={0}>All</option>
              <option value={35}>&ge; 35</option>
              <option value={50}>&ge; 50</option>
              <option value={65}>&ge; 65</option>
            </select>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={breakoutOnly}
              onChange={(e) => setBreakoutOnly(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            <span>Breakout / Near {lookbackDays}D High Only</span>
          </label>
        </div>
      </div>

      {/* Main Actionable Trade Scripts Table */}
      {loading && !data ? (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
          Fusing live NEPSE tape, {lookbackDays}-day OHLCV breakouts, technicals, and fundamentals…
        </div>
      ) : scripts.length === 0 ? (
        <div className="border border-dashed border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500">
          No scripts match the active method lens and confluence filter right now. Try lowering Min Score or selecting &ldquo;All Top Scripts&rdquo;.
        </div>
      ) : (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/60">
                  <th className="py-2.5 px-3 font-medium">Script &amp; Method</th>
                  <th className="py-2.5 px-3 font-medium">4-Pillar Confluence</th>
                  <th className="py-2.5 px-3 font-medium text-right">LTP / %Chg / VWAP</th>
                  <th className="py-2.5 px-3 font-medium text-right">RVOL &amp; {lookbackDays}D Breakout</th>
                  <th className="py-2.5 px-3 font-medium text-right">Tech &amp; Fundamental</th>
                  <th className="py-2.5 px-3 font-medium text-right">Entry / SL / Targets</th>
                  <th className="py-2.5 px-3 font-medium text-right">Size &amp; 1-Click Trade</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {scripts.map((rec) => {
                  const isOpen = expandedSymbol === rec.symbol;
                  const isBuying = buyingSymbol === rec.symbol;
                  return (
                    <React.Fragment key={`${rec.methodId}-${rec.symbol}`}>
                      <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 align-top">
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onInspectSymbol(rec.symbol)}
                              className="font-mono font-bold text-blue-600 dark:text-blue-400 hover:underline"
                            >
                              {rec.symbol}
                            </button>
                            {rec.historyN.breakoutCleared && (
                              <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900">
                                BREAKOUT
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-medium text-slate-700 dark:text-slate-200 truncate max-w-[190px]">
                            {rec.methodLabel}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate max-w-[190px]">
                            {rec.sector} · {rec.setupLabel}
                          </div>
                        </td>

                        <td className="py-2.5 px-3 min-w-[155px]">
                          <div className="flex items-center justify-between font-mono tabular-nums">
                            <span
                              className={`font-bold text-sm ${
                                rec.confluenceScore >= 65
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : rec.confluenceScore >= 50
                                    ? 'text-blue-600 dark:text-blue-400'
                                    : 'text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              {rec.confluenceScore.toFixed(0)}/100
                            </span>
                            <button
                              type="button"
                              onClick={() => setExpandedSymbol(isOpen ? null : rec.symbol)}
                              className="text-[10px] text-slate-500 hover:text-blue-600 inline-flex items-center gap-0.5"
                            >
                              <span>Why</span>
                              {isOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                            </button>
                          </div>
                          <div className="grid grid-cols-4 gap-1 mt-1.5">
                            {[
                              { lbl: 'L', val: rec.pillars.liveMomentumPts, cls: 'bg-blue-500' },
                              { lbl: 'V', val: rec.pillars.breakoutVolumePts, cls: 'bg-amber-500' },
                              { lbl: 'T', val: rec.pillars.technicalPts, cls: 'bg-cyan-500' },
                              { lbl: 'F', val: rec.pillars.fundamentalPts, cls: 'bg-emerald-500' },
                            ].map((p) => (
                              <div key={p.lbl} title={`${p.lbl}: ${p.val}/25`}>
                                <div className="h-1.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                  <div
                                    className={`h-full ${p.cls}`}
                                    style={{ width: `${Math.min(100, (p.val / 25) * 100)}%` }}
                                  />
                                </div>
                                <div className="text-[9px] font-mono text-slate-400 text-center mt-0.5">
                                  {p.lbl} {p.val.toFixed(0)}
                                </div>
                              </div>
                            ))}
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            Rs {rec.live.ltp.toFixed(1)}
                          </div>
                          <div
                            className={`text-[11px] font-medium ${
                              rec.live.changePct >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {fmtPct(rec.live.changePct)}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            VWAP {rec.live.vwapSpreadPct !== null ? fmtPct(rec.live.vwapSpreadPct) : '—'} · Cls {rec.live.closePosPct.toFixed(0)}%
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          <div className="font-semibold text-amber-600 dark:text-amber-400">
                            {rec.live.rvolN.toFixed(2)}x RVOL
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-300">
                            {rec.historyN.distToNHighPct !== null
                              ? `${fmtPct(rec.historyN.distToNHighPct)} vs ${lookbackDays}DH`
                              : `${lookbackDays}DR ${fmtPct(rec.historyN.returnNDaysPct)}`}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            Turn {rec.live.turnoverCr.toFixed(2)} Cr
                            {rec.floorSheetEdge.nas !== null ? ` · NAS ${rec.floorSheetEdge.nas.toFixed(0)}` : ''}
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          <div>
                            RSI {rec.technical.rsi14 !== null ? rec.technical.rsi14.toFixed(0) : '—'}
                            {' · '}
                            {rec.technical.aboveEma20 ? '>EMA20' : '<EMA20'}
                          </div>
                          <div
                            className={`text-[11px] ${
                              (rec.fundamental.marginOfSafetyPct ?? 0) >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-slate-500'
                            }`}
                          >
                            {rec.fundamental.hasData
                              ? `MOS ${fmtPct(rec.fundamental.marginOfSafetyPct, 0)}`
                              : 'Price Action Only'}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            Qtr: {rec.fundamental.comingQuarterDirection}
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          <div className="text-slate-900 dark:text-slate-100">
                            E {rec.plan.entryZoneLow.toFixed(0)}–{rec.plan.entryZoneHigh.toFixed(0)}
                          </div>
                          <div className="text-[11px]">
                            <span className="text-rose-600 dark:text-rose-400">SL {rec.plan.stopLoss}</span>
                            {' · '}
                            <span className="text-emerald-600 dark:text-emerald-400">T1 {rec.plan.target1}</span>
                          </div>
                          <div className="text-[10px] text-slate-500">
                            T2 {rec.plan.target2} · Net{' '}
                            <strong className="text-slate-700 dark:text-slate-200">
                              {rec.plan.netRr !== null ? `${rec.plan.netRr.toFixed(2)}R` : '—'}
                            </strong>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-right">
                          <div className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300 mb-1">
                            {rec.plan.suggestedShares} kitta · {fmtNpr(rec.plan.allocatedCapitalNpr)}
                          </div>
                          <div className="inline-flex items-center gap-1 justify-end">
                            <button
                              type="button"
                              disabled={isBuying}
                              onClick={() => void handleOneClickPaperBuy(rec)}
                              className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-medium whitespace-nowrap"
                              title={`1-Click Paper Buy tagged as ${rec.methodLabel}`}
                            >
                              {isBuying ? 'Buying…' : 'Paper Buy'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onAddHolding(rec)}
                              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                              title="Add to MeroShare Holdings"
                            >
                              <Plus className="w-3 h-3 inline mr-0.5" />
                              Hold
                            </button>
                            <button
                              type="button"
                              onClick={() => onInspectInAnalyzer(rec.symbol)}
                              className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-blue-600"
                              title="Open in Auto Analyzer"
                            >
                              <Crosshair className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenValuation(rec.symbol)}
                              className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-blue-600"
                              title="Open Valuation Dossier"
                            >
                              <CandlestickChart className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>

                      {isOpen && (
                        <tr className="bg-slate-50/80 dark:bg-slate-950/60">
                          <td colSpan={7} className="px-4 py-3 text-xs space-y-2">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div>
                                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 mb-1">
                                  Winning Position Evidence ({rec.symbol})
                                </div>
                                <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-slate-600 dark:text-slate-300">
                                  {rec.reasons.map((r, i) => (
                                    <li key={i}>{r}</li>
                                  ))}
                                  <li>
                                    Expected Profit @ T1: <strong className="font-mono">{fmtNpr(rec.plan.expectedProfitAtT1Npr)}</strong> · Max Risk @ SL: <strong className="font-mono">{fmtNpr(rec.plan.maxRiskAtSlNpr)}</strong>
                                  </li>
                                </ul>
                              </div>
                              <div>
                                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 mb-1">
                                  Risk Guardrails &amp; Key Levels
                                </div>
                                <div className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300 space-y-0.5">
                                  <div>
                                    {lookbackDays}D High: Rs {rec.historyN.prevNDayHigh ?? '—'} · {lookbackDays}D Low: Rs {rec.historyN.prevNDayLow ?? '—'} · Support: Rs {rec.technical.nearestSupport ?? '—'} · Res: Rs {rec.technical.nearestResistance ?? '—'}
                                  </div>
                                  <div>
                                    ATR(14): Rs {rec.technical.atr14 ?? '—'} ({rec.technical.atrPct ?? '—'}%) · Win Days: {rec.historyN.upDaysCount}/{rec.historyN.samples} ({rec.historyN.winDayPct ?? '—'}%)
                                  </div>
                                  {rec.riskNotes.length > 0 && (
                                    <div className="text-amber-600 dark:text-amber-400 font-sans pt-0.5">
                                      Watch: {rec.riskNotes.join(' ')}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data && data.limitations.length > 0 && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Note: {data.limitations.join(' ')}
        </p>
      )}
    </div>
  );
};
