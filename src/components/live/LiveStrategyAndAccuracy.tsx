import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BellPlus,
  CheckCircle2,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  Trash2,
} from 'lucide-react';
import type {
  AlertMetricType,
  AlertSeverity,
  CustomLiveStrategy,
  LiveDataQualityMetrics,
  LiveStockQuantum,
  SignalAccuracyResponse,
  StrategyCondition,
  StrategyField,
  StrategyOperator,
} from '../../types/liveMarket';
import { formatCrore, formatInt, formatNum, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

const STRATEGIES_STORAGE_KEY = 'nepse_live_strategies_v1';

const STRATEGY_FIELDS: Array<{
  id: StrategyField;
  label: string;
  defaultVal: number;
  alertMetric?: AlertMetricType;
}> = [
  { id: 'compositeOpportunityScore', label: 'Opportunity Score (0-100)', defaultVal: 65, alertMetric: 'opportunity_score' },
  { id: 'rvol', label: 'Relative Volume (RVOL x)', defaultVal: 1.8, alertMetric: 'rvol' },
  { id: 'rto', label: 'Relative Turnover (RTO x)', defaultVal: 1.8, alertMetric: 'rto' },
  { id: 'changePct', label: 'Price Change (%)', defaultVal: 2.0, alertMetric: 'change_pct' },
  { id: 'turnoverCr', label: 'Turnover (NPR Crore)', defaultVal: 1.5, alertMetric: 'turnover' },
  { id: 'volume', label: 'Volume (Shares)', defaultVal: 25000, alertMetric: 'volume' },
  { id: 'anomalyScore', label: 'Anomaly Score (0-100)', defaultVal: 60, alertMetric: 'anomaly_score' },
  { id: 'priceMomentumScore', label: 'Price Momentum (0-100)', defaultVal: 60 },
  { id: 'volatilityScore', label: 'Volatility Score (0-100)', defaultVal: 40 },
  { id: 'vwapSpreadPct', label: 'VWAP Spread (%)', defaultVal: 0.5 },
  { id: 'closePosPct', label: 'Intraday Close Position (%)', defaultVal: 70 },
  { id: 'distTo20dHighPct', label: 'Dist to 20D High (%)', defaultVal: -1.5 },
  { id: 'amihudIlliquidity', label: 'Amihud Illiquidity (|%|/Cr)', defaultVal: 2.0 },
];

const DEFAULT_STRATEGIES: CustomLiveStrategy[] = [
  {
    id: 'strat-high-rvol-breakout',
    name: 'High RVOL Momentum Leader',
    combinator: 'AND',
    sector: 'ALL',
    createdAt: '2026-01-01T00:00:00Z',
    conditions: [
      { id: 'c1', field: 'rvol', op: '>=', value: 1.8 },
      { id: 'c2', field: 'changePct', op: '>=', value: 1.5 },
      { id: 'c3', field: 'turnoverCr', op: '>=', value: 0.5 },
    ],
  },
  {
    id: 'strat-quiet-accum',
    name: 'Liquid High-Opportunity Candidates',
    combinator: 'AND',
    sector: 'ALL',
    createdAt: '2026-01-01T00:00:00Z',
    conditions: [
      { id: 'c4', field: 'compositeOpportunityScore', op: '>=', value: 60 },
      { id: 'c5', field: 'closePosPct', op: '>=', value: 65 },
    ],
  },
];

function readStrategies(): CustomLiveStrategy[] {
  try {
    const raw = localStorage.getItem(STRATEGIES_STORAGE_KEY);
    if (!raw) return DEFAULT_STRATEGIES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_STRATEGIES;
  } catch {
    return DEFAULT_STRATEGIES;
  }
}

function getStockFieldValue(s: LiveStockQuantum, field: StrategyField): number | null {
  switch (field) {
    case 'changePct':
      return s.changePct;
    case 'rvol':
      return s.rvol;
    case 'rto':
      return s.rto;
    case 'turnoverCr':
      return s.turnover / 1e7;
    case 'volume':
      return s.volume;
    case 'compositeOpportunityScore':
      return s.compositeOpportunityScore;
    case 'anomalyScore':
      return s.anomalyScore;
    case 'priceMomentumScore':
      return s.priceMomentumScore;
    case 'volatilityScore':
      return s.volatilityScore;
    case 'vwapSpreadPct':
      return s.vwapSpreadPct;
    case 'closePosPct':
      return s.closePosPct;
    case 'distTo20dHighPct':
      return s.breakoutWatch.distTo20dHighPct;
    case 'amihudIlliquidity':
      return s.amihudIlliquidity;
    default:
      return null;
  }
}

function evaluateCondition(s: LiveStockQuantum, cond: StrategyCondition): boolean {
  const val = getStockFieldValue(s, cond.field);
  if (val === null || !Number.isFinite(val)) return false;
  switch (cond.op) {
    case '>=':
      return val >= cond.value;
    case '<=':
      return val <= cond.value;
    case '>':
      return val > cond.value;
    case '<':
      return val < cond.value;
    default:
      return false;
  }
}

interface LiveStrategyBuilderProps {
  stocks: LiveStockQuantum[];
  theme: LiveThemeTokens;
  onOpenDeepDive: (symbol: string) => void;
  onCreateRule?: (input: {
    name?: string;
    symbol: string;
    metric: AlertMetricType;
    threshold: number;
    severity: AlertSeverity;
    cooldownMinutes: number;
  }) => Promise<void>;
}

export const LiveStrategyBuilder: React.FC<LiveStrategyBuilderProps> = ({
  stocks,
  theme,
  onOpenDeepDive,
  onCreateRule,
}) => {
  const [strategies, setStrategies] = useState<CustomLiveStrategy[]>(() => readStrategies());
  const [activeId, setActiveId] = useState<string>(() => readStrategies()[0]?.id ?? 'strat-high-rvol-breakout');
  const [newStrategyName, setNewStrategyName] = useState('');
  const [promotedNote, setPromotedNote] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STRATEGIES_STORAGE_KEY, JSON.stringify(strategies));
    } catch {
      // ignore storage quota errors
    }
  }, [strategies]);

  const activeStrategy = useMemo(
    () => strategies.find((s) => s.id === activeId) || strategies[0],
    [strategies, activeId]
  );

  const sectors = useMemo(
    () => ['ALL', ...Array.from(new Set(stocks.map((s) => s.sector))).sort()],
    [stocks]
  );

  const matches = useMemo(() => {
    if (!activeStrategy) return [];
    return stocks
      .filter((s) => {
        if (s.turnover <= 0) return false;
        if (activeStrategy.sector !== 'ALL' && s.sector !== activeStrategy.sector) return false;
        if (activeStrategy.conditions.length === 0) return true;
        return activeStrategy.combinator === 'AND'
          ? activeStrategy.conditions.every((c) => evaluateCondition(s, c))
          : activeStrategy.conditions.some((c) => evaluateCondition(s, c));
      })
      .sort((a, b) => b.compositeOpportunityScore - a.compositeOpportunityScore)
      .slice(0, 80);
  }, [stocks, activeStrategy]);

  const updateActive = (updater: (cur: CustomLiveStrategy) => CustomLiveStrategy) => {
    if (!activeStrategy) return;
    setStrategies((prev) => prev.map((s) => (s.id === activeStrategy.id ? updater(s) : s)));
  };

  const handleCreateStrategy = (e: React.FormEvent) => {
    e.preventDefault();
    const label = newStrategyName.trim();
    if (!label) return;
    const id = `strat-${Date.now()}`;
    const created: CustomLiveStrategy = {
      id,
      name: label.slice(0, 48),
      combinator: 'AND',
      sector: 'ALL',
      createdAt: new Date().toISOString(),
      conditions: [{ id: `c-${Date.now()}`, field: 'compositeOpportunityScore', op: '>=', value: 65 }],
    };
    setStrategies((prev) => [created, ...prev]);
    setActiveId(id);
    setNewStrategyName('');
  };

  const handlePromoteToAlert = async (cond: StrategyCondition) => {
    if (!onCreateRule || !activeStrategy) return;
    const meta = STRATEGY_FIELDS.find((f) => f.id === cond.field);
    if (!meta?.alertMetric) return;
    const threshold = cond.field === 'turnoverCr' ? cond.value * 1e7 : cond.value;
    await onCreateRule({
      name: `${activeStrategy.name}: ${meta.label} ${cond.op} ${cond.value}`,
      symbol: 'MARKET',
      metric: meta.alertMetric,
      threshold,
      severity: 'Medium',
      cooldownMinutes: 15,
    });
    setPromotedNote(`Promoted "${meta.label} >= ${cond.value}" to live server alerts.`);
    setTimeout(() => setPromotedNote(null), 4000);
  };

  return (
    <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
      <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
        <div className="flex items-center gap-2">
          <SlidersHorizontal className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
          <div>
            <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
              Custom Strategy Builder &amp; Live Screener Rules
            </h3>
            <p className={`text-xs ${theme.mutedText}`}>
              Combine multi-factor AND/OR conditions over live NEPSE metrics, test matches instantaneously, and promote key rules to server alerts.
            </p>
          </div>
        </div>

        <form onSubmit={handleCreateStrategy} className="flex items-center gap-1.5">
          <input
            type="text"
            value={newStrategyName}
            onChange={(e) => setNewStrategyName(e.target.value)}
            placeholder="New strategy name…"
            className={`w-44 px-2.5 py-1.5 text-xs rounded border focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
          />
          <button
            type="submit"
            disabled={!newStrategyName.trim()}
            className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded disabled:opacity-50 whitespace-nowrap ${theme.accentButton}`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>
        </form>
      </div>

      {/* Saved Strategy Tabs */}
      <div className="flex flex-wrap items-center gap-1.5">
        {strategies.map((st) => (
          <div key={st.id} className="inline-flex items-center">
            <button
              type="button"
              onClick={() => setActiveId(st.id)}
              className={`px-2.5 py-1.5 text-xs rounded border whitespace-nowrap ${
                activeStrategy?.id === st.id ? theme.activeChip : theme.inactiveChip
              }`}
            >
              {st.name}
            </button>
          </div>
        ))}
      </div>

      {activeStrategy && (
        <div className={`p-3.5 rounded-lg border space-y-3 ${theme.subSurface}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className={`font-semibold ${theme.headingText}`}>Logic:</span>
              <select
                value={activeStrategy.combinator}
                onChange={(e) =>
                  updateActive((cur) => ({ ...cur, combinator: e.target.value as 'AND' | 'OR' }))
                }
                aria-label="Strategy condition combinator"
                className={`px-2 py-1 rounded border font-mono text-xs ${theme.inputBg}`}
              >
                <option value="AND">Match ALL conditions (AND)</option>
                <option value="OR">Match ANY condition (OR)</option>
              </select>

              <span className={`font-semibold ml-1 ${theme.headingText}`}>Sector:</span>
              <select
                value={activeStrategy.sector}
                onChange={(e) => updateActive((cur) => ({ ...cur, sector: e.target.value }))}
                aria-label="Strategy sector filter"
                className={`px-2 py-1 rounded border text-xs ${theme.inputBg}`}
              >
                {sectors.map((sec) => (
                  <option key={sec} value={sec}>
                    {sec}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  updateActive((cur) => ({
                    ...cur,
                    conditions: [
                      ...cur.conditions,
                      { id: `c-${Date.now()}`, field: 'rvol', op: '>=', value: 1.5 },
                    ],
                  }))
                }
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border whitespace-nowrap ${theme.sectionCard} ${theme.accentText}`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Condition</span>
              </button>
              {strategies.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const remaining = strategies.filter((x) => x.id !== activeStrategy.id);
                    setStrategies(remaining);
                    if (remaining[0]) setActiveId(remaining[0].id);
                  }}
                  aria-label="Delete active strategy"
                  className={`p-1.5 rounded border ${theme.sectionCard} ${theme.negativeText}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2">
            {activeStrategy.conditions.map((cond) => {
              const meta = STRATEGY_FIELDS.find((f) => f.id === cond.field);
              const canPromote =
                Boolean(onCreateRule && meta?.alertMetric) &&
                (cond.op === '>=' || cond.op === '>');
              return (
                <div key={cond.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={cond.field}
                    onChange={(e) => {
                      const nextField = e.target.value as StrategyField;
                      const nextMeta = STRATEGY_FIELDS.find((f) => f.id === nextField);
                      updateActive((cur) => ({
                        ...cur,
                        conditions: cur.conditions.map((c) =>
                          c.id === cond.id
                            ? { ...c, field: nextField, value: nextMeta?.defaultVal ?? c.value }
                            : c
                        ),
                      }));
                    }}
                    className={`px-2.5 py-1.5 rounded border min-w-[210px] ${theme.inputBg}`}
                  >
                    {STRATEGY_FIELDS.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </select>

                  <select
                    value={cond.op}
                    onChange={(e) =>
                      updateActive((cur) => ({
                        ...cur,
                        conditions: cur.conditions.map((c) =>
                          c.id === cond.id ? { ...c, op: e.target.value as StrategyOperator } : c
                        ),
                      }))
                    }
                    className={`px-2 py-1.5 rounded border font-mono ${theme.inputBg}`}
                  >
                    <option value=">=">&gt;=</option>
                    <option value="<=">&lt;=</option>
                    <option value=">">&gt;</option>
                    <option value="<">&lt;</option>
                  </select>

                  <input
                    type="number"
                    step="any"
                    value={cond.value}
                    onChange={(e) =>
                      updateActive((cur) => ({
                        ...cur,
                        conditions: cur.conditions.map((c) =>
                          c.id === cond.id ? { ...c, value: Number(e.target.value) || 0 } : c
                        ),
                      }))
                    }
                    className={`w-28 px-2.5 py-1.5 rounded border font-mono tabular-nums ${theme.inputBg}`}
                  />

                  {canPromote && (
                    <button
                      type="button"
                      onClick={() => void handlePromoteToAlert(cond)}
                      className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border whitespace-nowrap ${theme.sectionCard} ${theme.positiveText}`}
                    >
                      <BellPlus className="w-3 h-3" />
                      <span>Promote to Alert</span>
                    </button>
                  )}

                  {activeStrategy.conditions.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        updateActive((cur) => ({
                          ...cur,
                          conditions: cur.conditions.filter((c) => c.id !== cond.id),
                        }))
                      }
                      aria-label="Remove condition"
                      className={`p-1 ${theme.subtleText} hover:text-rose-500`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {promotedNote && (
            <div className={`flex items-center gap-1.5 text-xs ${theme.positiveText}`}>
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{promotedNote}</span>
            </div>
          )}
        </div>
      )}

      {/* Matching Stocks Table */}
      <div className="space-y-2">
        <div className={`text-xs font-mono ${theme.mutedText}`}>
          Live Strategy Matches: <span className={`font-bold ${theme.headingText}`}>{matches.length}</span> stock(s)
        </div>
        <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                <th className="py-2 px-3 font-medium">Ticker</th>
                <th className="py-2 px-3 font-medium text-right">LTP / Δ%</th>
                <th className="py-2 px-3 font-medium text-right">Opp Score</th>
                <th className="py-2 px-3 font-medium text-right">RVOL / RTO</th>
                <th className="py-2 px-3 font-medium text-right">Turnover</th>
                <th className="py-2 px-3 font-medium text-right">ClosePos / VWAP</th>
                <th className="py-2 px-3 font-medium">Primary Signal</th>
              </tr>
            </thead>
            <tbody className={`divide-y ${theme.divider}`}>
              {matches.length === 0 ? (
                <tr>
                  <td colSpan={7} className={`py-6 text-center ${theme.mutedText}`}>
                    No active stocks match all current conditions. Loosen a threshold or switch to OR logic.
                  </td>
                </tr>
              ) : (
                matches.map((s) => (
                  <tr key={s.symbol} className={`transition-colors ${theme.tableRowHover}`}>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onOpenDeepDive(s.symbol)}
                        className={`font-mono font-bold hover:underline ${theme.accentText}`}
                      >
                        {s.symbol}
                      </button>
                      <div className={`text-[11px] ${theme.mutedText}`}>{s.sector}</div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className={theme.headingText}>Rs {formatNum(s.ltp, 1)}</div>
                      <div className={s.changePct >= 0 ? theme.positiveText : theme.negativeText}>
                        {formatPct(s.changePct)}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">
                      <span className={theme.accentText}>{s.compositeOpportunityScore}/100</span>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div>{s.rvol.toFixed(2)}x RVOL</div>
                      <div className={`text-[11px] ${theme.mutedText}`}>{s.rto.toFixed(2)}x RTO</div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatCrore(s.turnover)} Cr
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div>{s.closePosPct.toFixed(0)}%</div>
                      <div className={`text-[11px] ${theme.mutedText}`}>
                        {s.vwapSpreadPct !== null
                          ? `${s.vwapSpreadPct >= 0 ? '+' : ''}${s.vwapSpreadPct.toFixed(1)}%`
                          : '—'}
                      </div>
                    </td>
                    <td className={`py-2 px-3 text-[11px] ${theme.mutedText}`}>
                      {s.primarySignal || s.breakoutWatch.stage}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};

interface LiveAccuracyAndQualityPanelProps {
  dataQuality: LiveDataQualityMetrics;
  theme: LiveThemeTokens;
  onOpenDeepDive: (symbol: string) => void;
}

export const LiveAccuracyAndQualityPanel: React.FC<LiveAccuracyAndQualityPanelProps> = ({
  dataQuality,
  theme,
  onOpenDeepDive,
}) => {
  const [horizon, setHorizon] = useState<1 | 3 | 5>(3);
  const [accuracy, setAccuracy] = useState<SignalAccuracyResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ledgerTab, setLedgerTab] = useState<'ledger' | 'missed'>('ledger');

  const fetchAccuracy = useCallback(async (h: 1 | 3 | 5) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/live/signal-accuracy?horizon=${h}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Unable to compute signal accuracy');
      setAccuracy(body as SignalAccuracyResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Accuracy fetch failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAccuracy(horizon);
  }, [horizon, fetchAccuracy]);

  return (
    <div className="space-y-5">
      {/* Signal Accuracy Tracker */}
      <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
          <div className="flex items-center gap-2">
            <Target className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
            <div>
              <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
                Signal Accuracy Tracker &amp; Causal Historical Backtest
              </h3>
              <p className={`text-xs ${theme.mutedText}`}>
                Evaluates prior RVOL/breakout triggers and live surveillance alerts over configurable holding horizons, including false positives and missed high-return movers.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className={`inline-flex p-0.5 rounded border text-xs ${theme.segmentedBg}`}>
              {([1, 3, 5] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => setHorizon(h)}
                  className={`px-2.5 py-1 rounded font-mono font-medium whitespace-nowrap ${
                    horizon === h ? theme.activeTab : theme.inactiveTab
                  }`}
                >
                  {h}D Horizon
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void fetchAccuracy(horizon)}
              disabled={loading}
              aria-label="Refresh accuracy metrics"
              className={`p-1.5 rounded border ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {error && <div className={`text-xs ${theme.negativeText}`}>{error}</div>}

        {accuracy && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
              <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Win Rate ({horizon}D)</div>
                <div
                  className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${
                    accuracy.overallWinRatePct >= 50 ? theme.positiveText : theme.warningText
                  }`}
                >
                  {accuracy.overallWinRatePct.toFixed(1)}%
                </div>
              </div>
              <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Avg Follow-Through</div>
                <div
                  className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${
                    accuracy.overallAvgReturnPct >= 0 ? theme.positiveText : theme.negativeText
                  }`}
                >
                  {accuracy.overallAvgReturnPct >= 0 ? '+' : ''}
                  {accuracy.overallAvgReturnPct.toFixed(2)}%
                </div>
              </div>
              <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Signals Evaluated</div>
                <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
                  {formatInt(accuracy.totalSignalsEvaluated)}
                </div>
              </div>
              <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>False Positives</div>
                <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.negativeText}`}>
                  {formatInt(accuracy.totalFalsePositives)}
                </div>
              </div>
              <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Missed Opportunities</div>
                <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.warningText}`}>
                  {formatInt(accuracy.missedOpportunitiesCount)}
                </div>
              </div>
            </div>

            {/* Category Breakdown Table */}
            <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                    <th className="py-2 px-3 font-medium">Signal Category</th>
                    <th className="py-2 px-3 font-medium text-right">Samples</th>
                    <th className="py-2 px-3 font-medium text-right">Win Rate</th>
                    <th className="py-2 px-3 font-medium text-right">Avg {horizon}D Return</th>
                    <th className="py-2 px-3 font-medium text-right">False Positives</th>
                  </tr>
                </thead>
                <tbody className={`divide-y font-mono tabular-nums ${theme.divider}`}>
                  {accuracy.byCategory.map((cat) => (
                    <tr key={cat.category} className={theme.tableRowHover}>
                      <td className={`py-2 px-3 font-sans font-semibold ${theme.headingText}`}>
                        {cat.category}
                      </td>
                      <td className="py-2 px-3 text-right">{cat.sampleCount}</td>
                      <td
                        className={`py-2 px-3 text-right font-semibold ${
                          cat.winRatePct >= 50 ? theme.positiveText : theme.warningText
                        }`}
                      >
                        {cat.winRatePct.toFixed(1)}%
                      </td>
                      <td
                        className={`py-2 px-3 text-right ${
                          cat.avgReturnPct >= 0 ? theme.positiveText : theme.negativeText
                        }`}
                      >
                        {cat.avgReturnPct >= 0 ? '+' : ''}
                        {cat.avgReturnPct.toFixed(2)}%
                      </td>
                      <td className={`py-2 px-3 text-right ${theme.mutedText}`}>
                        {cat.falsePositiveCount} ({cat.falsePositiveRatePct.toFixed(1)}%)
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Live Signal Ledger vs Missed Opportunities Switcher */}
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setLedgerTab('ledger')}
                  className={`px-2.5 py-1 text-xs rounded border whitespace-nowrap ${
                    ledgerTab === 'ledger' ? theme.activeChip : theme.inactiveChip
                  }`}
                >
                  Recent Live Signal Ledger ({accuracy.recentLiveLedger.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLedgerTab('missed')}
                  className={`px-2.5 py-1 text-xs rounded border whitespace-nowrap ${
                    ledgerTab === 'missed' ? theme.activeChip : theme.inactiveChip
                  }`}
                >
                  Missed Movers Audit ({accuracy.missedOpportunities.length})
                </button>
              </div>

              {ledgerTab === 'ledger' ? (
                <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                        <th className="py-2 px-3 font-medium">Ticker</th>
                        <th className="py-2 px-3 font-medium">Category</th>
                        <th className="py-2 px-3 font-medium text-right">Entry LTP</th>
                        <th className="py-2 px-3 font-medium text-right">Latest LTP</th>
                        <th className="py-2 px-3 font-medium text-right">Return</th>
                        <th className="py-2 px-3 font-medium">Outcome</th>
                      </tr>
                    </thead>
                    <tbody className={`divide-y font-mono tabular-nums ${theme.divider}`}>
                      {accuracy.recentLiveLedger.length === 0 ? (
                        <tr>
                          <td colSpan={6} className={`py-6 text-center font-sans ${theme.mutedText}`}>
                            Live ledger populates automatically as surveillance signals trigger during trading sessions.
                          </td>
                        </tr>
                      ) : (
                        accuracy.recentLiveLedger.slice(0, 20).map((rec) => (
                          <tr key={rec.id} className={theme.tableRowHover}>
                            <td className="py-2 px-3">
                              <button
                                type="button"
                                onClick={() => onOpenDeepDive(rec.symbol)}
                                className={`font-bold hover:underline ${theme.accentText}`}
                              >
                                {rec.symbol}
                              </button>
                              <div className={`text-[10px] ${theme.subtleText}`}>{rec.tradingDate}</div>
                            </td>
                            <td className={`py-2 px-3 font-sans ${theme.bodyText}`}>{rec.category}</td>
                            <td className="py-2 px-3 text-right">Rs {formatNum(rec.entryPrice, 1)}</td>
                            <td className="py-2 px-3 text-right">
                              {rec.latestPrice ? `Rs ${formatNum(rec.latestPrice, 1)}` : '—'}
                            </td>
                            <td
                              className={`py-2 px-3 text-right ${
                                (rec.returnSinceSignalPct ?? 0) >= 0
                                  ? theme.positiveText
                                  : theme.negativeText
                              }`}
                            >
                              {rec.returnSinceSignalPct !== null
                                ? `${rec.returnSinceSignalPct >= 0 ? '+' : ''}${rec.returnSinceSignalPct.toFixed(2)}%`
                                : '—'}
                            </td>
                            <td className="py-2 px-3 font-sans">{rec.outcome}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                        <th className="py-2 px-3 font-medium">Date</th>
                        <th className="py-2 px-3 font-medium">Ticker</th>
                        <th className="py-2 px-3 font-medium text-right">Close</th>
                        <th className="py-2 px-3 font-medium text-right">RVOL at Date</th>
                        <th className="py-2 px-3 font-medium text-right">{horizon}D Move</th>
                        <th className="py-2 px-3 font-medium">Why Missed</th>
                      </tr>
                    </thead>
                    <tbody className={`divide-y font-mono tabular-nums ${theme.divider}`}>
                      {accuracy.missedOpportunities.length === 0 ? (
                        <tr>
                          <td colSpan={6} className={`py-6 text-center font-sans ${theme.mutedText}`}>
                            No unflagged +4%+ movers detected over the last {accuracy.evaluatedSessions} sessions.
                          </td>
                        </tr>
                      ) : (
                        accuracy.missedOpportunities.map((m, idx) => (
                          <tr key={`${m.symbol}-${m.date}-${idx}`} className={theme.tableRowHover}>
                            <td className="py-2 px-3">{m.date}</td>
                            <td className="py-2 px-3">
                              <button
                                type="button"
                                onClick={() => onOpenDeepDive(m.symbol)}
                                className={`font-bold hover:underline ${theme.accentText}`}
                              >
                                {m.symbol}
                              </button>
                            </td>
                            <td className="py-2 px-3 text-right">Rs {formatNum(m.triggerDateClose, 1)}</td>
                            <td className="py-2 px-3 text-right">{m.rvolAtDate.toFixed(2)}x</td>
                            <td className={`py-2 px-3 text-right font-semibold ${theme.positiveText}`}>
                              +{m.forwardReturnPct.toFixed(2)}%
                            </td>
                            <td className={`py-2 px-3 font-sans text-[11px] ${theme.mutedText}`}>
                              {m.note}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </section>

      {/* Live Market Data Quality Monitor */}
      <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
          <div className="flex items-center gap-2">
            <ShieldCheck className={`w-4 h-4 shrink-0 ${theme.positiveText}`} />
            <div>
              <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
                Live Market Data Quality &amp; Feed Reliability Monitor
              </h3>
              <p className={`text-xs ${theme.mutedText}`}>
                Monitors NEPSE upstream latency, fallback state, missing VWAP/transaction fields, stale quotes, and OHLC consistency.
              </p>
            </div>
          </div>

          <span
            className={`px-2.5 py-1 text-xs font-mono border rounded ${
              dataQuality.fallbackActive ? theme.badgeDelayed : theme.badgeLive
            }`}
          >
            {dataQuality.fallbackActive ? 'Fallback Active' : 'Primary Feed Healthy'} · {dataQuality.activeSource}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs">
          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Poll Latency</div>
            <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
              {dataQuality.pollLatencyMs} ms
            </div>
            <div className={`text-[10px] font-mono ${theme.mutedText}`}>
              Avg {dataQuality.avgLatencyMs} ms
            </div>
          </div>

          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Feed Uptime</div>
            <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.positiveText}`}>
              {dataQuality.uptimePct.toFixed(1)}%
            </div>
            <div className={`text-[10px] font-mono ${theme.mutedText}`}>
              {dataQuality.totalPolls} polls · {dataQuality.failedPolls} fail
            </div>
          </div>

          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Active Scrips</div>
            <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
              {dataQuality.stocksWithVolume}/{dataQuality.stocksTotal}
            </div>
            <div className={`text-[10px] font-mono ${theme.mutedText}`}>with traded volume</div>
          </div>

          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Stale Quotes</div>
            <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.warningText}`}>
              {dataQuality.staleQuoteCount}
            </div>
            <div className={`text-[10px] font-mono ${theme.mutedText}`}>zero volume/tx</div>
          </div>

          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Missing Fields</div>
            <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.bodyText}`}>
              {dataQuality.missingVwapCount} / {dataQuality.missingTxCount}
            </div>
            <div className={`text-[10px] font-mono ${theme.mutedText}`}>VWAP / Tx unavail</div>
          </div>

          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>OHLC Consistency</div>
            <div
              className={`font-mono text-base font-bold tabular-nums mt-0.5 ${
                dataQuality.inconsistentCount === 0 ? theme.positiveText : theme.negativeText
              }`}
            >
              {dataQuality.inconsistentCount} anomalies
            </div>
            <div className={`text-[10px] font-mono ${theme.mutedText}`}>
              Consec fails: {dataQuality.consecutiveFailures}
            </div>
          </div>
        </div>

        {dataQuality.fallbackReason && (
          <div className={`text-xs ${theme.warningText}`}>
            Fallback Note: {dataQuality.fallbackReason}
          </div>
        )}

        {dataQuality.recentPolls.length > 0 && (
          <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                  <th className="py-2 px-3 font-medium">Timestamp (NPT)</th>
                  <th className="py-2 px-3 font-medium">Source</th>
                  <th className="py-2 px-3 font-medium text-right">Latency</th>
                  <th className="py-2 px-3 font-medium text-right">Scrips</th>
                  <th className="py-2 px-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className={`divide-y font-mono tabular-nums ${theme.divider}`}>
                {dataQuality.recentPolls.slice(0, 10).map((p, idx) => (
                  <tr key={`${p.timestamp}-${idx}`} className={theme.tableRowHover}>
                    <td className="py-1.5 px-3">
                      {new Intl.DateTimeFormat('en-GB', {
                        timeZone: 'Asia/Kathmandu',
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                        hour12: false,
                      }).format(new Date(p.timestamp))}
                    </td>
                    <td className={`py-1.5 px-3 font-sans ${theme.bodyText}`}>{p.sourceName}</td>
                    <td className="py-1.5 px-3 text-right">{p.latencyMs} ms</td>
                    <td className="py-1.5 px-3 text-right">{p.stocksCount}</td>
                    <td className="py-1.5 px-3 font-sans">
                      {p.ok ? (
                        <span className={`inline-flex items-center gap-1 ${theme.positiveText}`}>
                          <Activity className="w-3 h-3" /> OK
                        </span>
                      ) : (
                        <span className={theme.negativeText}>{p.error || 'Failed'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
