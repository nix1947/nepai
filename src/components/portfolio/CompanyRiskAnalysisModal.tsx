import React, { useEffect } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CandlestickChart,
  CheckCircle2,
  ExternalLink,
  FileWarning,
  Lock,
  Newspaper,
  Scale,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { CompanyRiskNewsResponse } from '../../types/tradeDeskIntel';

interface CompanyRiskAnalysisModalProps {
  isOpen: boolean;
  symbol: string | null;
  data: CompanyRiskNewsResponse | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRetry: () => void;
  onInspectSymbol?: (symbol: string) => void;
  onInspectInAnalyzer?: (symbol: string) => void;
}

function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'Unverified';
  return Math.round(n).toLocaleString('en-US');
}

function fmtPct(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toFixed(digits)}%`;
}

function fmtSharePct(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'Unverified';
  return `${n >= 0 ? '+' : ''}${n.toFixed(3)}%`;
}

export const CompanyRiskAnalysisModal: React.FC<CompanyRiskAnalysisModalProps> = ({
  isOpen,
  symbol,
  data,
  loading,
  error,
  onClose,
  onRetry,
  onInspectSymbol,
  onInspectInAnalyzer,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen || !symbol) return null;

  const highRiskCount = (data?.identifiedRisks ?? []).filter((r) => r.severity === 'High').length;
  const cap = data?.capitalStructure;
  const brokerIntel = data?.nDayBrokerIntel;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-[1px] p-3 sm:p-5"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Risk and news analysis for ${symbol}`}
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] flex flex-col rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950/60">
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <ShieldAlert
                className={`w-4 h-4 shrink-0 ${
                  highRiskCount > 0 ? 'text-rose-500' : 'text-amber-500'
                }`}
              />
              <span className="font-mono font-bold text-base text-slate-900 dark:text-slate-100">
                {symbol}
              </span>
              <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
                {data?.companyName ?? symbol}
              </span>
              {data?.sector && (
                <>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-500 dark:text-slate-400">{data.sector}</span>
                </>
              )}
              <span className="text-slate-400">·</span>
              <span
                className={`font-mono font-semibold ${
                  data?.hasFundamentalData
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                Fundamental Data: {data ? (data.hasFundamentalData ? 'Yes' : 'No') : '…'}
              </span>
            </div>
            {data && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                <span>
                  LTP{' '}
                  <strong className="text-slate-900 dark:text-slate-100">
                    {data.ltp ? `Rs ${data.ltp.toFixed(1)}` : '—'}
                  </strong>
                </span>
                {data.changePct !== null && (
                  <span
                    className={
                      data.changePct >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }
                  >
                    ({fmtPct(data.changePct)})
                  </span>
                )}
                {data.fundamentalSnapshot && (
                  <>
                    <span>·</span>
                    <span>
                      Verdict <strong className="text-slate-800 dark:text-slate-200">{data.fundamentalSnapshot.verdict}</strong>
                    </span>
                    <span>·</span>
                    <span>Master {data.fundamentalSnapshot.masterScore.toFixed(0)}/100</span>
                    <span>·</span>
                    <span>P/E {data.fundamentalSnapshot.pe?.toFixed(1) ?? '—'}</span>
                    <span>·</span>
                    <span>ROE {fmtPct(data.fundamentalSnapshot.roePct, 1)}</span>
                    <span>·</span>
                    <span>MOS {fmtPct(data.fundamentalSnapshot.marginOfSafetyPct, 1)}</span>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onInspectInAnalyzer && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onInspectInAnalyzer(symbol);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <CandlestickChart className="w-3.5 h-3.5" />
                <span>Chart</span>
              </button>
            )}
            {onInspectSymbol && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onInspectSymbol(symbol);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>Company Profile</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {loading ? (
            <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
              Loading SQLite risk signals, lock-in filings, regulatory notices, broker float math, and recent news for {symbol}…
            </div>
          ) : error ? (
            <div className="border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 rounded-lg p-4 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-3">
              <span>{error}</span>
              <button
                type="button"
                onClick={onRetry}
                className="px-3 py-1 rounded border border-rose-300 dark:border-rose-800 font-medium hover:bg-rose-100 dark:hover:bg-rose-900/40"
              >
                Retry
              </button>
            </div>
          ) : data ? (
            <>
              {/* Verified Capital Structure vs Estimated N-Day Floorsheet Flow */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs border border-slate-200 dark:border-slate-800 rounded-lg p-4 bg-slate-50/50 dark:bg-slate-950/40">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>Verified Shareholding &amp; Capital Structure</span>
                  </div>
                  <div className="font-mono tabular-nums text-slate-700 dark:text-slate-200 space-y-0.5">
                    <div>
                      Paid-Up Capital:{' '}
                      <strong>
                        {cap?.paidUpCapitalNpr
                          ? `NPR ${(cap.paidUpCapitalNpr / 1e7).toFixed(2)} Cr`
                          : 'Unverified'}
                      </strong>{' '}
                      <span className="text-[11px] font-sans text-slate-500">
                        ({cap?.capitalSource ?? 'Unverified'})
                      </span>
                    </div>
                    <div>
                      Paid-Up Shares: <strong>{fmtInt(cap?.paidUpShares)}</strong> · Floated (Public):{' '}
                      <strong>{fmtInt(cap?.floatedShares)}</strong>{' '}
                      <span className="text-[11px] font-sans text-slate-500">
                        ({cap?.floatSource ?? 'Unverified'})
                      </span>
                    </div>
                    {(cap?.promoterHoldingPct !== null || cap?.publicHoldingPct !== null) && (
                      <div>
                        Ownership: Promoter {cap?.promoterHoldingPct?.toFixed(1) ?? '—'}% / Public{' '}
                        {cap?.publicHoldingPct?.toFixed(1) ?? '—'}%
                        {cap?.lockInEndDate ? ` · Lock-in end ${cap.lockInEndDate}` : ''}
                      </div>
                    )}
                    {cap && cap.verifiedTopBrokers1Y.length > 0 && (
                      <div className="font-sans text-[11px] text-slate-600 dark:text-slate-300 pt-0.5">
                        Verified 1Y Top Holding Brokers:{' '}
                        <span className="font-mono">
                          {cap.verifiedTopBrokers1Y
                            .slice(0, 3)
                            .map((b) => `#${b.brokerId} (${b.unitsLabel})`)
                            .join(' · ')}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                    <Scale className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                    <span>
                      Estimated {brokerIntel?.sessionsPresent ?? data.windowDays}D Broker Flow (Secondary Market)
                    </span>
                  </div>
                  {brokerIntel ? (
                    <div className="font-mono tabular-nums text-slate-700 dark:text-slate-200 space-y-0.5">
                      <div>
                        Cumul. Buy/Sell Vol: <strong>{brokerIntel.cumulativeBuyQty.toLocaleString()}</strong> sh · Top Accum Net{' '}
                        <strong className="text-emerald-600 dark:text-emerald-400">
                          +{brokerIntel.topAccumTotalNetShares.toLocaleString()}
                        </strong>{' '}
                        sh
                      </div>
                      <div>
                        % of Paid-Up Capital:{' '}
                        <strong>{fmtSharePct(brokerIntel.topAccumPctOfPaidUp)}</strong> · % of Floated Shares:{' '}
                        <strong className="text-blue-600 dark:text-blue-400">
                          {fmtSharePct(brokerIntel.topAccumPctOfFloat)}
                        </strong>
                      </div>
                      <div>
                        Lead Accumulator:{' '}
                        <strong>
                          {brokerIntel.leadAccumBrokerId
                            ? `Broker #${brokerIntel.leadAccumBrokerId} (+${brokerIntel.leadAccumBrokerNetShares.toLocaleString()} sh)`
                            : '—'}
                        </strong>{' '}
                        · Avg NAS {brokerIntel.avgNas.toFixed(1)} · Dist Score {brokerIntel.distributionScore}/100
                      </div>
                    </div>
                  ) : (
                    <div className="text-slate-500">No archived N-day floorsheet contracts for this ticker.</div>
                  )}
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {data.verifiedVsEstimatedNote}
                  </p>
                </div>
              </div>

              {/* Main 2-Column Risks + News & Notices */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Left Column: Identified Risks */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                      <FileWarning className="w-4 h-4 text-rose-500" />
                      <span>Identified Risk Factors ({data.identifiedRisks.length})</span>
                    </h4>
                  </div>

                  {data.identifiedRisks.length === 0 ? (
                    <div className="border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20 rounded-lg p-4 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>No high-severity fundamental, regulatory, lock-in, or distribution risks currently flagged in SQLite archives.</span>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
                      {data.identifiedRisks.map((risk, idx) => (
                        <div key={`${risk.category}-${idx}`} className="p-3.5 space-y-1 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              <span
                                className={`font-mono uppercase text-[10px] mr-2 ${
                                  risk.severity === 'High'
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : risk.severity === 'Medium'
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-slate-500'
                                }`}
                              >
                                [{risk.severity}]
                              </span>
                              {risk.title}
                            </span>
                            <span className="text-[11px] font-mono text-slate-500 shrink-0">
                              {risk.category}
                            </span>
                          </div>
                          <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                            {risk.detail}
                          </p>
                          <div className="text-[10px] font-mono text-slate-400">
                            Source: {risk.source}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Lock-in Events & Regulatory Notices */}
                  {(data.lockInEvents.length > 0 || data.regulatoryNotices.length > 0) && (
                    <div className="space-y-2 pt-2">
                      <h5 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                        <Lock className="w-3.5 h-3.5 text-amber-500" />
                        <span>
                          Lock-In Events &amp; Regulatory Notices ({data.lockInEvents.length + data.regulatoryNotices.length})
                        </span>
                      </h5>
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg text-xs">
                        {data.lockInEvents.map((ev) => (
                          <div key={ev.id} className="p-3 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-slate-900 dark:text-slate-100">
                                {ev.headline}
                              </span>
                              <span className="font-mono text-[11px] text-amber-600 dark:text-amber-400 shrink-0">
                                {ev.unlockDate ?? ev.category}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-500">
                              Category: {ev.category}
                              {ev.lockedShares ? ` · ${ev.lockedShares.toLocaleString()} shares` : ''}
                              {ev.pctOfTotalShares !== null ? ` (${ev.pctOfTotalShares.toFixed(1)}% capital)` : ''}
                            </div>
                          </div>
                        ))}
                        {data.regulatoryNotices.map((n) => (
                          <div key={n.id} className="p-3 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-slate-900 dark:text-slate-100">
                                {n.title}
                              </span>
                              <span className="font-mono text-[11px] text-slate-500 shrink-0">
                                {n.agency} · {n.date || '—'}
                              </span>
                            </div>
                            {n.summary && (
                              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                                {n.summary}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Right Column: Recent Relevant News */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                      <Newspaper className="w-4 h-4 text-blue-500" />
                      <span>Recent Relevant News ({data.recentNews.length})</span>
                    </h4>
                  </div>

                  {data.recentNews.length === 0 ? (
                    <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                      No archived company-specific news items stored for {symbol} yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 max-h-[420px] overflow-y-auto">
                      {data.recentNews.map((item) => (
                        <div key={item.id} className="p-3.5 space-y-1 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-medium text-slate-900 dark:text-slate-100 leading-snug">
                              {item.title}
                            </span>
                            {item.url && (
                              <a
                                href={item.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-600 dark:text-blue-400 hover:underline shrink-0"
                                title="Open source article"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                          {item.summary && (
                            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                              {item.summary}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-500">
                            <span>{item.date || 'Date n/a'}</span>
                            <span>·</span>
                            <span>{item.sourcePortal}</span>
                            <span>·</span>
                            <span>{item.category}</span>
                            <span>·</span>
                            <span
                              className={
                                item.sentimentBias === 'positive'
                                  ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                  : item.sentimentBias === 'negative'
                                    ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                    : 'text-slate-500'
                              }
                            >
                              {item.sentimentBias.toUpperCase()}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Per-Broker N-Day Accumulation Table inside Modal */}
              {brokerIntel && brokerIntel.brokerNetLedger.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      N-Day Top Accumulating Brokers ({brokerIntel.brokerDataMode} · Estimated Secondary Flow)
                    </span>
                    <span className="text-[11px] font-mono text-slate-500">
                      Total Top-5 Net: +{brokerIntel.topAccumTotalNetShares.toLocaleString()} sh ({fmtSharePct(brokerIntel.topAccumPctOfPaidUp)} paid-up · {fmtSharePct(brokerIntel.topAccumPctOfFloat)} float)
                    </span>
                  </div>
                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                        <tr>
                          <th className="py-2 px-3">Broker</th>
                          <th className="py-2 px-3 text-right">Buy Vol (Sh)</th>
                          <th className="py-2 px-3 text-right">Sell Vol (Sh)</th>
                          <th className="py-2 px-3 text-right">Net Vol (Sh)</th>
                          <th className="py-2 px-3 text-right">Net (Cr)</th>
                          <th className="py-2 px-3 text-right">% Paid-Up</th>
                          <th className="py-2 px-3 text-right">% Float</th>
                          <th className="py-2 px-3 text-right">Avg Buy</th>
                          <th className="py-2 px-3 text-right">Net Days</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                        {brokerIntel.brokerNetLedger.slice(0, 6).map((b) => (
                          <tr key={b.brokerId}>
                            <td className="py-1.5 px-3 font-semibold text-slate-900 dark:text-slate-100">
                              #{b.brokerId}
                              {b.verified1YMatchLabel && (
                                <span className="ml-1.5 font-sans text-[10px] text-emerald-600 dark:text-emerald-400">
                                  (1Y Top: {b.verified1YMatchLabel})
                                </span>
                              )}
                            </td>
                            <td className="py-1.5 px-3 text-right">{b.buyQty.toLocaleString()}</td>
                            <td className="py-1.5 px-3 text-right">{b.sellQty.toLocaleString()}</td>
                            <td className="py-1.5 px-3 text-right font-semibold text-emerald-600 dark:text-emerald-400">
                              +{b.netQty.toLocaleString()}
                            </td>
                            <td className="py-1.5 px-3 text-right">+{b.netValueCr.toFixed(2)}</td>
                            <td className="py-1.5 px-3 text-right">{fmtSharePct(b.pctOfPaidUpShares)}</td>
                            <td className="py-1.5 px-3 text-right font-semibold text-blue-600 dark:text-blue-400">
                              {fmtSharePct(b.pctOfFloatedShares)}
                            </td>
                            <td className="py-1.5 px-3 text-right">{b.avgBuyRate.toFixed(1)}</td>
                            <td className="py-1.5 px-3 text-right">
                              {b.netBuyDays}/{brokerIntel.sessionsPresent}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
