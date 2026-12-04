import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Brain,
  Dna,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  EmptyFloorSheetState,
  FloorSheetToolbar,
} from '../components/floorsheet/FloorSheetHelpers';
import type {
  MarketMemoryResponse,
  PatternDnaMatchResult,
  Phase2RadarResponse,
} from '../types/phase2';

interface MarketMemoryAndDnaViewProps {
  onInspectStockFloorSheet: (symbol: string, date?: string) => void;
}

export const MarketMemoryAndDnaView: React.FC<MarketMemoryAndDnaViewProps> = ({
  onInspectStockFloorSheet,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [radarMeta, setRadarMeta] = useState<Phase2RadarResponse | null>(null);
  const [memory, setMemory] = useState<MarketMemoryResponse | null>(null);
  const [symbolInput, setSymbolInput] = useState<string>('');
  const [dnaResult, setDnaResult] = useState<PatternDnaMatchResult | null>(null);
  const [dnaError, setDnaError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [updatingMemory, setUpdatingMemory] = useState<boolean>(false);

  const loadAll = useCallback(async (dateOverride?: string, targetSymbol?: string) => {
    setLoading(true);
    try {
      const qs = dateOverride ? `?date=${encodeURIComponent(dateOverride)}` : '';
      const [rRes, mRes] = await Promise.all([
        fetch(`/api/phase2/radar${qs}`),
        fetch(`/api/phase2/market-memory${qs}`),
      ]);
      const rJson = (await rRes.json()) as Phase2RadarResponse;
      const mJson = (await mRes.json()) as MarketMemoryResponse;
      if (rRes.ok) {
        setRadarMeta(rJson);
        if (rJson.tradingDate && (!dateOverride || dateOverride !== rJson.tradingDate)) {
          setSelectedDate(rJson.tradingDate);
        }
        const candidateSym =
          targetSymbol || symbolInput || rJson.stocks[0]?.symbol || '';
        if (candidateSym) {
          setSymbolInput(candidateSym);
          const sRes = await fetch(
            `/api/phase2/stock/${encodeURIComponent(candidateSym)}${
              rJson.tradingDate ? `?date=${encodeURIComponent(rJson.tradingDate)}` : ''
            }`
          );
          if (sRes.ok) {
            const sJson = await sRes.json();
            setDnaResult(sJson.patternDna ?? null);
            setDnaError(null);
          }
        }
      }
      if (mRes.ok) {
        setMemory(mJson);
      }
    } finally {
      setLoading(false);
    }
  }, [symbolInput]);

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const inspectPatternDna = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const sym = symbolInput.trim().toUpperCase();
    if (!sym) return;
    setDnaError(null);
    const qs = selectedDate ? `?date=${encodeURIComponent(selectedDate)}` : '';
    const res = await fetch(`/api/phase2/stock/${encodeURIComponent(sym)}${qs}`);
    const json = await res.json();
    if (!res.ok) {
      setDnaError(json?.error || `No Pattern DNA found for ${sym}`);
      setDnaResult(null);
      return;
    }
    setDnaResult(json.patternDna ?? null);
  };

  const handleSyncMemory = async () => {
    setUpdatingMemory(true);
    try {
      const res = await fetch('/api/phase2/market-memory/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: selectedDate || undefined }),
      });
      if (res.ok) {
        setMemory(await res.json());
      }
    } finally {
      setUpdatingMemory(false);
    }
  };

  return (
    <div className="space-y-4">
      <FloorSheetToolbar
        title="Market Pattern DNA & Self-Learning Market Memory"
        subtitle="Causal historical analogue search across 1/3/5/10/20 sessions, chronological OOS validation & empirical archetype hit-rate tracking."
        selectedDate={selectedDate}
        availableDates={radarMeta?.availableDates ?? []}
        validation={radarMeta?.validation ?? null}
        onDateChange={(d) => {
          setSelectedDate(d);
          void loadAll(d);
        }}
        onDataUpdated={(d) => {
          if (d) setSelectedDate(d);
          void loadAll(d ?? '');
        }}
        rightExtra={
          <button
            type="button"
            disabled={updatingMemory}
            onClick={handleSyncMemory}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${updatingMemory ? 'animate-spin' : ''}`} />
            Recalculate Memory
          </button>
        }
      />

      {loading && !radarMeta ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
          Scanning historical pattern DNA & Market Memory archive…
        </div>
      ) : !radarMeta || !radarMeta.tradingDate ? (
        <EmptyFloorSheetState note={radarMeta?.dataAvailabilityNote} />
      ) : (
        <>
          {/* Section A: Pattern DNA */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Dna className="w-4 h-4 text-indigo-500" />
                  Market Pattern DNA Explorer (Zero Look-Ahead)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Matches current broker accumulation, concentration, volume & market regime strictly against earlier trading sessions.
                </p>
              </div>
              <form onSubmit={inspectPatternDna} className="flex items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={symbolInput}
                    onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
                    placeholder="Symbol (e.g. NABIL)"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pl-8 pr-3 py-1.5 text-xs uppercase text-slate-900 dark:text-slate-100 w-36"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3 py-1.5 text-xs font-medium text-white"
                >
                  Match DNA
                </button>
              </form>
            </div>

            {dnaError && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                {dnaError}
              </div>
            )}

            {dnaResult && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3">
                    <div className="text-slate-500">Comparable Historical Matches</div>
                    <div className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-1">
                      {dnaResult.comparableObservationsCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3">
                    <div className="text-slate-500">Avg Similarity</div>
                    <div className="text-base font-semibold text-indigo-600 dark:text-indigo-400 mt-1">
                      {dnaResult.patternSimilarityPct.toFixed(1)}%
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3">
                    <div className="text-slate-500">Sample Confidence</div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-1">
                      {dnaResult.confidenceLabel}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3">
                    <div className="text-slate-500">Chronological OOS Validation</div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 mt-1">
                      {dnaResult.outOfSampleValidation.validationHitRate5dPct !== null
                        ? `${dnaResult.outOfSampleValidation.validationHitRate5dPct.toFixed(1)}% win (${dnaResult.outOfSampleValidation.validationSamples} OOS)`
                        : `Train ${dnaResult.outOfSampleValidation.trainSamples} / OOS ${dnaResult.outOfSampleValidation.validationSamples}`}
                    </div>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-xs tabular-nums">
                    <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2 px-3 text-left">Forward Horizon</th>
                        <th className="py-2 px-2 text-right">Samples</th>
                        <th className="py-2 px-2 text-right">Median Return</th>
                        <th className="py-2 px-2 text-right">Positive Freq</th>
                        <th className="py-2 px-2 text-right">Median MFE</th>
                        <th className="py-2 px-2 text-right">Median MAE</th>
                        <th className="py-2 px-3 text-right">Worst Drawdown</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {dnaResult.horizons.map((h) => (
                        <tr key={h.horizonDays}>
                          <td className="py-2 px-3 font-medium">
                            {h.horizonDays} Trading Session{h.horizonDays > 1 ? 's' : ''}
                          </td>
                          <td className="py-2 px-2 text-right">{h.sampleCount}</td>
                          <td
                            className={`py-2 px-2 text-right font-medium ${
                              (h.medianReturnPct ?? 0) >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {h.medianReturnPct !== null
                              ? `${h.medianReturnPct >= 0 ? '+' : ''}${h.medianReturnPct.toFixed(2)}%`
                              : '–'}
                          </td>
                          <td className="py-2 px-2 text-right">
                            {h.positiveOutcomeFreqPct !== null
                              ? `${h.positiveOutcomeFreqPct.toFixed(1)}%`
                              : '–'}
                          </td>
                          <td className="py-2 px-2 text-right text-emerald-600 dark:text-emerald-400">
                            {h.mfePct !== null ? `+${h.mfePct.toFixed(2)}%` : '–'}
                          </td>
                          <td className="py-2 px-2 text-right text-rose-600 dark:text-rose-400">
                            {h.maePct !== null ? `${h.maePct.toFixed(2)}%` : '–'}
                          </td>
                          <td className="py-2 px-3 text-right text-rose-600 dark:text-rose-400">
                            {h.historicalDrawdownPct !== null
                              ? `${h.historicalDrawdownPct.toFixed(2)}%`
                              : '–'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {dnaResult.topAnalogues.length > 0 && (
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-xs tabular-nums">
                      <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <tr>
                          <th className="py-1.5 px-3 text-left">Historical Date</th>
                          <th className="py-1.5 px-2 text-left">Symbol</th>
                          <th className="py-1.5 px-2 text-right">Similarity</th>
                          <th className="py-1.5 px-2 text-left">Regime</th>
                          <th className="py-1.5 px-2 text-right">NAS / BSI</th>
                          <th className="py-1.5 px-2 text-right">Fwd 5D</th>
                          <th className="py-1.5 px-3 text-right">Fwd 10D</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {dnaResult.topAnalogues.map((an, idx) => (
                          <tr key={`${an.date}-${an.symbol}-${idx}`}>
                            <td className="py-1.5 px-3">{an.date}</td>
                            <td className="py-1.5 px-2 font-medium">{an.symbol}</td>
                            <td className="py-1.5 px-2 text-right text-indigo-600 dark:text-indigo-400">
                              {an.similarityPct.toFixed(1)}%
                            </td>
                            <td className="py-1.5 px-2">{an.regime}</td>
                            <td className="py-1.5 px-2 text-right">
                              {an.nas.toFixed(0)} / {an.bsi.toFixed(0)}
                            </td>
                            <td className="py-1.5 px-2 text-right">
                              {an.fwd5dReturnPct !== null
                                ? `${an.fwd5dReturnPct >= 0 ? '+' : ''}${an.fwd5dReturnPct.toFixed(2)}%`
                                : 'Pending'}
                            </td>
                            <td className="py-1.5 px-3 text-right">
                              {an.fwd10dReturnPct !== null
                                ? `${an.fwd10dReturnPct >= 0 ? '+' : ''}${an.fwd10dReturnPct.toFixed(2)}%`
                                : 'Pending'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 text-[11px] text-slate-600 dark:text-slate-400 space-y-1">
                  {dnaResult.limitations.map((l, i) => (
                    <p key={i}>• Limitation: {l}</p>
                  ))}
                  <p className="font-medium text-amber-700 dark:text-amber-300">
                    {dnaResult.disclaimer}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Section B: Market Memory Dashboard */}
          {memory && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <Brain className="w-4 h-4 text-emerald-500" />
                    Market Memory Engine — Empirical Archetype Reliability
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {memory.tradingDatesRecorded} session(s) archived · {memory.totalFeatureSnapshots} validated snapshots · Tracks realized outcomes and false positives.
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-xs tabular-nums">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2 px-3 text-left">Pattern Archetype</th>
                      <th className="py-2 px-2 text-right">Snapshots</th>
                      <th className="py-2 px-2 text-right">Evaluated 5D</th>
                      <th className="py-2 px-2 text-right">Hit Rate %</th>
                      <th className="py-2 px-2 text-right">Median 5D</th>
                      <th className="py-2 px-2 text-right">False Pos %</th>
                      <th className="py-2 px-3 text-left">Reliability Trend</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {memory.archetypeRankings.map((arch) => (
                      <tr key={arch.archetype}>
                        <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                          {arch.archetype}
                        </td>
                        <td className="py-2 px-2 text-right">{arch.totalObservations}</td>
                        <td className="py-2 px-2 text-right">{arch.evaluated5dCount}</td>
                        <td className="py-2 px-2 text-right font-semibold text-emerald-600 dark:text-emerald-400">
                          {arch.hitRate5dPct !== null ? `${arch.hitRate5dPct.toFixed(1)}%` : 'Pending'}
                        </td>
                        <td className="py-2 px-2 text-right">
                          {arch.median5dReturnPct !== null
                            ? `${arch.median5dReturnPct >= 0 ? '+' : ''}${arch.median5dReturnPct.toFixed(2)}%`
                            : '–'}
                        </td>
                        <td className="py-2 px-2 text-right text-rose-600 dark:text-rose-400">
                          {arch.falsePositiveRatePct !== null
                            ? `${arch.falsePositiveRatePct.toFixed(1)}%`
                            : '–'}
                        </td>
                        <td className="py-2 px-3">{arch.reliabilityTrend}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Strongest Current Memory Matches */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Strongest Current Memory Matches ({memory.strongestCurrentMatches.length})
                  </h3>
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {memory.strongestCurrentMatches.map((m, idx) => (
                      <div
                        key={`${m.symbol}-${m.archetype}-${idx}`}
                        className="rounded border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2.5 text-xs"
                      >
                        <div className="flex justify-between font-medium">
                          <button
                            type="button"
                            onClick={() => onInspectStockFloorSheet(m.symbol, m.date)}
                            className="text-indigo-600 dark:text-indigo-400 hover:underline"
                          >
                            {m.symbol} · {m.archetype}
                          </button>
                          <span className="tabular-nums">Score {m.score.toFixed(0)}/100</span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1">{m.note}</p>
                      </div>
                    ))}
                    {memory.strongestCurrentMatches.length === 0 && (
                      <p className="text-xs text-slate-500">
                        No strong active memory matches recorded yet for this session.
                      </p>
                    )}
                  </div>
                </div>

                {/* Failed Signals & False Positives */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                  <h3 className="text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5" />
                    Failed Signals & False Positive Audit ({memory.failedAndFalsePositives.length})
                  </h3>
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {memory.failedAndFalsePositives.map((fp, idx) => (
                      <div
                        key={`${fp.date}-${fp.symbol}-${idx}`}
                        className="rounded border border-rose-500/20 bg-rose-500/5 p-2.5 text-xs"
                      >
                        <div className="flex justify-between font-medium">
                          <span>
                            {fp.date} · {fp.symbol} ({fp.archetype})
                          </span>
                          <span className="tabular-nums text-rose-600 dark:text-rose-400">
                            5D: {fp.fwd5dReturnPct >= 0 ? '+' : ''}
                            {fp.fwd5dReturnPct.toFixed(2)}%
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">
                          {fp.reason}
                        </p>
                      </div>
                    ))}
                    {memory.failedAndFalsePositives.length === 0 && (
                      <p className="text-xs text-slate-500">
                        No failed signals logged yet (requires snapshots to reach T+5 trading sessions).
                      </p>
                    )}
                  </div>
                </div>
              </div>

              <p className="text-[11px] text-slate-500">{memory.disclaimer}</p>
            </div>
          )}
        </>
      )}
    </div>
  );
};
