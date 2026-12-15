import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  ChevronDown,
  ChevronUp,
  History,
  Play,
  RotateCcw,
  Scale,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type {
  CardBacktestCheck,
  DecisionDashboardBrokerRow,
  StockDecisionDashboard,
  TradeDeskRecommendation,
} from '../../types/tradeDesk';

interface StockDecisionDashboardSectionProps {
  recommendation: TradeDeskRecommendation;
  onInspectSymbol: (symbol: string) => void;
  lookbackDays: number;
  defaultExpanded?: boolean;
}

type DashboardTabId =
  | 'intelligence'
  | 'backtest'
  | 'brokers'
  | 'fundamentals'
  | 'industry'
  | 'valuation';
type BrokerFilterMode = 'all' | 'accumulators' | 'distributors';

function fmtNum(v: number | null | undefined, digits = 2, suffix = ''): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${v.toFixed(digits)}${suffix}`;
}

function fmtSignedPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}%`;
}

function fmtSignedRsCr(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : '-'}Rs ${Math.abs(v).toFixed(2)} Cr`;
}

function valuationTextColor(
  status: StockDecisionDashboard['valuationInsights']['valuationStatus']
): string {
  if (status === 'Undervalued') return 'text-emerald-700 dark:text-emerald-400';
  if (status === 'Overvalued') return 'text-rose-700 dark:text-rose-400';
  if (status === 'Fairly Valued') return 'text-blue-700 dark:text-blue-400';
  return 'text-slate-500 dark:text-slate-400';
}

function flowTrendTextColor(
  trend: StockDecisionDashboard['volumeBrokerAnalysis']['netFlowTrend']
): string {
  if (trend.includes('Accumulation')) return 'text-emerald-700 dark:text-emerald-400';
  if (trend.includes('Distribution')) return 'text-rose-700 dark:text-rose-400';
  if (trend === 'Balanced Two-Way') return 'text-amber-700 dark:text-amber-400';
  return 'text-slate-500 dark:text-slate-400';
}

export const StockDecisionDashboardSection: React.FC<StockDecisionDashboardSectionProps> = ({
  recommendation,
  onInspectSymbol,
  lookbackDays,
  defaultExpanded = false,
}) => {
  const dash = recommendation.decisionDashboard;
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [activeTab, setActiveTab] = useState<DashboardTabId>('intelligence');
  const [brokerFilter, setBrokerFilter] = useState<BrokerFilterMode>('all');

  const initialBt = dash?.backtestCheck ?? null;
  const [customBt, setCustomBt] = useState<CardBacktestCheck | null>(null);
  const [btLookback, setBtLookback] = useState<number>(180);
  const [btSlPct, setBtSlPct] = useState<number>(initialBt?.symbolBacktest.stopLossPctUsed ?? 4.5);
  const [btTpPct, setBtTpPct] = useState<number>(initialBt?.symbolBacktest.takeProfitPctUsed ?? 9.5);
  const [btHoldDays, setBtHoldDays] = useState<number>(initialBt?.symbolBacktest.holdingDaysUsed ?? 10);
  const [btLoading, setBtLoading] = useState(false);
  const [btError, setBtError] = useState<string | null>(null);

  useEffect(() => {
    setCustomBt(null);
    setBtError(null);
    if (dash?.backtestCheck) {
      setBtSlPct(dash.backtestCheck.symbolBacktest.stopLossPctUsed);
      setBtTpPct(dash.backtestCheck.symbolBacktest.takeProfitPctUsed);
      setBtHoldDays(dash.backtestCheck.symbolBacktest.holdingDaysUsed);
    }
  }, [
    recommendation.symbol,
    recommendation.methodId,
    dash?.backtestCheck?.symbolBacktest.stopLossPctUsed,
    dash?.backtestCheck?.symbolBacktest.takeProfitPctUsed,
    dash?.backtestCheck?.symbolBacktest.holdingDaysUsed,
  ]);

  const filteredBrokers = useMemo((): DecisionDashboardBrokerRow[] => {
    if (!dash) return [];
    const list = dash.volumeBrokerAnalysis.brokers;
    if (brokerFilter === 'accumulators') {
      return [...list]
        .filter((b) => b.netQty > 0)
        .sort((a, b) => b.netQty - a.netQty || b.totalVolumeShares - a.totalVolumeShares);
    }
    if (brokerFilter === 'distributors') {
      return [...list]
        .filter((b) => b.netQty < 0)
        .sort((a, b) => a.netQty - b.netQty || b.totalVolumeShares - a.totalVolumeShares);
    }
    return list;
  }, [dash, brokerFilter]);

  if (!dash) {
    return null;
  }

  const {
    volumeBrokerAnalysis: vb,
    fundamentalPerformance: fp,
    industryBenchmark: ib,
    valuationInsights: vi,
    decisionIntelligence: di,
    backtestCheck: bc,
  } = dash;

  const activeStrategyBt = customBt?.strategyBacktest ?? bc?.strategyBacktest ?? null;
  const activeSymbolBt = customBt?.symbolBacktest ?? bc?.symbolBacktest ?? null;
  const activeVerdict = customBt?.verdict ?? bc?.verdict ?? 'Insufficient Sample';
  const activeVerdictNote = customBt?.verdictNote ?? bc?.verdictNote ?? '';

  const runCustomBacktest = async () => {
    if (!activeStrategyBt) return;
    setBtLoading(true);
    setBtError(null);
    try {
      const resp = await fetch('/api/trade-desk/backtest-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: recommendation.symbol,
          strategyId: activeStrategyBt.strategyId,
          mappedFromLabel: activeStrategyBt.mappedFromLabel,
          lookbackSessions: btLookback,
          holdingDays: btHoldDays,
          stopLossPct: btSlPct,
          takeProfitPct: btTpPct,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Backtest check failed');
      setCustomBt({
        verdict: json.verdict ?? bc?.verdict ?? 'Insufficient Sample',
        verdictNote: json.verdictNote ?? bc?.verdictNote ?? '',
        symbolBacktest: json.symbolBacktest,
        strategyBacktest: json.strategyBacktest,
      });
    } catch (err) {
      setBtError(err instanceof Error ? err.message : 'Backtest check failed');
    } finally {
      setBtLoading(false);
    }
  };

  const resetCustomBacktest = () => {
    setCustomBt(null);
    setBtError(null);
    setBtLookback(180);
    if (bc) {
      setBtSlPct(bc.symbolBacktest.stopLossPctUsed);
      setBtTpPct(bc.symbolBacktest.takeProfitPctUsed);
      setBtHoldDays(bc.symbolBacktest.holdingDaysUsed);
    }
  };

  const btTabBadge =
    activeSymbolBt && activeSymbolBt.totalTrades > 0
      ? `${activeSymbolBt.winsCount}W-${activeSymbolBt.lossesCount}L`
      : activeStrategyBt
        ? `${activeStrategyBt.winsCount}W-${activeStrategyBt.lossesCount}L`
        : 'W/L';

  const tabs: Array<{ id: DashboardTabId; label: string }> = [
    { id: 'intelligence', label: 'Decision & Risks' },
    { id: 'backtest', label: `Backtest Check (${btTabBadge})` },
    { id: 'brokers', label: `Brokers (${vb.lookbackDays}D · ${vb.brokers.length})` },
    { id: 'fundamentals', label: 'Financials & Div' },
    { id: 'industry', label: `Industry (#${ib.rank ?? '—'}/${ib.rankedCompaniesCount || ib.totalCompanies})` },
    { id: 'valuation', label: 'Fair / Deep Value' },
  ];

  // Range gauge positions for Deep Value -> LTP -> Fair Value
  const rangeValues = [vi.deepValue, vi.ltp, vi.fairValue].filter(
    (x): x is number => x !== null && x > 0
  );
  const minPriceGauge = rangeValues.length > 0 ? Math.min(...rangeValues) * 0.92 : 0;
  const maxPriceGauge = rangeValues.length > 0 ? Math.max(...rangeValues) * 1.08 : 1;
  const gaugePos = (price: number | null): number | null => {
    if (price === null || maxPriceGauge <= minPriceGauge) return null;
    return Math.max(2, Math.min(98, ((price - minPriceGauge) / (maxPriceGauge - minPriceGauge)) * 100));
  };
  const deepGaugePos = gaugePos(vi.deepValue);
  const ltpGaugePos = gaugePos(vi.ltp);
  const fairGaugePos = gaugePos(vi.fairValue);

  return (
    <div className="rounded-md border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 px-3 py-2.5 space-y-2.5">
      {/* Compact Decision Snapshot Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-4 gap-y-2 text-[11px] font-mono tabular-nums">
        {/* 1. Valuation Status & Fair/Deep Value */}
        <div>
          <div className="font-sans text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Valuation ({vi.asOfDate})
          </div>
          <div className={`font-bold ${valuationTextColor(vi.valuationStatus)}`}>
            {vi.valuationStatus}
            {vi.upsideToFairValuePct !== null ? ` (${fmtSignedPct(vi.upsideToFairValuePct, 0)})` : ''}
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
            {vi.fairValue !== null
              ? `FV Rs ${vi.fairValue.toFixed(0)} · Deep Rs ${vi.deepValue?.toFixed(0) ?? '—'}`
              : 'Filings Insufficient'}
          </div>
        </div>

        {/* 2. P/E & P/B vs Industry Avg */}
        <div>
          <div className="font-sans text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
            P/E · P/B vs Ind Avg
          </div>
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            P/E {fmtNum(fp.peRatio, 1, 'x')} · P/B {fmtNum(fp.pbRatio, 2, 'x')}
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400">
            Ind {fmtNum(fp.industryAverage.avgPe, 1, 'x')} · {fmtNum(fp.industryAverage.avgPb, 2, 'x')}
          </div>
        </div>

        {/* 3. PEG Ratio vs Industry Avg */}
        <div title={fp.pegBasisNote}>
          <div className="font-sans text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
            PEG (P/E ÷ Growth)
          </div>
          <div
            className={`font-semibold ${
              fp.pegRatio !== null && fp.pegRatio <= 1.2
                ? 'text-emerald-700 dark:text-emerald-400'
                : fp.pegRatio !== null && fp.pegRatio >= 2.8
                  ? 'text-rose-700 dark:text-rose-400'
                  : 'text-slate-900 dark:text-slate-100'
            }`}
          >
            {fp.pegRatio !== null ? `${fp.pegRatio.toFixed(2)}x` : 'N/A'}
            <span className="ml-1 font-normal text-[10px] text-slate-500 dark:text-slate-400">
              (Ind {fmtNum(fp.industryAverage.avgPeg, 2, 'x')})
            </span>
          </div>
          <div className="font-sans text-[10px] text-slate-500 dark:text-slate-400 truncate">
            {fp.pegGrowthBasisPct !== null ? `Gr ${fmtSignedPct(fp.pegGrowthBasisPct, 1)}` : fp.pegBasisNote}
          </div>
        </div>

        {/* 4. EPS (TTM) & Latest YoY */}
        <div>
          <div className="font-sans text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
            EPS (TTM) · {fp.asOfPeriod ?? 'Latest'}
          </div>
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            {fp.epsTtm !== null ? `Rs ${fp.epsTtm.toFixed(2)}` : '—'}
            {fp.latestQuarterYoY?.epsGrowthPct !== null &&
            fp.latestQuarterYoY?.epsGrowthPct !== undefined ? (
              <span
                className={`ml-1 ${
                  fp.latestQuarterYoY.epsGrowthPct >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                ({fmtSignedPct(fp.latestQuarterYoY.epsGrowthPct, 0)})
              </span>
            ) : null}
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400">
            ROE {fmtNum(fp.roePct, 1, '%')} · Ind EPS {fmtNum(fp.industryAverage.avgEps, 1)}
          </div>
        </div>

        {/* 5. Expected Dividend */}
        <div title={vi.expectedDividend.basisNote}>
          <div className="font-sans text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Exp Div · {vi.expectedDividend.confidence}
          </div>
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            {vi.expectedDividend.expectedTotalPct !== null
              ? `${vi.expectedDividend.expectedTotalPct.toFixed(1)}%`
              : 'Insuff. Data'}
            {vi.expectedDividend.estimatedYieldAtLtpPct !== null ? (
              <span className="ml-1 text-[10px] text-emerald-600 dark:text-emerald-400">
                ({vi.expectedDividend.estimatedYieldAtLtpPct.toFixed(1)}% Yld)
              </span>
            ) : null}
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
            {vi.expectedDividend.expectedTotalPct !== null
              ? `Cash ${vi.expectedDividend.expectedCashPct?.toFixed(1) ?? 0}% + Bon ${vi.expectedDividend.expectedBonusPct?.toFixed(1) ?? 0}%`
              : vi.expectedDividend.insufficientReason ?? 'Needs EPS & payout history'}
          </div>
        </div>

        {/* 6. Industry Rank & N-Day Vol */}
        <div>
          <div className="font-sans text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Industry Rank · {vb.sessionsUsed}D Vol
          </div>
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            {ib.rank !== null ? `#${ib.rank} / ${ib.rankedCompaniesCount}` : 'Unranked'}
            <span className="ml-1.5 text-[10px] font-normal text-slate-500 dark:text-slate-400">
              · {vb.totalVolumeShares.toLocaleString()} sh
            </span>
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
            {ib.topCompany ? `Top ${ib.topCompany.symbol}` : ''}
            {ib.bottomCompany ? ` · Bot ${ib.bottomCompany.symbol}` : ''}
          </div>
        </div>
      </div>

      {/* Historical Strategy & Stock Backtest Check Strip (Visible Immediately on Card) */}
      {bc && activeStrategyBt && activeSymbolBt && (
        <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 min-w-0 flex-1">
            <div>
              <span className="font-sans text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400 mr-1.5">
                Backtest Check:
              </span>
              <span
                className={`font-sans font-semibold ${
                  activeVerdict === 'Strong Historical Edge'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : activeVerdict === 'Moderate Historical Edge'
                      ? 'text-blue-700 dark:text-blue-400'
                      : activeVerdict === 'Weak Historical Edge'
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {activeVerdict}
              </span>
            </div>

            <div className="text-slate-700 dark:text-slate-300">
              <span className="font-sans text-slate-500 dark:text-slate-400 mr-1">
                Algo ({activeStrategyBt.strategyName}):
              </span>
              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                {activeStrategyBt.winsCount}W
              </span>
              <span className="text-slate-400 mx-0.5">/</span>
              <span className="text-rose-700 dark:text-rose-400 font-semibold">
                {activeStrategyBt.lossesCount}L
              </span>
              <span className="text-slate-500 dark:text-slate-400 ml-1">
                ({activeStrategyBt.winRatePct.toFixed(0)}% WR ·{' '}
                {activeStrategyBt.beatNepseWinRatePct.toFixed(0)}% Beat-NEPSE · Alpha{' '}
                {fmtSignedPct(activeStrategyBt.avgAlphaVsNepsePct, 1)} · {activeStrategyBt.sessionsEvaluated}D)
              </span>
            </div>

            <div className="text-slate-700 dark:text-slate-300">
              <span className="font-sans text-slate-500 dark:text-slate-400 mr-1">
                {recommendation.symbol} History:
              </span>
              {activeSymbolBt.totalTrades > 0 ? (
                <>
                  <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                    {activeSymbolBt.winsCount}W
                  </span>
                  <span className="text-slate-400 mx-0.5">/</span>
                  <span className="text-rose-700 dark:text-rose-400 font-semibold">
                    {activeSymbolBt.lossesCount}L
                  </span>
                  <span className="text-slate-500 dark:text-slate-400 ml-1">
                    ({activeSymbolBt.beatNepseWinRatePct.toFixed(0)}% Beat-NEPSE · Alpha{' '}
                    {fmtSignedPct(activeSymbolBt.avgAlphaVsNepsePct, 1)})
                  </span>
                </>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">0 triggers ({activeSymbolBt.sessionsEvaluated}D)</span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setExpanded(true);
              setActiveTab('backtest');
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-sans font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <History className="w-3.5 h-3.5" />
            <span>Backtest &amp; W/L Log</span>
          </button>
        </div>
      )}

      {/* Key Insight + Quick Positive/Negative/Risk Bar + Expand Toggle */}
      <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0 flex-1">
          <span className="text-slate-800 dark:text-slate-200 font-medium">
            {di.keyInsight}
          </span>
          {di.riskFlags.length > 0 && (
            <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold text-rose-700 dark:text-rose-400">
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>
                {di.riskFlags.map((f) => f.label).slice(0, 3).join(' · ')}
              </span>
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
        >
          <BarChart3 className="w-3.5 h-3.5" />
          <span>{expanded ? 'Hide Decision Dashboard' : 'Decision Dashboard'}</span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Expandable 5-Pillar Comprehensive Stock Decision Dashboard */}
      {expanded && (
        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-3">
          {/* Sub-Tab Bar & Dated Timestamp Metadata */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              {tabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`px-2.5 py-1 rounded font-medium transition-colors ${
                    activeTab === t.id
                      ? 'bg-slate-900 dark:bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Market {dash.asOfMarketDate} · Fin {fp.asOfPeriod ?? 'None'}
              {fp.publicationDate ? ` (${fp.publicationDate})` : ''} · Coverage {di.dataCompletenessPct}%
            </div>
          </div>

          {/* TAB 1: DECISION-MAKING INTELLIGENCE */}
          {activeTab === 'intelligence' && (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* Key Verdict */}
                <div className="p-2.5 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Valuation Verdict &amp; Key Insight
                  </div>
                  <div className={`text-sm font-bold ${valuationTextColor(di.valuationVerdict)}`}>
                    {di.valuationVerdict}
                    {vi.upsideToFairValuePct !== null ? (
                      <span className="ml-1.5 font-mono text-xs tabular-nums">
                        ({fmtSignedPct(vi.upsideToFairValuePct, 1)} vs FV)
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
                    {di.keyInsight}
                  </p>
                  {vi.insufficiencyReason && (
                    <p className="text-[10px] text-amber-700 dark:text-amber-400">
                      {vi.insufficiencyReason}
                    </p>
                  )}
                </div>

                {/* Strongest Positive Signals */}
                <div className="p-2.5 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                    <TrendingUp className="w-3.5 h-3.5" />
                    <span>Strongest Positive Signals</span>
                  </div>
                  {di.positiveSignals.length === 0 ? (
                    <p className="text-[11px] text-slate-500">
                      No standout fundamental or broker-accumulation positives detected in available filings.
                    </p>
                  ) : (
                    <ul className="space-y-1 text-[11px] text-slate-700 dark:text-slate-300 list-disc pl-4">
                      {di.positiveSignals.map((sig, idx) => (
                        <li key={idx}>{sig}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Strongest Negative Signals */}
                <div className="p-2.5 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-400">
                    <TrendingDown className="w-3.5 h-3.5" />
                    <span>Strongest Negative Signals</span>
                  </div>
                  {di.negativeSignals.length === 0 ? (
                    <p className="text-[11px] text-slate-500">
                      No major valuation, earnings contraction, or distribution negatives flagged.
                    </p>
                  ) : (
                    <ul className="space-y-1 text-[11px] text-slate-700 dark:text-slate-300 list-disc pl-4">
                      {di.negativeSignals.map((sig, idx) => (
                        <li key={idx}>{sig}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Explicit Risk Flags & Data Caveats */}
              {(di.riskFlags.length > 0 || di.dataCaveats.length > 0) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {di.riskFlags.length > 0 && (
                    <div className="p-2.5 rounded border border-rose-200/80 dark:border-rose-900/60 bg-rose-50/40 dark:bg-rose-950/20 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-400">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>Risk Flags ({di.riskFlags.length})</span>
                      </div>
                      <ul className="space-y-1 text-[11px]">
                        {di.riskFlags.map((rf) => (
                          <li key={rf.code} className="text-slate-800 dark:text-slate-200">
                            <span
                              className={`font-mono text-[10px] font-bold uppercase mr-1.5 ${
                                rf.severity === 'high'
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-amber-700 dark:text-amber-400'
                              }`}
                            >
                              [{rf.severity}]
                            </span>
                            <strong>{rf.label}:</strong> {rf.detail}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {di.dataCaveats.length > 0 && (
                    <div className="p-2.5 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-1.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        Data Honesty &amp; Coverage Notes ({di.dataCompletenessPct}% Complete)
                      </div>
                      <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-400 list-disc pl-4">
                        {di.dataCaveats.map((cov, idx) => (
                          <li key={idx}>{cov}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: N-DAY TRADING VOLUME & BROKER ANALYSIS */}
          {activeTab === 'brokers' && (
            <div className="space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/80 dark:bg-slate-950/60 p-2.5 rounded border border-slate-200/80 dark:border-slate-800">
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-[11px] font-mono tabular-nums flex-1">
                  <div>
                    <div className="font-sans text-[10px] text-slate-500">
                      {vb.sessionsUsed}D Total Vol ({vb.dateRangeLabel ?? dash.asOfMarketDate})
                    </div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      {vb.totalVolumeShares.toLocaleString()} sh
                    </div>
                    <div className="text-[10px] text-slate-500">
                      Rs {vb.totalTurnoverCr.toFixed(2)} Cr (Avg {vb.avgDailyVolumeShares.toLocaleString()}/d)
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[10px] text-slate-500">Net Trend</div>
                    <div className={`font-bold ${flowTrendTextColor(vb.netFlowTrend)}`}>
                      {vb.netFlowTrend}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      Top-5 Net {fmtSignedRsCr(vb.netAccumulatedCr)}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[10px] text-slate-500">NAS / DRS</div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      NAS {fmtNum(vb.avgNas, 1)} · DRS {fmtNum(vb.avgDrs, 1)}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      Buy3 {fmtNum(vb.top3BuyerSharePct, 0, '%')} · Sell3 {fmtNum(vb.top3SellerSharePct, 0, '%')}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[10px] text-slate-500">Active Brokers</div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      {vb.activeBrokersCount} brokers
                    </div>
                    <div className="font-sans text-[10px] text-slate-500 truncate">
                      {vb.dataSourceMode}
                    </div>
                  </div>
                  <div className="col-span-2 sm:col-span-1 flex items-center justify-end gap-1">
                    {(
                      [
                        { id: 'all', label: 'All (Vol)' },
                        { id: 'accumulators', label: 'Net Buy' },
                        { id: 'distributors', label: 'Net Sell' },
                      ] as Array<{ id: BrokerFilterMode; label: string }>
                    ).map((bf) => (
                      <button
                        key={bf.id}
                        type="button"
                        onClick={() => setBrokerFilter(bf.id)}
                        className={`px-2 py-1 rounded text-[10px] font-sans font-medium border ${
                          brokerFilter === bf.id
                            ? 'border-blue-600 bg-blue-600 text-white'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {bf.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                {vb.trendSummary}
              </p>

              {filteredBrokers.length === 0 ? (
                <div className="p-4 text-center text-[11px] text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded">
                  No broker floorsheet rows match this filter for the {vb.lookbackDays}D window.
                </div>
              ) : (
                <div className="max-h-64 overflow-auto border border-slate-200/80 dark:border-slate-800 rounded">
                  <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
                    <thead className="sticky top-0 bg-slate-100 dark:bg-slate-950 text-[10px] font-sans text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-1.5 px-2.5">Broker</th>
                        <th className="py-1.5 px-2">Trend</th>
                        <th className="py-1.5 px-2 text-right">Total Vol</th>
                        <th className="py-1.5 px-2 text-right">Buy Vol</th>
                        <th className="py-1.5 px-2 text-right">Sell Vol</th>
                        <th className="py-1.5 px-2 text-right">Net Vol</th>
                        <th className="py-1.5 px-2 text-right">Buy (Cr)</th>
                        <th className="py-1.5 px-2 text-right">Sell (Cr)</th>
                        <th className="py-1.5 px-2 text-right">Net (Cr)</th>
                        <th className="py-1.5 px-2 text-right">Avg Buy / Sell</th>
                        <th className="py-1.5 px-2.5 text-right">% Mkt Vol</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {filteredBrokers.map((b) => (
                        <tr key={b.brokerId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-1.5 px-2.5 font-bold text-slate-900 dark:text-slate-100">
                            #{b.brokerId}
                          </td>
                          <td
                            className={`py-1.5 px-2 font-sans text-[10px] font-medium ${
                              b.stance === 'Accumulating'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : b.stance === 'Distributing'
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {b.stance} ({b.netBuyDays}d↑)
                          </td>
                          <td className="py-1.5 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                            {b.totalVolumeShares.toLocaleString()}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-700 dark:text-slate-300">
                            {b.buyQty.toLocaleString()}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-700 dark:text-slate-300">
                            {b.sellQty.toLocaleString()}
                          </td>
                          <td
                            className={`py-1.5 px-2 text-right font-semibold ${
                              b.netQty > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : b.netQty < 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-500'
                            }`}
                          >
                            {b.netQty > 0 ? `+${b.netQty.toLocaleString()}` : b.netQty.toLocaleString()}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-600 dark:text-slate-300">
                            {b.buyValueCr.toFixed(2)}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-600 dark:text-slate-300">
                            {b.sellValueCr.toFixed(2)}
                          </td>
                          <td
                            className={`py-1.5 px-2 text-right font-semibold ${
                              b.netValueCr > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : b.netValueCr < 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-500'
                            }`}
                          >
                            {b.netValueCr > 0 ? `+${b.netValueCr.toFixed(2)}` : b.netValueCr.toFixed(2)}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-500 dark:text-slate-400">
                            {b.avgBuyRate > 0 ? b.avgBuyRate.toFixed(0) : '—'} /{' '}
                            {b.avgSellRate > 0 ? b.avgSellRate.toFixed(0) : '—'}
                          </td>
                          <td className="py-1.5 px-2.5 text-right text-slate-600 dark:text-slate-300">
                            {b.shareOfTotalVolPct.toFixed(1)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: FUNDAMENTAL PERFORMANCE, 3Y EPS, 3Y DIVIDENDS & YOY */}
          {activeTab === 'fundamentals' && (
            <div className="space-y-3 text-xs">
              {!fp.hasFinancialData ? (
                <div className="p-4 rounded border border-dashed border-slate-200 dark:border-slate-800 text-center text-[11px] text-slate-500">
                  No verified quarterly or annual financial filings are cached for {recommendation.symbol} yet.
                </div>
              ) : (
                <>
                  {/* Multiples vs Industry Avg + Latest Quarter YoY */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="border border-slate-200/80 dark:border-slate-800 rounded overflow-hidden">
                      <div className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200/80 dark:border-slate-800 text-[10px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                        Key Multiples vs {fp.industryAverage.sector} Avg ({fp.asOfPeriod ?? 'Latest'})
                      </div>
                      <table className="w-full text-[11px] font-mono tabular-nums">
                        <thead className="text-[10px] font-sans text-slate-500 border-b border-slate-100 dark:border-slate-800">
                          <tr>
                            <th className="py-1 px-2.5 text-left">Metric</th>
                            <th className="py-1 px-2 text-right">{recommendation.symbol}</th>
                            <th className="py-1 px-2.5 text-right">Ind Avg ({fp.industryAverage.companiesWithFundamentals})</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                          <tr>
                            <td className="py-1 px-2.5 font-sans text-slate-600 dark:text-slate-300">
                              EPS (TTM{fp.isTrailingAnnualized ? ' Annualized' : ''})
                            </td>
                            <td className="py-1 px-2 text-right font-semibold">
                              {fp.epsTtm !== null ? `Rs ${fp.epsTtm.toFixed(2)}` : '—'}
                            </td>
                            <td className="py-1 px-2.5 text-right text-slate-500">
                              {fp.industryAverage.avgEps !== null ? `Rs ${fp.industryAverage.avgEps.toFixed(2)}` : '—'}
                            </td>
                          </tr>
                          <tr>
                            <td className="py-1 px-2.5 font-sans text-slate-600 dark:text-slate-300">
                              EPS ({fp.epsLatestQuarterLabel ?? 'Latest Qtr'})
                            </td>
                            <td className="py-1 px-2 text-right">
                              {fp.epsLatestQuarter !== null ? `Rs ${fp.epsLatestQuarter.toFixed(2)}` : '—'}
                            </td>
                            <td className="py-1 px-2.5 text-right text-slate-400">—</td>
                          </tr>
                          <tr>
                            <td className="py-1 px-2.5 font-sans text-slate-600 dark:text-slate-300">P/E Ratio (TTM)</td>
                            <td className="py-1 px-2 text-right font-semibold">{fmtNum(fp.peRatio, 2, 'x')}</td>
                            <td className="py-1 px-2.5 text-right text-slate-500">{fmtNum(fp.industryAverage.avgPe, 2, 'x')}</td>
                          </tr>
                          <tr>
                            <td className="py-1 px-2.5 font-sans text-slate-600 dark:text-slate-300">Price-to-Book (P/B)</td>
                            <td className="py-1 px-2 text-right font-semibold">{fmtNum(fp.pbRatio, 2, 'x')}</td>
                            <td className="py-1 px-2.5 text-right text-slate-500">{fmtNum(fp.industryAverage.avgPb, 2, 'x')}</td>
                          </tr>
                          <tr title={fp.pegBasisNote}>
                            <td className="py-1 px-2.5 font-sans text-slate-600 dark:text-slate-300">PEG Ratio (P/E ÷ Gr)</td>
                            <td className="py-1 px-2 text-right font-semibold">
                              {fp.pegRatio !== null ? `${fp.pegRatio.toFixed(2)}x` : 'N/A'}
                            </td>
                            <td className="py-1 px-2.5 text-right text-slate-500">{fmtNum(fp.industryAverage.avgPeg, 2, 'x')}</td>
                          </tr>
                          <tr>
                            <td className="py-1 px-2.5 font-sans text-slate-600 dark:text-slate-300">ROE / Net Margin</td>
                            <td className="py-1 px-2 text-right">
                              {fmtNum(fp.roePct, 1, '%')} / {fmtNum(fp.netMarginPct, 1, '%')}
                            </td>
                            <td className="py-1 px-2.5 text-right text-slate-500">
                              {fmtNum(fp.industryAverage.avgRoePct, 1, '%')} / {fmtNum(fp.industryAverage.avgNetMarginPct, 1, '%')}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    {/* Latest Quarter YoY Performance */}
                    <div className="border border-slate-200/80 dark:border-slate-800 rounded overflow-hidden">
                      <div className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200/80 dark:border-slate-800 text-[10px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                        Latest Quarter YoY Performance ({fp.latestQuarterYoY?.currentPeriod ?? 'Latest'} vs{' '}
                        {fp.latestQuarterYoY?.priorPeriod ?? 'Prior Year'})
                      </div>
                      {!fp.latestQuarterYoY ? (
                        <div className="p-4 text-[11px] text-slate-500">
                          Prior-year comparable quarter missing for direct YoY comparison.
                        </div>
                      ) : (
                        <table className="w-full text-[11px] font-mono tabular-nums">
                          <thead className="text-[10px] font-sans text-slate-500 border-b border-slate-100 dark:border-slate-800">
                            <tr>
                              <th className="py-1 px-2.5 text-left">Metric</th>
                              <th className="py-1 px-2 text-right">Current</th>
                              <th className="py-1 px-2 text-right">Prior YoY</th>
                              <th className="py-1 px-2.5 text-right">YoY Δ</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            <tr>
                              <td className="py-1 px-2.5 font-sans text-slate-600 dark:text-slate-300">EPS (NPR)</td>
                              <td className="py-1 px-2 text-right">{fmtNum(fp.latestQuarterYoY.epsCurrent, 2)}</td>
                              <td className="py-1 px-2 text-right text-slate-500">{fmtNum(fp.latestQuarterYoY.epsPrior, 2)}</td>
                              <td
                                className={`py-1 px-2.5 text-right font-semibold ${
                                  (fp.latestQuarterYoY.epsGrowthPct ?? 0) >= 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {fmtSignedPct(fp.latestQuarterYoY.epsGrowthPct, 1)}
                              </td>
                            </tr>
                            <tr>
                              <td className="py-1 px-2.5 font-sans text-slate-600 dark:text-slate-300">Net Profit (Cr)</td>
                              <td className="py-1 px-2 text-right">{fmtNum(fp.latestQuarterYoY.netProfitCurrentCr, 2)}</td>
                              <td className="py-1 px-2 text-right text-slate-500">{fmtNum(fp.latestQuarterYoY.netProfitPriorCr, 2)}</td>
                              <td
                                className={`py-1 px-2.5 text-right font-semibold ${
                                  (fp.latestQuarterYoY.netProfitGrowthPct ?? 0) >= 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {fmtSignedPct(fp.latestQuarterYoY.netProfitGrowthPct, 1)}
                              </td>
                            </tr>
                            <tr>
                              <td className="py-1 px-2.5 font-sans text-slate-600 dark:text-slate-300">Revenue (Cr)</td>
                              <td className="py-1 px-2 text-right">{fmtNum(fp.latestQuarterYoY.revenueCurrentCr, 2)}</td>
                              <td className="py-1 px-2 text-right text-slate-500">{fmtNum(fp.latestQuarterYoY.revenuePriorCr, 2)}</td>
                              <td
                                className={`py-1 px-2.5 text-right font-semibold ${
                                  (fp.latestQuarterYoY.revenueGrowthPct ?? 0) >= 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {fmtSignedPct(fp.latestQuarterYoY.revenueGrowthPct, 1)}
                              </td>
                            </tr>
                            <tr>
                              <td className="py-1 px-2.5 font-sans text-slate-600 dark:text-slate-300">ROE (%)</td>
                              <td className="py-1 px-2 text-right">{fmtNum(fp.latestQuarterYoY.roeCurrentPct, 1, '%')}</td>
                              <td className="py-1 px-2 text-right text-slate-500">{fmtNum(fp.latestQuarterYoY.roePriorPct, 1, '%')}</td>
                              <td
                                className={`py-1 px-2.5 text-right font-semibold ${
                                  (fp.latestQuarterYoY.roeDeltaPp ?? 0) >= 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {fp.latestQuarterYoY.roeDeltaPp !== null
                                  ? `${fp.latestQuarterYoY.roeDeltaPp >= 0 ? '+' : ''}${fp.latestQuarterYoY.roeDeltaPp.toFixed(1)} pp`
                                  : '—'}
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      )}
                    </div>
                  </div>

                  {/* 3-Year Historical EPS & 3-Year Dividend History */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="border border-slate-200/80 dark:border-slate-800 rounded overflow-hidden">
                      <div className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200/80 dark:border-slate-800 text-[10px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                        Historical EPS — Last 3 Fiscal Years
                      </div>
                      {fp.historicalEps3Y.length === 0 ? (
                        <div className="p-3 text-[11px] text-slate-500">No multi-FY EPS history archived.</div>
                      ) : (
                        <table className="w-full text-[11px] font-mono tabular-nums">
                          <thead className="text-[10px] font-sans text-slate-500 border-b border-slate-100 dark:border-slate-800">
                            <tr>
                              <th className="py-1 px-2.5 text-left">FY / Basis</th>
                              <th className="py-1 px-2 text-right">EPS</th>
                              <th className="py-1 px-2 text-right">NP (Cr)</th>
                              <th className="py-1 px-2 text-right">BVPS</th>
                              <th className="py-1 px-2.5 text-right">ROE</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {fp.historicalEps3Y.map((row) => (
                              <tr key={`${row.fiscalYear}-${row.periodLabel}`}>
                                <td className="py-1 px-2.5 font-sans">
                                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                                    {row.fiscalYear}
                                  </span>{' '}
                                  <span className="text-[10px] text-slate-500">({row.basis})</span>
                                </td>
                                <td className="py-1 px-2 text-right font-semibold">{fmtNum(row.eps, 2)}</td>
                                <td className="py-1 px-2 text-right text-slate-600 dark:text-slate-300">
                                  {fmtNum(row.netProfitCr, 1)}
                                </td>
                                <td className="py-1 px-2 text-right text-slate-600 dark:text-slate-300">
                                  {fmtNum(row.bvps, 1)}
                                </td>
                                <td className="py-1 px-2.5 text-right text-slate-600 dark:text-slate-300">
                                  {fmtNum(row.roePct, 1, '%')}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>

                    <div className="border border-slate-200/80 dark:border-slate-800 rounded overflow-hidden">
                      <div className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200/80 dark:border-slate-800 text-[10px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                        Dividend History — Last 3 Fiscal Years
                      </div>
                      {fp.dividendHistory3Y.length === 0 ? (
                        <div className="p-3 text-[11px] text-slate-500">
                          No recent dividend distribution records cached in Regulatory KB / Phase 5 archive.
                        </div>
                      ) : (
                        <table className="w-full text-[11px] font-mono tabular-nums">
                          <thead className="text-[10px] font-sans text-slate-500 border-b border-slate-100 dark:border-slate-800">
                            <tr>
                              <th className="py-1 px-2.5 text-left">FY</th>
                              <th className="py-1 px-2 text-right">Cash %</th>
                              <th className="py-1 px-2 text-right">Bonus %</th>
                              <th className="py-1 px-2 text-right">Total %</th>
                              <th className="py-1 px-2 text-right">Yld@LTP</th>
                              <th className="py-1 px-2.5 text-right">Book Close</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {fp.dividendHistory3Y.map((d) => (
                              <tr key={d.fiscalYear} title={d.headline}>
                                <td className="py-1 px-2.5 font-semibold text-slate-900 dark:text-slate-100">
                                  {d.fiscalYear}
                                </td>
                                <td className="py-1 px-2 text-right">{d.cashPct.toFixed(1)}%</td>
                                <td className="py-1 px-2 text-right">{d.bonusPct.toFixed(1)}%</td>
                                <td className="py-1 px-2 text-right font-semibold text-emerald-700 dark:text-emerald-400">
                                  {d.totalPct.toFixed(1)}%
                                </td>
                                <td className="py-1 px-2 text-right text-slate-600 dark:text-slate-300">
                                  {fmtNum(d.dividendYieldAtLtpPct, 2, '%')}
                                </td>
                                <td className="py-1 px-2.5 text-right text-[10px] text-slate-500">
                                  {d.bookClosureDate ?? '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 4: INDUSTRY BENCHMARKING */}
          {activeTab === 'industry' && (
            <div className="space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/80 dark:bg-slate-950/60 px-3 py-2 rounded border border-slate-200/80 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {ib.scopeLabel}
                  </span>
                </div>
                <div className="font-mono tabular-nums text-[11px] text-slate-700 dark:text-slate-200">
                  {ib.rank !== null ? (
                    <>
                      Rank <strong>#{ib.rank}</strong> of {ib.rankedCompaniesCount}
                      {ib.percentileRank !== null ? ` (Top ${(100 - ib.percentileRank).toFixed(0)}%)` : ''}
                    </>
                  ) : (
                    'Unranked (No Filings)'
                  )}
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200/80 dark:border-slate-800 rounded">
                <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
                  <thead className="bg-slate-100 dark:bg-slate-950 text-[10px] font-sans text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-1.5 px-2.5">Financial Indicator</th>
                      <th className="py-1.5 px-2.5 text-right font-semibold text-blue-700 dark:text-blue-400">
                        {ib.selected.symbol} (Selected)
                      </th>
                      <th className="py-1.5 px-2.5 text-right">
                        {ib.sector} Avg
                      </th>
                      <th className="py-1.5 px-2.5 text-right text-emerald-700 dark:text-emerald-400">
                        {ib.topCompany ? (
                          <button
                            type="button"
                            onClick={() => onInspectSymbol(ib.topCompany!.symbol)}
                            className="hover:underline font-semibold"
                          >
                            #1 {ib.topCompany.symbol} (Top)
                          </button>
                        ) : (
                          'Top Peer'
                        )}
                      </th>
                      <th className="py-1.5 px-2.5 text-right text-rose-700 dark:text-rose-400">
                        {ib.bottomCompany ? (
                          <button
                            type="button"
                            onClick={() => onInspectSymbol(ib.bottomCompany!.symbol)}
                            className="hover:underline font-semibold"
                          >
                            #{ib.rankedCompaniesCount} {ib.bottomCompany.symbol} (Bottom)
                          </button>
                        ) : (
                          'Bottom Peer'
                        )}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {[
                      {
                        label: 'Composite Rank Score',
                        sel: fmtNum(ib.selected.compositeScore, 0, '/100'),
                        avg: '—',
                        top: fmtNum(ib.topCompany?.compositeScore, 0, '/100'),
                        bot: fmtNum(ib.bottomCompany?.compositeScore, 0, '/100'),
                      },
                      {
                        label: 'LTP (NPR)',
                        sel: ib.selected.ltp ? `Rs ${ib.selected.ltp.toFixed(1)}` : '—',
                        avg: '—',
                        top: ib.topCompany?.ltp ? `Rs ${ib.topCompany.ltp.toFixed(1)}` : '—',
                        bot: ib.bottomCompany?.ltp ? `Rs ${ib.bottomCompany.ltp.toFixed(1)}` : '—',
                      },
                      {
                        label: 'EPS (TTM)',
                        sel: fmtNum(ib.selected.eps, 2),
                        avg: fmtNum(fp.industryAverage.avgEps, 2),
                        top: fmtNum(ib.topCompany?.eps, 2),
                        bot: fmtNum(ib.bottomCompany?.eps, 2),
                      },
                      {
                        label: 'P/E Ratio',
                        sel: fmtNum(ib.selected.pe, 2, 'x'),
                        avg: fmtNum(fp.industryAverage.avgPe, 2, 'x'),
                        top: fmtNum(ib.topCompany?.pe, 2, 'x'),
                        bot: fmtNum(ib.bottomCompany?.pe, 2, 'x'),
                      },
                      {
                        label: 'Price-to-Book (P/B)',
                        sel: fmtNum(ib.selected.pb, 2, 'x'),
                        avg: fmtNum(fp.industryAverage.avgPb, 2, 'x'),
                        top: fmtNum(ib.topCompany?.pb, 2, 'x'),
                        bot: fmtNum(ib.bottomCompany?.pb, 2, 'x'),
                      },
                      {
                        label: 'PEG Ratio (P/E ÷ Growth)',
                        sel: ib.selected.peg !== null ? `${ib.selected.peg.toFixed(2)}x` : 'N/A',
                        avg: fmtNum(fp.industryAverage.avgPeg, 2, 'x'),
                        top: ib.topCompany?.peg !== null && ib.topCompany?.peg !== undefined ? `${ib.topCompany.peg.toFixed(2)}x` : 'N/A',
                        bot: ib.bottomCompany?.peg !== null && ib.bottomCompany?.peg !== undefined ? `${ib.bottomCompany.peg.toFixed(2)}x` : 'N/A',
                      },
                      {
                        label: 'ROE %',
                        sel: fmtNum(ib.selected.roePct, 1, '%'),
                        avg: fmtNum(fp.industryAverage.avgRoePct, 1, '%'),
                        top: fmtNum(ib.topCompany?.roePct, 1, '%'),
                        bot: fmtNum(ib.bottomCompany?.roePct, 1, '%'),
                      },
                      {
                        label: 'Net Profit Margin %',
                        sel: fmtNum(ib.selected.netMarginPct, 1, '%'),
                        avg: fmtNum(fp.industryAverage.avgNetMarginPct, 1, '%'),
                        top: fmtNum(ib.topCompany?.netMarginPct, 1, '%'),
                        bot: fmtNum(ib.bottomCompany?.netMarginPct, 1, '%'),
                      },
                      {
                        label: 'Latest Dividend Yield %',
                        sel: fmtNum(ib.selected.latestDividendYieldPct, 2, '%'),
                        avg: fmtNum(fp.industryAverage.avgDividendYieldPct, 2, '%'),
                        top: fmtNum(ib.topCompany?.latestDividendYieldPct, 2, '%'),
                        bot: fmtNum(ib.bottomCompany?.latestDividendYieldPct, 2, '%'),
                      },
                      {
                        label: 'Expected FY Dividend %',
                        sel: fmtNum(ib.selected.expectedDividendPct, 1, '%'),
                        avg: '—',
                        top: fmtNum(ib.topCompany?.expectedDividendPct, 1, '%'),
                        bot: fmtNum(ib.bottomCompany?.expectedDividendPct, 1, '%'),
                      },
                      {
                        label: 'Fair Value Upside %',
                        sel: fmtSignedPct(ib.selected.upsideToFairValuePct, 1),
                        avg: '—',
                        top: fmtSignedPct(ib.topCompany?.upsideToFairValuePct, 1),
                        bot: fmtSignedPct(ib.bottomCompany?.upsideToFairValuePct, 1),
                      },
                    ].map((r) => (
                      <tr key={r.label} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-1.5 px-2.5 font-sans text-slate-700 dark:text-slate-300">{r.label}</td>
                        <td className="py-1.5 px-2.5 text-right font-semibold text-slate-900 dark:text-slate-100">
                          {r.sel}
                        </td>
                        <td className="py-1.5 px-2.5 text-right text-slate-500">{r.avg}</td>
                        <td className="py-1.5 px-2.5 text-right text-emerald-700 dark:text-emerald-400">
                          {r.top}
                        </td>
                        <td className="py-1.5 px-2.5 text-right text-rose-700 dark:text-rose-400">
                          {r.bot}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 5: VALUATION & EXPECTED DIVIDEND INSIGHTS */}
          {activeTab === 'valuation' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
              {/* Deep Value vs Fair Value vs LTP */}
              <div className="p-3 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                    <Scale className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    <span>Deep Value &amp; Fair Value Positioning ({vi.asOfDate})</span>
                  </div>
                  <span className={`font-mono font-bold text-xs ${valuationTextColor(vi.valuationStatus)}`}>
                    {vi.valuationStatus}
                  </span>
                </div>

                {vi.valuationStatus === 'Insufficient Data' ? (
                  <p className="text-[11px] text-amber-700 dark:text-amber-400">
                    {vi.insufficiencyReason ?? 'Verified EPS/BVPS statements are unavailable to compute Fair or Deep Value.'}
                  </p>
                ) : (
                  <>
                    <div className="grid grid-cols-3 gap-2 font-mono tabular-nums text-[11px]">
                      <div>
                        <div className="font-sans text-[10px] text-slate-500">Deep Value</div>
                        <div className="font-bold text-indigo-700 dark:text-indigo-400">
                          {vi.deepValue !== null ? `Rs ${vi.deepValue.toFixed(0)}` : '—'}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {fmtSignedPct(vi.upsideToDeepValuePct, 1)} vs LTP
                        </div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-slate-500">Current LTP</div>
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          Rs {vi.ltp.toFixed(1)}
                        </div>
                        <div className="text-[10px] text-slate-500">Market Price</div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-slate-500">Fair Value</div>
                        <div className="font-bold text-emerald-700 dark:text-emerald-400">
                          {vi.fairValue !== null ? `Rs ${vi.fairValue.toFixed(0)}` : '—'}
                        </div>
                        <div
                          className={`text-[10px] font-semibold ${
                            (vi.upsideToFairValuePct ?? 0) >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {fmtSignedPct(vi.upsideToFairValuePct, 1)} vs LTP
                        </div>
                      </div>
                    </div>

                    {/* Visual Range Bar */}
                    {ltpGaugePos !== null && (
                      <div className="space-y-1 pt-1">
                        <div className="relative h-2 w-full rounded bg-slate-200 dark:bg-slate-800">
                          {deepGaugePos !== null && (
                            <div
                              title={`Deep Value: Rs ${vi.deepValue?.toFixed(0)}`}
                              className="absolute top-0 bottom-0 w-1 bg-indigo-600 dark:bg-indigo-400"
                              style={{ left: `${deepGaugePos}%` }}
                            />
                          )}
                          {fairGaugePos !== null && (
                            <div
                              title={`Fair Value: Rs ${vi.fairValue?.toFixed(0)}`}
                              className="absolute top-0 bottom-0 w-1 bg-emerald-600 dark:bg-emerald-400"
                              style={{ left: `${fairGaugePos}%` }}
                            />
                          )}
                          <div
                            title={`Current LTP: Rs ${vi.ltp.toFixed(1)}`}
                            className="absolute -top-0.5 w-2.5 h-3 rounded-xs bg-slate-900 dark:bg-white border border-white dark:border-slate-900"
                            style={{ left: `calc(${ltpGaugePos}% - 5px)` }}
                          />
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 space-y-0.5">
                          {vi.deepValueBasis && <div>Deep Value: {vi.deepValueBasis}</div>}
                          {vi.fairValueBasis && <div>Fair Value: {vi.fairValueBasis}</div>}
                        </div>
                      </div>
                    )}
                  </>
                )}

                <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
                  <strong>Peer Multiple Context:</strong> {vi.peerValuationComparison.summaryNote}
                </div>
              </div>

              {/* Expected Current-FY Dividend & Peer Comparison */}
              <div className="p-3 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                    Expected Current-FY Dividend Forecast
                  </span>
                  <span className="font-mono text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                    Confidence: {vi.expectedDividend.confidence}
                  </span>
                </div>

                {vi.expectedDividend.expectedTotalPct === null ? (
                  <div className="text-[11px] text-amber-700 dark:text-amber-400">
                    {vi.expectedDividend.insufficientReason ?? vi.expectedDividend.basisNote}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums text-[11px]">
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">Expected Total</div>
                      <div className="font-bold text-emerald-700 dark:text-emerald-400">
                        {vi.expectedDividend.expectedTotalPct.toFixed(1)}%
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Yield {fmtNum(vi.expectedDividend.estimatedYieldAtLtpPct, 2, '%')}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">Cash / Bonus Split</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {vi.expectedDividend.expectedCashPct?.toFixed(1) ?? '0.0'}% /{' '}
                        {vi.expectedDividend.expectedBonusPct?.toFixed(1) ?? '0.0'}%
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">Payout Ratio</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {fmtNum(vi.expectedDividend.payoutRatioBasisPct, 0, '%')}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">EPS Coverage</div>
                      <div
                        className={`font-semibold ${
                          (vi.expectedDividend.earningsCoverageRatio ?? 0) >= 1.25
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {fmtNum(vi.expectedDividend.earningsCoverageRatio, 2, 'x')}
                      </div>
                    </div>
                  </div>
                )}

                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                  {vi.expectedDividend.basisNote}
                </p>

                {(ib.topCompany || ib.bottomCompany) && (
                  <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 grid grid-cols-2 gap-2 font-mono tabular-nums text-[10px]">
                    {ib.topCompany && (
                      <div>
                        <div className="font-sans text-slate-500">Vs Top ({ib.topCompany.symbol})</div>
                        <div className="text-slate-800 dark:text-slate-200">
                          Exp Div {fmtNum(ib.topCompany.expectedDividendPct, 1, '%')} · FV Upside{' '}
                          {fmtSignedPct(ib.topCompany.upsideToFairValuePct, 0)}
                        </div>
                      </div>
                    )}
                    {ib.bottomCompany && (
                      <div>
                        <div className="font-sans text-slate-500">Vs Bottom ({ib.bottomCompany.symbol})</div>
                        <div className="text-slate-800 dark:text-slate-200">
                          Exp Div {fmtNum(ib.bottomCompany.expectedDividendPct, 1, '%')} · FV Upside{' '}
                          {fmtSignedPct(ib.bottomCompany.upsideToFairValuePct, 0)}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 6: CAUSAL BACKTEST CHECK & HISTORICAL STRATEGY WIN/LOSS */}
          {activeTab === 'backtest' && bc && activeStrategyBt && activeSymbolBt && (
            <div className="space-y-3 text-xs">
              <div className="p-2.5 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5 min-w-0 flex-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Walk-Forward Backtest Verdict ({activeStrategyBt.mappedFromLabel})
                  </div>
                  <div className="text-[11px] font-medium text-slate-900 dark:text-slate-100">
                    {activeVerdictNote}
                  </div>
                </div>
                <div className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                  SL -{activeSymbolBt.stopLossPctUsed.toFixed(1)}% · TP +{activeSymbolBt.takeProfitPctUsed.toFixed(1)}% · Max {activeSymbolBt.holdingDaysUsed}D
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {/* Left: Market-Wide Algorithm Historical Win/Loss */}
                <div className="p-3 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                        Algorithm Track Record (All NEPSE)
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {activeStrategyBt.strategyName} · {activeStrategyBt.evaluatedFrom || '—'} → {activeStrategyBt.evaluatedTo || '—'} ({activeStrategyBt.sessionsEvaluated}D)
                      </div>
                    </div>
                    <div className="font-mono tabular-nums text-xs font-bold">
                      <span className="text-emerald-700 dark:text-emerald-400">
                        {activeStrategyBt.winsCount}W
                      </span>
                      <span className="text-slate-400 mx-1">/</span>
                      <span className="text-rose-700 dark:text-rose-400">
                        {activeStrategyBt.lossesCount}L
                      </span>
                    </div>
                  </div>

                  {activeStrategyBt.totalTrades > 0 && (
                    <div className="space-y-1">
                      <div className="h-2 w-full rounded-xs bg-rose-500/80 dark:bg-rose-600/70 overflow-hidden flex">
                        <div
                          className="h-full bg-emerald-600 dark:bg-emerald-500"
                          style={{ width: `${Math.max(0, Math.min(100, activeStrategyBt.beatNepseWinRatePct))}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        <span>
                          Beat-NEPSE {activeStrategyBt.beatNepseWinRatePct.toFixed(1)}% · Raw WR{' '}
                          {activeStrategyBt.winRatePct.toFixed(1)}% ({activeStrategyBt.totalTrades})
                        </span>
                        <span>OOS Beat {activeStrategyBt.outOfSampleBeatNepseWinRatePct.toFixed(1)}%</span>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 font-mono tabular-nums text-[11px] pt-1 border-t border-slate-200/70 dark:border-slate-800">
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">Avg Alpha vs NEPSE</div>
                      <div
                        className={`font-semibold ${
                          activeStrategyBt.avgAlphaVsNepsePct >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {fmtSignedPct(activeStrategyBt.avgAlphaVsNepsePct, 2)}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">+5% Margin Beat</div>
                      <div className="font-semibold text-blue-700 dark:text-blue-400">
                        {activeStrategyBt.hugeMarginBeatRatePct.toFixed(1)}%
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">Uptrend Beat / Alpha</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {activeStrategyBt.uptrendWindowStats.beatNepseWinRatePct.toFixed(0)}% /{' '}
                        {fmtSignedPct(activeStrategyBt.uptrendWindowStats.avgAlphaVsNepsePct, 1)}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">PF / Max DD</div>
                      <div className="text-slate-800 dark:text-slate-200">
                        {activeStrategyBt.profitFactor !== null ? activeStrategyBt.profitFactor.toFixed(2) : '—'} / {activeStrategyBt.maxDrawdownPct.toFixed(1)}%
                      </div>
                    </div>
                  </div>

                  {/* Regime Win/Loss Split */}
                  <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1.5">
                      Beat-NEPSE &amp; Alpha By Market Regime
                    </div>
                    <div className="grid grid-cols-3 gap-2 font-mono tabular-nums text-[10px]">
                      {activeStrategyBt.regimeBreakdown.map((reg) => (
                        <div
                          key={reg.regime}
                          className="p-1.5 rounded border border-slate-200/70 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50"
                        >
                          <div className="font-sans font-medium text-slate-600 dark:text-slate-300">
                            {reg.regime} ({reg.trades})
                          </div>
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            Beat {reg.beatNepseWinRatePct.toFixed(0)}% · WR {reg.winRatePct.toFixed(0)}%
                          </div>
                          <div className="text-slate-500 dark:text-slate-400">
                            Alpha {fmtSignedPct(reg.avgAlphaVsNepsePct, 1)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Right: Stock-Specific Historical Backtest Check + Custom Controls */}
                <div className="p-3 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                        {recommendation.symbol} Historical Backtest Check
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {activeSymbolBt.evaluatedFrom || '—'} → {activeSymbolBt.evaluatedTo || '—'} ({activeSymbolBt.sessionsEvaluated} sessions)
                      </div>
                    </div>
                    <div className="font-mono tabular-nums text-xs font-bold">
                      <span className="text-emerald-700 dark:text-emerald-400">
                        {activeSymbolBt.winsCount}W
                      </span>
                      <span className="text-slate-400 mx-1">/</span>
                      <span className="text-rose-700 dark:text-rose-400">
                        {activeSymbolBt.lossesCount}L
                      </span>
                    </div>
                  </div>

                  {/* Interactive Stress-Test Controls */}
                  <div className="flex flex-wrap items-end gap-2 pt-1.5 pb-2 border-y border-slate-200/70 dark:border-slate-800 text-[10px] font-mono tabular-nums">
                    <label className="space-y-0.5">
                      <span className="block font-sans text-slate-500">Sessions</span>
                      <input
                        type="number"
                        min={25}
                        max={360}
                        value={btLookback}
                        onChange={(e) => setBtLookback(Math.max(25, Math.min(360, Number(e.target.value) || 180)))}
                        className="w-16 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="block font-sans text-slate-500">SL %</span>
                      <input
                        type="number"
                        step="0.5"
                        min={1.5}
                        max={18}
                        value={btSlPct}
                        onChange={(e) => setBtSlPct(Math.max(1.5, Math.min(18, Number(e.target.value) || 4.5)))}
                        className="w-14 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="block font-sans text-slate-500">Target %</span>
                      <input
                        type="number"
                        step="0.5"
                        min={2}
                        max={40}
                        value={btTpPct}
                        onChange={(e) => setBtTpPct(Math.max(2, Math.min(40, Number(e.target.value) || 9.5)))}
                        className="w-14 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="block font-sans text-slate-500">Max Hold D</span>
                      <input
                        type="number"
                        min={2}
                        max={30}
                        value={btHoldDays}
                        onChange={(e) => setBtHoldDays(Math.max(2, Math.min(30, Number(e.target.value) || 10)))}
                        className="w-14 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={btLoading}
                      onClick={() => void runCustomBacktest()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-900 dark:bg-blue-600 text-white font-sans font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Play className="w-3 h-3" />
                      <span>{btLoading ? 'Testing...' : 'Run Backtest'}</span>
                    </button>
                    {customBt && (
                      <button
                        type="button"
                        onClick={resetCustomBacktest}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-sans hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reset</span>
                      </button>
                    )}
                  </div>

                  {btError && (
                    <div className="text-[11px] text-rose-700 dark:text-rose-400">{btError}</div>
                  )}

                  {activeSymbolBt.totalTrades > 0 && (
                    <div className="h-2 w-full rounded-xs bg-rose-500/80 dark:bg-rose-600/70 overflow-hidden flex">
                      <div
                        className="h-full bg-emerald-600 dark:bg-emerald-500"
                        style={{ width: `${Math.max(0, Math.min(100, activeSymbolBt.winRatePct))}%` }}
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 font-mono tabular-nums text-[11px]">
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">Beat-NEPSE / Raw WR</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {activeSymbolBt.totalTrades > 0
                          ? `${activeSymbolBt.beatNepseWinRatePct.toFixed(0)}% / ${activeSymbolBt.winRatePct.toFixed(0)}%`
                          : '0 trades'}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">Avg Alpha / Avg Net</div>
                      <div
                        className={`font-semibold ${
                          activeSymbolBt.avgAlphaVsNepsePct >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {fmtSignedPct(activeSymbolBt.avgAlphaVsNepsePct, 1)} / {fmtSignedPct(activeSymbolBt.avgNetReturnPct, 1)}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">Best / Worst</div>
                      <div className="text-slate-800 dark:text-slate-200">
                        {fmtSignedPct(activeSymbolBt.bestTradePct, 1)} / {fmtSignedPct(activeSymbolBt.worstTradePct, 1)}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-slate-500">PF / Avg Hold</div>
                      <div className="text-slate-800 dark:text-slate-200">
                        {activeSymbolBt.profitFactor !== null ? activeSymbolBt.profitFactor.toFixed(2) : '—'} / {activeSymbolBt.avgHoldingDays.toFixed(1)}D
                      </div>
                    </div>
                  </div>

                  <p className="text-[10px] text-slate-500 dark:text-slate-400">{activeSymbolBt.note}</p>
                </div>
              </div>

              {/* Simulated Historical Trade Log for This Stock */}
              {activeSymbolBt.recentTrades.length > 0 && (
                <div className="rounded border border-slate-200/80 dark:border-slate-800 overflow-x-auto">
                  <table className="w-full text-[11px] font-mono tabular-nums">
                    <thead className="bg-slate-100/80 dark:bg-slate-800/70 text-[10px] font-sans uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="py-1.5 px-2 text-left">Entry</th>
                        <th className="py-1.5 px-2 text-left">Exit</th>
                        <th className="py-1.5 px-2 text-right">Entry Rs</th>
                        <th className="py-1.5 px-2 text-right">Exit Rs</th>
                        <th className="py-1.5 px-2 text-right">Hold</th>
                        <th className="py-1.5 px-2 text-right">Net %</th>
                        <th className="py-1.5 px-2 text-right">NEPSE %</th>
                        <th className="py-1.5 px-2 text-right">Alpha</th>
                        <th className="py-1.5 px-2 text-left">Outcome</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800">
                      {activeSymbolBt.recentTrades.map((tr, idx) => (
                        <tr key={`${tr.entryDate}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-1.5 px-2 text-left">{tr.entryDate}</td>
                          <td className="py-1.5 px-2 text-left">{tr.exitDate}</td>
                          <td className="py-1.5 px-2 text-right">{tr.entryPrice.toFixed(1)}</td>
                          <td className="py-1.5 px-2 text-right">{tr.exitPrice.toFixed(1)}</td>
                          <td className="py-1.5 px-2 text-right">{tr.holdingDays}D</td>
                          <td
                            className={`py-1.5 px-2 text-right font-semibold ${
                              tr.outcome === 'Win'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {fmtSignedPct(tr.netReturnPct, 2)}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-500 dark:text-slate-400">
                            {fmtSignedPct(tr.nepseReturnPct, 2)}
                          </td>
                          <td
                            className={`py-1.5 px-2 text-right font-semibold ${
                              tr.beatNepse
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {fmtSignedPct(tr.alphaVsNepsePct, 2)}
                          </td>
                          <td className="py-1.5 px-2 text-left font-sans">
                            <span
                              className={`font-semibold mr-1.5 ${
                                tr.outcome === 'Win'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-rose-700 dark:text-rose-400'
                              }`}
                            >
                              {tr.outcome}
                            </span>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400">
                              · {tr.exitReason}
                            </span>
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
    </div>
  );
};
