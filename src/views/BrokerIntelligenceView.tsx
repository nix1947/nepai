import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { DataTable, type ColumnDef } from '../components/DataTable';
import type {
  BrokerClassification,
  BrokerLeaderboardResponse,
  BrokerSummaryRow,
} from '../types/floorsheet';
import { formatCrore, formatInt } from '../utils/format';

interface BrokerIntelligenceViewProps {
  initialDate?: string;
  onInspectStockFloorSheet: (symbol: string, date?: string) => void;
}

const REGIMES: Array<BrokerClassification | 'ALL'> = [
  'ALL',
  'Strong Accumulation',
  'Moderate Accumulation',
  'Neutral / Hold',
  'Moderate Distribution',
  'Strong Distribution',
];

export const BrokerIntelligenceView: React.FC<BrokerIntelligenceViewProps> = ({
  initialDate,
  onInspectStockFloorSheet,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>(initialDate || '');
  const [regimeFilter, setRegimeFilter] = useState<BrokerClassification | 'ALL'>('ALL');
  const [strongNetPct, setStrongNetPct] = useState<number>(20);
  const [modNetPct, setModNetPct] = useState<number>(7);
  const [minTurnoverLakh, setMinTurnoverLakh] = useState<number>(50);
  const [showConfig, setShowConfig] = useState<boolean>(false);
  const [data, setData] = useState<BrokerLeaderboardResponse | null>(null);
  const [selectedBrokerId, setSelectedBrokerId] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadBrokers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams();
      if (selectedDate) q.set('date', selectedDate);
      q.set('strongAccumPct', String(strongNetPct));
      q.set('strongDistPct', String(strongNetPct));
      q.set('modAccumPct', String(modNetPct));
      q.set('modDistPct', String(modNetPct));
      q.set('minTurnover', String(minTurnoverLakh * 100_000));

      const res = await fetch(`/api/floorsheet/brokers?${q.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      const typed = json as BrokerLeaderboardResponse;
      setData(typed);
      if (!selectedDate) setSelectedDate(typed.date);
      if (!selectedBrokerId && typed.brokers.length > 0) {
        setSelectedBrokerId(typed.brokers[0].brokerId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load broker intelligence');
    } finally {
      setLoading(false);
    }
  }, [selectedDate, strongNetPct, modNetPct, minTurnoverLakh, selectedBrokerId]);

  useEffect(() => {
    void loadBrokers();
  }, [loadBrokers]);

  const filteredBrokers = useMemo(() => {
    if (!data) return [];
    if (regimeFilter === 'ALL') return data.brokers;
    return data.brokers.filter((b) => b.classification === regimeFilter);
  }, [data, regimeFilter]);

  const selectedBroker = useMemo(() => {
    if (!data || !selectedBrokerId) return null;
    return data.brokers.find((b) => b.brokerId === selectedBrokerId) ?? null;
  }, [data, selectedBrokerId]);

  const topDiverging = useMemo(() => {
    if (!data) return [];
    const sorted = [...data.brokers].sort((a, b) => Math.abs(b.netValue) - Math.abs(a.netValue));
    return sorted.slice(0, 12);
  }, [data]);

  const maxAbsNet = useMemo(
    () => Math.max(1, ...topDiverging.map((b) => Math.abs(b.netValue))),
    [topDiverging]
  );

  const columns: ColumnDef<BrokerSummaryRow>[] = [
    {
      key: 'brokerId',
      label: 'Broker',
      sortValue: (r) => Number(r.brokerId) || 0,
      render: (r) => (
        <div>
          <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
            #{r.brokerId}
          </span>{' '}
          <span className="text-xs text-slate-500 dark:text-slate-400">{r.brokerName}</span>
        </div>
      ),
    },
    {
      key: 'classification',
      label: 'Classification',
      sortValue: (r) => r.classification,
      render: (r) => (
        <span
          className={`text-xs font-semibold ${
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
    {
      key: 'totalTurnover',
      label: 'Turnover (Cr)',
      align: 'right',
      sortValue: (r) => r.totalTurnover,
      render: (r) => <span className="font-mono">{formatCrore(r.totalTurnover)}</span>,
    },
    {
      key: 'buyValue',
      label: 'Buy (Cr)',
      align: 'right',
      sortValue: (r) => r.buyValue,
      render: (r) => <span className="font-mono">{formatCrore(r.buyValue)}</span>,
    },
    {
      key: 'sellValue',
      label: 'Sell (Cr)',
      align: 'right',
      sortValue: (r) => r.sellValue,
      render: (r) => <span className="font-mono">{formatCrore(r.sellValue)}</span>,
    },
    {
      key: 'netValue',
      label: 'Net (Cr)',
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
      key: 'netAccumulationPct',
      label: 'Net Tilt %',
      align: 'right',
      sortValue: (r) => r.netAccumulationPct,
      render: (r) => (
        <span className="font-mono text-xs">
          {r.netAccumulationPct >= 0 ? '+' : ''}
          {r.netAccumulationPct.toFixed(1)}%
        </span>
      ),
    },
    {
      key: 'buySellRatio',
      label: 'B/S Ratio',
      align: 'right',
      sortValue: (r) => r.buySellRatio ?? 99,
      render: (r) => (
        <span className="font-mono text-xs">
          {r.buySellRatio !== null ? `${r.buySellRatio.toFixed(2)}x` : 'Buy-Only'}
        </span>
      ),
    },
    {
      key: 'securitiesTraded',
      label: 'Scripts',
      align: 'right',
      sortValue: (r) => r.securitiesTraded,
      render: (r) => <span className="font-mono">{r.securitiesTraded}</span>,
    },
    {
      key: 'txCount',
      label: 'Trades',
      align: 'right',
      sortValue: (r) => r.txCount,
      render: (r) => <span className="font-mono">{formatInt(r.txCount)}</span>,
    },
    {
      key: 'avgTxSize',
      label: 'Avg Tx (L)',
      align: 'right',
      sortValue: (r) => r.avgTxSize,
      render: (r) => <span className="font-mono">{(r.avgTxSize / 1e5).toFixed(2)}</span>,
    },
  ];

  if (loading && !data) {
    return (
      <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
        Loading broker-wise analytics…
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 text-sm text-rose-600 dark:text-rose-400">
        {error}
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            Broker-Wise Intelligence & Net Flow Rankings
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Session {data.date}
            {data.previousDate ? ` (comparing deltas vs ${data.previousDate})` : ' (single snapshot on disk)'} ·{' '}
            Multi-factor classification combines Net Flow %, Buy/Sell Ratio, Minimum Turnover & Scripts Traded.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedDate || data.date}
            onChange={(e) => setSelectedDate(e.target.value)}
            aria-label="Broker session date"
            className="px-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-800 dark:text-slate-200"
          >
            {[...data.availableDates].reverse().map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setShowConfig((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Classification Thresholds
          </button>
        </div>
      </div>

      {showConfig && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <label className="space-y-1">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              Strong Accum/Dist Net Flow Threshold (±{strongNetPct}%)
            </span>
            <input
              type="range"
              min={10}
              max={60}
              value={strongNetPct}
              onChange={(e) => setStrongNetPct(Number(e.target.value))}
              className="w-full"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              Moderate Accum/Dist Net Flow (±{modNetPct}%)
            </span>
            <input
              type="range"
              min={3}
              max={25}
              value={modNetPct}
              onChange={(e) => setModNetPct(Number(e.target.value))}
              className="w-full"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              Min Strong Broker Turnover (Rs {minTurnoverLakh}L)
            </span>
            <input
              type="range"
              min={10}
              max={300}
              step={10}
              value={minTurnoverLakh}
              onChange={(e) => setMinTurnoverLakh(Number(e.target.value))}
              className="w-full"
            />
          </label>
        </div>
      )}

      {/* Regime KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Strong Accumulation</div>
          <div className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-0.5">
            {data.summary.strongAccumCount}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Moderate Accumulation</div>
          <div className="text-xl font-bold font-mono text-emerald-600/80 dark:text-emerald-400/80 mt-0.5">
            {data.summary.modAccumCount}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Neutral / Hold</div>
          <div className="text-xl font-bold font-mono text-slate-700 dark:text-slate-200 mt-0.5">
            {data.summary.neutralCount}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Moderate Distribution</div>
          <div className="text-xl font-bold font-mono text-rose-600/80 dark:text-rose-400/80 mt-0.5">
            {data.summary.modDistCount}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Strong Distribution</div>
          <div className="text-xl font-bold font-mono text-rose-600 dark:text-rose-400 mt-0.5">
            {data.summary.strongDistCount}
          </div>
        </div>
      </div>

      {/* Diverging Net Flow Chart + Selected Broker Drill-down */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            Largest Directional Net Flows (Top 12 Brokers by |Net Flow|)
          </h3>
          <div className="space-y-2">
            {topDiverging.map((b) => {
              const widthPct = Math.min(50, (Math.abs(b.netValue) / maxAbsNet) * 48);
              const isPos = b.netValue >= 0;
              return (
                <button
                  key={b.brokerId}
                  type="button"
                  onClick={() => setSelectedBrokerId(b.brokerId)}
                  className="w-full grid grid-cols-12 items-center gap-2 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-800/50 rounded px-1.5 py-1"
                >
                  <span className="col-span-4 truncate font-medium text-slate-700 dark:text-slate-200">
                    <span className="font-mono font-semibold">#{b.brokerId}</span> {b.brokerName}
                  </span>
                  <div className="col-span-6 relative h-3 bg-slate-100 dark:bg-slate-800 rounded overflow-hidden">
                    <div className="absolute left-1/2 top-0 bottom-0 w-px bg-slate-300 dark:bg-slate-600" />
                    <div
                      className={`absolute top-0 bottom-0 rounded ${
                        isPos ? 'bg-emerald-500' : 'bg-rose-500'
                      }`}
                      style={
                        isPos
                          ? { left: '50%', width: `${widthPct}%` }
                          : { left: `${50 - widthPct}%`, width: `${widthPct}%` }
                      }
                    />
                  </div>
                  <span
                    className={`col-span-2 text-right font-mono font-semibold ${
                      isPos
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {isPos ? '+' : ''}
                    {formatCrore(b.netValue)} Cr
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          {selectedBroker ? (
            <>
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    Broker #{selectedBroker.brokerId} · {selectedBroker.brokerName}
                  </h3>
                </div>
                <div
                  className={`text-xs font-semibold mt-1 ${
                    selectedBroker.classification.includes('Accumulation')
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : selectedBroker.classification.includes('Distribution')
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-500'
                  }`}
                >
                  {selectedBroker.classification}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  {selectedBroker.classificationReason}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs font-mono border-y border-slate-200 dark:border-slate-800 py-3">
                <div>
                  <span className="text-slate-400">Net Qty:</span>{' '}
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {selectedBroker.netQty >= 0 ? '+' : ''}
                    {formatInt(selectedBroker.netQty)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400">Avg Tx:</span>{' '}
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Rs {(selectedBroker.avgTxSize / 1e5).toFixed(2)}L
                  </span>
                </div>
                <div>
                  <span className="text-slate-400">Turnover Δ:</span>{' '}
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {selectedBroker.turnoverDeltaPct !== null
                      ? `${selectedBroker.turnoverDeltaPct >= 0 ? '+' : ''}${selectedBroker.turnoverDeltaPct}%`
                      : '–'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400">Prior Regime:</span>{' '}
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {selectedBroker.prevClassification ?? 'n/a'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <h4 className="text-xs font-bold text-emerald-700 dark:text-emerald-400 mb-2">
                    Top Bought Stocks
                  </h4>
                  <div className="space-y-1.5">
                    {selectedBroker.topBoughtStocks.map((s) => (
                      <button
                        key={s.symbol}
                        type="button"
                        onClick={() => onInspectStockFloorSheet(s.symbol, data.date)}
                        className="w-full flex items-center justify-between text-xs hover:underline"
                      >
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {s.symbol}
                        </span>
                        <span className="font-mono text-emerald-600 dark:text-emerald-400">
                          {(s.buyValue / 1e5).toFixed(1)}L
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <h4 className="text-xs font-bold text-rose-700 dark:text-rose-400 mb-2">
                    Top Sold Stocks
                  </h4>
                  <div className="space-y-1.5">
                    {selectedBroker.topSoldStocks.map((s) => (
                      <button
                        key={s.symbol}
                        type="button"
                        onClick={() => onInspectStockFloorSheet(s.symbol, data.date)}
                        className="w-full flex items-center justify-between text-xs hover:underline"
                      >
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {s.symbol}
                        </span>
                        <span className="font-mono text-rose-600 dark:text-rose-400">
                          {(s.sellValue / 1e5).toFixed(1)}L
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <p className="text-xs text-slate-500">Select a broker from the chart or leaderboard to inspect stock breakdown.</p>
          )}
        </div>
      </div>

      {/* Filter Tabs + Full Leaderboard Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {REGIMES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRegimeFilter(r)}
              className={`px-3 py-1 rounded-md text-xs font-medium border transition-colors ${
                regimeFilter === r
                  ? 'bg-slate-900 text-white border-slate-900 dark:bg-emerald-600 dark:border-emerald-600'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {r === 'ALL' ? `All (${data.brokers.length})` : r}
            </button>
          ))}
        </div>

        <DataTable
          rows={filteredBrokers}
          columns={columns}
          rowKey={(r) => r.brokerId}
          selectedKey={selectedBrokerId}
          onRowClick={(r) => setSelectedBrokerId(r.brokerId)}
          searchKeys={['brokerId', 'brokerName']}
          searchPlaceholder="Filter broker ID or brokerage name…"
          exportFilename={`nepse-brokers-${data.date}.csv`}
          maxHeightClass="max-h-[540px]"
        />
      </div>
    </div>
  );
};
