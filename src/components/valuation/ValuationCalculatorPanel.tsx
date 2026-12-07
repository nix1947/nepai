import React, { useEffect, useState } from 'react';
import { Calculator, RefreshCw, RotateCcw } from 'lucide-react';
import type { SectorPeerBenchmark } from '../../types/fundamental';
import type {
  ComprehensiveValuationResult,
  ValuationAssumptionsConfig,
} from '../../types/valuation';

interface ValuationCalculatorPanelProps {
  symbol: string;
  valuation: ComprehensiveValuationResult;
  sectorBenchmark: SectorPeerBenchmark | null;
  recalculating: boolean;
  onRecalculate: (assumptions: ValuationAssumptionsConfig) => Promise<void>;
  onReset: () => Promise<void>;
}

function fmtRs(v: number | null): string {
  return v !== null && Number.isFinite(v) ? `Rs ${v.toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}` : 'Unavailable';
}

function fmtMult(v: number | null, suffix = 'x'): string {
  return v !== null && Number.isFinite(v) ? `${v.toFixed(2)}${suffix}` : 'Unavailable';
}

export const ValuationCalculatorPanel: React.FC<ValuationCalculatorPanelProps> = ({
  symbol,
  valuation,
  sectorBenchmark,
  recalculating,
  onRecalculate,
  onReset,
}) => {
  const [draft, setDraft] = useState<ValuationAssumptionsConfig>(valuation.assumptions);

  useEffect(() => {
    setDraft(valuation.assumptions);
  }, [valuation.assumptions, symbol]);

  const updateNum = (k: keyof ValuationAssumptionsConfig, val: string) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return;
    setDraft((prev) => ({ ...prev, [k]: n }));
  };

  const mos = valuation.marginOfSafetyPct;
  const upside = valuation.upsideDownsidePct;

  return (
    <div className="space-y-6">
      {valuation.isStaleMarketData && valuation.marketDataStalenessNote && (
        <div className="border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 rounded-md px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
          Market Data Notice: {valuation.marketDataStalenessNote}
        </div>
      )}

      {/* Bear / Base / Bull Valuation Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Market Price ({valuation.latestMarketDataDate || 'N/A'})
          </div>
          <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {fmtRs(valuation.currentMarketPrice)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Primary: {valuation.primaryMethod}
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Bear Intrinsic (-{valuation.assumptions.bearHaircutPct}%)
          </div>
          <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-slate-800 dark:text-slate-200">
            {fmtRs(valuation.intrinsicValueBear)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Downside stress valuation
          </div>
        </div>

        <div className="border border-blue-200 dark:border-blue-800 rounded-md bg-blue-50/40 dark:bg-blue-950/20 p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-blue-700 dark:text-blue-300">
            Base Intrinsic Value
          </div>
          <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-blue-700 dark:text-blue-300">
            {fmtRs(valuation.intrinsicValueBase)}
          </div>
          <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
            {valuation.methodsUsed.length} method(s) blended
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Bull Intrinsic (+{valuation.assumptions.bullPremiumPct}%)
          </div>
          <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {fmtRs(valuation.intrinsicValueBull)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Re-rating upside bound
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Margin of Safety / Upside
          </div>
          <div
            className={`mt-1.5 text-xl font-bold font-mono tabular-nums ${
              mos === null
                ? 'text-slate-400'
                : mos >= 15
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : mos >= 0
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-red-600 dark:text-red-400'
            }`}
          >
            {mos !== null ? `${mos >= 0 ? '+' : ''}${mos.toFixed(1)}%` : 'Unavailable'}
          </div>
          <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Upside: {upside !== null ? `${upside >= 0 ? '+' : ''}${upside.toFixed(1)}%` : 'N/A'}
          </div>
        </div>
      </div>

      {/* Configurable Assumptions Panel */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Calculator className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Configurable Valuation Assumptions</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Adjust discount rate, explicit/terminal growth, or target multiples to stress-test Bear/Base/Bull intrinsic value live.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={recalculating}
              onClick={() => void onReset()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Sector Defaults</span>
            </button>
            <button
              type="button"
              disabled={recalculating}
              onClick={() => void onRecalculate(draft)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${recalculating ? 'animate-spin' : ''}`} />
              <span>{recalculating ? 'Calculating…' : 'Recalculate'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            { key: 'waccPct' as const, label: 'WACC (%)', step: '0.5' },
            { key: 'costOfEquityPct' as const, label: 'Cost of Equity (%)', step: '0.5' },
            { key: 'explicitGrowthRatePct' as const, label: 'Initial Growth (%)', step: '0.5' },
            { key: 'terminalGrowthPct' as const, label: 'Terminal Growth (%)', step: '0.25' },
            { key: 'targetPeMultiple' as const, label: 'Target P/E (x)', step: '0.5' },
            { key: 'targetPbMultiple' as const, label: 'Target P/B (x)', step: '0.1' },
          ].map((f) => (
            <label key={f.key} className="block space-y-1">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                {f.label}
              </span>
              <input
                type="number"
                step={f.step}
                value={draft[f.key]}
                onChange={(e) => updateNum(f.key, e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </label>
          ))}
        </div>
      </div>

      {/* Method-by-Method Breakdown Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Relative Valuation */}
        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Relative Valuation vs. Sector Peers
            </h4>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              Blended: {fmtRs(valuation.relative.blendedRelativeValue)}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">{valuation.relative.note}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-1.5 text-left font-medium">Multiple</th>
                  <th className="py-1.5 text-right font-medium">{symbol}</th>
                  <th className="py-1.5 text-right font-medium">Peer Median</th>
                  <th className="py-1.5 text-right font-medium">Implied Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono tabular-nums">
                <tr>
                  <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">P/E Ratio</td>
                  <td className="py-1.5 text-right">{fmtMult(valuation.relative.currentPe)}</td>
                  <td className="py-1.5 text-right">{fmtMult(valuation.relative.peerMedianPe)}</td>
                  <td className="py-1.5 text-right font-semibold">{fmtRs(valuation.relative.impliedValueFromPe)}</td>
                </tr>
                <tr>
                  <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">P/B Ratio</td>
                  <td className="py-1.5 text-right">{fmtMult(valuation.relative.currentPb)}</td>
                  <td className="py-1.5 text-right">{fmtMult(valuation.relative.peerMedianPb)}</td>
                  <td className="py-1.5 text-right font-semibold">{fmtRs(valuation.relative.impliedValueFromPb)}</td>
                </tr>
                <tr>
                  <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">EV / EBITDA</td>
                  <td className="py-1.5 text-right">{fmtMult(valuation.relative.currentEvEbitda)}</td>
                  <td className="py-1.5 text-right">{fmtMult(valuation.relative.peerMedianEvEbitda)}</td>
                  <td className="py-1.5 text-right font-semibold">{fmtRs(valuation.relative.impliedValueFromEvEbitda)}</td>
                </tr>
                <tr>
                  <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">EV / Sales</td>
                  <td className="py-1.5 text-right">{fmtMult(valuation.relative.currentEvSales)}</td>
                  <td className="py-1.5 text-right">{fmtMult(valuation.relative.peerMedianEvSales)}</td>
                  <td className="py-1.5 text-right text-slate-400">Reference</td>
                </tr>
              </tbody>
            </table>
          </div>
          {sectorBenchmark?.rankInSector && (
            <div className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
              Sector Fundamental Rank: #{sectorBenchmark.rankInSector} of {sectorBenchmark.rankedTotal} peers ({sectorBenchmark.averages.sector}).
            </div>
          )}
        </div>

        {/* Historical & Additional Methods */}
        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Historical Multiples &amp; Intrinsic Alternatives
            </h4>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              Hist. Blend: {fmtRs(valuation.historical.blendedHistoricalValue)}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">{valuation.historical.note}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-1.5 text-left font-medium">Method / Band</th>
                  <th className="py-1.5 text-right font-medium">Current / Input</th>
                  <th className="py-1.5 text-right font-medium">Hist. Range</th>
                  <th className="py-1.5 text-right font-medium">Implied Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono tabular-nums">
                <tr>
                  <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Historical P/E Mean</td>
                  <td className="py-1.5 text-right">{fmtMult(valuation.historical.currentPe)}</td>
                  <td className="py-1.5 text-right">
                    {valuation.historical.historicalAvgPe !== null
                      ? `${valuation.historical.historicalAvgPe.toFixed(1)}x (${valuation.historical.historicalMinPe?.toFixed(1)}–${valuation.historical.historicalMaxPe?.toFixed(1)})`
                      : 'N/A'}
                  </td>
                  <td className="py-1.5 text-right font-semibold">{fmtRs(valuation.historical.impliedValueAtHistPe)}</td>
                </tr>
                <tr>
                  <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Historical P/B Mean</td>
                  <td className="py-1.5 text-right">{fmtMult(valuation.historical.currentPb)}</td>
                  <td className="py-1.5 text-right">
                    {valuation.historical.historicalAvgPb !== null
                      ? `${valuation.historical.historicalAvgPb.toFixed(2)}x (${valuation.historical.historicalMinPb?.toFixed(2)}–${valuation.historical.historicalMaxPb?.toFixed(2)})`
                      : 'N/A'}
                  </td>
                  <td className="py-1.5 text-right font-semibold">{fmtRs(valuation.historical.impliedValueAtHistPb)}</td>
                </tr>
                <tr>
                  <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Earnings Power Value (EPV)</td>
                  <td className="py-1.5 text-right text-slate-400">Zero-growth</td>
                  <td className="py-1.5 text-right text-slate-400">ke {valuation.assumptions.costOfEquityPct}%</td>
                  <td className="py-1.5 text-right font-semibold">{fmtRs(valuation.additional.earningsPowerValue)}</td>
                </tr>
                <tr>
                  <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Dividend Discount (DDM)</td>
                  <td className="py-1.5 text-right text-slate-400">{valuation.additional.ddmApplicable ? 'Applicable' : 'N/A'}</td>
                  <td className="py-1.5 text-right text-slate-400">g {valuation.assumptions.dividendGrowthPct}%</td>
                  <td className="py-1.5 text-right font-semibold">{fmtRs(valuation.additional.ddmValue)}</td>
                </tr>
                <tr>
                  <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Asset-Based (BVPS / NCAV)</td>
                  <td className="py-1.5 text-right">{fmtRs(valuation.additional.assetBasedValue)}</td>
                  <td className="py-1.5 text-right">NCAV {fmtRs(valuation.additional.ncavPerShare)}</td>
                  <td className="py-1.5 text-right font-semibold">{fmtRs(valuation.additional.assetBasedValue)}</td>
                </tr>
                {valuation.additional.sotpValue !== null && (
                  <tr>
                    <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Sum-of-the-Parts (SOTP)</td>
                    <td className="py-1.5 text-right text-slate-400">Blended</td>
                    <td className="py-1.5 text-right text-slate-400">Op + Asset</td>
                    <td className="py-1.5 text-right font-semibold">{fmtRs(valuation.additional.sotpValue)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {valuation.additional.ddmNote} · {valuation.additional.sotpSegmentsNote}
          </div>
        </div>
      </div>

      {/* DCF Projection Schedule */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {valuation.dcf.basisLabel}
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">{valuation.dcf.note}</p>
          </div>
          <div className="text-right font-mono tabular-nums">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              PV Explicit: {fmtRs(valuation.dcf.pvExplicitNpr)} · PV Terminal: {fmtRs(valuation.dcf.pvTerminalNpr)}
            </div>
            <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
              DCF Intrinsic / Share: {fmtRs(valuation.dcf.equityIntrinsicPerShareNpr)}
            </div>
          </div>
        </div>

        {valuation.dcf.applicable && valuation.dcf.projections.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs font-mono tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-sans">
                  <th className="py-1.5 text-left font-medium">Year</th>
                  <th className="py-1.5 text-right font-medium">Growth Rate</th>
                  <th className="py-1.5 text-right font-medium">Projected CF / Share</th>
                  <th className="py-1.5 text-right font-medium">Discount Factor</th>
                  <th className="py-1.5 text-right font-medium">Present Value / Share</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {valuation.dcf.projections.map((row) => (
                  <tr key={row.year}>
                    <td className="py-1.5 text-left text-slate-700 dark:text-slate-300">Year {row.year}</td>
                    <td className="py-1.5 text-right">{row.growthRatePct.toFixed(2)}%</td>
                    <td className="py-1.5 text-right">Rs {row.projectedFcfPerShare.toFixed(2)}</td>
                    <td className="py-1.5 text-right">{row.discountFactor.toFixed(2)}x</td>
                    <td className="py-1.5 text-right font-semibold">Rs {row.presentValuePerShare.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-xs text-slate-500 dark:text-slate-400 py-2">
            DCF not computed: {valuation.dcf.note}
          </div>
        )}
      </div>

      {/* Explicit Assumptions & Limitations */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
            Explicit Modeling Assumptions
          </h4>
          <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4">
            {valuation.assumptionsNarrative.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
            Valuation Limitations &amp; Data Boundaries
          </h4>
          <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4">
            {valuation.limitations.length > 0 ? (
              valuation.limitations.map((line, i) => <li key={i}>{line}</li>)
            ) : (
              <li>Standard accounting statement sensitivity applies; always cross-check audited AGM footnotes.</li>
            )}
          </ul>
        </div>
      </div>
    </div>
  );
};
