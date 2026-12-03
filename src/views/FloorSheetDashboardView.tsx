import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BookOpen,
  Building2,
  ChevronDown,
  ChevronUp,
  Layers,
  Radar,
  RefreshCw,
} from 'lucide-react';
import { DataTable, type ColumnDef } from '../components/DataTable';
import type {
  BrokerSummaryRow,
  EarlyAccumulationAlert,
  FloorSheetDashboardResponse,
  RadarAlertType,
  StockFloorSheetSummary,
} from '../types/floorsheet';
import { formatCrore, formatDateTimeLocal, formatInt, formatPct } from '../utils/format';

interface FloorSheetDashboardViewProps {
  equityOnly: boolean;
  onInspectStockFloorSheet: (symbol: string, date?: string) => void;
  onOpenBrokers: (date?: string) => void;
  onDataCollected?: () => void;
}

const RADAR_LABELS: Record<RadarAlertType | 'all', string> = {
  all: 'All Signals',
  early_accumulation: 'Early Accumulation',
  stealth_absorption: 'Stealth Absorption',
  hidden_distribution: 'Hidden Distribution',
  broker_rotation: 'Broker Rotation',
  unconfirmed_rally: 'Unconfirmed Rally',
  unusual_concentration: 'Concentration Spike',
};

export const FloorSheetDashboardView: React.FC<FloorSheetDashboardViewProps> = ({
  equityOnly,
  onInspectStockFloorSheet,
  onOpenBrokers,
  onDataCollected,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [data, setData] = useState<FloorSheetDashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [collecting, setCollecting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [radarFilter, setRadarFilter] = useState<RadarAlertType | 'all'>('all');
  const [showFormulas, setShowFormulas] = useState<boolean>(false);

  const loadDashboard = useCallback(
    async (date?: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (date) params.set('date', date);
        params.set('equityOnly', String(equityOnly));
        const res = await fetch(`/api/floorsheet/dashboard?${params.toString()}`);
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || `HTTP ${res.status}`);
        }
        const typed = json as FloorSheetDashboardResponse;
        setData(typed);
        if (!date) setSelectedDate(typed.date);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load floor sheet dashboard');
      } finally {
        setLoading(false);
      }
    },
    [equityOnly]
  );

  useEffect(() => {
    void loadDashboard(selectedDate || undefined);
  }, [equityOnly, selectedDate, loadDashboard]);

  const handleCollectNow = async (force = false) => {
    setCollecting(true);
    setError(null);
    try {
      const res = await fetch('/api/floorsheet/collect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Floor sheet collection failed');
      const dates: string[] = Array.isArray(json.dates) ? json.dates : [];
      const latest = dates[dates.length - 1] || '';
      setSelectedDate(latest);
      await loadDashboard(latest || undefined);
      onDataCollected?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Collection failed');
    } finally {
      setCollecting(false);
    }
  };

  const filteredRadar = useMemo(() => {
    if (!data) return [];
    if (radarFilter === 'all') return data.radarAlerts;
    return data.radarAlerts.filter((a) => a.alertType === radarFilter);
  }, [data, radarFilter]);

  const brokerCols: ColumnDef<BrokerSummaryRow>[] = [
    {
      key: 'brokerId',
      label: 'Broker',
      sortValue: (r) => Number(r.brokerId) || 0,
      render: (r) => (
        <div>
          <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
            #{r.brokerId}
          </span>{' '}
          <span className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[160px] inline-block align-bottom">
            {r.brokerName}
          </span>
        </div>
      ),
    },
    {
      key: 'netValue',
      label: 'Net Flow (Cr)',
      align: 'right',
      sortValue: (r) => r.netValue,
      render: (r) => (
        <span
          className={`font-mono font-semibold ${
            r.netValue >= 0
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          {r.netValue >= 0 ? '+' : ''}
          {formatCrore(r.netValue)}
        </span>
      ),
    },
    {
      key: 'buySellRatio',
      label: 'B/S Ratio',
      align: 'right',
      sortValue: (r) => r.buySellRatio ?? 99,
      render: (r) => (
        <span className="font-mono text-slate-700 dark:text-slate-300">
          {r.buySellRatio !== null ? `${r.buySellRatio.toFixed(2)}x` : 'Buy-Only'}
        </span>
      ),
    },
    {
      key: 'classification',
      label: 'Regime',
      sortValue: (r) => r.classification,
      render: (r) => (
        <span
          className={`text-xs font-medium ${
            r.classification.includes('Accumulation')
              ? 'text-emerald-600 dark:text-emerald-400'
              : r.classification.includes('Distribution')
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          {r.classification}
        </span>
      ),
    },
  ];

  const stockCols: ColumnDef<StockFloorSheetSummary>[] = [
    {
      key: 'symbol',
      label: 'Symbol',
      sortValue: (r) => r.symbol,
      render: (r) => (
        <div>
          <span className="font-semibold text-slate-900 dark:text-slate-100">{r.symbol}</span>
          <span className="ml-1.5 text-[11px] text-slate-400">{r.sector}</span>
        </div>
      ),
    },
    {
      key: 'diffPct',
      label: 'Chg %',
      align: 'right',
      sortValue: (r) => r.diffPct ?? -999,
      render: (r) => (
        <span
          className={`font-mono ${
            (r.diffPct ?? 0) >= 0
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          {formatPct(r.diffPct)}
        </span>
      ),
    },
    {
      key: 'totalValue',
      label: 'Turnover (Cr)',
      align: 'right',
      sortValue: (r) => r.totalValue,
      render: (r) => <span className="font-mono tabular-nums">{formatCrore(r.totalValue)}</span>,
    },
    {
      key: 'marketCapCr',
      label: 'MCap (Cr)',
      align: 'right',
      sortValue: (r) => r.marketCapCr ?? -1,
      render: (r) =>
        r.marketCapCr ? (
          <span className="font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
            {Math.round(r.marketCapCr).toLocaleString()}
            {r.marketCapTier ? ` · ${r.marketCapTier}` : ''}
          </span>
        ) : (
          <span className="text-slate-400">–</span>
        ),
    },
    {
      key: 'netAccumPctOfMcap',
      label: 'Net % Cap',
      align: 'right',
      sortValue: (r) => r.netAccumPctOfMcap ?? -999,
      render: (r) =>
        r.netAccumPctOfMcap !== null && r.netAccumPctOfMcap !== undefined ? (
          <span
            className={`font-mono tabular-nums text-xs ${
              r.netAccumPctOfMcap >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {r.netAccumPctOfMcap >= 0 ? '+' : ''}
            {r.netAccumPctOfMcap.toFixed(3)}%
          </span>
        ) : (
          <span className="text-slate-400">–</span>
        ),
    },
    {
      key: 'bnf',
      label: 'BNF',
      align: 'right',
      sortValue: (r) => r.metrics.bnf,
      render: (r) => (
        <span
          className={`font-mono font-semibold ${
            r.metrics.bnf >= 0
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          {r.metrics.bnf >= 0 ? '+' : ''}
          {r.metrics.bnf.toFixed(1)}
        </span>
      ),
    },
    {
      key: 'nas',
      label: 'NAS',
      align: 'right',
      sortValue: (r) => r.metrics.nas,
      render: (r) => <span className="font-mono">{r.metrics.nas.toFixed(0)}</span>,
    },
    {
      key: 'drs',
      label: 'DRS',
      align: 'right',
      sortValue: (r) => r.metrics.drs,
      render: (r) => (
        <span
          className={`font-mono ${
            r.metrics.drs >= 60 ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''
          }`}
        >
          {r.metrics.drs.toFixed(0)}
        </span>
      ),
    },
    {
      key: 'bci',
      label: 'Top5 B/S %',
      align: 'right',
      sortValue: (r) => r.concentration.buyerTop5Pct,
      render: (r) => (
        <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
          {r.concentration.buyerTop5Pct.toFixed(0)}% / {r.concentration.sellerTop5Pct.toFixed(0)}%
        </span>
      ),
    },
  ];

  if (loading && !data) {
    return (
      <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
        Loading floor sheet analytics and broker order flow…
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-4">
        <p className="text-sm text-slate-700 dark:text-slate-200">{error}</p>
        <button
          type="button"
          onClick={() => void handleCollectNow(false)}
          disabled={collecting}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white text-sm font-medium disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${collecting ? 'animate-spin' : ''}`} />
          {collecting ? 'Collecting NEPSE Floor Sheet…' : 'Collect Today’s EOD & Floor Sheet'}
        </button>
      </div>
    );
  }

  if (!data) return null;

  const maxBrokerAbsNet = Math.max(
    1,
    ...data.topBuyingBrokers.slice(0, 6).map((b) => Math.abs(b.netValue)),
    ...data.topSellingBrokers.slice(0, 6).map((b) => Math.abs(b.netValue))
  );

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            Floor Sheet Dashboard & Market Concentration
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Date {data.date} · Source: {data.metadata.source.replace('_', ' ')} · Completeness{' '}
            {data.metadata.completenessRatio !== null
              ? `${(data.metadata.completenessRatio * 100).toFixed(1)}%`
              : '–'}{' '}
            ({formatInt(data.metadata.uniqueContracts)} contracts,{' '}
            {data.metadata.duplicateContractsRemoved} deduped) · Collected{' '}
            {formatDateTimeLocal(data.metadata.collectedAt)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {data.availableDates.length > 0 && (
            <select
              value={selectedDate || data.date}
              onChange={(e) => setSelectedDate(e.target.value)}
              aria-label="Select Floor Sheet Trading Date"
              className="px-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 font-mono"
            >
              {[...data.availableDates].reverse().map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => onOpenBrokers(data.date)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Building2 className="w-3.5 h-3.5" />
            Broker Leaderboard
          </button>
          <button
            type="button"
            onClick={() => void handleCollectNow(true)}
            disabled={collecting}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white text-xs font-medium disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${collecting ? 'animate-spin' : ''}`} />
            {collecting ? 'Refreshing…' : 'Collect Live EOD & Floor Sheet'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* KPI Bento */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Daily Floor Sheet Turnover</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
            Rs {formatCrore(data.summary.totalTurnover)} Cr
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
            {formatInt(data.summary.totalContracts)} contracts · {formatInt(data.summary.totalQty)} units
            {data.summary.totalMarketCapCr
              ? ` · MCap Rs ${Math.round(data.summary.totalMarketCapCr).toLocaleString()} Cr${
                  data.summary.turnoverPctOfMcap !== null && data.summary.turnoverPctOfMcap !== undefined
                    ? ` (${data.summary.turnoverPctOfMcap.toFixed(2)}%)`
                    : ''
                }`
              : ''}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Market Participation</div>
          <div className="text-2xl font-bold font-mono text-slate-900 dark:text-slate-100 mt-1">
            {data.summary.activeStocks} Stocks · {data.summary.activeBrokers} Brokers
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono">
            Strong Accum: {data.summary.strongAccumBrokers} · Strong Dist: {data.summary.strongDistBrokers}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Market Avg Top-5 Concentration</div>
          <div className="text-2xl font-bold font-mono text-slate-900 dark:text-slate-100 mt-1">
            {data.summary.marketBuyerTop5AvgPct.toFixed(1)}% / {data.summary.marketSellerTop5AvgPct.toFixed(1)}%
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono">
            Avg Buyer HHI: {data.summary.marketBuyerHhiAvg.toFixed(0)} / 10,000
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Radar & Anomaly Triggers</div>
          <div className="text-2xl font-bold font-mono text-slate-900 dark:text-slate-100 mt-1">
            {data.radarAlerts.length} Radar · {data.unusualAlerts.length} Alerts
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Early accum, hidden dist & large blocks
          </div>
        </div>
      </div>

      {/* Surprise Feature: Broker Footprint & Early Accumulation Radar */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Radar className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Broker Footprint & Early Accumulation Radar
              </h3>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Evidence-based detection of multi-broker inventory build before major price move, hidden distribution, broker rotation, and flow divergences. Does not promise future returns.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(RADAR_LABELS) as Array<RadarAlertType | 'all'>).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setRadarFilter(key)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                  radarFilter === key
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-emerald-600 dark:border-emerald-600'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {RADAR_LABELS[key]}
              </button>
            ))}
          </div>
        </div>

        {filteredRadar.length === 0 ? (
          <div className="p-4 text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
            No radar patterns matched the selected filter on {data.date}.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {filteredRadar.slice(0, 8).map((alert, i) => {
              const isBullish =
                alert.alertType === 'early_accumulation' || alert.alertType === 'stealth_absorption';
              const isBearish =
                alert.alertType === 'hidden_distribution' || alert.alertType === 'unconfirmed_rally';
              return (
                <div
                  key={`${alert.symbol}-${alert.alertType}-${i}`}
                  onClick={() => onInspectStockFloorSheet(alert.symbol, data.date)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') onInspectStockFloorSheet(alert.symbol, data.date);
                  }}
                  className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 hover:border-slate-400 dark:hover:border-slate-600 transition-colors space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-slate-900 dark:text-slate-100">
                          {alert.symbol}
                        </span>
                        <span className="text-xs text-slate-400">· {alert.sector}</span>
                        <span
                          className={`text-xs font-semibold ${
                            isBullish
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : isBearish
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          · {RADAR_LABELS[alert.alertType]}
                        </span>
                      </div>
                      <div className="text-xs font-medium text-slate-700 dark:text-slate-200 mt-0.5">
                        {alert.title}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {alert.score.toFixed(0)}/100
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Rs {formatCrore(alert.turnoverNpr)} Cr
                        {alert.marketCapCr ? ` · Cap ${Math.round(alert.marketCapCr).toLocaleString()} Cr` : ''}
                      </div>
                    </div>
                  </div>

                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {alert.explanation}
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px]">
                    <div>
                      <div className="font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                        Supporting Evidence
                      </div>
                      <ul className="mt-1 space-y-0.5 text-slate-600 dark:text-slate-300 list-disc list-inside">
                        {alert.evidence.slice(0, 3).map((ev, idx) => (
                          <li key={idx}>{ev}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                        Invalidation Triggers
                      </div>
                      <ul className="mt-1 space-y-0.5 text-slate-600 dark:text-slate-300 list-disc list-inside">
                        {alert.invalidationConditions.slice(0, 2).map((inv, idx) => (
                          <li key={idx}>{inv}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Net Broker Flow Chart + Top Buying / Selling Brokers */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <ArrowUpRight className="w-4 h-4 text-emerald-600" />
              Top Net Buying Brokers ({data.date})
            </h3>
            <span className="text-xs font-mono text-slate-400">Net Inflow (Cr)</span>
          </div>
          <div className="space-y-2">
            {data.topBuyingBrokers.slice(0, 6).map((b) => {
              const pct = Math.min(100, (Math.max(0, b.netValue) / maxBrokerAbsNet) * 100);
              return (
                <div key={b.brokerId} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="font-medium text-slate-700 dark:text-slate-200 truncate max-w-[240px]">
                      <span className="font-mono font-semibold">#{b.brokerId}</span> {b.brokerName}
                    </span>
                    <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                      +{formatCrore(b.netValue)} Cr
                    </span>
                  </div>
                  <div className="h-2 w-full rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 rounded"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          <DataTable
            rows={data.topBuyingBrokers}
            columns={brokerCols}
            rowKey={(r) => r.brokerId}
            maxHeightClass="max-h-72"
            onRowClick={() => onOpenBrokers(data.date)}
          />
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <ArrowDownRight className="w-4 h-4 text-rose-600" />
              Top Net Selling Brokers ({data.date})
            </h3>
            <span className="text-xs font-mono text-slate-400">Net Outflow (Cr)</span>
          </div>
          <div className="space-y-2">
            {data.topSellingBrokers.slice(0, 6).map((b) => {
              const pct = Math.min(100, (Math.abs(Math.min(0, b.netValue)) / maxBrokerAbsNet) * 100);
              return (
                <div key={b.brokerId} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="font-medium text-slate-700 dark:text-slate-200 truncate max-w-[240px]">
                      <span className="font-mono font-semibold">#{b.brokerId}</span> {b.brokerName}
                    </span>
                    <span className="font-mono font-semibold text-rose-600 dark:text-rose-400">
                      {formatCrore(b.netValue)} Cr
                    </span>
                  </div>
                  <div className="h-2 w-full rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-rose-500 rounded"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          <DataTable
            rows={data.topSellingBrokers}
            columns={brokerCols}
            rowKey={(r) => r.brokerId}
            maxHeightClass="max-h-72"
            onRowClick={() => onOpenBrokers(data.date)}
          />
        </div>
      </div>

      {/* Top Accumulated & Top Distributed Stocks */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-emerald-600" />
              Top Accumulated Stocks (NAS)
            </h3>
            <span className="text-xs text-slate-400">Click row for stock floor sheet</span>
          </div>
          <DataTable
            rows={data.topAccumulatedStocks}
            columns={stockCols}
            rowKey={(r) => r.symbol}
            onRowClick={(r) => onInspectStockFloorSheet(r.symbol, data.date)}
            maxHeightClass="max-h-80"
          />
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-rose-600" />
              Top Distribution Risk Stocks (DRS)
            </h3>
            <span className="text-xs text-slate-400">Click row for stock floor sheet</span>
          </div>
          <DataTable
            rows={data.topDistributedStocks}
            columns={stockCols}
            rowKey={(r) => r.symbol}
            onRowClick={(r) => onInspectStockFloorSheet(r.symbol, data.date)}
            maxHeightClass="max-h-80"
          />
        </div>
      </div>

      {/* Unusual Activity Alerts */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            Unusual Floor Sheet Activity Alerts ({data.unusualAlerts.length})
          </h3>
          <span className="text-xs text-slate-400">Large blocks, cross trades, repeated sweeps & HHI jumps</span>
        </div>
        {data.unusualAlerts.length === 0 ? (
          <p className="text-xs text-slate-500">No unusual activity anomalies flagged for {data.date}.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {data.unusualAlerts.slice(0, 12).map((u, idx) => (
              <div
                key={`${u.symbol}-${u.kind}-${idx}`}
                onClick={() => onInspectStockFloorSheet(u.symbol, data.date)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onInspectStockFloorSheet(u.symbol, data.date);
                }}
                className="border border-slate-200 dark:border-slate-800 rounded-lg p-3 hover:border-slate-400 dark:hover:border-slate-600 transition-colors"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-900 dark:text-slate-100">{u.symbol}</span>
                  <span
                    className={`font-semibold uppercase ${
                      u.severity === 'high'
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {u.severity} · {u.kind.replace('_', ' ')}
                  </span>
                </div>
                <div className="text-xs font-medium text-slate-800 dark:text-slate-200 mt-1">
                  {u.title}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {u.detail}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Formula Documentation Accordion */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <button
          type="button"
          onClick={() => setShowFormulas((v) => !v)}
          className="w-full flex items-center justify-between text-left"
        >
          <span className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-slate-100">
            <BookOpen className="w-4 h-4 text-slate-500" />
            Floor Sheet Metrics Formulas & Normalization Reference (10 Metrics)
          </span>
          {showFormulas ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
        {showFormulas && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-4">
            {data.formulas.map((f) => (
              <div
                key={f.code}
                className="border border-slate-200 dark:border-slate-800 rounded-lg p-3 space-y-1"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                    {f.name}
                  </span>
                  <span className="text-[11px] font-mono text-slate-500">{f.scale}</span>
                </div>
                <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 p-1.5 rounded">
                  {f.formula}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {f.interpretation}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
