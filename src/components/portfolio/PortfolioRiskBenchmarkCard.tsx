import React from 'react';
import { AlertTriangle, RefreshCw, ShieldCheck, TrendingUp } from 'lucide-react';
import type { PortfolioRiskBenchmarkReport } from '../../types/tradeDeskIntel';

interface PortfolioRiskBenchmarkCardProps {
  report: PortfolioRiskBenchmarkReport | null;
  loading: boolean;
  onRefresh: () => void;
  onInspectSymbol?: (symbol: string) => void;
}

export const PortfolioRiskBenchmarkCard: React.FC<PortfolioRiskBenchmarkCardProps> = ({
  report,
  loading,
  onRefresh,
  onInspectSymbol,
}) => {
  if (!report && !loading) {
    return null;
  }

  const gradeColor =
    report?.healthGrade === 'Strong'
      ? 'text-emerald-600 dark:text-emerald-400'
      : report?.healthGrade === 'Balanced'
        ? 'text-blue-600 dark:text-blue-400'
        : report?.healthGrade === 'Needs Attention'
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-rose-600 dark:text-rose-400';

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-500" />
            <span>Portfolio Health, NEPSE 20D Benchmark &amp; Risk Engine</span>
          </h4>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {report?.benchmark.note ?? 'Evaluating diversification, concentration, and NEPSE benchmark alpha...'}
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Recalculate</span>
        </button>
      </div>

      {report && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs font-mono tabular-nums border-t border-slate-100 dark:border-slate-800 pt-3">
            <div>
              <div className="text-[11px] font-sans text-slate-500">Health Score</div>
              <div className={`text-lg font-bold ${gradeColor}`}>
                {report.healthScore}/100 ({report.healthGrade})
              </div>
            </div>
            <div>
              <div className="text-[11px] font-sans text-slate-500">Portfolio Net Return</div>
              <div
                className={`text-lg font-bold ${
                  report.netReturnPct >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {report.netReturnPct >= 0 ? '+' : ''}
                {report.netReturnPct.toFixed(2)}%
              </div>
            </div>
            <div>
              <div className="text-[11px] font-sans text-slate-500">NEPSE 20D Benchmark</div>
              <div className="text-lg font-bold text-slate-800 dark:text-slate-200">
                {report.benchmark.nepse20dReturnPct !== null
                  ? `${report.benchmark.nepse20dReturnPct >= 0 ? '+' : ''}${report.benchmark.nepse20dReturnPct.toFixed(2)}%`
                  : '—'}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-sans text-slate-500">Alpha vs NEPSE</div>
              <div
                className={`text-lg font-bold ${
                  (report.benchmark.alphaPct ?? 0) >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {report.benchmark.alphaPct !== null
                  ? `${report.benchmark.alphaPct >= 0 ? '+' : ''}${report.benchmark.alphaPct.toFixed(2)}%`
                  : '—'}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-sans text-slate-500">Diversification</div>
              <div className="text-lg font-bold text-slate-900 dark:text-slate-100">
                {report.diversificationScore}/100 (Top {report.topPositionWeightPct.toFixed(1)}%)
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            {/* Sector Concentration Bars */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Sector Concentration Breakdown
              </div>
              {report.sectorConcentration.length === 0 ? (
                <p className="text-slate-500">No holdings evaluated yet.</p>
              ) : (
                <div className="space-y-2">
                  {report.sectorConcentration.slice(0, 6).map((sec) => (
                    <div key={sec.sector} className="space-y-1">
                      <div className="flex justify-between font-mono tabular-nums">
                        <span className="font-sans text-slate-700 dark:text-slate-300">{sec.sector}</span>
                        <span>
                          {sec.weightPct.toFixed(1)}% (NPR {Math.round(sec.valueNpr).toLocaleString()})
                        </span>
                      </div>
                      <div className="h-1.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full ${sec.weightPct >= 45 ? 'bg-rose-500' : 'bg-blue-600'}`}
                          style={{ width: `${Math.min(100, sec.weightPct)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Warnings & Rebalancing */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Risk Alerts &amp; Rebalance Guidance
              </div>
              {report.warnings.length === 0 && report.rebalanceSuggestions.length === 0 ? (
                <div className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                  <TrendingUp className="w-3.5 h-3.5" />
                  <span>Portfolio sector balance, stops, and diversification look healthy.</span>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {report.warnings.map((w, idx) => (
                    <div
                      key={`${w.category}-${idx}`}
                      className="flex items-start gap-2 text-slate-700 dark:text-slate-300"
                    >
                      <AlertTriangle
                        className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                          w.severity === 'high'
                            ? 'text-rose-500'
                            : w.severity === 'medium'
                              ? 'text-amber-500'
                              : 'text-blue-500'
                        }`}
                      />
                      <div>
                        <strong className="text-slate-900 dark:text-slate-100">
                          {w.symbol && onInspectSymbol ? (
                            <button
                              type="button"
                              onClick={() => onInspectSymbol(w.symbol!)}
                              className="underline hover:text-blue-600 mr-1"
                            >
                              [{w.symbol}]
                            </button>
                          ) : null}
                          {w.title}:
                        </strong>{' '}
                        {w.detail}
                      </div>
                    </div>
                  ))}
                  {report.rebalanceSuggestions.map((r, idx) => (
                    <div
                      key={`reb-${idx}`}
                      className="text-[11px] text-slate-600 dark:text-slate-400 pl-5"
                    >
                      <strong className="font-mono text-blue-600 dark:text-blue-400">[{r.action}]</strong>{' '}
                      {r.rationale}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
