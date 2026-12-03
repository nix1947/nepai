import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  RefreshCw,
  Search,
  TrendingUp,
} from 'lucide-react';
import type {
  MarketMemoryDashboardResponse,
  PatternDnaResult,
} from '../types/phase2';
import type { SymbolInfo } from '../types/market';
import { formatNum } from '../utils/format';

interface MarketMemoryViewProps {
  allSymbols: SymbolInfo[];
  initialSymbol?: string | null;
  onInspectStockFloorSheet: (symbol: string, date?: string) => void;
  onInspectPriceChart: (symbol: string) => void;
}

export const MarketMemoryView: React.FC<MarketMemoryViewProps> = ({
  allSymbols,
  initialSymbol,
  onInspectStockFloorSheet,
  onInspectPriceChart,
}) => {
  const [memory, setMemory] = useState<MarketMemoryDashboardResponse | null>(null);
  const [dnaSymbol, setDnaSymbol] = useState<string>(initialSymbol || 'NABIL');
  const [dna, setDna] = useState<PatternDnaResult | null>(null);
  const [loadingMemory, setLoadingMemory] = useState<boolean>(true);
  const [loadingDna, setLoadingDna] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialSymbol) {
      setDnaSymbol(initialSymbol.toUpperCase());
    }
  }, [initialSymbol]);

  const loadMemory = useCallback(async () => {
    setLoadingMemory(true);
    setError(null);
    try {
      const res = await fetch('/api/phase2/market-memory');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setMemory(json as MarketMemoryDashboardResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Market Memory');
    } finally {
      setLoadingMemory(false);
    }
  }, []);

  const loadPatternDna = useCallback(async (sym: string) => {
    if (!sym.trim()) return;
    setLoadingDna(true);
    try {
      const res = await fetch(`/api/phase2/pattern-dna/${encodeURIComponent(sym.trim().toUpperCase())}`);
      if (res.ok) {
        setDna((await res.json()) as PatternDnaResult);
      } else {
        setDna(null);
      }
    } finally {
      setLoadingDna(false);
    }
  }, []);

  useEffect(() => {
    void loadMemory();
  }, [loadMemory]);

  useEffect(() => {
    void loadPatternDna(dnaSymbol);
  }, [dnaSymbol, loadPatternDna]);

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/phase2/market-memory/sync', { method: 'POST' });
      if (res.ok) {
        setMemory((await res.json()) as MarketMemoryDashboardResponse);
      }
    } finally {
      setSyncing(false);
    }
  };

  if (loadingMemory && !memory) {
    return (
      <div className="p-8 text-center text-sm text-slate-500">
        Loading Market Memory pattern database and historical Pattern DNA validation…
      </div>
    );
  }

  if (error && !memory) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-sm text-rose-600 dark:text-rose-400">
        {error}
      </div>
    );
  }

  if (!memory) return null;

  return (
    <div className="space-y-6">
      {/* Header & KPI Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Brain className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              Market Memory &amp; Historical Pattern DNA
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {memory.nonGuaranteeDisclaimer}
            </p>
          </div>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Learning & Updating…' : 'Sync Market Memory'}
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 pt-2">
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-500">Stored Pattern Features</div>
            <div className="text-lg font-bold font-mono tabular-nums mt-0.5">
              {memory.totalStoredObservations.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-500">
              {memory.exactFloorsheetObservations} exact · {memory.proxyObservations} proxy
            </div>
          </div>
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-500">Resolved Outcomes</div>
            <div className="text-lg font-bold font-mono tabular-nums mt-0.5">
              {memory.resolvedObservationsCount.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-500">Through {memory.date}</div>
          </div>
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-500">5D Empirical Win Rate</div>
            <div className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
              {memory.overallWinRate5dPct !== null ? `${memory.overallWinRate5dPct.toFixed(1)}%` : 'Pending'}
            </div>
            <div className="text-[11px] text-slate-500">Causal next-session entry</div>
          </div>
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-500">False Positive Rate</div>
            <div className="text-lg font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400 mt-0.5">
              {memory.overallFalsePositivePct !== null
                ? `${memory.overallFalsePositivePct.toFixed(1)}%`
                : 'Pending'}
            </div>
            <div className="text-[11px] text-slate-500">
              {memory.failedSignalsReport.length} tracked failures
            </div>
          </div>
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] text-slate-500">Archetypes Tracked</div>
            <div className="text-lg font-bold font-mono tabular-nums mt-0.5">
              {memory.archetypeRankings.length}
            </div>
            <div className="text-[11px] text-slate-500">Updated dynamically daily</div>
          </div>
        </div>
      </div>

      {/* Interactive Pattern DNA Explorer */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Market Pattern DNA Lookup
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Chronological walk-forward comparison across broker flow, persistence, concentration, price structure, volume &amp; breadth.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                list="mm-symbol-list"
                value={dnaSymbol}
                onChange={(e) => setDnaSymbol(e.target.value.toUpperCase())}
                placeholder="Symbol..."
                className="pl-8 pr-3 py-1.5 text-xs font-mono rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 w-36"
              />
              <datalist id="mm-symbol-list">
                {allSymbols.map((s) => (
                  <option key={s.symbol} value={s.symbol}>
                    {s.name}
                  </option>
                ))}
              </datalist>
            </div>
            <button
              type="button"
              onClick={() => onInspectStockFloorSheet(dnaSymbol)}
              className="px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Floor Sheet
            </button>
            <button
              type="button"
              onClick={() => onInspectPriceChart(dnaSymbol)}
              className="px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Chart
            </button>
          </div>
        </div>

        {loadingDna ? (
          <div className="text-xs text-slate-500 py-6">Matching historical Pattern DNA…</div>
        ) : dna ? (
          <div className="space-y-4">
            <div className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                Archetype: <strong className="text-slate-900 dark:text-slate-100">{dna.archetypeLabel}</strong>
              </span>
              <span>·</span>
              <span>
                Comparable Matches: <strong className="font-mono">{dna.totalComparableMatches}</strong> (
                {dna.exactFloorsheetMatches} exact / {dna.proxyMatches} proxy)
              </span>
              <span>·</span>
              <span>
                Avg Similarity: <strong className="font-mono">{dna.avgSimilarityPct.toFixed(1)}%</strong>
              </span>
              <span>·</span>
              <span>Confidence: {dna.confidenceLabel}</span>
            </div>

            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2">Forward Horizon</th>
                    <th className="px-3 py-2 text-right">Samples (Exact / Proxy)</th>
                    <th className="px-3 py-2 text-right">Median Return</th>
                    <th className="px-3 py-2 text-right">Positive Freq</th>
                    <th className="px-3 py-2 text-right">Max Favorable (MFE)</th>
                    <th className="px-3 py-2 text-right">Max Adverse (MAE)</th>
                    <th className="px-3 py-2 text-right">Max Drawdown</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                  {dna.horizons.map((h) => (
                    <tr key={h.horizonSessions}>
                      <td className="px-3 py-2 font-sans font-semibold">
                        {h.horizonSessions} Trading {h.horizonSessions === 1 ? 'Session' : 'Sessions'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {h.sampleCount} ({h.exactFloorsheetSamples}/{h.proxySamples})
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-semibold ${
                          (h.medianReturnPct ?? 0) >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {h.medianReturnPct !== null ? `${h.medianReturnPct >= 0 ? '+' : ''}${h.medianReturnPct.toFixed(2)}%` : '–'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {h.positiveFreqPct !== null ? `${h.positiveFreqPct.toFixed(1)}%` : '–'}
                      </td>
                      <td className="px-3 py-2 text-right text-emerald-600 dark:text-emerald-400">
                        {h.maxFavorableExcursionPct !== null ? `+${h.maxFavorableExcursionPct.toFixed(2)}%` : '–'}
                      </td>
                      <td className="px-3 py-2 text-right text-rose-600 dark:text-rose-400">
                        {h.maxAdverseExcursionPct !== null ? `${h.maxAdverseExcursionPct.toFixed(2)}%` : '–'}
                      </td>
                      <td className="px-3 py-2 text-right text-rose-600 dark:text-rose-400">
                        {h.historicalDrawdownPct !== null ? `-${h.historicalDrawdownPct.toFixed(2)}%` : '–'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
              <div>
                Out-of-sample split: Train ({dna.outOfSampleValidation.trainSamples} obs up to{' '}
                {dna.outOfSampleValidation.trainEndDate ?? 'n/a'} · 5D win{' '}
                {dna.outOfSampleValidation.trainPositive5dPct ?? '–'}%) vs Validation (
                {dna.outOfSampleValidation.validationSamples} obs from{' '}
                {dna.outOfSampleValidation.validationStartDate ?? 'n/a'} · 5D win{' '}
                {dna.outOfSampleValidation.validationPositive5dPct ?? '–'}% · median{' '}
                {dna.outOfSampleValidation.validationMedian5dPct ?? '–'}%).
              </div>
              <div>{dna.limitationsNote}</div>
            </div>

            {dna.topMatches.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                  Top Comparable Historical Setups
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                  {dna.topMatches.slice(0, 6).map((m) => (
                    <div
                      key={`${m.symbol}-${m.date}`}
                      className="p-2.5 rounded border border-slate-200 dark:border-slate-800 flex items-center justify-between"
                    >
                      <div>
                        <span className="font-semibold">{m.symbol}</span>{' '}
                        <span className="font-mono text-slate-500">{m.date}</span>
                        <div className="text-[11px] text-slate-500">
                          Sim {m.similarityPct.toFixed(1)}% · Entry Rs {formatNum(m.entryPrice, 1)} · {m.featureSource}
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <div
                          className={
                            (m.return5dPct ?? 0) >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }
                        >
                          5D: {m.return5dPct !== null ? `${m.return5dPct >= 0 ? '+' : ''}${m.return5dPct.toFixed(1)}%` : '–'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          10D: {m.return10dPct !== null ? `${m.return10dPct >= 0 ? '+' : ''}${m.return10dPct.toFixed(1)}%` : '–'}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="text-xs text-slate-500">No historical price bars available for {dnaSymbol}.</div>
        )}
      </div>

      {/* Archetype Reliability Rankings & Failed Signals Audit */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4 text-emerald-600" />
            Pattern Archetype Reliability Rankings
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-2 pr-2">#</th>
                  <th className="py-2 px-2">Pattern Archetype</th>
                  <th className="py-2 px-2 text-right">Obs / Res</th>
                  <th className="py-2 px-2 text-right">5D Win %</th>
                  <th className="py-2 px-2 text-right">Med 5D</th>
                  <th className="py-2 px-2 text-right">False Pos %</th>
                  <th className="py-2 pl-2">Trend</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {memory.archetypeRankings.map((a) => (
                  <tr key={a.archetype}>
                    <td className="py-2 pr-2 font-mono">{a.rank}</td>
                    <td className="py-2 px-2 font-medium">{a.archetype}</td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      {a.totalObservations} / {a.resolved5dCount}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      {a.winRate5dPct !== null ? `${a.winRate5dPct.toFixed(1)}%` : '–'}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      {a.medianReturn5dPct !== null
                        ? `${a.medianReturn5dPct >= 0 ? '+' : ''}${a.medianReturn5dPct.toFixed(2)}%`
                        : '–'}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      {a.falsePositiveRatePct !== null ? `${a.falsePositiveRatePct.toFixed(1)}%` : '–'}
                    </td>
                    <td className="py-2 pl-2">
                      <span
                        className={
                          a.reliabilityTrend === 'Strengthening'
                            ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                            : a.reliabilityTrend === 'Weakening'
                              ? 'text-rose-600 dark:text-rose-400 font-medium'
                              : 'text-slate-500'
                        }
                      >
                        {a.reliabilityTrend}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-rose-600" />
            Failed Signals &amp; False Positives Log
          </h3>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs max-h-80 overflow-y-auto">
            {memory.failedSignalsReport.map((f) => (
              <div key={f.id} className="py-2.5 space-y-0.5">
                <div className="flex items-center justify-between font-semibold">
                  <span>
                    {f.symbol} · {f.date} · {f.signalIssued}
                  </span>
                  <span className="font-mono text-rose-600 dark:text-rose-400">
                    5D: {f.outcomes[5] !== undefined && f.outcomes[5] !== null ? `${f.outcomes[5] >= 0 ? '+' : ''}${f.outcomes[5].toFixed(2)}%` : '–'}
                  </span>
                </div>
                <p className="text-slate-600 dark:text-slate-300">{f.failureReason}</p>
              </div>
            ))}
            {memory.failedSignalsReport.length === 0 && (
              <div className="py-6 text-slate-500 text-center">
                No false positives recorded across currently resolved horizons yet.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
