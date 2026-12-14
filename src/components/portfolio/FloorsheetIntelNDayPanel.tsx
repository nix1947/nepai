import React, { useMemo, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Layers,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  Users,
} from 'lucide-react';
import type {
  BrokerIntelligentInsight,
  NDayFloorsheetResponse,
  NDayFloorsheetSymbolIntel,
} from '../../types/tradeDeskIntel';

interface FloorsheetIntelNDayPanelProps {
  data: NDayFloorsheetResponse | null;
  loading: boolean;
  error: string | null;
  windowDays: number;
  onWindowDaysChange: (days: number) => void;
  onRefresh: () => void;
  onInspectSymbol: (symbol: string) => void;
  onOpenRiskModal: (symbol: string) => void;
}

type FsSubTab = 'accumulation' | 'distribution' | 'brokers' | 'insights' | 'all_symbols';
type InsightFilter = 'ALL' | BrokerIntelligentInsight['category'];
type FundamentalFilter = 'ALL' | 'YES' | 'NO';
type SortMode =
  | 'accum_score'
  | 'pct_float'
  | 'pct_paid_up'
  | 'net_flow'
  | 'total_volume'
  | 'dist_score';

function fmtShares(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'Unverified';
  return Math.round(val).toLocaleString('en-US');
}

function fmtSharePct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'Unverified';
  return `${val >= 0 ? '+' : ''}${val.toFixed(3)}%`;
}

export const FloorsheetIntelNDayPanel: React.FC<FloorsheetIntelNDayPanelProps> = ({
  data,
  loading,
  error,
  windowDays,
  onWindowDaysChange,
  onRefresh,
  onInspectSymbol,
  onOpenRiskModal,
}) => {
  const [subTab, setSubTab] = useState<FsSubTab>('all_symbols');
  const [search, setSearch] = useState('');
  const [insightFilter, setInsightFilter] = useState<InsightFilter>('ALL');
  const [fundamentalFilter, setFundamentalFilter] = useState<FundamentalFilter>('ALL');
  const [minFloatPct, setMinFloatPct] = useState<number>(0);
  const [sortMode, setSortMode] = useState<SortMode>('pct_float');
  const [showQuadrant, setShowQuadrant] = useState<boolean>(true);
  const [expandedBrokerSym, setExpandedBrokerSym] = useState<string | null>(null);
  const [hoveredSymbol, setHoveredSymbol] = useState<NDayFloorsheetSymbolIntel | null>(null);

  const filteredSymbols = useMemo(() => {
    const base =
      subTab === 'accumulation'
        ? data?.topAccumulation ?? []
        : subTab === 'distribution'
          ? data?.stealthDistributionAlerts ?? []
          : data?.symbols ?? [];

    const q = search.trim().toUpperCase();
    const brokerQuery = q.startsWith('#') ? q.slice(1) : /^\d+$/.test(q) ? q : '';

    const list = base.filter((s) => {
      if (fundamentalFilter === 'YES' && !s.hasFundamentalData) return false;
      if (fundamentalFilter === 'NO' && s.hasFundamentalData) return false;
      if (minFloatPct > 0 && (s.topAccumPctOfFloat ?? 0) < minFloatPct) return false;
      if (
        insightFilter !== 'ALL' &&
        !s.intelligentInsights.some((ins) => ins.category === insightFilter)
      ) {
        return false;
      }
      if (!q) return true;
      if (brokerQuery) {
        const hitBroker =
          s.brokerNetLedger.some((b) => b.brokerId === brokerQuery) ||
          s.topDistributingBrokers.some((b) => b.brokerId === brokerQuery) ||
          s.repeatedBuyers.some((b) => b.brokerId === brokerQuery);
        if (hitBroker) return true;
      }
      return (
        s.symbol.includes(q) ||
        s.companyName.toUpperCase().includes(q) ||
        s.sector.toUpperCase().includes(q)
      );
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      switch (sortMode) {
        case 'pct_float':
          return (
            (b.topAccumPctOfFloat ?? -999) - (a.topAccumPctOfFloat ?? -999) ||
            b.accumulationScore - a.accumulationScore
          );
        case 'pct_paid_up':
          return (
            (b.topAccumPctOfPaidUp ?? -999) - (a.topAccumPctOfPaidUp ?? -999) ||
            b.accumulationScore - a.accumulationScore
          );
        case 'net_flow':
          return b.netTop5FlowCr - a.netTop5FlowCr || b.accumulationScore - a.accumulationScore;
        case 'total_volume':
          return b.cumulativeBuyQty - a.cumulativeBuyQty;
        case 'dist_score':
          return b.distributionScore - a.distributionScore;
        case 'accum_score':
        default:
          return (
            b.accumulationScore - a.accumulationScore ||
            (b.topAccumPctOfFloat ?? -999) - (a.topAccumPctOfFloat ?? -999)
          );
      }
    });
    return sorted;
  }, [data, subTab, search, fundamentalFilter, minFloatPct, insightFilter, sortMode]);

  // Data points for interactive SVG Float Absorption vs N-Day Return Quadrant
  const quadrantPoints = useMemo(() => {
    const syms = (data?.symbols ?? []).filter(
      (s) => s.totalTurnoverCr >= 0.25 && s.priceChangeWindowPct !== null
    );
    const withFloat = syms.filter((s) => s.topAccumPctOfFloat !== null && s.topAccumPctOfFloat > 0);
    const useFloatAxis = withFloat.length >= 4;
    const pool = (useFloatAxis ? withFloat : syms).slice(0, 75);
    const maxX = useFloatAxis
      ? Math.max(2.0, ...pool.map((s) => s.topAccumPctOfFloat ?? 0))
      : 100;
    const minY = Math.min(-6, ...pool.map((s) => s.priceChangeWindowPct ?? 0));
    const maxY = Math.max(8, ...pool.map((s) => s.priceChangeWindowPct ?? 0));
    return { pool, useFloatAxis, maxX, minY, maxY };
  }, [data]);

  const stats = data?.summaryStats;

  return (
    <div className="space-y-4">
      {/* Header & N-Day Selector */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 max-w-3xl">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Layers className="w-4 h-4 text-blue-500 shrink-0" />
              <span>N-Day Broker Volume, Float Absorption &amp; Smart-Money Intelligence</span>
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {data?.dataCoverageNote ?? 'Analyzing historical archived floorsheet broker contracts...'}
            </p>
            {data?.provenanceNote && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                <strong className="text-slate-700 dark:text-slate-300">Estimated vs Verified:</strong>{' '}
                {data.provenanceNote}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {[5, 8, 10, 20, 30, 60].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onWindowDaysChange(d)}
                className={`px-2.5 py-1 rounded border font-mono whitespace-nowrap shrink-0 ${
                  windowDays === d
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {d}D
              </button>
            ))}
            <button
              type="button"
              disabled={loading}
              onClick={onRefresh}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        {stats && (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
            <div>
              <div className="text-[11px] text-slate-500">Tracked Scrips</div>
              <div className="font-mono font-bold text-sm text-slate-900 dark:text-slate-100 tabular-nums">
                {stats.symbolsAnalyzed}
              </div>
              <div className="text-[11px] font-mono text-slate-500">
                {stats.withVerifiedFloat} verified float
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Fundamental Data</div>
              <div className="font-mono font-bold text-sm tabular-nums text-emerald-600 dark:text-emerald-400">
                {stats.withFundamentalData} Yes{' '}
                <span className="text-slate-400 font-normal">/</span>{' '}
                <span className="text-amber-600 dark:text-amber-400">
                  {stats.withoutFundamentalData} No
                </span>
              </div>
              <div className="text-[11px] text-slate-500">Statement coverage</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Unusual Accum</div>
              <div className="font-mono font-bold text-sm text-blue-600 dark:text-blue-400 tabular-nums">
                {stats.unusualAccumulationCount}
              </div>
              <div className="text-[11px] text-slate-500">High buy share / float</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Smart-Money Cluster</div>
              <div className="font-mono font-bold text-sm text-emerald-600 dark:text-emerald-400 tabular-nums">
                {stats.smartMoneyCount}
              </div>
              <div className="text-[11px] text-slate-500">Repeat net-buy days</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Distribution Alerts</div>
              <div className="font-mono font-bold text-sm text-rose-600 dark:text-rose-400 tabular-nums">
                {stats.distributionAlertCount}
              </div>
              <div className="text-[11px] text-slate-500">Supply / stealth selling</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Breakout Coils</div>
              <div className="font-mono font-bold text-sm text-indigo-600 dark:text-indigo-400 tabular-nums">
                {stats.breakoutCandidateCount}
              </div>
              <div className="text-[11px] text-slate-500">Near broker accum cost</div>
            </div>
          </div>
        )}

        {/* Primary Sub-Tabs + Visualization Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap gap-1.5 text-xs">
            {(
              [
                {
                  id: 'all_symbols',
                  label: `All Symbols (${data?.symbols.length ?? 0})`,
                  icon: Layers,
                },
                {
                  id: 'accumulation',
                  label: `Consistent Accum (${data?.topAccumulation.length ?? 0})`,
                  icon: TrendingUp,
                },
                {
                  id: 'brokers',
                  label: `Broker Volume Leaderboard (${data?.topBrokers.length ?? 0})`,
                  icon: Users,
                },
                {
                  id: 'insights',
                  label: `Smart-Money Radar (${data?.marketInsights.length ?? 0})`,
                  icon: Sparkles,
                },
                {
                  id: 'distribution',
                  label: `Distribution Alerts (${data?.stealthDistributionAlerts.length ?? 0})`,
                  icon: ShieldAlert,
                },
              ] as Array<{
                id: FsSubTab;
                label: string;
                icon: React.ComponentType<{ className?: string }>;
              }>
            ).map((t) => {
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

          <button
            type="button"
            onClick={() => setShowQuadrant((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Activity className="w-3.5 h-3.5 text-blue-500" />
            <span>{showQuadrant ? 'Hide Float Quadrant' : 'Show Float Quadrant'}</span>
          </button>
        </div>

        {/* Multi-Dimensional Filters for Symbol Views */}
        {subTab !== 'brokers' && subTab !== 'insights' && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Ticker, sector, or #broker (e.g. 58)"
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs w-56"
            />

            <select
              value={insightFilter}
              onChange={(e) => setInsightFilter(e.target.value as InsightFilter)}
              aria-label="Filter by intelligent insight"
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
            >
              <option value="ALL">All Signals</option>
              <option value="Unusual Accumulation">Unusual Accumulation</option>
              <option value="Smart-Money Activity">Smart-Money Activity</option>
              <option value="Breakout Opportunity">Breakout Opportunity</option>
              <option value="Distribution Pattern">Distribution Pattern</option>
            </select>

            <div className="inline-flex rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5 font-mono">
              {(
                [
                  { id: 'ALL', label: 'Fund: All' },
                  { id: 'YES', label: 'Fund: Yes' },
                  { id: 'NO', label: 'Fund: No' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFundamentalFilter(f.id)}
                  className={`px-2 py-0.5 rounded text-[11px] whitespace-nowrap ${
                    fundamentalFilter === f.id
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <select
              value={minFloatPct}
              onChange={(e) => setMinFloatPct(Number(e.target.value))}
              aria-label="Minimum percent of floated shares"
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono"
            >
              <option value={0}>Any % Float</option>
              <option value={0.25}>&gt;= 0.25% Float</option>
              <option value={0.5}>&gt;= 0.50% Float</option>
              <option value={1}>&gt;= 1.00% Float</option>
            </select>

            <select
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              aria-label="Sort stocks by"
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
            >
              <option value="pct_float">Sort: % of Float Absorbed</option>
              <option value="pct_paid_up">Sort: % of Paid-Up Capital</option>
              <option value="accum_score">Sort: Accumulation Score</option>
              <option value="net_flow">Sort: Net Top-5 Flow (Cr)</option>
              <option value="total_volume">Sort: Cumulative Volume</option>
              <option value="dist_score">Sort: Distribution Risk</option>
            </select>

            {(search || insightFilter !== 'ALL' || fundamentalFilter !== 'ALL' || minFloatPct > 0) && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setInsightFilter('ALL');
                  setFundamentalFilter('ALL');
                  setMinFloatPct(0);
                }}
                className="text-blue-600 dark:text-blue-400 hover:underline px-1.5"
              >
                Reset
              </button>
            )}
          </div>
        )}
      </div>

      {/* Surprise Visualization: Float Absorption vs N-Day Return Quadrant */}
      {showQuadrant && quadrantPoints.pool.length > 0 && subTab !== 'brokers' && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                Broker Float Absorption vs Price Divergence Quadrant
              </span>
              <span className="ml-2 text-slate-500">
                ({quadrantPoints.useFloatAxis ? 'X: Top Buyers Net % of Public Float' : 'X: Accumulation Score'} vs Y: {windowDays}D Price Change %)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono">
              <span className="text-emerald-600 dark:text-emerald-400">● Fund: Yes + Accum</span>
              <span className="text-blue-600 dark:text-blue-400">● Fund: No + Accum</span>
              <span className="text-rose-600 dark:text-rose-400">● Distribution Alert</span>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-4 gap-4 items-center">
            <div className="lg:col-span-3">
              <svg
                viewBox="0 0 640 210"
                className="w-full h-52 bg-slate-50/70 dark:bg-slate-950/60 rounded border border-slate-100 dark:border-slate-800"
                role="img"
                aria-label="Broker float absorption versus price change scatter chart"
              >
                {/* Zero return horizontal axis & median vertical threshold */}
                {(() => {
                  const padL = 46;
                  const padR = 22;
                  const padT = 18;
                  const padB = 26;
                  const W = 640 - padL - padR;
                  const H = 210 - padT - padB;
                  const { minY, maxY, maxX, useFloatAxis } = quadrantPoints;
                  const spanY = Math.max(1, maxY - minY);
                  const y0 = padT + ((maxY - 0) / spanY) * H;
                  const xMidVal = useFloatAxis ? Math.min(maxX * 0.4, 0.5) : 55;
                  const xMid = padL + (xMidVal / maxX) * W;

                  return (
                    <>
                      <line
                        x1={padL}
                        y1={y0}
                        x2={padL + W}
                        y2={y0}
                        stroke="currentColor"
                        className="text-slate-300 dark:text-slate-700"
                        strokeDasharray="3 3"
                      />
                      <line
                        x1={xMid}
                        y1={padT}
                        x2={xMid}
                        y2={padT + H}
                        stroke="currentColor"
                        className="text-slate-300 dark:text-slate-700"
                        strokeDasharray="3 3"
                      />
                      <text
                        x={padL + W - 4}
                        y={padT + 11}
                        textAnchor="end"
                        className="fill-emerald-600 dark:fill-emerald-400 text-[9px] font-mono"
                      >
                        Accum + Expansion
                      </text>
                      <text
                        x={padL + W - 4}
                        y={padT + H - 5}
                        textAnchor="end"
                        className="fill-blue-600 dark:fill-blue-400 text-[9px] font-mono"
                      >
                        Pre-Breakout Stealth Coil
                      </text>
                      <text
                        x={padL + 4}
                        y={padT + 11}
                        className="fill-rose-500 text-[9px] font-mono"
                      >
                        Price Up / Weak Absorption
                      </text>
                      <text x={8} y={y0 + 3} className="fill-slate-400 text-[9px] font-mono">
                        0%
                      </text>
                      <text
                        x={xMid}
                        y={padT + H + 15}
                        textAnchor="middle"
                        className="fill-slate-400 text-[9px] font-mono"
                      >
                        {useFloatAxis ? `${xMidVal.toFixed(2)}% Float` : 'Accum 55'}
                      </text>

                      {quadrantPoints.pool.map((s) => {
                        const xRaw = useFloatAxis ? s.topAccumPctOfFloat ?? 0 : s.accumulationScore;
                        const x = padL + Math.min(1, Math.max(0, xRaw / maxX)) * W;
                        const y = padT + ((maxY - (s.priceChangeWindowPct ?? 0)) / spanY) * H;
                        const fill = s.stealthDistributionWarning
                          ? '#e11d48'
                          : s.hasFundamentalData
                            ? '#059669'
                            : '#2563eb';
                        const radius = Math.min(8, Math.max(3.5, Math.sqrt(Math.max(0.2, s.totalTurnoverCr)) * 1.9));
                        const isHovered = hoveredSymbol?.symbol === s.symbol;
                        return (
                          <g
                            key={`q-${s.symbol}`}
                            className="cursor-pointer"
                            onMouseEnter={() => setHoveredSymbol(s)}
                            onClick={() => onOpenRiskModal(s.symbol)}
                          >
                            <circle
                              cx={x}
                              cy={y}
                              r={isHovered ? radius + 2 : radius}
                              fill={fill}
                              fillOpacity={isHovered ? 0.95 : 0.72}
                              stroke={isHovered ? '#0f172a' : '#ffffff'}
                              strokeWidth={isHovered ? 1.5 : 0.8}
                            >
                              <title>
                                {`${s.symbol}: ${s.topAccumPctOfFloat !== null ? `${s.topAccumPctOfFloat.toFixed(2)}% float absorbed` : `Accum ${s.accumulationScore}`}, Win Chg ${s.priceChangeWindowPct?.toFixed(1)}%, Fund ${s.hasFundamentalData ? 'Yes' : 'No'}`}
                              </title>
                            </circle>
                            {(xRaw >= xMidVal || isHovered) && (
                              <text
                                x={x + radius + 3}
                                y={y + 3}
                                className="fill-slate-700 dark:fill-slate-300 text-[9px] font-mono font-semibold"
                              >
                                {s.symbol}
                              </text>
                            )}
                          </g>
                        );
                      })}
                    </>
                  );
                })()}
              </svg>
            </div>

            <div className="text-xs space-y-2 border-l border-slate-100 dark:border-slate-800 pl-3">
              {hoveredSymbol ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-sm text-slate-900 dark:text-slate-100">
                      {hoveredSymbol.symbol}
                    </span>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        hoveredSymbol.hasFundamentalData
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      Fund: {hoveredSymbol.hasFundamentalData ? 'Yes' : 'No'}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">{hoveredSymbol.companyName}</div>
                  <div className="font-mono tabular-nums space-y-0.5 text-[11px] text-slate-700 dark:text-slate-200">
                    <div>
                      Float Absorbed: <strong>{fmtSharePct(hoveredSymbol.topAccumPctOfFloat)}</strong>
                    </div>
                    <div>
                      Paid-Up Capital: <strong>{fmtSharePct(hoveredSymbol.topAccumPctOfPaidUp)}</strong>
                    </div>
                    <div>
                      Window Chg:{' '}
                      <strong>
                        {hoveredSymbol.priceChangeWindowPct !== null
                          ? `${hoveredSymbol.priceChangeWindowPct >= 0 ? '+' : ''}${hoveredSymbol.priceChangeWindowPct.toFixed(1)}%`
                          : '—'}
                      </strong>
                    </div>
                    <div>
                      Lead Buyer:{' '}
                      <strong>
                        {hoveredSymbol.leadAccumBrokerId ? `#${hoveredSymbol.leadAccumBrokerId}` : '—'}
                      </strong>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onOpenRiskModal(hoveredSymbol.symbol)}
                      className="px-2.5 py-1 rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-[11px] font-medium"
                    >
                      Risk &amp; News
                    </button>
                    <button
                      type="button"
                      onClick={() => setSearch(hoveredSymbol.symbol)}
                      className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px]"
                    >
                      Filter
                    </button>
                  </div>
                </>
              ) : (
                <div className="text-slate-500 dark:text-slate-400 leading-relaxed">
                  Hover any bubble to preview broker float absorption &amp; fundamental coverage, or click to inspect Risk &amp; News.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 rounded-lg p-3 text-xs">
          {error}
        </div>
      )}

      {/* VIEW 1: Broker Volume Leaderboard */}
      {subTab === 'brokers' && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3">Broker</th>
                <th className="py-2.5 px-3 text-right">Buy Vol (Sh)</th>
                <th className="py-2.5 px-3 text-right">Sell Vol (Sh)</th>
                <th className="py-2.5 px-3 text-right">Net Vol (Sh)</th>
                <th className="py-2.5 px-3 text-right">Buy (Cr)</th>
                <th className="py-2.5 px-3 text-right">Sell (Cr)</th>
                <th className="py-2.5 px-3 text-right">Net Flow (Cr)</th>
                <th className="py-2.5 px-3 text-right">Net Days</th>
                <th className="py-2.5 px-3">Top Accumulated Scrips (Est. Flow &amp; % Float)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
              {(data?.topBrokers ?? []).map((b) => (
                <tr key={b.brokerId} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                  <td className="py-2 px-3 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => {
                        setSearch(`#${b.brokerId}`);
                        setSubTab('all_symbols');
                      }}
                      className="text-blue-600 dark:text-blue-400 hover:underline"
                      title="Filter stocks accumulated by this broker"
                    >
                      Broker #{b.brokerId}
                    </button>
                  </td>
                  <td className="py-2 px-3 text-right">{b.buyQty.toLocaleString()}</td>
                  <td className="py-2 px-3 text-right">{b.sellQty.toLocaleString()}</td>
                  <td
                    className={`py-2 px-3 text-right font-semibold ${
                      b.netQty >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {b.netQty >= 0 ? '+' : ''}
                    {b.netQty.toLocaleString()}
                  </td>
                  <td className="py-2 px-3 text-right">{b.buyValueCr.toFixed(2)}</td>
                  <td className="py-2 px-3 text-right">{b.sellValueCr.toFixed(2)}</td>
                  <td
                    className={`py-2 px-3 text-right font-semibold ${
                      b.netValueCr >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {b.netValueCr >= 0 ? '+' : ''}
                    {b.netValueCr.toFixed(2)}
                  </td>
                  <td className="py-2 px-3 text-right">
                    {b.netBuyDays}/{b.activeDays}
                  </td>
                  <td className="py-2 px-3 font-sans text-slate-700 dark:text-slate-300">
                    {b.topAccumulatedSymbols.length > 0
                      ? b.topAccumulatedSymbols
                          .slice(0, 4)
                          .map(
                            (s) =>
                              `${s.symbol} (+${s.netQty.toLocaleString()} sh${
                                s.pctOfFloatedShares !== null
                                  ? `, ${s.pctOfFloatedShares.toFixed(2)}% flt`
                                  : ''
                              })`
                          )
                          .join(' · ')
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* VIEW 2: Intelligent Insights Feed */}
      {subTab === 'insights' && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {(data?.marketInsights ?? []).length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No market-wide intelligent insights triggered yet for this session window.
            </div>
          ) : (
            (data?.marketInsights ?? []).map((ins, idx) => (
              <div
                key={`${ins.symbol}-${ins.category}-${idx}`}
                className="p-3.5 flex flex-wrap items-start justify-between gap-3 text-xs"
              >
                <div className="space-y-1 max-w-3xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onInspectSymbol(ins.symbol)}
                      className="font-mono font-bold text-sm text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      {ins.symbol}
                    </button>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        ins.category === 'Distribution Pattern'
                          ? 'text-rose-600 dark:text-rose-400'
                          : ins.category === 'Smart-Money Activity' ||
                              ins.category === 'Breakout Opportunity'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-blue-600 dark:text-blue-400'
                      }`}
                    >
                      [{ins.category}]
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {ins.title}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{ins.detail}</p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-[11px] text-slate-500">{ins.metricLabel}</span>
                  <button
                    type="button"
                    onClick={() => onOpenRiskModal(ins.symbol)}
                    className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium"
                  >
                    Risk &amp; News
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* VIEW 3: Symbol Multi-Session Cards (All Symbols / Consistent Accum / Distribution) */}
      {subTab !== 'brokers' && subTab !== 'insights' && (
        <div className="space-y-2.5">
          {filteredSymbols.length === 0 ? (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
              {loading
                ? 'Loading N-day broker volume & capital absorption intel...'
                : 'No symbols matched your filter criteria across archived floorsheet sessions.'}
            </div>
          ) : (
            filteredSymbols.slice(0, 50).map((s) => {
              const isExpanded = expandedBrokerSym === s.symbol;
              const buyBarShares = s.topAccumTotalNetShares;
              const sellBarShares = s.topDistributingBrokers
                .slice(0, 5)
                .reduce((acc, d) => acc + Math.abs(d.netQty), 0);
              const flowTotalBar = Math.max(1, buyBarShares + sellBarShares);
              const buyRatioPct = Math.round((buyBarShares / flowTotalBar) * 100);

              return (
                <div
                  key={s.symbol}
                  className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3"
                >
                  {/* Row 1: Ticker, Fundamental Yes/No, Score & Risk Modal Action */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => onInspectSymbol(s.symbol)}
                        className="text-sm font-bold font-mono text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400"
                      >
                        {s.symbol}
                      </button>
                      <span className="text-slate-700 dark:text-slate-200 font-medium">
                        {s.companyName}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-500">{s.sector}</span>
                      <span className="text-slate-400">·</span>
                      <span
                        className={`font-mono font-semibold ${
                          s.hasFundamentalData
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        Fund: {s.hasFundamentalData ? 'Yes' : 'No'}
                      </span>
                      {s.hasFundamentalData && s.fundamentalSnapshot && (
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          ({s.fundamentalSnapshot.verdict}
                          {s.fundamentalSnapshot.pe !== null ? ` · P/E ${s.fundamentalSnapshot.pe.toFixed(1)}` : ''}
                          {s.fundamentalSnapshot.roePct !== null ? ` · ROE ${s.fundamentalSnapshot.roePct.toFixed(0)}%` : ''})
                        </span>
                      )}
                      <span className="text-slate-400">·</span>
                      <span
                        className={`font-semibold ${
                          s.stealthDistributionWarning
                            ? 'text-rose-600 dark:text-rose-400'
                            : s.preBreakoutAccumulation
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-blue-600 dark:text-blue-400'
                        }`}
                      >
                        {s.patternLabel}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
                      <span>LTP {s.ltp.toFixed(1)}</span>
                      <span>
                        Chg{' '}
                        <strong
                          className={
                            (s.priceChangeWindowPct ?? 0) >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }
                        >
                          {s.priceChangeWindowPct !== null
                            ? `${s.priceChangeWindowPct >= 0 ? '+' : ''}${s.priceChangeWindowPct.toFixed(1)}%`
                            : '—'}
                        </strong>
                      </span>
                      <span>
                        NAS <strong className="text-blue-600 dark:text-blue-400">{s.avgNas.toFixed(0)}</strong>
                      </span>
                      <span>
                        Accum <strong>{s.accumulationScore}</strong> · Dist{' '}
                        <strong className={s.distributionScore >= 55 ? 'text-rose-500' : ''}>
                          {s.distributionScore}
                        </strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenRiskModal(s.symbol)}
                        className="font-sans inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium"
                      >
                        <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
                        <span>Risk &amp; News</span>
                      </button>
                    </div>
                  </div>

                  {/* Row 2: Capital Structure, Cumulative Volume & Float/Paid-Up Absorption */}
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="space-y-1 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      <div>
                        Cumul Buy/Sell Vol:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {s.cumulativeBuyQty.toLocaleString()} sh
                        </strong>{' '}
                        ({s.totalTurnoverCr.toFixed(2)} Cr · {s.sessionsPresent}D)
                      </div>
                      <div>
                        Top-5 Buyers Net (Est.):{' '}
                        <strong className="text-emerald-600 dark:text-emerald-400">
                          +{s.topAccumTotalNetShares.toLocaleString()} sh
                        </strong>{' '}
                        (+{s.topAccumTotalNetValueCr.toFixed(2)} Cr)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Paid-Up Sh: {fmtShares(s.capitalStructure.paidUpShares)} · Public Float:{' '}
                        {fmtShares(s.capitalStructure.floatedShares)} ({s.capitalStructure.floatSource})
                      </div>
                    </div>

                    <div className="space-y-1.5 font-mono tabular-nums">
                      <div className="flex flex-wrap items-center gap-3 text-slate-700 dark:text-slate-200">
                        <span>
                          % of Paid-Up Capital:{' '}
                          <strong className="text-slate-900 dark:text-slate-100">
                            {fmtSharePct(s.topAccumPctOfPaidUp)}
                          </strong>
                        </span>
                        <span>
                          % of Floated Shares:{' '}
                          <strong className="text-blue-600 dark:text-blue-400">
                            {fmtSharePct(s.topAccumPctOfFloat)}
                          </strong>
                        </span>
                      </div>
                      {/* Visual Accumulation vs Distribution Imbalance Bar */}
                      <div className="space-y-0.5">
                        <div className="flex justify-between text-[10px] text-slate-500 font-sans">
                          <span>Top Buyers (+{buyBarShares.toLocaleString()} sh)</span>
                          <span>Top Sellers (-{sellBarShares.toLocaleString()} sh)</span>
                        </div>
                        <div className="h-1.5 w-full rounded bg-rose-200 dark:bg-rose-950 overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 dark:bg-emerald-400"
                            style={{ width: `${buyRatioPct}%` }}
                          />
                        </div>
                      </div>
                      <div className="text-[11px] font-sans text-slate-500">
                        Lead Buyer:{' '}
                        {s.leadAccumBrokerId
                          ? `#${s.leadAccumBrokerId} (+${s.leadAccumBrokerNetShares.toLocaleString()} sh · ${fmtSharePct(s.leadAccumBrokerPctOfFloat)} float)`
                          : 'None'}
                        {s.capitalStructure.verifiedTopBrokers1Y.length > 0 && (
                          <span className="ml-2 text-slate-400">
                            · 1Y Top:{' '}
                            {s.capitalStructure.verifiedTopBrokers1Y
                              .slice(0, 2)
                              .map((vb) => `#${vb.brokerId}`)
                              .join(', ')}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="text-slate-700 dark:text-slate-200">
                        Top Accum Brokers:{' '}
                        <span className="font-mono text-[11px]">
                          {s.brokerNetLedger.length > 0
                            ? s.brokerNetLedger
                                .slice(0, 3)
                                .map(
                                  (b) =>
                                    `#${b.brokerId} (+${b.netQty.toLocaleString()} sh${
                                      b.pctOfFloatedShares !== null
                                        ? `, ${b.pctOfFloatedShares.toFixed(2)}% flt`
                                        : ''
                                    })`
                                )
                                .join(' · ')
                            : 'None concentrated'}
                        </span>
                      </div>
                      {s.intelligentInsights.length > 0 ? (
                        <div className="space-y-0.5">
                          {s.intelligentInsights.slice(0, 2).map((ins, iIdx) => (
                            <div
                              key={iIdx}
                              className={`text-[11px] ${
                                ins.severity === 'warning'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : ins.severity === 'positive'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              <strong>{ins.category}:</strong> {ins.detail}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {s.explanation}
                        </p>
                      )}
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() => setExpandedBrokerSym(isExpanded ? null : s.symbol)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp className="w-3.5 h-3.5" />
                              <span>Hide Broker Ledger</span>
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-3.5 h-3.5" />
                              <span>
                                Broker-Wise N-Day Ledger ({s.brokerNetLedger.length} buyers ·{' '}
                                {s.topDistributingBrokers.length} sellers · {s.brokerDataMode})
                              </span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Expandable Full Broker-Wise N-Day Buy/Sell Volume & Float % Table */}
                  {isExpanded && (
                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span>
                          <strong className="text-slate-700 dark:text-slate-300">
                            Estimated Secondary-Market Broker Ledger
                          </strong>{' '}
                          — {s.verifiedVsEstimatedNote}
                        </span>
                        {s.capitalStructure.verifiedTopBrokers1Y.length > 0 && (
                          <span className="font-mono text-emerald-700 dark:text-emerald-400">
                            Verified 1Y Holders:{' '}
                            {s.capitalStructure.verifiedTopBrokers1Y
                              .slice(0, 3)
                              .map((vb) => `#${vb.brokerId} (${vb.unitsLabel})`)
                              .join(' · ')}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                        <div className="border border-slate-200 dark:border-slate-800 rounded overflow-x-auto">
                          <table className="w-full text-[11px] text-left">
                            <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                              <tr>
                                <th className="py-1.5 px-2.5">Top Accumulator</th>
                                <th className="py-1.5 px-2 text-right">Buy Vol</th>
                                <th className="py-1.5 px-2 text-right">Sell Vol</th>
                                <th className="py-1.5 px-2 text-right">Net Vol</th>
                                <th className="py-1.5 px-2 text-right">% Paid-Up</th>
                                <th className="py-1.5 px-2 text-right">% Float</th>
                                <th className="py-1.5 px-2 text-right">Avg Buy</th>
                                <th className="py-1.5 px-2 text-right">Days</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                              {s.brokerNetLedger.map((b) => (
                                <tr key={`buy-${b.brokerId}`}>
                                  <td className="py-1.5 px-2.5 font-semibold text-slate-900 dark:text-slate-100">
                                    #{b.brokerId}
                                    {b.verified1YMatchLabel && (
                                      <span className="ml-1 font-sans text-[10px] text-emerald-600 dark:text-emerald-400">
                                        1Y
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-1.5 px-2 text-right">{b.buyQty.toLocaleString()}</td>
                                  <td className="py-1.5 px-2 text-right">{b.sellQty.toLocaleString()}</td>
                                  <td className="py-1.5 px-2 text-right font-semibold text-emerald-600 dark:text-emerald-400">
                                    +{b.netQty.toLocaleString()}
                                  </td>
                                  <td className="py-1.5 px-2 text-right">
                                    {fmtSharePct(b.pctOfPaidUpShares)}
                                  </td>
                                  <td className="py-1.5 px-2 text-right font-semibold text-blue-600 dark:text-blue-400">
                                    {fmtSharePct(b.pctOfFloatedShares)}
                                  </td>
                                  <td className="py-1.5 px-2 text-right">{b.avgBuyRate.toFixed(1)}</td>
                                  <td className="py-1.5 px-2 text-right">
                                    {b.netBuyDays}/{s.sessionsPresent}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        <div className="border border-slate-200 dark:border-slate-800 rounded overflow-x-auto">
                          <table className="w-full text-[11px] text-left">
                            <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                              <tr>
                                <th className="py-1.5 px-2.5">Top Distributor</th>
                                <th className="py-1.5 px-2 text-right">Buy Vol</th>
                                <th className="py-1.5 px-2 text-right">Sell Vol</th>
                                <th className="py-1.5 px-2 text-right">Net Vol</th>
                                <th className="py-1.5 px-2 text-right">% Paid-Up</th>
                                <th className="py-1.5 px-2 text-right">% Float</th>
                                <th className="py-1.5 px-2 text-right">Avg Sell</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                              {s.topDistributingBrokers.length === 0 ? (
                                <tr>
                                  <td colSpan={7} className="py-4 px-3 text-center font-sans text-slate-400">
                                    No net selling brokers recorded.
                                  </td>
                                </tr>
                              ) : (
                                s.topDistributingBrokers.map((b) => (
                                  <tr key={`sell-${b.brokerId}`}>
                                    <td className="py-1.5 px-2.5 font-semibold text-slate-900 dark:text-slate-100">
                                      #{b.brokerId}
                                    </td>
                                    <td className="py-1.5 px-2 text-right">{b.buyQty.toLocaleString()}</td>
                                    <td className="py-1.5 px-2 text-right">{b.sellQty.toLocaleString()}</td>
                                    <td className="py-1.5 px-2 text-right font-semibold text-rose-600 dark:text-rose-400">
                                      {b.netQty.toLocaleString()}
                                    </td>
                                    <td className="py-1.5 px-2 text-right">
                                      {fmtSharePct(b.pctOfPaidUpShares)}
                                    </td>
                                    <td className="py-1.5 px-2 text-right text-rose-600 dark:text-rose-400">
                                      {fmtSharePct(b.pctOfFloatedShares)}
                                    </td>
                                    <td className="py-1.5 px-2 text-right">{b.avgSellRate.toFixed(1)}</td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
