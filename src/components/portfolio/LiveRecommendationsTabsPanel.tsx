import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Briefcase,
  CandlestickChart,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import {
  RECOMMENDATION_TABS,
  type LiveRecommendationItem,
  type PaperPortfolioProfileId,
  type RecommendationTabId,
  type TradeDeskIntelligenceResponse,
} from '../../types/tradeDeskIntel';
import { PatternSetupCardVisual } from './PatternSetupCardVisual';

interface LiveRecommendationsTabsPanelProps {
  intel: TradeDeskIntelligenceResponse | null;
  loading: boolean;
  error: string | null;
  windowDays: number;
  onWindowDaysChange: (days: number) => void;
  budgetNpr: number;
  onBudgetChange: (npr: number) => void;
  onRefresh: (refreshLive: boolean) => void;
  selectedPaperAccountId: PaperPortfolioProfileId;
  onStageToQueue: (rec: LiveRecommendationItem, tabId: RecommendationTabId, accountId: PaperPortfolioProfileId) => Promise<void>;
  onDirectPaperBuy: (rec: LiveRecommendationItem, accountId: PaperPortfolioProfileId) => Promise<void>;
  onAddHolding: (rec: LiveRecommendationItem) => void;
  onInspectSymbol: (symbol: string) => void;
  onInspectInAnalyzer: (symbol: string) => void;
  onOpenValuation: (symbol: string) => void;
  onOpenRiskModal?: (symbol: string) => void;
  activeTab?: RecommendationTabId;
  onTabChange?: (tab: RecommendationTabId) => void;
}

function fmtNum(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function fmtPct(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}%`;
}

export const LiveRecommendationsTabsPanel: React.FC<LiveRecommendationsTabsPanelProps> = ({
  intel,
  loading,
  error,
  windowDays,
  onWindowDaysChange,
  budgetNpr,
  onBudgetChange,
  onRefresh,
  selectedPaperAccountId,
  onStageToQueue,
  onDirectPaperBuy,
  onAddHolding,
  onInspectSymbol,
  onInspectInAnalyzer,
  onOpenValuation,
  onOpenRiskModal,
  activeTab: controlledTab,
  onTabChange,
}) => {
  const [internalTab, setInternalTab] = useState<RecommendationTabId>('top_picks');
  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = (tab: RecommendationTabId) => {
    setInternalTab(tab);
    onTabChange?.(tab);
  };
  const [searchText, setSearchText] = useState('');
  const [displayLimit, setDisplayLimit] = useState<5 | 10 | 25>(5);
  const [preSurgeOnly, setPreSurgeOnly] = useState(false);
  const [expandedPatternSymbol, setExpandedPatternSymbol] = useState<string | null>(null);
  const [busySymbol, setBusySymbol] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const activeMeta = useMemo(
    () => RECOMMENDATION_TABS.find((t) => t.id === activeTab) ?? RECOMMENDATION_TABS[0],
    [activeTab]
  );

  const isPatternTab = activeTab === 'accum_explosive' || activeTab === 'downtrend_reversal';

  const totalMatches = useMemo(() => {
    let raw = intel?.tabs?.[activeTab] ?? [];
    if (preSurgeOnly && activeTab === 'accum_explosive') {
      raw = raw.filter((item) => item.accumExplosiveSetup?.isPreSurge);
    } else if (preSurgeOnly && activeTab === 'downtrend_reversal') {
      raw = raw.filter((item) => item.downtrendReversalSetup?.isPreSurge);
    }
    const q = searchText.trim().toUpperCase();
    if (!q) return raw;
    return raw.filter(
      (item) =>
        item.symbol.includes(q) ||
        item.companyName.toUpperCase().includes(q) ||
        item.sector.toUpperCase().includes(q)
    );
  }, [intel, activeTab, preSurgeOnly, searchText]);

  const list = useMemo(() => totalMatches.slice(0, displayLimit), [totalMatches, displayLimit]);

  const handleStage = async (rec: LiveRecommendationItem) => {
    setBusySymbol(`stage:${rec.symbol}`);
    setActionNotice(null);
    try {
      await onStageToQueue(rec, activeTab, selectedPaperAccountId);
      setActionNotice(`Staged ${rec.symbol} into Approval Queue (${selectedPaperAccountId}).`);
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : 'Failed to stage setup');
    } finally {
      setBusySymbol(null);
    }
  };

  const handlePaperBuy = async (rec: LiveRecommendationItem) => {
    setBusySymbol(`buy:${rec.symbol}`);
    setActionNotice(null);
    try {
      await onDirectPaperBuy(rec, selectedPaperAccountId);
      setActionNotice(`Executed virtual paper buy for ${rec.symbol} in ${selectedPaperAccountId}.`);
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : 'Paper buy failed');
    } finally {
      setBusySymbol(null);
    }
  };

  const freshnessColor =
    intel?.dataFreshness === 'LIVE'
      ? 'text-emerald-600 dark:text-emerald-400'
      : intel?.dataFreshness === 'DELAYED'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-slate-600 dark:text-slate-300';

  return (
    <div className="space-y-4">
      {/* Data Freshness & Market Regime Header */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className={`font-mono font-bold uppercase tracking-wide ${freshnessColor}`}>
                [{intel?.dataFreshness ?? 'HISTORICAL_EOD'}]
              </span>
              <span className="text-slate-500 dark:text-slate-400">·</span>
              <span className="font-mono text-slate-700 dark:text-slate-200">
                Session: {intel?.tradingDate ?? '—'}
              </span>
              <span className="text-slate-500 dark:text-slate-400">·</span>
              <span className="text-slate-600 dark:text-slate-300">
                {intel?.dataFreshnessNote ?? 'Loading latest market intelligence...'}
              </span>
            </div>
            {intel && (
              <div className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  Regime: <strong className="text-slate-900 dark:text-slate-100">{intel.marketRegime.label}</strong>
                </span>
                <span>·</span>
                <span className="font-mono tabular-nums">
                  Breadth {intel.marketRegime.advancers}↑ / {intel.marketRegime.decliners}↓
                </span>
                <span>·</span>
                <span className="font-mono tabular-nums">
                  Turnover NPR {fmtNum(intel.marketRegime.totalTurnoverCr, 1)} Cr
                </span>
                <span>·</span>
                <span>{intel.floorsheetCoverage.coverageNote}</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <span>FS Window</span>
              <select
                value={windowDays}
                onChange={(e) => onWindowDaysChange(Number(e.target.value))}
                className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
              >
                {[5, 10, 20, 30, 60, 90].map((d) => (
                  <option key={d} value={d}>
                    {d}D
                  </option>
                ))}
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <span>Sizing (NPR)</span>
              <input
                type="number"
                min={25000}
                step={25000}
                value={budgetNpr}
                onChange={(e) => onBudgetChange(Math.max(25000, Number(e.target.value) || 200000))}
                className="w-24 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
              />
            </label>

            <button
              type="button"
              disabled={loading}
              onClick={() => onRefresh(false)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Recompute</span>
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => onRefresh(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>Sync Live Poll</span>
            </button>
          </div>
        </div>

        {/* Honest SQLite Forward Signal Validation Meter */}
        {intel?.signalEffectiveness && (
          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                Signal Effectiveness Ledger:
              </span>
              <span className="font-mono tabular-nums">
                {intel.signalEffectiveness.totalSnapshotsLogged} logged
              </span>
              <span>·</span>
              <span className="font-mono tabular-nums">
                {intel.signalEffectiveness.resolvedCount} resolved
              </span>
              <span>·</span>
              <span className="font-mono tabular-nums font-semibold">
                Win Rate:{' '}
                {intel.signalEffectiveness.winRatePct !== null
                  ? `${intel.signalEffectiveness.winRatePct.toFixed(1)}% (Avg ${fmtPct(intel.signalEffectiveness.avgNetReturnPct, 2)})`
                  : `Withheld (< ${intel.signalEffectiveness.minSampleForWinRate} resolved)`}
              </span>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {intel.signalEffectiveness.validationNote}
            </span>
          </div>
        )}
      </div>

      {error && (
        <div className="border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 rounded-lg p-3 text-xs">
          {error}
        </div>
      )}

      {actionNotice && (
        <div className="border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 rounded-lg px-3 py-2 text-xs flex items-center justify-between">
          <span>{actionNotice}</span>
          <button type="button" onClick={() => setActionNotice(null)} className="underline ml-3">
            Dismiss
          </button>
        </div>
      )}

      {/* 11 Dedicated Live Recommendation Tabs */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1">
            {RECOMMENDATION_TABS.map((tab) => {
              const count = intel?.tabs?.[tab.id]?.length ?? 0;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-2.5 py-1.5 rounded text-xs font-medium whitespace-nowrap shrink-0 border transition-colors ${
                    isActive
                      ? tab.isWarningTab
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {tab.shortLabel}{' '}
                  <span className="font-mono tabular-nums opacity-80">({count})</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isPatternTab && (
              <button
                type="button"
                onClick={() => setPreSurgeOnly((v) => !v)}
                className={`px-2.5 py-1 rounded border text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  preSurgeOnly
                    ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {preSurgeOnly ? 'Pre-Surge Only ✓' : 'Pre-Surge Only'}
              </button>
            )}
            <div className="inline-flex items-center rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5 text-[11px] font-mono">
              {([5, 10, 25] as const).map((cap) => (
                <button
                  key={cap}
                  type="button"
                  onClick={() => setDisplayLimit(cap)}
                  className={`px-2 py-0.5 rounded whitespace-nowrap shrink-0 ${
                    displayLimit === cap
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {cap === 5 ? 'Max 5' : cap === 10 ? 'Top 10' : 'All'}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Filter ticker / sector..."
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs w-44"
            />
          </div>
        </div>

        <div className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-2 pt-1">
          {activeMeta.isWarningTab ? (
            <ShieldAlert className="w-4 h-4 text-rose-500 shrink-0" />
          ) : (
            <TrendingUp className="w-4 h-4 text-blue-500 shrink-0" />
          )}
          <span>
            <strong className="text-slate-900 dark:text-slate-100">{activeMeta.label}:</strong>{' '}
            {activeMeta.description}
            {totalMatches.length > list.length && (
              <span className="ml-2 font-mono text-[11px] text-slate-500">
                (Showing {list.length} of {totalMatches.length})
              </span>
            )}
          </span>
        </div>
      </div>

      {/* Recommendations List */}
      {loading && !intel ? (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
          Computing multi-factor technical, floorsheet, breakout &amp; fundamental scores...
        </div>
      ) : list.length === 0 ? (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
          No symbols met the strict quantitative criteria for {activeMeta.label} in the current session.
        </div>
      ) : (
        <div className="space-y-3">
          {list.map((rec, idx) => {
            const activePatternSetup =
              activeTab === 'accum_explosive'
                ? rec.accumExplosiveSetup ?? null
                : activeTab === 'downtrend_reversal'
                  ? rec.downtrendReversalSetup ?? null
                  : rec.patternSetup ?? null;
            const showPatternChart =
              Boolean(activePatternSetup) &&
              (isPatternTab || expandedPatternSymbol === rec.symbol);
            return (
              <div
                key={`${activeTab}:${rec.symbol}`}
                className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3"
              >
              {/* Row 1: Symbol Header & Headline Scores */}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-mono text-slate-400">#{idx + 1}</span>
                    <button
                      type="button"
                      onClick={() => onInspectSymbol(rec.symbol)}
                      className="text-base font-bold font-mono text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400"
                    >
                      {rec.symbol}
                    </button>
                    <span className="text-xs text-slate-600 dark:text-slate-300 font-medium">
                      {rec.companyName}
                    </span>
                    <span className="text-slate-400 text-xs">·</span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">{rec.sector}</span>
                    <span className="text-slate-400 text-xs">·</span>
                    <span
                      className={`text-xs font-semibold ${
                        rec.breakoutClassification === 'Strong Breakout' ||
                        rec.breakoutClassification === 'Breakout Confirmation'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : rec.breakoutClassification === 'Early Breakout Setup'
                            ? 'text-blue-600 dark:text-blue-400'
                            : rec.breakoutClassification === 'Failed Breakout' ||
                                rec.breakoutClassification === 'Distribution Warning'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {rec.breakoutClassification}
                    </span>
                    <span className="text-slate-400 text-xs">·</span>
                    <span
                      className={`text-xs font-mono font-semibold ${
                        rec.fundamentals.hasData
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      Fund: {rec.fundamentals.hasData ? 'Yes' : 'No'}
                    </span>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      LTP NPR {fmtNum(rec.ltp, 1)}
                    </span>
                    <span
                      className={
                        rec.changePct >= 0
                          ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                          : 'text-rose-600 dark:text-rose-400 font-semibold'
                      }
                    >
                      {fmtPct(rec.changePct, 2)}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-600 dark:text-slate-300">
                      Vol {rec.volume.toLocaleString()} ({rec.rvol20.toFixed(2)}x 20D)
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-600 dark:text-slate-300">
                      Turn NPR {rec.turnoverCr.toFixed(2)} Cr ({rec.rto20.toFixed(2)}x 20D)
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-500 dark:text-slate-400">
                      <Clock className="w-3 h-3 inline mr-1" />
                      {rec.dataFreshness} ({rec.latestDataTimestamp.slice(0, 16).replace('T', ' ')})
                    </span>
                  </div>
                </div>

                {/* Consolidated & Sub-scores */}
                <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
                  <div className="text-right">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Consolidated</div>
                    <div className="text-lg font-bold text-blue-600 dark:text-blue-400">
                      {rec.scores.consolidatedOpportunityScore}/100
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-x-3 gap-y-0.5 text-[11px] border-l border-slate-200 dark:border-slate-800 pl-3">
                    <span>Tech {rec.scores.technicalTrendScore}</span>
                    <span>BO {rec.scores.breakoutScore}</span>
                    <span>Vol {rec.scores.volumeTurnoverScore}</span>
                    <span>FS {rec.scores.floorsheetScore}</span>
                    <span>RS {rec.scores.relativeStrengthScore}</span>
                    <span>Fund {rec.scores.fundamentalScore}</span>
                  </div>
                </div>
              </div>

              {/* Row 2: Trade Plan & Multi-Factor Evidence */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs border-t border-slate-100 dark:border-slate-800 pt-3">
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Trade Execution Plan
                  </div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    <span>
                      Entry: {fmtNum(rec.tradePlan.entryZoneLow, 1)}–{fmtNum(rec.tradePlan.entryZoneHigh, 1)}
                    </span>
                    <span className="text-rose-600 dark:text-rose-400">
                      SL: {fmtNum(rec.tradePlan.stopLoss, 1)}
                    </span>
                    <span className="text-emerald-600 dark:text-emerald-400">
                      T1 / T2: {fmtNum(rec.tradePlan.target1, 1)} / {fmtNum(rec.tradePlan.target2, 1)}
                    </span>
                    <span>
                      Net R:R:{' '}
                      <strong>
                        {rec.tradePlan.netAfterCostRr !== null
                          ? `${rec.tradePlan.netAfterCostRr.toFixed(2)}x`
                          : '—'}
                      </strong>
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    Suggested size: {rec.tradePlan.suggestedShares} kitta (~NPR{' '}
                    {rec.tradePlan.allocatedCapitalNpr.toLocaleString()})
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Technical &amp; Floorsheet Evidence
                  </div>
                  <div className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    RSI {rec.technicals.rsi14 ?? '—'} · ADX {rec.technicals.adx14 ?? '—'} (
                    {rec.technicals.adxTrendLabel}) · RS20D {fmtPct(rec.technicals.rsVsNepse20dPct)}
                    {rec.technicals.alphaOutperformerScore !== undefined && rec.technicals.alphaOutperformerScore !== null
                      ? ` · Alpha ${rec.technicals.alphaOutperformerScore}/100`
                      : ''}
                    {rec.technicals.upDownVol20Ratio !== undefined && rec.technicals.upDownVol20Ratio !== null
                      ? ` · UDV ${rec.technicals.upDownVol20Ratio.toFixed(2)}x`
                      : ''}
                    {rec.technicals.upsideCaptureRatio !== undefined && rec.technicals.upsideCaptureRatio !== null
                      ? ` · UpCap ${rec.technicals.upsideCaptureRatio.toFixed(2)}x`
                      : ''}
                  </div>
                  <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    FS NAS {rec.floorsheet.nasNDayAvg ?? '—'} · Rep Buyers{' '}
                    {rec.floorsheet.repeatedBuyersCount} · Top3 Buy{' '}
                    {rec.floorsheet.top3BuyerSharePct !== null
                      ? `${rec.floorsheet.top3BuyerSharePct.toFixed(1)}%`
                      : '—'}
                    {rec.floorsheet.topAccumPctOfFloat !== null &&
                    rec.floorsheet.topAccumPctOfFloat !== undefined
                      ? ` · ${rec.floorsheet.topAccumPctOfFloat.toFixed(2)}% Flt`
                      : ''}
                    {rec.floorsheet.topAccumPctOfPaidUp !== null &&
                    rec.floorsheet.topAccumPctOfPaidUp !== undefined
                      ? ` / ${rec.floorsheet.topAccumPctOfPaidUp.toFixed(2)}% PU`
                      : ''}
                  </div>
                  {rec.floorsheet.brokerAccumPrice !== null && rec.floorsheet.brokerAccumPrice !== undefined && (
                    <div className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                      {rec.floorsheet.brokerAccumSource ?? 'Broker Accum'} Rs {fmtNum(rec.floorsheet.brokerAccumPrice, 1)} → LTP ({fmtPct(rec.floorsheet.distFromAccumPricePct, 1)})
                    </div>
                  )}
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {rec.floorsheet.summaryNote}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Fundamentals &amp; Rationale
                  </div>
                  <div className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    {rec.fundamentals.hasData
                      ? `${rec.fundamentals.verdict} · MOS ${fmtPct(rec.fundamentals.marginOfSafetyPct)} · ROE ${fmtPct(rec.fundamentals.roePct)} · Qtr ${rec.fundamentals.nextQuarterDirection}`
                      : 'Fundamental metrics not yet archived for this ticker.'}
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    {rec.explanation}
                  </p>
                  {rec.warnings.length > 0 && (
                    <div className="text-[11px] text-amber-700 dark:text-amber-400 flex items-start gap-1">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{rec.warnings.join(' · ')}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Row 3: Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busySymbol !== null}
                    onClick={() => void handleStage(rec)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 whitespace-nowrap shrink-0"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Stage to Queue</span>
                  </button>

                  {!activeMeta.isWarningTab && (
                    <button
                      type="button"
                      disabled={busySymbol !== null}
                      onClick={() => void handlePaperBuy(rec)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium whitespace-nowrap shrink-0"
                    >
                      <Briefcase className="w-3.5 h-3.5" />
                      <span>Paper Buy ({selectedPaperAccountId})</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onAddHolding(rec)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    <span>+ Real Holding</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onInspectInAnalyzer(rec.symbol)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 whitespace-nowrap shrink-0"
                  >
                    <CandlestickChart className="w-3.5 h-3.5" />
                    <span>Analyzer</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenValuation(rec.symbol)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 whitespace-nowrap shrink-0"
                  >
                    <BarChart3 className="w-3.5 h-3.5" />
                    <span>Valuation</span>
                  </button>
                  {!isPatternTab && activePatternSetup && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedPatternSymbol(
                          expandedPatternSymbol === rec.symbol ? null : rec.symbol
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 whitespace-nowrap shrink-0"
                    >
                      <TrendingUp className="w-3.5 h-3.5" />
                      <span>
                        {expandedPatternSymbol === rec.symbol
                          ? 'Hide Pattern Chart'
                          : `Pattern Chart (${activePatternSetup.stage})`}
                      </span>
                    </button>
                  )}
                  {onOpenRiskModal && (
                    <button
                      type="button"
                      onClick={() => onOpenRiskModal(rec.symbol)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                    >
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
                      <span>Risk &amp; News</span>
                    </button>
                  )}
                </div>
              </div>

              {showPatternChart && activePatternSetup && (
                <PatternSetupCardVisual symbol={rec.symbol} pattern={activePatternSetup} />
              )}
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
