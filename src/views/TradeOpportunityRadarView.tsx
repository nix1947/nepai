import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Search,
  SlidersHorizontal,
  Star,
  Target,
  X,
} from 'lucide-react';
import {
  EmptyFloorSheetState,
  FloorSheetToolbar,
  formatNprCompact,
} from '../components/floorsheet/FloorSheetHelpers';
import { useWatchlist } from '../hooks/useWatchlist';
import {
  DEFAULT_PHASE2_CONFIG,
  PHASE2_WINDOW_SIZES,
  type PatternDnaMatchResult,
  type Phase2DetectionConfig,
  type Phase2MetricFormulaDoc,
  type Phase2RadarResponse,
  type Phase2Recommendation,
  type Phase2SignalCategory,
  type Phase2StockAnalysisRow,
  type RadarCategoryTag,
} from '../types/phase2';
import type { Phase2RecommendationsResponse } from '../../server/floorSheet/phase2SignalsAndAlerts';

interface TradeOpportunityRadarViewProps {
  onInspectStockFloorSheet: (symbol: string, date?: string) => void;
  onInspectSymbol: (symbol: string) => void;
}

const RADAR_CATEGORIES: Array<'ALL' | RadarCategoryTag> = [
  'ALL',
  'Top Accumulation',
  'Early Breakout',
  'Continuous Buying',
  'Supply Absorption',
  'Seller Exhaustion',
  'Broker Rotation',
  'Unusual Activity',
  'Pattern Match',
  'Top Distribution Risk',
  'Continuous Selling',
];

const SIGNAL_CATEGORIES: Array<'ALL' | Phase2SignalCategory> = [
  'ALL',
  'Intraday',
  'Early Accumulation',
  'Confirmed Breakout',
  'Swing',
  'Positional',
  'Distribution / Exit Warning',
];

type SortField =
  | 'oqs'
  | 'cai'
  | 'brs'
  | 'sai'
  | 'sei'
  | 'bri'
  | 'cdi'
  | 'dps'
  | 'turnover';

export const TradeOpportunityRadarView: React.FC<TradeOpportunityRadarViewProps> = ({
  onInspectStockFloorSheet,
  onInspectSymbol,
}) => {
  const { hasSymbol, toggleSymbol } = useWatchlist();
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [subTab, setSubTab] = useState<'radar' | 'signals'>('radar');
  const [configOpen, setConfigOpen] = useState<boolean>(false);
  const [config, setConfig] = useState<Phase2DetectionConfig>(DEFAULT_PHASE2_CONFIG);
  const [radarData, setRadarData] = useState<Phase2RadarResponse | null>(null);
  const [signalsData, setSignalsData] = useState<Phase2RecommendationsResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<'ALL' | RadarCategoryTag>('ALL');
  const [signalCatFilter, setSignalCatFilter] = useState<'ALL' | Phase2SignalCategory>('ALL');
  const [watchlistOnly, setWatchlistOnly] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [sortBy, setSortBy] = useState<SortField>('oqs');

  const [formulasOpen, setFormulasOpen] = useState<boolean>(false);
  const [formulas, setFormulas] = useState<Phase2MetricFormulaDoc[]>([]);

  const [drillSymbol, setDrillSymbol] = useState<string | null>(null);
  const [drillLoading, setDrillLoading] = useState<boolean>(false);
  const [drillDetail, setDrillDetail] = useState<{
    stock: Phase2StockAnalysisRow;
    patternDna: PatternDnaMatchResult | null;
    recommendations: Phase2Recommendation[];
  } | null>(null);

  const buildQuery = useCallback(
    (dateOverride?: string, cfg: Phase2DetectionConfig = config) => {
      const p = new URLSearchParams();
      const target = dateOverride !== undefined ? dateOverride : selectedDate;
      if (target) p.set('date', target);
      (Object.keys(cfg) as Array<keyof Phase2DetectionConfig>).forEach((k) => {
        p.set(k, String(cfg[k]));
      });
      return p.toString();
    },
    [config, selectedDate]
  );

  const fetchAll = useCallback(
    async (dateOverride?: string, cfgOverride?: Phase2DetectionConfig) => {
      setLoading(true);
      setError(null);
      try {
        const qs = buildQuery(dateOverride, cfgOverride ?? config);
        const [rRes, sRes] = await Promise.all([
          fetch(`/api/phase2/radar?${qs}`),
          fetch(`/api/phase2/recommendations?${qs}`),
        ]);
        const rJson = (await rRes.json()) as Phase2RadarResponse & { error?: string };
        const sJson = (await sRes.json()) as Phase2RecommendationsResponse & { error?: string };
        if (!rRes.ok) throw new Error(rJson.error || `HTTP ${rRes.status}`);
        if (!sRes.ok) throw new Error(sJson.error || `HTTP ${sRes.status}`);
        setRadarData(rJson);
        setSignalsData(sJson);
        if (rJson.tradingDate && (!dateOverride || dateOverride !== rJson.tradingDate)) {
          setSelectedDate(rJson.tradingDate);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load Trade Opportunity Radar');
      } finally {
        setLoading(false);
      }
    },
    [buildQuery, config]
  );

  useEffect(() => {
    void fetchAll(selectedDate || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!formulasOpen || formulas.length > 0) return;
    fetch('/api/phase2/formulas')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.formulas)) setFormulas(d.formulas);
      })
      .catch(() => {});
  }, [formulasOpen, formulas.length]);

  useEffect(() => {
    if (!drillSymbol) {
      setDrillDetail(null);
      return;
    }
    setDrillLoading(true);
    const qs = buildQuery(selectedDate || undefined);
    fetch(`/api/phase2/stock/${encodeURIComponent(drillSymbol)}?${qs}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setDrillDetail(d))
      .catch(() => setDrillDetail(null))
      .finally(() => setDrillLoading(false));
  }, [drillSymbol, selectedDate, buildQuery]);

  const filteredStocks = useMemo(() => {
    if (!radarData?.stocks) return [];
    const q = search.trim().toLowerCase();
    const list = radarData.stocks.filter((s) => {
      if (categoryFilter !== 'ALL' && !s.matchedCategories.includes(categoryFilter)) return false;
      if (watchlistOnly && !hasSymbol(s.symbol)) return false;
      if (
        q &&
        !s.symbol.toLowerCase().includes(q) &&
        !s.companyName.toLowerCase().includes(q) &&
        !s.sector.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    list.sort((a, b) => {
      const mA = a.metrics12;
      const mB = b.metrics12;
      switch (sortBy) {
        case 'cai':
          return mB.continuousAccumIndex - mA.continuousAccumIndex;
        case 'brs':
          return mB.breakoutReadinessScore - mA.breakoutReadinessScore;
        case 'sai':
          return mB.supplyAbsorptionIndex - mA.supplyAbsorptionIndex;
        case 'sei':
          return mB.sellerExhaustionIndex - mA.sellerExhaustionIndex;
        case 'bri':
          return mB.brokerRotationIndex - mA.brokerRotationIndex;
        case 'cdi':
          return mB.continuousDistIndex - mA.continuousDistIndex;
        case 'dps':
          return mB.dumpProbabilityScore - mA.dumpProbabilityScore;
        case 'turnover':
          return b.totalValue - a.totalValue;
        default:
          return mB.opportunityQualityScore - mA.opportunityQualityScore;
      }
    });
    return list;
  }, [radarData, categoryFilter, watchlistOnly, hasSymbol, search, sortBy]);

  const filteredSignals = useMemo(() => {
    if (!signalsData?.recommendations) return [];
    const q = search.trim().toLowerCase();
    return signalsData.recommendations.filter((r) => {
      if (signalCatFilter !== 'ALL' && r.category !== signalCatFilter) return false;
      if (watchlistOnly && !hasSymbol(r.symbol)) return false;
      if (
        q &&
        !r.symbol.toLowerCase().includes(q) &&
        !r.companyName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [signalsData, signalCatFilter, watchlistOnly, hasSymbol, search]);

  return (
    <div className="space-y-4">
      <FloorSheetToolbar
        title="Trade Opportunity Radar & Multi-Session Signals"
        subtitle="Multi-session continuous broker accumulation, supply absorption, breakout readiness, distribution risk & 6-category 3-target trading plans."
        selectedDate={selectedDate}
        availableDates={radarData?.availableDates ?? []}
        validation={radarData?.validation ?? null}
        onDateChange={(d) => {
          setSelectedDate(d);
          void fetchAll(d);
        }}
        onDataUpdated={(d) => {
          if (d) setSelectedDate(d);
          void fetchAll(d ?? '');
        }}
        rightExtra={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFormulasOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
            >
              <BookOpen className="w-3.5 h-3.5" />
              12 Phase-2 Metrics
            </button>
            <button
              type="button"
              onClick={() => setConfigOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Thresholds
            </button>
          </div>
        }
      />

      {configOpen && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Configurable Phase 2 Detection Thresholds
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Adjust NAS/DRS minimums, minimum turnover floor, concentration bounds & alert triggers across trading sessions.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfig(DEFAULT_PHASE2_CONFIG);
                  void fetchAll(selectedDate || undefined, DEFAULT_PHASE2_CONFIG);
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300"
              >
                Reset Defaults
              </button>
              <button
                type="button"
                onClick={() => void fetchAll(selectedDate || undefined, config)}
                className="rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3 py-1 text-xs font-medium text-white"
              >
                Apply & Rescan
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
            {(
              [
                ['accumMinNas', 'Min Accum NAS'],
                ['accumMinBsi', 'Min Accum BSI'],
                ['distMinDrs', 'Min Dist DRS'],
                ['minTurnoverNpr', 'Min Turnover (NPR)'],
                ['unusualBuyConcPct', 'Unusual Buy Conc %'],
                ['alertMinConsecAccum', 'Consec Accum Sessions'],
              ] as Array<[keyof Phase2DetectionConfig, string]>
            ).map(([key, label]) => (
              <label key={key} className="text-xs space-y-1">
                <span className="text-slate-500 dark:text-slate-400">{label}</span>
                <input
                  type="number"
                  value={config[key]}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      [key]: Number(e.target.value) || 0,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1 text-xs tabular-nums text-slate-900 dark:text-slate-100"
                />
              </label>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading && !radarData ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
          Evaluating multi-session accumulation, absorption & breakout radar…
        </div>
      ) : !radarData || !radarData.tradingDate ? (
        <EmptyFloorSheetState note={radarData?.dataAvailabilityNote} />
      ) : (
        <>
          {radarData.dataAvailabilityNote && (
            <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-800 dark:text-indigo-200">
              {radarData.dataAvailabilityNote}
            </div>
          )}

          {/* Mode Tabs & Filter Controls */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5">
                <button
                  type="button"
                  onClick={() => setSubTab('radar')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    subTab === 'radar'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800'
                  }`}
                >
                  Opportunity Radar ({radarData.stocks.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab('signals')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    subTab === 'signals'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800'
                  }`}
                >
                  6-Category Trading Plans ({signalsData?.recommendations.length ?? 0})
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter symbol, company, sector…"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setWatchlistOnly((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    watchlistOnly
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Star className="w-3.5 h-3.5" />
                  Watchlist Only
                </button>

                {subTab === 'radar' && (
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SortField)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                  >
                    <option value="oqs">Sort: Opportunity Quality (OQS)</option>
                    <option value="cai">Sort: Continuous Accum (CAI)</option>
                    <option value="brs">Sort: Breakout Readiness (BRS)</option>
                    <option value="sai">Sort: Supply Absorption (SAI)</option>
                    <option value="sei">Sort: Seller Exhaustion (SEI)</option>
                    <option value="bri">Sort: Broker Rotation (BRI)</option>
                    <option value="cdi">Sort: Continuous Dist (CDI)</option>
                    <option value="dps">Sort: Dump Probability (DPS)</option>
                    <option value="turnover">Sort: Turnover</option>
                  </select>
                )}
              </div>
            </div>

            {subTab === 'radar' ? (
              <div className="flex flex-wrap gap-1.5">
                {RADAR_CATEGORIES.map((cat) => {
                  const count =
                    cat === 'ALL'
                      ? radarData.stocks.length
                      : radarData.categoryCounts[cat] ?? 0;
                  const active = categoryFilter === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategoryFilter(cat)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors tabular-nums ${
                        active
                          ? 'bg-indigo-600 border-indigo-600 text-white'
                          : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                      }`}
                    >
                      {cat} ({count})
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2">
                {signalsData?.intradayAvailabilityNote && (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2.5 py-1.5">
                    {signalsData.intradayAvailabilityNote}
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {SIGNAL_CATEGORIES.map((cat) => {
                    const count =
                      cat === 'ALL'
                        ? signalsData?.recommendations.length ?? 0
                        : signalsData?.categoryCounts[cat] ?? 0;
                    const active = signalCatFilter === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setSignalCatFilter(cat)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors tabular-nums ${
                          active
                            ? 'bg-indigo-600 border-indigo-600 text-white'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                        }`}
                      >
                        {cat} ({count})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Content Area */}
          {subTab === 'radar' ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-2.5 px-3 text-left font-medium">Stock</th>
                      <th className="py-2.5 px-2 text-right font-medium">LTP / %</th>
                      <th className="py-2.5 px-2 text-right font-medium">Turnover</th>
                      <th className="py-2.5 px-2 text-right font-medium">CAI</th>
                      <th className="py-2.5 px-2 text-right font-medium">CDI</th>
                      <th className="py-2.5 px-2 text-right font-medium">BRI</th>
                      <th className="py-2.5 px-2 text-right font-medium">SAI</th>
                      <th className="py-2.5 px-2 text-right font-medium">BRS</th>
                      <th className="py-2.5 px-2 text-right font-medium">DPS</th>
                      <th className="py-2.5 px-2 text-right font-medium">OQS</th>
                      <th className="py-2.5 px-3 text-left font-medium">Stage & Radar Tags</th>
                      <th className="py-2.5 px-3 text-right font-medium">Drilldown</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredStocks.slice(0, 100).map((s) => {
                      const m = s.metrics12;
                      const starred = hasSymbol(s.symbol);
                      return (
                        <tr
                          key={s.symbol}
                          className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                        >
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => toggleSymbol(s.symbol)}
                                className={`p-0.5 rounded ${
                                  starred
                                    ? 'text-amber-500'
                                    : 'text-slate-300 dark:text-slate-600 hover:text-amber-400'
                                }`}
                                title="Toggle Watchlist"
                              >
                                <Star className="w-3.5 h-3.5" fill={starred ? 'currentColor' : 'none'} />
                              </button>
                              <div>
                                <button
                                  type="button"
                                  onClick={() => setDrillSymbol(s.symbol)}
                                  className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                                >
                                  {s.symbol}
                                </button>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[150px]">
                                  {s.sector}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-2 text-right tabular-nums">
                            <div className="font-medium text-slate-900 dark:text-slate-100">
                              {s.ltp ? `Rs ${s.ltp.toFixed(1)}` : '–'}
                            </div>
                            <div
                              className={`text-[11px] ${
                                (s.changePct ?? 0) >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {s.changePct !== null
                                ? `${s.changePct >= 0 ? '+' : ''}${s.changePct.toFixed(2)}%`
                                : '–'}
                            </div>
                          </td>
                          <td className="py-2.5 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                            {formatNprCompact(s.totalValue)}
                          </td>
                          <td className="py-2.5 px-2 text-right tabular-nums font-medium text-emerald-600 dark:text-emerald-400">
                            {m.continuousAccumIndex.toFixed(0)}
                          </td>
                          <td className="py-2.5 px-2 text-right tabular-nums font-medium text-rose-600 dark:text-rose-400">
                            {m.continuousDistIndex.toFixed(0)}
                          </td>
                          <td className="py-2.5 px-2 text-right tabular-nums text-slate-700 dark:text-slate-300">
                            {m.brokerRotationIndex.toFixed(0)}
                          </td>
                          <td className="py-2.5 px-2 text-right tabular-nums text-teal-600 dark:text-teal-400">
                            {m.supplyAbsorptionIndex.toFixed(0)}
                          </td>
                          <td className="py-2.5 px-2 text-right tabular-nums text-indigo-600 dark:text-indigo-400">
                            {m.breakoutReadinessScore.toFixed(0)}
                          </td>
                          <td className="py-2.5 px-2 text-right tabular-nums text-amber-600 dark:text-amber-400">
                            {m.dumpProbabilityScore.toFixed(0)}
                          </td>
                          <td className="py-2.5 px-2 text-right tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                            {m.opportunityQualityScore.toFixed(1)}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex flex-wrap gap-1 max-w-[260px]">
                              {s.earlyBreakoutStage !== 'None' && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
                                  {s.earlyBreakoutStage}
                                </span>
                              )}
                              {s.dumpAlert.active && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                                  Dump {s.dumpAlert.severity}
                                </span>
                              )}
                              {s.matchedCategories.slice(0, 3).map((tag) => (
                                <span
                                  key={tag}
                                  className="px-1.5 py-0.5 rounded text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
                                >
                                  {tag}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => setDrillSymbol(s.symbol)}
                              className="rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              Analyze
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredStocks.length === 0 && (
                      <tr>
                        <td colSpan={12} className="py-8 text-center text-slate-500">
                          No stocks match the selected radar filters.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {filteredSignals.map((sig) => (
                <div
                  key={sig.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setDrillSymbol(sig.symbol)}
                          className="text-sm font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          {sig.symbol}
                        </button>
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                            sig.signal === 'BUY'
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                              : sig.signal === 'SELL'
                                ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                          }`}
                        >
                          {sig.signal}
                        </span>
                        <span className="px-2 py-0.5 rounded text-[11px] bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                          {sig.category}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                        {sig.sector} · Basis: {sig.dataBasis} · {sig.dataFreshness}
                      </div>
                    </div>
                    <div className="text-right tabular-nums">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Conf {sig.confidenceCalibration.toFixed(0)}/100
                      </div>
                      <div className="text-[11px] text-slate-500">
                        R:R {sig.riskRewardRatio?.toFixed(2) ?? '–'}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-5 gap-2 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-2.5 text-[11px] tabular-nums">
                    <div>
                      <div className="text-slate-400">Entry Zone</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {sig.entryZone ? `${sig.entryZone.low.toFixed(1)}–${sig.entryZone.high.toFixed(1)}` : '–'}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Stop Loss</div>
                      <div className="font-semibold text-rose-600 dark:text-rose-400">
                        {sig.stopLoss?.toFixed(1) ?? '–'}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Target 1</div>
                      <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                        {sig.target1?.toFixed(1) ?? '–'}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Target 2</div>
                      <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                        {sig.target2?.toFixed(1) ?? '–'}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Target 3</div>
                      <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                        {sig.target3?.toFixed(1) ?? '–'}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1 text-xs">
                    {sig.brokerFlowEvidence.map((ev, i) => (
                      <p key={i} className="text-slate-700 dark:text-slate-300">
                        • {ev}
                      </p>
                    ))}
                    {sig.priceVolumeEvidence.map((ev, i) => (
                      <p key={i} className="text-slate-600 dark:text-slate-400">
                        • {ev}
                      </p>
                    ))}
                    <p className="text-[11px] text-slate-500">{sig.concentrationRisk}</p>
                    {sig.contradictoryEvidence.length > 0 && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">
                        Counter-evidence: {sig.contradictoryEvidence[0]}
                      </p>
                    )}
                    {sig.invalidationConditions.length > 0 && (
                      <p className="text-[11px] text-rose-700 dark:text-rose-300">
                        Invalidation: {sig.invalidationConditions[0]}
                      </p>
                    )}
                  </div>
                </div>
              ))}
              {filteredSignals.length === 0 && (
                <div className="col-span-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
                  No signals match this category and filter combination yet.
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Stock Drilldown Modal / Drawer */}
      {drillSymbol && (
        <div className="fixed inset-0 z-50 flex items-center justify-end bg-slate-900/60">
          <div className="w-full max-w-3xl h-full overflow-y-auto bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 p-5 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {drillSymbol} — Phase 2 Multi-Session Trade Intelligence
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  2–20 trading-session accumulation windows, absorption audit, Pattern DNA & targets.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onInspectStockFloorSheet(drillSymbol, selectedDate)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Floor Sheet
                </button>
                <button
                  type="button"
                  onClick={() => onInspectSymbol(drillSymbol)}
                  className="rounded-lg bg-indigo-600 hover:bg-indigo-700 px-2.5 py-1 text-xs font-medium text-white"
                >
                  Stock 360
                </button>
                <button
                  type="button"
                  onClick={() => setDrillSymbol(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {drillLoading || !drillDetail ? (
              <div className="py-10 text-center text-xs text-slate-500">
                Loading Phase 2 multi-session drilldown…
              </div>
            ) : (
              <>
                {drillDetail.stock.earlyEntryRiskNote && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{drillDetail.stock.earlyEntryRiskNote}</span>
                  </div>
                )}

                {drillDetail.stock.dumpAlert.active && (
                  <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-800 dark:text-rose-200 space-y-1">
                    <div className="font-semibold">
                      Dump & Distribution Warning ({drillDetail.stock.dumpAlert.severity})
                    </div>
                    <p>{drillDetail.stock.dumpAlert.reasons.join(' · ')}</p>
                    <p className="text-[11px] opacity-90">
                      {drillDetail.stock.dumpAlert.evidence.join(' | ')}
                    </p>
                  </div>
                )}

                {drillDetail.stock.absorption.notes.length > 0 && (
                  <div className="rounded-lg border border-teal-500/30 bg-teal-500/10 p-3 text-xs text-teal-800 dark:text-teal-200 space-y-1">
                    <div className="font-semibold">
                      Supply Absorption:{' '}
                      {drillDetail.stock.absorption.genuineAbsorption
                        ? 'Genuine Institutional-Style Absorption'
                        : drillDetail.stock.absorption.manipulationOrIlliquidityRisk
                          ? 'Illiquidity / Self-Cross Risk Flagged'
                          : 'Active'}
                    </div>
                    {drillDetail.stock.absorption.notes.map((n, idx) => (
                      <p key={idx}>{n}</p>
                    ))}
                  </div>
                )}

                {/* 12 Metrics Grid */}
                <div>
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                    12 Phase-2 Quantitative Metrics
                  </h3>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 text-xs tabular-nums">
                    {(
                      [
                        ['CAI (Accum)', drillDetail.stock.metrics12.continuousAccumIndex],
                        ['CDI (Dist)', drillDetail.stock.metrics12.continuousDistIndex],
                        ['BRI (Rotation)', drillDetail.stock.metrics12.brokerRotationIndex],
                        ['AACC (Accel)', drillDetail.stock.metrics12.accumAcceleration],
                        ['SEI (Exhaustion)', drillDetail.stock.metrics12.sellerExhaustionIndex],
                        ['SAI (Absorption)', drillDetail.stock.metrics12.supplyAbsorptionIndex],
                        ['BCS (Consist.)', drillDetail.stock.metrics12.brokerConsistencyScore],
                        ['ADIV (Bull Div)', drillDetail.stock.metrics12.accumDivergence],
                        ['DDIV (Bear Div)', drillDetail.stock.metrics12.distDivergence],
                        ['BRS (Breakout)', drillDetail.stock.metrics12.breakoutReadinessScore],
                        ['DPS (Dump Risk)', drillDetail.stock.metrics12.dumpProbabilityScore],
                        ['OQS (Overall)', drillDetail.stock.metrics12.opportunityQualityScore],
                      ] as Array<[string, number]>
                    ).map(([lbl, val]) => (
                      <div
                        key={lbl}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2.5"
                      >
                        <div className="text-[11px] text-slate-500">{lbl}</div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                          {val.toFixed(1)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Multi-session Windows Table */}
                <div>
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                    Multi-Session Trading Windows (2, 3, 5, 7, 10, 15, 20 Trading Sessions)
                  </h3>
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-xs tabular-nums">
                      <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <tr>
                          <th className="py-2 px-2.5 text-left">Window</th>
                          <th className="py-2 px-2 text-right">Sessions</th>
                          <th className="py-2 px-2 text-right">Cum Top-5 Flow</th>
                          <th className="py-2 px-2 text-right">Avg NAS</th>
                          <th className="py-2 px-2 text-right">Avg DRS</th>
                          <th className="py-2 px-2 text-right">Return %</th>
                          <th className="py-2 px-2 text-right">Repeat Buyers</th>
                          <th className="py-2 px-2.5 text-left">Divergence</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {PHASE2_WINDOW_SIZES.map((w) => {
                          const win = drillDetail.stock.windows[w];
                          return (
                            <tr key={w}>
                              <td className="py-1.5 px-2.5 font-medium">{w} Sessions</td>
                              <td className="py-1.5 px-2 text-right">{win.sessionsAvailable}</td>
                              <td
                                className={`py-1.5 px-2 text-right font-medium ${
                                  win.cumNetTop5Flow >= 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {formatNprCompact(win.cumNetTop5Flow, true)}
                              </td>
                              <td className="py-1.5 px-2 text-right">{win.avgNas.toFixed(1)}</td>
                              <td className="py-1.5 px-2 text-right">{win.avgDrs.toFixed(1)}</td>
                              <td className="py-1.5 px-2 text-right">
                                {win.priceReturnPct !== null
                                  ? `${win.priceReturnPct >= 0 ? '+' : ''}${win.priceReturnPct.toFixed(2)}%`
                                  : '–'}
                              </td>
                              <td className="py-1.5 px-2 text-right">{win.repeatedBrokerCount}</td>
                              <td className="py-1.5 px-2.5 text-[11px]">
                                {win.accumDespiteSideways
                                  ? 'Stealth Accum (Sideways)'
                                  : win.distDespiteRisingPrice
                                    ? 'Dist Into Strength'
                                    : 'Aligned'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Pattern DNA Mini Summary */}
                {drillDetail.patternDna && (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                        <Target className="w-3.5 h-3.5 text-indigo-500" />
                        Historical Pattern DNA ({drillDetail.patternDna.confidenceLabel})
                      </span>
                      <span className="tabular-nums text-indigo-600 dark:text-indigo-400 font-medium">
                        {drillDetail.patternDna.comparableObservationsCount} analogues ·{' '}
                        {drillDetail.patternDna.patternSimilarityPct.toFixed(1)}% sim
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      {drillDetail.patternDna.disclaimer}
                    </p>
                  </div>
                )}

                {/* Trade Plans for this Symbol */}
                {drillDetail.recommendations.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Actionable 3-Target Plans ({drillDetail.recommendations.length})
                    </h3>
                    {drillDetail.recommendations.map((rec) => (
                      <div
                        key={rec.id}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-1.5 text-xs"
                      >
                        <div className="flex justify-between font-semibold">
                          <span>
                            {rec.category} — {rec.signal}
                          </span>
                          <span className="tabular-nums">
                            Entry {rec.entryZone?.low.toFixed(1)}–{rec.entryZone?.high.toFixed(1)} · SL{' '}
                            {rec.stopLoss?.toFixed(1)} · T1 {rec.target1?.toFixed(1)} / T2{' '}
                            {rec.target2?.toFixed(1)} / T3 {rec.target3?.toFixed(1)}
                          </span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-400">
                          {rec.brokerFlowEvidence.join(' | ')}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* 12 Metrics Formula Modal */}
      {formulasOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60">
          <div className="w-full max-w-3xl max-h-[85vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  12 Phase-2 Advanced Floor Sheet & Opportunity Metrics
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Normalized, non-redundant analytical formulas & operational caveats.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFormulasOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              {formulas.map((f) => (
                <div
                  key={f.key}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 space-y-1"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {f.code} — {f.name}
                    </span>
                    <span className="text-xs font-mono text-indigo-600 dark:text-indigo-400">
                      {f.range}
                    </span>
                  </div>
                  <p className="text-xs font-mono text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded px-2 py-1">
                    {f.formula}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{f.interpretation}</p>
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    Caveat: {f.caveats}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
