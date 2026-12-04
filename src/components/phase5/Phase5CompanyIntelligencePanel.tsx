import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Layers,
  Radar,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import type {
  Phase5CompanyIntelligenceBundle,
  Phase5MetricItem,
} from '../../types/phase5';

interface Phase5CompanyIntelligencePanelProps {
  bundle: Phase5CompanyIntelligenceBundle | null | undefined;
  symbol: string;
  onKnowledgeExtracted?: () => void;
}

type PanelTab = 'metrics20' | 'radar' | 'events' | 'news_kb';
type MetricPillarFilter = 'All' | Phase5MetricItem['pillar'];

function safeHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch {
    return null;
  }
  return null;
}

function scoreColorClass(score: number | null): string {
  if (score === null) return 'text-slate-400 dark:text-slate-500';
  if (score >= 68) return 'text-emerald-700 dark:text-emerald-400';
  if (score >= 48) return 'text-blue-700 dark:text-blue-400';
  if (score >= 35) return 'text-amber-700 dark:text-amber-400';
  return 'text-rose-700 dark:text-rose-400';
}

function provenanceTextTone(prov: string): string {
  switch (prov) {
    case 'Confirmed Fact':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'Company Statement':
      return 'text-blue-700 dark:text-blue-400';
    case 'AI Inference':
      return 'text-amber-700 dark:text-amber-400';
    default:
      return 'text-slate-600 dark:text-slate-400';
  }
}

export const Phase5CompanyIntelligencePanel: React.FC<Phase5CompanyIntelligencePanelProps> = ({
  bundle,
  symbol,
  onKnowledgeExtracted,
}) => {
  const [activeTab, setActiveTab] = useState<PanelTab>('metrics20');
  const [pillarFilter, setPillarFilter] = useState<MetricPillarFilter>('All');
  const [expandedMetricId, setExpandedMetricId] = useState<string | null>(null);
  const [extractingKb, setExtractingKb] = useState(false);
  const [kbMsg, setKbMsg] = useState<string | null>(null);

  const filteredMetrics = useMemo(() => {
    if (!bundle) return [];
    if (pillarFilter === 'All') return bundle.dossier.metrics;
    return bundle.dossier.metrics.filter((m) => m.pillar === pillarFilter);
  }, [bundle, pillarFilter]);

  if (!bundle) {
    return (
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
          <Archive className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <span>Company Intelligence &amp; 20-Metric Archive ({symbol})</span>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Historical portal archive dossier is loading or not yet indexed for this security.
        </p>
      </section>
    );
  }

  const { dossier, changeRadar, news, corporateActions, knowledgeFacts, eventStudies, eventTypeSummaries, coverage } =
    bundle;

  const handleExtractKnowledge = async () => {
    setExtractingKb(true);
    setKbMsg(null);
    try {
      const res = await fetch(`/api/phase5/company/${encodeURIComponent(symbol)}/extract-knowledge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useAi: true }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Knowledge extraction failed');
      setKbMsg(
        `Extracted ${body.facts?.length ?? 0} verified & inferred facts${body.aiUsed ? ` (with ${body.modelUsed})` : ' (deterministic)'}.`
      );
      onKnowledgeExtracted?.();
    } catch (err) {
      setKbMsg(err instanceof Error ? err.message : 'Unable to extract knowledge');
    } finally {
      setExtractingKb(false);
    }
  };

  return (
    <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5">
      {/* Header + Explicit Provenance & Date Disclosure */}
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-medium text-blue-700 dark:text-blue-400">Permanent Archive Intelligence</span>
            <span aria-hidden="true">·</span>
            <span>{dossier.sector}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {coverage?.documentCount ?? 0} archived docs
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {coverage?.financialPeriodsCount ?? 0} periods
            </span>
          </div>
          <h3 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-slate-100">
            20-Metric Fundamental Intelligence, Change Radar &amp; Event Study
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {dossier.archiveCoverageNote} · Price session:{' '}
            <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
              {dossier.marketPriceDate || 'N/A'}
            </span>{' '}
            · Financial period:{' '}
            <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
              {dossier.latestFinancialPeriod || 'N/A'} (pub {dossier.latestFinancialPublicationDate || 'N/A'})
            </span>
          </p>
        </div>

        <div className="flex items-center gap-5 shrink-0">
          <div className="text-right">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Intelligence Score</div>
            <div className={`text-xl font-bold font-mono tabular-nums ${scoreColorClass(dossier.overallIntelligenceScore)}`}>
              {dossier.overallIntelligenceScore.toFixed(1)}
              <span className="text-xs font-normal text-slate-400"> / 100</span>
            </div>
          </div>
          <div className="text-right border-l border-slate-200 dark:border-slate-800 pl-5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Evidence Confidence</div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {dossier.overallConfidence}%
            </div>
          </div>
        </div>
      </div>

      {/* Non-Operating Profit Caution Banner */}
      {dossier.operatingProfitFocusNote && (
        <div className="rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <div>
            <span className="font-semibold">Operating Profit Focus Advisory: </span>
            <span>{dossier.operatingProfitFocusNote}</span>
          </div>
        </div>
      )}

      {/* Horizon Separation Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {dossier.horizonAssessments.map((h) => (
          <div
            key={h.horizon}
            className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 p-3.5 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                {h.horizon}
              </span>
              <span className={`text-xs font-mono font-bold tabular-nums ${scoreColorClass(h.score)}`}>
                {h.score.toFixed(0)} · {h.stance}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              Confidence {h.confidence}% · {h.dataDatesNote}
            </div>
            <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300">
              {h.primaryDrivers.slice(0, 2).map((d, idx) => (
                <li key={idx} className="leading-snug">
                  + {d}
                </li>
              ))}
              {h.risks.slice(0, 1).map((r, idx) => (
                <li key={idx} className="leading-snug text-amber-700 dark:text-amber-400">
                  ! {r}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
          <button
            type="button"
            onClick={() => setActiveTab('metrics20')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'metrics20'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>20 Fundamental Metrics</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('radar')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'radar'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Radar className="w-3.5 h-3.5" />
            <span>Change Radar ({changeRadar.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('events')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'events'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Event Impact Study ({eventStudies.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('news_kb')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'news_kb'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>News, Actions &amp; Knowledge ({news.length + corporateActions.length})</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handleExtractKnowledge}
          disabled={extractingKb}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${extractingKb ? 'animate-spin' : ''}`} />
          <span>{extractingKb ? 'Distilling Facts…' : 'Distill Archived Facts'}</span>
        </button>
      </div>

      {kbMsg && (
        <div className="text-xs text-blue-700 dark:text-blue-400 bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 rounded px-3 py-2">
          {kbMsg}
        </div>
      )}

      {/* TAB 1: 20 EXPLAINABLE METRICS */}
      {activeTab === 'metrics20' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['All', 'Earnings & Quality', 'Balance Sheet & Risk', 'Governance & Operations', 'Market & Valuation'] as MetricPillarFilter[]).map(
              (p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPillarFilter(p)}
                  className={`px-2.5 py-1 text-xs rounded border transition-colors whitespace-nowrap shrink-0 ${
                    pillarFilter === p
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-medium'
                      : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {p}
                </button>
              )
            )}
          </div>

          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 font-medium w-10">#</th>
                  <th className="py-2.5 px-3 font-medium">Metric &amp; Pillar</th>
                  <th className="py-2.5 px-3 font-medium text-right">Reading</th>
                  <th className="py-2.5 px-3 font-medium text-right">Score</th>
                  <th className="py-2.5 px-3 font-medium text-right">Confidence</th>
                  <th className="py-2.5 px-3 font-medium">Freshness</th>
                  <th className="py-2.5 px-3 font-medium text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredMetrics.map((m) => {
                  const isOpen = expandedMetricId === m.id;
                  return (
                    <React.Fragment key={m.id}>
                      <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400">
                          {String(m.number).padStart(2, '0')}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{m.name}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {m.pillar} · {m.applicability} · Weight {m.weightInCompositePct}%
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                          {m.displayValue}
                        </td>
                        <td className={`py-2.5 px-3 text-right font-mono font-semibold tabular-nums ${scoreColorClass(m.score)}`}>
                          {m.score !== null ? `${m.score.toFixed(1)}` : 'N/A'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {m.confidence}%
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {m.freshnessDate || 'Pending'}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => setExpandedMetricId(isOpen ? null : m.id)}
                            className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                          >
                            <span>{isOpen ? 'Hide' : 'Explain'}</span>
                            {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-slate-50/90 dark:bg-slate-950/70">
                          <td colSpan={7} className="px-4 py-3 space-y-2 text-xs">
                            <p className="text-slate-700 dark:text-slate-300">{m.methodology}</p>
                            <div className="flex flex-wrap gap-4 text-[11px] text-slate-600 dark:text-slate-400">
                              <span>
                                <strong className="text-slate-800 dark:text-slate-200">Inputs:</strong>{' '}
                                {m.inputsUsed.map((i) => `${i.label}=${i.value} (${i.source})`).join(' · ')}
                              </span>
                              <span>
                                <strong className="text-slate-800 dark:text-slate-200">Sources:</strong>{' '}
                                {m.sources.join(', ')}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              <strong>Missing-data policy:</strong> {m.missingDataTreatment}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: FUNDAMENTAL CHANGE RADAR */}
      {activeTab === 'radar' && (
        <div className="space-y-3">
          {changeRadar.length === 0 ? (
            <div className="text-xs text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-md p-6 text-center">
              No anomalous fundamental inflections, cashflow divergences, or capital risk shifts triggered for {symbol} in current filings.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
              {changeRadar.map((item) => (
                <div key={item.id} className="p-4 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">{item.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className={item.urgency === 'Immediate' ? 'text-rose-600 dark:text-rose-400 font-medium' : 'text-amber-600 dark:text-amber-400'}>
                        {item.urgency}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{item.evidenceSources.join(', ')}</span>
                    </div>
                    <div className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                      Importance {item.importanceScore} · Impact {item.financialImpactScore} · Conf {item.confidenceScore}%
                    </div>
                  </div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{item.headline}</div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{item.summary}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Historical context: {item.historicalSignificance}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: HISTORICAL EVENT IMPACT STUDY */}
      {activeTab === 'events' && (
        <div className="space-y-4">
          {eventTypeSummaries.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 px-3 font-medium">Event Category</th>
                    <th className="py-2 px-3 font-medium text-right">Events</th>
                    <th className="py-2 px-3 font-medium text-right">1d Excess</th>
                    <th className="py-2 px-3 font-medium text-right">5d Excess</th>
                    <th className="py-2 px-3 font-medium text-right">20d Excess</th>
                    <th className="py-2 px-3 font-medium text-right">60d Excess</th>
                    <th className="py-2 px-3 font-medium text-right">5d Win%</th>
                    <th className="py-2 px-3 font-medium text-right">5d MAE / MFE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {eventTypeSummaries.map((agg) => (
                    <tr key={agg.eventCategory}>
                      <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">{agg.eventCategory}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{agg.sampleCount}</td>
                      {(['1', '5', '20', '60'] as const).map((hKey) => {
                        const v = agg.byHorizon[hKey].meanExcessPct;
                        return (
                          <td
                            key={hKey}
                            className={`py-2 px-3 text-right font-mono tabular-nums ${
                              v === null ? 'text-slate-400' : v >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {v !== null ? `${v >= 0 ? '+' : ''}${v.toFixed(1)}%` : 'Pending'}
                          </td>
                        );
                      })}
                      <td className="py-2 px-3 text-right font-mono tabular-nums">
                        {agg.byHorizon['5'].positiveFreqPct !== null
                          ? `${agg.byHorizon['5'].positiveFreqPct.toFixed(0)}%`
                          : '—'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {agg.byHorizon['5'].avgMaePct !== null && agg.byHorizon['5'].avgMfePct !== null
                          ? `${agg.byHorizon['5'].avgMaePct.toFixed(1)}% / +${agg.byHorizon['5'].avgMfePct.toFixed(1)}%`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {eventStudies.length === 0 ? (
            <div className="text-xs text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-md p-6 text-center">
              No dated corporate announcements or filings archived inside the loaded EOD window for {symbol} yet.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 px-3 font-medium">Event Date</th>
                    <th className="py-2 px-3 font-medium">Type &amp; Announcement</th>
                    <th className="py-2 px-3 font-medium text-right">1d</th>
                    <th className="py-2 px-3 font-medium text-right">3d</th>
                    <th className="py-2 px-3 font-medium text-right">5d</th>
                    <th className="py-2 px-3 font-medium text-right">10d</th>
                    <th className="py-2 px-3 font-medium text-right">20d</th>
                    <th className="py-2 px-3 font-medium text-right">60d</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {eventStudies.slice(0, 15).map((st) => (
                    <tr key={st.studyId}>
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {st.eventDateAd}
                      </td>
                      <td className="py-2 px-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{st.title}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {st.eventCategory} · {st.sourcePortal} · Baseline {st.baselineAnchorDate || 'Pending'}
                        </div>
                      </td>
                      {st.horizons.map((h) => (
                        <td
                          key={h.sessions}
                          className={`py-2 px-3 text-right font-mono tabular-nums ${
                            h.marketAdjustedReturnPct === null
                              ? 'text-slate-400'
                              : h.marketAdjustedReturnPct >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {h.marketAdjustedReturnPct !== null
                            ? `${h.marketAdjustedReturnPct >= 0 ? '+' : ''}${h.marketAdjustedReturnPct.toFixed(1)}%`
                            : '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: NEWS, CORPORATE ACTIONS & KNOWLEDGE BASE PROVENANCE */}
      {activeTab === 'news_kb' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Structured Knowledge Base (Facts vs AI Inference)
              </h4>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                {knowledgeFacts.length} entries
              </span>
            </div>
            {knowledgeFacts.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Click &ldquo;Distill Archived Facts&rdquo; to structure filings &amp; announcements into tagged facts.
              </p>
            ) : (
              <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
                {knowledgeFacts.slice(0, 20).map((f) => {
                  const link = safeHref(f.sourceUrl);
                  return (
                    <div key={f.factId} className="pb-2.5 border-b border-slate-100 dark:border-slate-800 last:border-b-0 space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                        <span>
                          <span className={`font-medium ${provenanceTextTone(f.provenance)}`}>{f.provenance}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{f.topic}</span>
                          <span aria-hidden="true"> · </span>
                          <span className="font-mono tabular-nums">{f.confidence}%</span>
                        </span>
                        {link && (
                          <a
                            href={link}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            <span>Source</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                      <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">{f.statement}</p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <CalendarClock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Archived News &amp; Corporate Actions</span>
              </h4>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                {news.length} news · {corporateActions.length} actions
              </span>
            </div>
            <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
              {corporateActions.slice(0, 8).map((a) => (
                <div key={a.actionId} className="pb-2 border-b border-slate-100 dark:border-slate-800 space-y-0.5">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-medium text-emerald-700 dark:text-emerald-400">{a.actionType}</span>
                    <span> · FY {a.fiscalYear || 'N/A'} · {a.sourcePortal}</span>
                    {a.bookClosureDateAd && <span className="font-mono"> · Book Close {a.bookClosureDateAd}</span>}
                  </div>
                  <div className="text-xs font-medium text-slate-900 dark:text-slate-100">{a.headline}</div>
                </div>
              ))}
              {news.slice(0, 15).map((n) => {
                const link = safeHref(n.sourceUrl);
                return (
                  <div key={n.newsId} className="pb-2 border-b border-slate-100 dark:border-slate-800 last:border-b-0 space-y-0.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span>
                        {n.sourcePortal} · {n.category} · {n.publishedDateAd || 'Undated'} · {n.provenance}
                      </span>
                      {link && (
                        <a
                          href={link}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 hover:underline"
                        >
                          <span>Open</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">{n.title}</div>
                  </div>
                );
              })}
              {news.length === 0 && corporateActions.length === 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No portal news or corporate actions archived yet for {symbol}.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Research-Only Disclaimer */}
      <div className="pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
        {dossier.researchOnlyDisclaimer}
      </div>
    </section>
  );
};
