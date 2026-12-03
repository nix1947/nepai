import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BookOpen,
  Building2,
  Check,
  Crosshair,
  Radar,
  RefreshCw,
  Search,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import { createWatchlistColumn, DataTable, type ColumnDef } from '../components/DataTable';
import { useWatchlist } from '../hooks/useWatchlist';
import type {
  AdvancedTradingRecommendation,
  BrokerFingerprint,
  BrokerRotationResponse,
  MarketWideIntelligenceResponse,
  MultiSessionStockTracking,
  MultiSessionWindowSize,
  Phase2AlertRecord,
  Phase2AlertRuleConfig,
  Phase2AlertsResponse,
  Phase2RadarResponse,
  Phase2RecommendationsResponse,
  Phase2StockDetailResponse,
  RecommendationPlaybook,
} from '../types/phase2';
import { formatCrore, formatNum, formatPct } from '../utils/format';

interface TradeOpportunityRadarViewProps {
  equityOnly: boolean;
  onInspectStockFloorSheet: (symbol: string, date?: string) => void;
  onInspectPriceChart: (symbol: string) => void;
  onOpenMarketMemory: (symbol?: string) => void;
}

type RadarBucket =
  | 'top_accum'
  | 'early_breakout'
  | 'continuous_buy'
  | 'supply_absorption'
  | 'seller_exhaustion'
  | 'broker_rotation'
  | 'dump_risk'
  | 'continuous_sell'
  | 'unusual_activity';

const BUCKET_LABELS: Array<{ id: RadarBucket; label: string }> = [
  { id: 'top_accum', label: 'Top Opportunity (OQS)' },
  { id: 'early_breakout', label: 'Breakout Scanner' },
  { id: 'continuous_buy', label: 'Continuous Buying' },
  { id: 'supply_absorption', label: 'Supply Absorption' },
  { id: 'seller_exhaustion', label: 'Seller Exhaustion' },
  { id: 'broker_rotation', label: 'Broker Rotation' },
  { id: 'dump_risk', label: 'Dump & Distribution Risks' },
  { id: 'continuous_sell', label: 'Continuous Selling' },
  { id: 'unusual_activity', label: 'Unusual Activity' },
];

const PLAYBOOKS: Array<RecommendationPlaybook | 'All'> = [
  'All',
  'Early Accumulation',
  'Confirmed Breakout',
  'Intraday',
  'Swing',
  'Positional',
  'Distribution / Exit Warning',
];

export const TradeOpportunityRadarView: React.FC<TradeOpportunityRadarViewProps> = ({
  equityOnly,
  onInspectStockFloorSheet,
  onInspectPriceChart,
  onOpenMarketMemory,
}) => {
  const [activeTab, setActiveTab] = useState<'radar' | 'signals' | 'market' | 'alerts'>('radar');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [bucket, setBucket] = useState<RadarBucket>('top_accum');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [watchlistOnly, setWatchlistOnly] = useState<boolean>(false);

  // Configurable thresholds
  const [showConfig, setShowConfig] = useState<boolean>(false);
  const [showFormulas, setShowFormulas] = useState<boolean>(false);
  const [accumBnf, setAccumBnf] = useState<number>(8);
  const [distBnf, setDistBnf] = useState<number>(-8);
  const [repeatSessions, setRepeatSessions] = useState<number>(2);
  const [breakoutProx, setBreakoutProx] = useState<number>(5);

  const [radarData, setRadarData] = useState<Phase2RadarResponse | null>(null);
  const [recData, setRecData] = useState<Phase2RecommendationsResponse | null>(null);
  const [marketData, setMarketData] = useState<MarketWideIntelligenceResponse | null>(null);
  const [brokerData, setBrokerData] = useState<BrokerRotationResponse | null>(null);
  const [alertsData, setAlertsData] = useState<Phase2AlertsResponse | null>(null);
  const [editedRules, setEditedRules] = useState<Phase2AlertRuleConfig[]>([]);
  const [savingRules, setSavingRules] = useState<boolean>(false);

  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [stockDetail, setStockDetail] = useState<Phase2StockDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);

  const [playbookFilter, setPlaybookFilter] = useState<RecommendationPlaybook | 'All'>('All');
  const [selectedRec, setSelectedRec] = useState<AdvancedTradingRecommendation | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const { watchlist, hasSymbol, toggleSymbol } = useWatchlist();

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams();
      if (selectedDate) q.set('date', selectedDate);
      q.set('equityOnly', String(equityOnly));
      q.set('accumBnfThreshold', String(accumBnf));
      q.set('distBnfThreshold', String(distBnf));
      q.set('repeatBrokerMinSessions', String(repeatSessions));
      q.set('breakoutProximityPct', String(breakoutProx));

      const baseQ = new URLSearchParams();
      if (selectedDate) baseQ.set('date', selectedDate);
      baseQ.set('equityOnly', String(equityOnly));

      const [rRes, recRes, mRes, bRes, aRes] = await Promise.all([
        fetch(`/api/phase2/radar?${q.toString()}`),
        fetch(`/api/phase2/recommendations?${baseQ.toString()}`),
        fetch(`/api/phase2/market-wide?${baseQ.toString()}`),
        fetch(`/api/phase2/brokers?${selectedDate ? `date=${encodeURIComponent(selectedDate)}` : ''}`),
        fetch(`/api/phase2/alerts?${baseQ.toString()}`),
      ]);

      const rJson = await rRes.json();
      if (!rRes.ok) throw new Error(rJson.error || `HTTP ${rRes.status}`);

      setRadarData(rJson as Phase2RadarResponse);
      if (!selectedDate && rJson.date) setSelectedDate(rJson.date);

      if (recRes.ok) {
        const parsedRec = (await recRes.json()) as Phase2RecommendationsResponse;
        setRecData(parsedRec);
        setSelectedRec((prev) => prev || parsedRec.recommendations[0] || null);
      }
      if (mRes.ok) setMarketData((await mRes.json()) as MarketWideIntelligenceResponse);
      if (bRes.ok) setBrokerData((await bRes.json()) as BrokerRotationResponse);
      if (aRes.ok) {
        const parsedAlerts = (await aRes.json()) as Phase2AlertsResponse;
        setAlertsData(parsedAlerts);
        setEditedRules(parsedAlerts.rules);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Phase 2 intelligence');
    } finally {
      setLoading(false);
    }
  }, [selectedDate, equityOnly, accumBnf, distBnf, repeatSessions, breakoutProx]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadStockDetail = useCallback(
    async (symbol: string) => {
      setSelectedSymbol(symbol);
      setLoadingDetail(true);
      try {
        const q = new URLSearchParams();
        if (selectedDate) q.set('date', selectedDate);
        q.set('equityOnly', String(equityOnly));
        const res = await fetch(`/api/phase2/stock/${encodeURIComponent(symbol)}?${q.toString()}`);
        if (res.ok) {
          setStockDetail((await res.json()) as Phase2StockDetailResponse);
        }
      } finally {
        setLoadingDetail(false);
      }
    },
    [selectedDate, equityOnly]
  );

  const activeBucketRows = useMemo(() => {
    if (!radarData) return [];
    let list: MultiSessionStockTracking[] = radarData.topAccumulation;
    if (bucket === 'early_breakout') list = radarData.earlyBreakoutCandidates;
    else if (bucket === 'continuous_buy') list = radarData.continuousBuying;
    else if (bucket === 'supply_absorption') list = radarData.supplyAbsorptionCandidates;
    else if (bucket === 'seller_exhaustion') list = radarData.sellerExhaustionCandidates;
    else if (bucket === 'broker_rotation') list = radarData.brokerRotationLeaders;
    else if (bucket === 'dump_risk') list = radarData.topDistributionRisks;
    else if (bucket === 'continuous_sell') list = radarData.continuousSelling;
    else if (bucket === 'unusual_activity') list = radarData.unusualActivityStocks;

    if (searchTerm.trim()) {
      const needle = searchTerm.trim().toUpperCase();
      list = radarData.allStocks.filter(
        (s) => s.symbol.includes(needle) || s.securityName.toUpperCase().includes(needle)
      );
    }
    if (watchlistOnly) {
      list = list.filter((s) => watchlist.includes(s.symbol));
    }
    return list;
  }, [radarData, bucket, searchTerm, watchlistOnly, watchlist]);

  const filteredRecs = useMemo(() => {
    if (!recData) return [];
    let list = recData.recommendations;
    if (playbookFilter !== 'All') {
      list = list.filter((r) => r.playbook === playbookFilter);
    }
    if (searchTerm.trim()) {
      const needle = searchTerm.trim().toUpperCase();
      list = list.filter((r) => r.symbol.includes(needle));
    }
    if (watchlistOnly) {
      list = list.filter((r) => watchlist.includes(r.symbol));
    }
    return list;
  }, [recData, playbookFilter, searchTerm, watchlistOnly, watchlist]);

  const handleSaveRules = async () => {
    setSavingRules(true);
    try {
      const res = await fetch('/api/phase2/alerts/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules: editedRules }),
      });
      if (res.ok) {
        await loadAll();
      }
    } finally {
      setSavingRules(false);
    }
  };

  const handleAcknowledgeAlert = async (id: string) => {
    const res = await fetch('/api/phase2/alerts/ack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    if (res.ok) {
      setAlertsData((prev) =>
        prev
          ? {
              ...prev,
              todayAlerts: prev.todayAlerts.map((a) =>
                a.id === id ? { ...a, acknowledged: true } : a
              ),
              history: prev.history.map((a) => (a.id === id ? { ...a, acknowledged: true } : a)),
              unacknowledgedCount: Math.max(0, prev.unacknowledgedCount - 1),
            }
          : prev
      );
    }
  };

  const radarCols: ColumnDef<MultiSessionStockTracking>[] = [
    createWatchlistColumn<MultiSessionStockTracking>({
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
          <span className="font-semibold text-slate-900 dark:text-slate-100">{r.symbol}</span>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {r.sector}
            {r.marketCapCr ? ` · Rs ${Math.round(r.marketCapCr).toLocaleString()} Cr (${r.marketCapTier})` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'closePrice',
      label: 'Close / Chg',
      align: 'right',
      sortValue: (r) => r.diffPct ?? -999,
      render: (r) => (
        <div className="font-mono tabular-nums text-xs">
          <span className="text-slate-900 dark:text-slate-100">{formatNum(r.closePrice, 1)}</span>
          <span
            className={`ml-1.5 ${
              (r.diffPct ?? 0) >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatPct(r.diffPct)}
          </span>
        </div>
      ),
    },
    {
      key: 'oqs',
      label: 'OQS',
      align: 'right',
      sortValue: (r) => r.phase2Metrics.oqs,
      render: (r) => (
        <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
          {r.phase2Metrics.oqs.toFixed(0)}
        </span>
      ),
    },
    {
      key: 'cai',
      label: 'CAI',
      align: 'right',
      sortValue: (r) => r.phase2Metrics.cai,
      render: (r) => (
        <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
          {r.phase2Metrics.cai.toFixed(0)}
        </span>
      ),
    },
    {
      key: 'brs',
      label: 'BRS',
      align: 'right',
      sortValue: (r) => r.phase2Metrics.brs,
      render: (r) => (
        <span className="font-mono tabular-nums text-blue-600 dark:text-blue-400">
          {r.phase2Metrics.brs.toFixed(0)}
        </span>
      ),
    },
    {
      key: 'sai',
      label: 'SAI / SEI',
      align: 'right',
      sortValue: (r) => r.phase2Metrics.sai,
      render: (r) => (
        <span className="font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
          {r.phase2Metrics.sai.toFixed(0)} / {r.phase2Metrics.sei.toFixed(0)}
        </span>
      ),
    },
    {
      key: 'dps',
      label: 'DPS',
      align: 'right',
      sortValue: (r) => r.phase2Metrics.dps,
      render: (r) => (
        <span
          className={`font-mono tabular-nums ${
            r.phase2Metrics.dps >= 60 ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-500'
          }`}
        >
          {r.phase2Metrics.dps.toFixed(0)}
        </span>
      ),
    },
    {
      key: 'streaks',
      label: 'Streaks & Flags',
      sortValue: (r) => r.consecutiveAccumSessions - r.consecutiveDistSessions,
      render: (r) => (
        <div className="text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
          <div>
            +{r.consecutiveAccumSessions}d Accum · -{r.consecutiveDistSessions}d Dist
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {r.breakout ? `${r.breakout.stage} · ` : ''}
            {r.absorption.classification}
            {r.accumDespiteSideways ? ' · Sideways Accum' : ''}
            {r.distDespiteRisingPrice ? ' · Rising-Price Dist' : ''}
          </div>
        </div>
      ),
    },
  ];

  const brokerCols: ColumnDef<BrokerFingerprint>[] = [
    {
      key: 'brokerId',
      label: 'Broker Desk',
      sortValue: (b) => Number(b.brokerId) || 0,
      render: (b) => (
        <div>
          <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
            #{b.brokerId}
          </span>{' '}
          <span className="text-xs text-slate-500 dark:text-slate-400">{b.brokerName}</span>
        </div>
      ),
    },
    {
      key: 'cumNet',
      label: 'Cum Net Flow (Cr)',
      align: 'right',
      sortValue: (b) => b.cumulativeNetValue,
      render: (b) => (
        <span
          className={`font-mono font-semibold tabular-nums ${
            b.cumulativeNetValue >= 0
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          {b.cumulativeNetValue >= 0 ? '+' : ''}
          {formatCrore(b.cumulativeNetValue)}
        </span>
      ),
    },
    {
      key: 'consistency',
      label: 'Consistency',
      align: 'right',
      sortValue: (b) => b.participationConsistencyPct,
      render: (b) => (
        <span className="font-mono tabular-nums text-xs">
          {b.participationConsistencyPct.toFixed(0)}% ({b.sessionsActive}/{b.sessionsObserved}d)
        </span>
      ),
    },
    {
      key: 'freq',
      label: 'Accum / Dist %',
      align: 'right',
      sortValue: (b) => b.accumulationFrequencyPct - b.distributionFrequencyPct,
      render: (b) => (
        <span className="font-mono tabular-nums text-xs">
          {b.accumulationFrequencyPct.toFixed(0)}% / {b.distributionFrequencyPct.toFixed(0)}%
        </span>
      ),
    },
    {
      key: 'bri',
      label: 'Rotation (BRI)',
      align: 'right',
      sortValue: (b) => b.brokerRotationIndex,
      render: (b) => <span className="font-mono tabular-nums">{b.brokerRotationIndex.toFixed(0)}</span>,
    },
    {
      key: 'stocks',
      label: 'Preferred Symbols',
      sortValue: (b) => b.preferredStocks[0]?.symbol ?? '',
      render: (b) => (
        <span className="text-xs text-slate-600 dark:text-slate-300 font-mono">
          {b.preferredStocks.slice(0, 3).map((s) => s.symbol).join(' · ') || '–'}
        </span>
      ),
    },
  ];

  if (loading && !radarData) {
    return (
      <div className="p-8 text-center text-sm text-slate-500">
        Computing multi-session floor sheet accumulation, broker fingerprints, and discovery radar…
      </div>
    );
  }

  if (error && !radarData) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-sm text-rose-600 dark:text-rose-400">
        {error}
      </div>
    );
  }

  if (!radarData) return null;

  return (
    <div className="space-y-6">
      {/* Header & Top Navigation Controls */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Trade Opportunity Radar & Predictive Floor Sheet Intelligence
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Date {radarData.date} · {radarData.sessionsTracked} trading session(s) indexed (2–20 session windows) ·{' '}
              {radarData.earlyBreakoutCandidates.length} breakout candidates ·{' '}
              {radarData.topDistributionRisks.length} dump warnings · {alertsData?.unacknowledgedCount ?? 0} unacked alerts
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {radarData.availableDates.length > 0 && (
              <select
                value={selectedDate || radarData.date}
                onChange={(e) => setSelectedDate(e.target.value)}
                aria-label="Select Analysis Trading Date"
                className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200"
              >
                {[...radarData.availableDates].reverse().map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setShowConfig((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Thresholds
            </button>

            <button
              type="button"
              onClick={() => setShowFormulas((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <BookOpen className="w-3.5 h-3.5" />
              Formulas (12)
            </button>

            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Workspace Sub-Navigation Tabs + Search */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg">
            {(
              [
                { id: 'radar', label: 'Discovery Radar', icon: Radar },
                { id: 'signals', label: 'Playbooks & 3-Target Plans', icon: Crosshair },
                { id: 'market', label: 'Market-Wide & Brokers', icon: Building2 },
                { id: 'alerts', label: `Alerts (${alertsData?.todayAlerts.length ?? 0})`, icon: Bell },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    activeTab === t.id
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Filter symbol..."
                className="pl-8 pr-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 w-44"
              />
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={watchlistOnly}
                onChange={(e) => setWatchlistOnly(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              Watchlist ({watchlist.length})
            </label>
          </div>
        </div>

        {/* Configurable Threshold Drawer */}
        {showConfig && (
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-500 dark:text-slate-400 block">Accum BNF Min</span>
              <input
                type="number"
                value={accumBnf}
                onChange={(e) => setAccumBnf(Number(e.target.value) || 0)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 dark:text-slate-400 block">Dist BNF Max</span>
              <input
                type="number"
                value={distBnf}
                onChange={(e) => setDistBnf(Number(e.target.value) || -8)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 dark:text-slate-400 block">Repeat Broker Min Sessions</span>
              <input
                type="number"
                min={1}
                max={10}
                value={repeatSessions}
                onChange={(e) => setRepeatSessions(Number(e.target.value) || 2)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 dark:text-slate-400 block">Breakout Proximity %</span>
              <input
                type="number"
                min={1}
                max={20}
                value={breakoutProx}
                onChange={(e) => setBreakoutProx(Number(e.target.value) || 5)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
              />
            </label>
          </div>
        )}

        {/* Metric Formulas Documentation Panel */}
        {showFormulas && (
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {radarData.formulas.map((f) => (
              <div
                key={f.code}
                className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 space-y-1"
              >
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {f.name} · <span className="font-mono text-slate-500">{f.scale}</span>
                </div>
                <div className="font-mono text-[11px] text-blue-600 dark:text-blue-400">{f.formula}</div>
                <div className="text-slate-600 dark:text-slate-300">{f.interpretation}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* TAB 1: OPPORTUNITY & RISK RADAR */}
      {activeTab === 'radar' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {BUCKET_LABELS.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setBucket(b.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                  bucket === b.id
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {b.label}
              </button>
            ))}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <DataTable
              rows={activeBucketRows}
              columns={radarCols}
              rowKey={(r) => r.symbol}
              onRowClick={(r) => void loadStockDetail(r.symbol)}
              emptyMessage="No stocks matched this discovery bucket or filter."
            />
          </div>

          {/* Selected Stock Deep Multi-Session Drill-Down */}
          {selectedSymbol && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                    {selectedSymbol} Multi-Session Intelligence Drill-Down
                  </h3>
                  {stockDetail && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {stockDetail.tracking.securityName} · {stockDetail.tracking.sector} ·{' '}
                      {stockDetail.tracking.sessionsAnalyzed} session(s) analyzed · Archetype:{' '}
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        {stockDetail.patternDna.archetypeLabel}
                      </span>
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onInspectStockFloorSheet(selectedSymbol, radarData.date)}
                    className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Stock Floor Sheet
                  </button>
                  <button
                    type="button"
                    onClick={() => onInspectPriceChart(selectedSymbol)}
                    className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Chart Explorer
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenMarketMemory(selectedSymbol)}
                    className="px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700"
                  >
                    Open Pattern DNA
                  </button>
                </div>
              </div>

              {loadingDetail || !stockDetail ? (
                <div className="text-xs text-slate-500 py-4">Loading stock drill-down…</div>
              ) : (
                <>
                  {/* All 12 Normalized Phase 2 Metrics */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 text-xs">
                    {(
                      [
                        ['CAI (Accum)', stockDetail.tracking.phase2Metrics.cai],
                        ['CDI (Dist)', stockDetail.tracking.phase2Metrics.cdi],
                        ['BRI (Rotation)', stockDetail.tracking.phase2Metrics.bri],
                        ['AA (Accel)', stockDetail.tracking.phase2Metrics.aa],
                        ['SAI (Absorb)', stockDetail.tracking.phase2Metrics.sai],
                        ['SEI (Exhaust)', stockDetail.tracking.phase2Metrics.sei],
                        ['BCS (Consist)', stockDetail.tracking.phase2Metrics.bcs],
                        ['Accum Div', stockDetail.tracking.phase2Metrics.accumDiv],
                        ['Dist Div', stockDetail.tracking.phase2Metrics.distDiv],
                        ['BRS (Breakout)', stockDetail.tracking.phase2Metrics.brs],
                        ['DPS (Dump Risk)', stockDetail.tracking.phase2Metrics.dps],
                        ['OQS (Quality)', stockDetail.tracking.phase2Metrics.oqs],
                      ] as const
                    ).map(([label, val]) => (
                      <div
                        key={label}
                        className="p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40"
                      >
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">{label}</div>
                        <div className="font-mono text-base font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">
                          {val.toFixed(1)}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Multi-Session Window Table (2, 3, 5, 7, 10, 15, 20 trading sessions) */}
                  <div>
                    <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                      Multi-Session Accumulation &amp; Participation Matrix (Trading Sessions Only)
                    </h4>
                    <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                          <tr>
                            <th className="px-3 py-2">Window</th>
                            <th className="px-3 py-2 text-right">Covered</th>
                            <th className="px-3 py-2 text-right">+/- Sessions</th>
                            <th className="px-3 py-2 text-right">Cum Net Flow</th>
                            <th className="px-3 py-2 text-right">Avg BNF</th>
                            <th className="px-3 py-2 text-right">Repeat Buyers</th>
                            <th className="px-3 py-2 text-right">Price Chg</th>
                            <th className="px-3 py-2">Divergence Flag</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {([2, 3, 5, 7, 10, 15, 20] as MultiSessionWindowSize[]).map((w) => {
                            const win = stockDetail.tracking.windows[w];
                            if (!win) return null;
                            return (
                              <tr key={w} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                                <td className="px-3 py-2 font-mono font-semibold">{w} Sessions</td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums">
                                  {win.sessionsAvailable}/{w}
                                </td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums">
                                  +{win.positiveFlowSessions} / -{win.negativeFlowSessions}
                                </td>
                                <td
                                  className={`px-3 py-2 text-right font-mono tabular-nums ${
                                    win.cumulativeNetFlowValue >= 0
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-rose-600 dark:text-rose-400'
                                  }`}
                                >
                                  {win.cumulativeNetFlowValue >= 0 ? '+' : ''}
                                  {formatCrore(win.cumulativeNetFlowValue)} Cr
                                </td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums">
                                  {win.avgBnf >= 0 ? '+' : ''}
                                  {win.avgBnf.toFixed(1)}
                                </td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums">
                                  {win.repeatBuyBrokersCount}
                                </td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums">
                                  {formatPct(win.periodPriceChangePct)}
                                </td>
                                <td className="px-3 py-2 text-slate-600 dark:text-slate-300">
                                  {win.accumDespiteSideways
                                    ? 'Accumulating in sideways range'
                                    : win.distDespiteRisingPrice
                                      ? 'Distribution despite rising price'
                                      : 'Aligned'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Supply Absorption + Breakout/Dump + Pattern DNA Snapshot */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                    <div className="p-4 rounded-md border border-slate-200 dark:border-slate-800 space-y-2">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        Supply Absorption &amp; Risk Diagnostics
                      </div>
                      <div className="text-slate-600 dark:text-slate-300">
                        Classification:{' '}
                        <span className="font-semibold">{stockDetail.tracking.absorption.classification}</span> ·
                        SAI {stockDetail.tracking.absorption.supplyAbsorptionIndex.toFixed(0)} · SEI{' '}
                        {stockDetail.tracking.absorption.sellerExhaustionIndex.toFixed(0)}
                      </div>
                      <p className="text-slate-500 dark:text-slate-400">
                        {stockDetail.tracking.absorption.rationale}
                      </p>
                      {stockDetail.tracking.breakout && (
                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                          <div className="font-semibold text-blue-600 dark:text-blue-400">
                            Breakout Stage: {stockDetail.tracking.breakout.stage} (BRS{' '}
                            {stockDetail.tracking.breakout.breakoutReadinessScore.toFixed(0)})
                          </div>
                          <p className="text-slate-500 dark:text-slate-400">
                            {stockDetail.tracking.breakout.earlyEntryRiskNote}
                          </p>
                        </div>
                      )}
                      {stockDetail.tracking.dumpAlert && (
                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1 text-rose-600 dark:text-rose-400">
                          <div className="font-semibold">
                            Dump Warning ({stockDetail.tracking.dumpAlert.severity}) · DPS{' '}
                            {stockDetail.tracking.dumpAlert.dumpProbabilityScore.toFixed(0)}
                          </div>
                          <p>{stockDetail.tracking.dumpAlert.triggers.join(' · ')}</p>
                        </div>
                      )}
                    </div>

                    <div className="p-4 rounded-md border border-slate-200 dark:border-slate-800 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          Pattern DNA Summary ({stockDetail.patternDna.totalComparableMatches} matches)
                        </span>
                        <span className="text-[11px] font-mono text-slate-500">
                          Avg Sim {stockDetail.patternDna.avgSimilarityPct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="grid grid-cols-5 gap-2 pt-1 font-mono tabular-nums text-center">
                        {stockDetail.patternDna.horizons.map((h) => (
                          <div
                            key={h.horizonSessions}
                            className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
                          >
                            <div className="text-[10px] text-slate-500">{h.horizonSessions}D</div>
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {h.medianReturnPct !== null ? `${h.medianReturnPct.toFixed(1)}%` : '–'}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {h.positiveFreqPct !== null ? `${h.positiveFreqPct.toFixed(0)}% win` : '0 obs'}
                            </div>
                          </div>
                        ))}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {stockDetail.patternDna.nonGuaranteeDisclaimer}
                      </p>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: MULTI-HORIZON PLAYBOOKS & 3-TARGET RECOMMENDATIONS */}
      {activeTab === 'signals' && recData && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="text-xs text-slate-600 dark:text-slate-300">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                Mode: {recData.dataMode}
              </span>{' '}
              · {recData.dataFreshnessNote}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PLAYBOOKS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPlaybookFilter(p)}
                  className={`px-2.5 py-1 rounded text-xs font-medium border whitespace-nowrap ${
                    playbookFilter === p
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <DataTable
                rows={filteredRecs}
                rowKey={(r) => r.symbol}
                onRowClick={(r) => setSelectedRec(r)}
                columns={[
                  {
                    key: 'symbol',
                    label: 'Symbol / Playbook',
                    sortValue: (r) => r.symbol,
                    render: (r) => (
                      <div>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{r.symbol}</span>
                        <div className="text-[11px] text-slate-500">{r.playbook}</div>
                      </div>
                    ),
                  },
                  {
                    key: 'signal',
                    label: 'Signal',
                    sortValue: (r) => r.signal,
                    render: (r) => (
                      <span
                        className={`font-bold text-xs ${
                          r.signal === 'BUY'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : r.signal === 'SELL'
                              ? 'text-rose-600 dark:text-rose-400'
                              : r.signal === 'WATCH'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-500'
                        }`}
                      >
                        {r.signal}
                      </span>
                    ),
                  },
                  {
                    key: 'conf',
                    label: 'Conf',
                    align: 'right',
                    sortValue: (r) => r.confidenceScore,
                    render: (r) => <span className="font-mono tabular-nums">{r.confidenceScore.toFixed(0)}%</span>,
                  },
                  {
                    key: 'entry',
                    label: 'Entry / Stop',
                    align: 'right',
                    sortValue: (r) => r.closePrice,
                    render: (r) => (
                      <span className="font-mono tabular-nums text-xs">
                        {formatNum(r.entryZone.low, 0)}–{formatNum(r.entryZone.high, 0)} /{' '}
                        <span className="text-rose-600 dark:text-rose-400">{formatNum(r.stopLoss, 0)}</span>
                      </span>
                    ),
                  },
                  {
                    key: 'targets',
                    label: 'T1 / T2 / T3',
                    align: 'right',
                    sortValue: (r) => r.target1,
                    render: (r) => (
                      <span className="font-mono tabular-nums text-xs text-emerald-600 dark:text-emerald-400">
                        {formatNum(r.target1, 0)} · {formatNum(r.target2, 0)} · {formatNum(r.target3, 0)}
                      </span>
                    ),
                  },
                  {
                    key: 'rr',
                    label: 'R:R',
                    align: 'right',
                    sortValue: (r) => r.riskRewardRatio,
                    render: (r) => <span className="font-mono tabular-nums">{r.riskRewardRatio.toFixed(2)}x</span>,
                  },
                ]}
              />
            </div>

            <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              {selectedRec ? (
                <>
                  <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                    <div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                        {selectedRec.symbol} · {selectedRec.signal} ({selectedRec.playbook})
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {selectedRec.dataMode} · {selectedRec.confidenceCalibrationNote}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onInspectStockFloorSheet(selectedRec.symbol, selectedRec.date)}
                      className="px-2.5 py-1 text-xs rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
                    >
                      Floor Sheet
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-2 font-mono tabular-nums text-xs">
                    <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                      <div className="text-[10px] text-slate-500">Entry Zone</div>
                      <div className="font-semibold">
                        Rs {selectedRec.entryZone.low}–{selectedRec.entryZone.high}
                      </div>
                    </div>
                    <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                      <div className="text-[10px] text-slate-500">Stop Loss</div>
                      <div className="font-semibold text-rose-600 dark:text-rose-400">
                        Rs {selectedRec.stopLoss}
                      </div>
                    </div>
                    <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                      <div className="text-[10px] text-slate-500">T1 / T2 / T3</div>
                      <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                        {selectedRec.target1} / {selectedRec.target2} / {selectedRec.target3}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2 text-xs">
                    <div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200">
                        Broker-Flow Evidence ({selectedRec.concentrationRiskNote})
                      </div>
                      <ul className="list-disc pl-4 text-slate-600 dark:text-slate-300 mt-1 space-y-0.5">
                        {selectedRec.brokerFlowEvidence.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200">
                        Price &amp; Volume Evidence
                      </div>
                      <ul className="list-disc pl-4 text-slate-600 dark:text-slate-300 mt-1 space-y-0.5">
                        {selectedRec.priceVolumeEvidence.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="font-semibold text-amber-700 dark:text-amber-400">
                        Contradictory Evidence &amp; Risk Factors
                      </div>
                      <ul className="list-disc pl-4 text-slate-600 dark:text-slate-300 mt-1 space-y-0.5">
                        {selectedRec.contradictoryEvidence.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="font-semibold text-rose-700 dark:text-rose-400">
                        Invalidation Conditions
                      </div>
                      <ul className="list-disc pl-4 text-slate-600 dark:text-slate-300 mt-1 space-y-0.5">
                        {selectedRec.invalidationConditions.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </>
              ) : (
                <div className="text-xs text-slate-500">Select a recommendation row to inspect trade parameters.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: MARKET-WIDE INTELLIGENCE & BROKER ROTATION */}
      {activeTab === 'market' && marketData && brokerData && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <div className="text-xs text-slate-500">Breadth (Adv / Dec)</div>
              <div className="text-lg font-bold font-mono tabular-nums mt-1">
                {marketData.breadth.advancers} / {marketData.breadth.decliners}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Above VWAP: {marketData.breadth.aboveVwapCount} · SMA20: {marketData.breadth.aboveSma20Count}
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <div className="text-xs text-slate-500">Stocks Accumulating</div>
              <div className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
                {marketData.breadth.accumulatingStocksCount}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">CAI &gt;= 55 &amp; positive BNF</div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <div className="text-xs text-slate-500">Stocks Distributing</div>
              <div className="text-lg font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400 mt-1">
                {marketData.breadth.distributingStocksCount}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">CDI &gt;= 55 &amp; negative BNF</div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <div className="text-xs text-slate-500">Market Concentration (Buy / Sell)</div>
              <div className="text-lg font-bold font-mono tabular-nums mt-1">
                {marketData.breadth.marketBuyerTop5AvgPct}% / {marketData.breadth.marketSellerTop5AvgPct}%
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Average Top-5 concentration</div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <div className="text-xs text-slate-500">Market Rotation Index</div>
              <div className="text-lg font-bold font-mono tabular-nums mt-1">
                {brokerData.marketRotationIndex.toFixed(1)}/100
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {brokerData.transitions.length} major broker flips
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Sector-Wise Observable Accumulation &amp; Rotation
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {marketData.rotationSummaryNote} {marketData.observableEvidenceDisclaimer}
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Sector</th>
                    <th className="py-2 px-3 text-right">Turnover (Cr)</th>
                    <th className="py-2 px-3 text-right">Net Flow (Cr)</th>
                    <th className="py-2 px-3 text-right">Avg CAI</th>
                    <th className="py-2 px-3 text-right">Avg CDI</th>
                    <th className="py-2 px-3 text-right">Avg BRI</th>
                    <th className="py-2 px-3">Leader</th>
                    <th className="py-2 pl-3">Flow Phase</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {marketData.sectorFlows.map((s) => (
                    <tr key={s.sector}>
                      <td className="py-2 pr-3 font-medium">{s.sector}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{s.totalTurnoverCr.toFixed(2)}</td>
                      <td
                        className={`py-2 px-3 text-right font-mono tabular-nums ${
                          s.netBrokerAccumCr >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {s.netBrokerAccumCr >= 0 ? '+' : ''}
                        {s.netBrokerAccumCr.toFixed(2)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{s.avgCai.toFixed(0)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{s.avgCdi.toFixed(0)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{s.avgBri.toFixed(0)}</td>
                      <td className="py-2 px-3 font-mono font-semibold">{s.leaderSymbol ?? '–'}</td>
                      <td className="py-2 pl-3">{s.rotationPhase}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Emerging vs Weakening Leadership */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2">
              <h4 className="text-sm font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4" />
                Emerging Leadership
              </h4>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {marketData.emergingLeadership.slice(0, 8).map((s) => (
                  <button
                    key={s.symbol}
                    type="button"
                    onClick={() => {
                      setActiveTab('radar');
                      void loadStockDetail(s.symbol);
                    }}
                    className="w-full py-2 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 px-1 rounded"
                  >
                    <span>
                      <span className="font-semibold">{s.symbol}</span>{' '}
                      <span className="text-slate-500">· {s.sector}</span>
                    </span>
                    <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                      OQS {s.phase2Metrics.oqs.toFixed(0)} · BRS {s.phase2Metrics.brs.toFixed(0)}
                    </span>
                  </button>
                ))}
                {marketData.emergingLeadership.length === 0 && (
                  <div className="py-3 text-slate-500">No emerging breakout leadership flagged on this date.</div>
                )}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2">
              <h4 className="text-sm font-semibold text-rose-700 dark:text-rose-400 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                Weakening Leadership &amp; Supply Overhang
              </h4>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {marketData.weakeningLeadership.slice(0, 8).map((s) => (
                  <button
                    key={s.symbol}
                    type="button"
                    onClick={() => {
                      setActiveTab('radar');
                      void loadStockDetail(s.symbol);
                    }}
                    className="w-full py-2 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 px-1 rounded"
                  >
                    <span>
                      <span className="font-semibold">{s.symbol}</span>{' '}
                      <span className="text-slate-500">· {s.sector}</span>
                    </span>
                    <span className="font-mono tabular-nums text-rose-600 dark:text-rose-400">
                      DPS {s.phase2Metrics.dps.toFixed(0)} · CDI {s.phase2Metrics.cdi.toFixed(0)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Broker Fingerprints & Transitions */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Historical Broker Fingerprints &amp; Rotation Index
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {brokerData.clientIdentityDisclaimer}
              </p>
            </div>

            {brokerData.transitions.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                {brokerData.transitions.slice(0, 6).map((tr) => (
                  <div
                    key={`${tr.brokerId}-${tr.transitionType}`}
                    className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/50"
                  >
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      {tr.transitionType.replace(/_/g, ' ')} · #{tr.brokerId}
                    </div>
                    <div className="text-slate-600 dark:text-slate-300 mt-0.5">{tr.note}</div>
                  </div>
                ))}
              </div>
            )}

            <DataTable
              rows={brokerData.fingerprints}
              columns={brokerCols}
              rowKey={(b) => b.brokerId}
            />
          </div>
        </div>
      )}

      {/* TAB 4: CONFIGURABLE ALERTS & DEDUPLICATED HISTORY */}
      {activeTab === 'alerts' && alertsData && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Configurable Alert Rules (11 Detectors)
              </h3>
              <button
                type="button"
                disabled={savingRules}
                onClick={() => void handleSaveRules()}
                className="px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {savingRules ? 'Saving…' : 'Save & Re-Evaluate'}
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {editedRules.map((rule) => (
                <div key={rule.ruleId} className="py-2.5 flex items-center justify-between gap-3">
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) =>
                        setEditedRules((prev) =>
                          prev.map((r) =>
                            r.ruleId === rule.ruleId ? { ...r, enabled: e.target.checked } : r
                          )
                        )
                      }
                      className="mt-0.5 rounded border-slate-300 text-blue-600"
                    />
                    <span>
                      <span className="font-medium text-slate-900 dark:text-slate-100 block">
                        {rule.label}
                      </span>
                      <span className="text-[11px] text-slate-500 block">{rule.description}</span>
                    </span>
                  </label>
                  <input
                    type="number"
                    value={rule.minThreshold}
                    onChange={(e) =>
                      setEditedRules((prev) =>
                        prev.map((r) =>
                          r.ruleId === rule.ruleId
                            ? { ...r, minThreshold: Number(e.target.value) || 0 }
                            : r
                        )
                      )
                    }
                    className="w-16 px-2 py-1 text-right font-mono rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 shrink-0"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Deduplicated Alert History ({alertsData.history.length})
            </h3>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs max-h-[640px] overflow-y-auto">
              {alertsData.history.map((a: Phase2AlertRecord) => (
                <div key={a.id} className="py-3 flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      {a.symbol} · {a.ruleLabel} ·{' '}
                      <span
                        className={
                          a.severity === 'critical'
                            ? 'text-rose-600 dark:text-rose-400'
                            : a.severity === 'high'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-blue-600 dark:text-blue-400'
                        }
                      >
                        {a.severity.toUpperCase()} ({a.score.toFixed(0)})
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">{a.message}</p>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {a.date} · {a.evidence.join(' · ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('radar');
                        void loadStockDetail(a.symbol);
                      }}
                      className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Inspect
                    </button>
                    {!a.acknowledged && (
                      <button
                        type="button"
                        onClick={() => void handleAcknowledgeAlert(a.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Check className="w-3 h-3" />
                        Ack
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {alertsData.history.length === 0 && (
                <div className="py-6 text-slate-500 text-center">No alerts recorded yet.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
