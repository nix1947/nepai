import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  FileText,
  Filter,
  GitCompare,
  History,
  Landmark,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type { SectorGroup } from '../types/fundamental';
import type {
  DistilledRegulatoryDocument,
  EventImpactHorizonMetric,
  EventImpactStudy,
  EventToOpportunityCase,
  RegulatorSourceId,
  RegulatoryCategory15,
  RegulatoryDailyReportSummary,
  RegulatoryOverviewResponse,
} from '../types/regulatory';

interface RegulatoryIntelligenceViewProps {
  onInspectSymbol?: (symbol: string) => void;
  onOpenValuation?: (symbol: string) => void;
}

type RegTab = 'overview' | 'feed' | 'opportunities' | 'impact' | 'deadlines';

const ALL_SOURCES: Array<{ id: RegulatorSourceId; label: string; fullName: string }> = [
  { id: 'nrb', label: 'NRB', fullName: 'Nepal Rastra Bank' },
  { id: 'sebon', label: 'SEBON', fullName: 'Securities Board of Nepal' },
  { id: 'nia', label: 'NIA', fullName: 'Nepal Insurance Authority' },
  { id: 'cdsc', label: 'CDSC', fullName: 'CDS & Clearing Limited' },
];

const CATEGORIES_15: RegulatoryCategory15[] = [
  'Monetary Policy',
  'Banking Directives',
  'Insurance Directives',
  'Capital Adequacy & Solvency',
  'Provisioning & NPL Rules',
  'Liquidity & CD Ratio',
  'Listing & Public Issue',
  'Margin Trading & Broker Rules',
  'Demat / CDSC / Settlement',
  'Reporting & Disclosure',
  'Corporate Governance',
  'Enforcement & Penalty',
  'Dividend / Bonus / Capital Action',
  'Taxation & Macro Policy',
  'Other Notice',
];

const SECTOR_GROUPS: SectorGroup[] = [
  'Banking',
  'Microfinance',
  'Insurance',
  'Hydropower',
  'Manufacturing',
  'Other',
];

function safeExternalHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch {
    return null;
  }
  return null;
}

function scoreTone(score: number, kind: 'risk' | 'opportunity' | 'impact'): string {
  if (kind === 'risk') {
    if (score >= 65) return 'text-rose-700 dark:text-rose-400 font-semibold';
    if (score >= 45) return 'text-amber-700 dark:text-amber-400 font-medium';
    return 'text-slate-600 dark:text-slate-400';
  }
  if (kind === 'opportunity') {
    if (score >= 60) return 'text-emerald-700 dark:text-emerald-400 font-semibold';
    if (score >= 45) return 'text-blue-700 dark:text-blue-400 font-medium';
    return 'text-slate-600 dark:text-slate-400';
  }
  if (score >= 65) return 'text-indigo-700 dark:text-indigo-300 font-semibold';
  return 'text-slate-700 dark:text-slate-300';
}

function horizonCell(h: EventImpactHorizonMetric | undefined): React.ReactNode {
  if (!h) return <span className="text-slate-400">—</span>;
  if (h.status === 'Horizon Pending') {
    return (
      <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
        Pending
      </span>
    );
  }
  const excess = h.excessReturnPct;
  const sec = h.affectedSectorAvgReturnPct;
  return (
    <div className="font-mono tabular-nums text-right">
      <div
        className={
          (excess ?? 0) > 0.5
            ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
            : (excess ?? 0) < -0.5
              ? 'text-rose-600 dark:text-rose-400 font-semibold'
              : 'text-slate-700 dark:text-slate-300'
        }
      >
        {excess !== null ? `${excess >= 0 ? '+' : ''}${excess.toFixed(2)}%` : '—'}
      </div>
      <div className="text-[10px] text-slate-400">
        Sec {sec !== null ? `${sec >= 0 ? '+' : ''}${sec.toFixed(1)}%` : '—'}
      </div>
    </div>
  );
}

export const RegulatoryIntelligenceView: React.FC<RegulatoryIntelligenceViewProps> = ({
  onInspectSymbol,
  onOpenValuation,
}) => {
  const [activeTab, setActiveTab] = useState<RegTab>('overview');
  const [overview, setOverview] = useState<RegulatoryOverviewResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Sync & AI Distillation state
  const [syncSources, setSyncSources] = useState<RegulatorSourceId[]>(['cdsc', 'nrb', 'nia', 'sebon']);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [distillingDocId, setDistillingDocId] = useState<string | null>(null);

  // Feed filters & Inspector selection
  const [sourceFilter, setSourceFilter] = useState<'all' | RegulatorSourceId>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | RegulatoryCategory15>('all');
  const [sectorGroupFilter, setSectorGroupFilter] = useState<'All' | SectorGroup>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [minRisk, setMinRisk] = useState<string>('');
  const [minOpportunity, setMinOpportunity] = useState<string>('');
  const [onlyAmended, setOnlyAmended] = useState<boolean>(false);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [languageView, setLanguageView] = useState<'english' | 'nepali' | 'bilingual'>('bilingual');
  const [selectedReportDate, setSelectedReportDate] = useState<string>('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/regulatory/overview');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      const data = body as RegulatoryOverviewResponse;
      setOverview(data);
      if (data.documents.length > 0) {
        setSelectedDocId((prev) =>
          prev && data.documents.some((d) => d.docId === prev) ? prev : data.documents[0].docId
        );
      }
      if (data.dailyReports.length > 0) {
        setSelectedReportDate((prev) =>
          prev && data.dailyReports.some((r) => r.reportDate === prev)
            ? prev
            : data.dailyReports[0].reportDate
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load regulatory intelligence');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleLiveSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncMessage(null);
    try {
      const res = await fetch('/api/regulatory/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sources: syncSources, maxDocs: 20 }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      if (body.overview) {
        setOverview(body.overview as RegulatoryOverviewResponse);
      } else {
        await loadOverview();
      }
      const sum = body.collectorSummary || {};
      setSyncMessage(
        `Sync completed (${syncSources.map((s) => s.toUpperCase()).join(', ')}): ${sum.new_count ?? 0} new, ${sum.updated_count ?? 0} updated, ${sum.unchanged_count ?? 0} unchanged.`
      );
    } catch (err) {
      setSyncMessage(err instanceof Error ? err.message : 'Live collection failed');
    } finally {
      setSyncing(false);
    }
  };

  const handleDistillDocument = async (docId: string) => {
    if (distillingDocId) return;
    setDistillingDocId(docId);
    try {
      const res = await fetch(`/api/regulatory/distill/${encodeURIComponent(docId)}`, {
        method: 'POST',
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      const updated = body as DistilledRegulatoryDocument;
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              documents: prev.documents.map((d) => (d.docId === updated.docId ? updated : d)),
            }
          : prev
      );
      setSyncMessage(`Updated bilingual distillation for ${updated.agencyCode}: ${updated.englishTitle}`);
    } catch (err) {
      setSyncMessage(err instanceof Error ? err.message : 'AI distillation failed');
    } finally {
      setDistillingDocId(null);
    }
  };

  const toggleSyncSource = (id: RegulatorSourceId) => {
    setSyncSources((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((s) => s !== id) : prev;
      }
      return [...prev, id];
    });
  };

  const filteredDocuments = useMemo(() => {
    if (!overview) return [];
    const q = searchQuery.trim().toLowerCase();
    const minR = minRisk.trim() ? Number(minRisk) : null;
    const minO = minOpportunity.trim() ? Number(minOpportunity) : null;

    return overview.documents.filter((doc) => {
      if (sourceFilter !== 'all' && doc.sourceId !== sourceFilter) return false;
      if (categoryFilter !== 'all' && doc.category !== categoryFilter) return false;
      if (
        sectorGroupFilter !== 'All' &&
        !doc.affectedSectors.some((s) => s.sectorGroup === sectorGroupFilter)
      ) {
        return false;
      }
      if (onlyAmended && doc.versionCount <= 1 && doc.status !== 'Amendment') return false;
      if (minR !== null && Number.isFinite(minR) && doc.scores.riskScore < minR) return false;
      if (minO !== null && Number.isFinite(minO) && doc.scores.opportunityScore < minO) return false;
      if (q) {
        const hit =
          doc.title.toLowerCase().includes(q) ||
          doc.englishTitle.toLowerCase().includes(q) ||
          doc.executiveSummary.toLowerCase().includes(q) ||
          doc.category.toLowerCase().includes(q) ||
          doc.affectedCompanies.some(
            (c) => c.symbol.toLowerCase().includes(q) || c.companyName.toLowerCase().includes(q)
          );
        if (!hit) return false;
      }
      return true;
    });
  }, [
    overview,
    sourceFilter,
    categoryFilter,
    sectorGroupFilter,
    onlyAmended,
    minRisk,
    minOpportunity,
    searchQuery,
  ]);

  const selectedDoc = useMemo(() => {
    if (!overview) return null;
    return (
      filteredDocuments.find((d) => d.docId === selectedDocId) ??
      filteredDocuments[0] ??
      overview.documents[0] ??
      null
    );
  }, [overview, filteredDocuments, selectedDocId]);

  const selectedDocEventImpact: EventImpactStudy | null = useMemo(() => {
    if (!overview || !selectedDoc) return null;
    return overview.eventImpacts.find((e) => e.docId === selectedDoc.docId) ?? null;
  }, [overview, selectedDoc]);

  const activeDailyReport: RegulatoryDailyReportSummary | null = useMemo(() => {
    if (!overview) return null;
    return (
      overview.dailyReports.find((r) => r.reportDate === selectedReportDate) ??
      overview.latestDailyReport
    );
  }, [overview, selectedReportDate]);

  const topRiskDocs = useMemo(() => {
    if (!overview) return [];
    return [...overview.documents]
      .filter((d) => d.category !== 'Other Notice' || d.scores.riskScore >= 40)
      .sort((a, b) => b.scores.riskScore - a.scores.riskScore)
      .slice(0, 5);
  }, [overview]);

  const topOpportunityDocs = useMemo(() => {
    if (!overview) return [];
    return [...overview.documents]
      .sort((a, b) => b.scores.opportunityScore - a.scores.opportunityScore)
      .slice(0, 5);
  }, [overview]);

  const inspectDocInFeed = (docId: string) => {
    setSelectedDocId(docId);
    setActiveTab('feed');
  };

  if (loading && !overview) {
    return (
      <div className="space-y-4">
        <div className="h-20 animate-pulse bg-slate-200 dark:bg-slate-800 rounded-lg" />
        <div className="h-64 animate-pulse bg-slate-200 dark:bg-slate-800 rounded-lg" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header & Official Portals Sync Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Landmark className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Nepal Financial Regulatory Intelligence &amp; Daily Archive
            </h2>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Official archival monitoring across CDSC, NRB, NIA &amp; SEBON · Versioned PDF/OCR store · Bilingual distillation · Causal event-study &amp; company impact scoring
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2 py-1 text-[11px]">
            {ALL_SOURCES.map((src) => {
              const checked = syncSources.includes(src.id);
              return (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => toggleSyncSource(src.id)}
                  title={src.fullName}
                  className={`px-2 py-0.5 rounded font-mono font-medium transition-colors ${
                    checked
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {src.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void handleLiveSync()}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Collecting Portals…' : 'Sync Live Agencies'}</span>
          </button>

          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 rounded-lg p-3.5 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {syncMessage && (
        <div className="border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/30 rounded-lg px-4 py-2.5 text-xs text-blue-800 dark:text-blue-200 flex items-center justify-between gap-4">
          <span>{syncMessage}</span>
          <button
            type="button"
            onClick={() => setSyncMessage(null)}
            className="text-current opacity-70 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Strip */}
      {overview && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 px-3.5 py-2.5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Archived Directives</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {overview.totalDocuments}
            </div>
            <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
              NRB {overview.bySource.nrb} · SEBON {overview.bySource.sebon} · NIA {overview.bySource.nia} · CDSC {overview.bySource.cdsc}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 px-3.5 py-2.5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">High Risk Alerts (≥55)</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
              {overview.highRiskCount}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
              Tightening / compliance flags
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 px-3.5 py-2.5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Policy Tailwinds (≥50)</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {overview.highOpportunityCount}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
              {overview.opportunities.length} Opportunity-Finder case(s)
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 px-3.5 py-2.5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Compliance Deadlines</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
              {overview.upcomingDeadlinesCount}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
              {overview.deadlines.length} total extracted cutoff(s)
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 px-3.5 py-2.5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Revisions &amp; Amendments</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-blue-600 dark:text-blue-400">
              {overview.amendedDocsCount}
            </div>
            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
              {overview.geminiConfigured ? 'Gemini AI Ready' : 'Deterministic Engine Active'}
            </div>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      {overview && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-3">
          {[
            { id: 'overview' as RegTab, label: 'Daily Brief & Overview', icon: FileText },
            { id: 'feed' as RegTab, label: `Official Feed & Inspector (${overview.documents.length})`, icon: Filter },
            { id: 'opportunities' as RegTab, label: `Event-to-Opportunity Finder (${overview.opportunities.length})`, icon: Sparkles },
            { id: 'impact' as RegTab, label: `Causal Event Impact (${overview.eventImpacts.length})`, icon: TrendingUp },
            { id: 'deadlines' as RegTab, label: `Deadlines & Crawl Health (${overview.deadlines.length})`, icon: CalendarClock },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* TAB 1: DAILY BRIEF & OVERVIEW */}
      {overview && activeTab === 'overview' && (
        <div className="space-y-5">
          {/* Top Alerts vs Top Policy Tailwinds */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-700 dark:text-rose-400">
                  <ShieldAlert className="w-4 h-4" />
                  <span>Highest Risk &amp; Tightening Directives</span>
                </div>
                <span className="text-[11px] font-mono text-slate-400">Click to inspect</span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {topRiskDocs.map((doc) => (
                  <button
                    key={doc.docId}
                    type="button"
                    onClick={() => inspectDocInFeed(doc.docId)}
                    className="w-full py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 px-2 rounded transition-colors flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">{doc.agencyCode}</span>
                        <span>· {doc.category}</span>
                        <span>· {doc.publishedDateAd || 'Date Pending'}</span>
                      </div>
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100 line-clamp-2">
                        {doc.englishTitle}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0 text-xs">
                      <div className={scoreTone(doc.scores.riskScore, 'risk')}>R:{doc.scores.riskScore}</div>
                      <div className="text-[10px] text-slate-400">Imp {doc.scores.marketImpactScore}</div>
                    </div>
                  </button>
                ))}
              </div>
            </section>

            <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                  <Sparkles className="w-4 h-4" />
                  <span>Strongest Policy Tailwinds &amp; Market Opportunities</span>
                </div>
                <span className="text-[11px] font-mono text-slate-400">Click to inspect</span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {topOpportunityDocs.map((doc) => (
                  <button
                    key={doc.docId}
                    type="button"
                    onClick={() => inspectDocInFeed(doc.docId)}
                    className="w-full py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 px-2 rounded transition-colors flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">{doc.agencyCode}</span>
                        <span>· {doc.category}</span>
                        <span>· {doc.publishedDateAd || 'Date Pending'}</span>
                      </div>
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100 line-clamp-2">
                        {doc.englishTitle}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0 text-xs">
                      <div className={scoreTone(doc.scores.opportunityScore, 'opportunity')}>
                        O:{doc.scores.opportunityScore}
                      </div>
                      <div className="text-[10px] text-slate-400">{doc.impactedSymbolsCount} stocks</div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          </div>

          {/* Consolidated Daily Report Viewer */}
          <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  NEPAL FINANCIAL REGULATORY DAILY INTELLIGENCE REPORT
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                  Automated GitHub Actions schedule: 06:00 AM Asia/Kathmandu daily (including weekends/holidays)
                </p>
              </div>
              {overview.dailyReports.length > 0 && (
                <select
                  value={activeDailyReport?.reportDate || ''}
                  onChange={(e) => setSelectedReportDate(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-mono rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
                >
                  {overview.dailyReports.map((r) => (
                    <option key={r.reportDate} value={r.reportDate}>
                      {r.reportDate} ({r.newCount} new / {r.updatedCount} upd)
                    </option>
                  ))}
                </select>
              )}
            </div>

            {activeDailyReport ? (
              <div className="space-y-4">
                <div className="px-3.5 py-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-semibold text-slate-800 dark:text-slate-200">
                    {activeDailyReport.headline}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    Generated: {activeDailyReport.generatedAt.slice(0, 19).replace('T', ' ')} UTC
                  </div>
                </div>

                {/* Source Crawl Stats Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                        <th className="py-2 pr-3 text-left font-medium">Regulator</th>
                        <th className="py-2 px-3 text-right font-medium">Discovered</th>
                        <th className="py-2 px-3 text-right font-medium">New</th>
                        <th className="py-2 px-3 text-right font-medium">Updated</th>
                        <th className="py-2 px-3 text-right font-medium">Unchanged</th>
                        <th className="py-2 pl-3 text-right font-medium">Failed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                      {Object.entries(activeDailyReport.sourceStats).map(([src, st]) => (
                        <tr key={src}>
                          <td className="py-2 pr-3 font-sans font-semibold text-slate-800 dark:text-slate-200">
                            {src.toUpperCase()}
                          </td>
                          <td className="py-2 px-3 text-right">{st.discovered}</td>
                          <td className="py-2 px-3 text-right text-emerald-600 dark:text-emerald-400">{st.new}</td>
                          <td className="py-2 px-3 text-right text-blue-600 dark:text-blue-400">{st.updated}</td>
                          <td className="py-2 px-3 text-right text-slate-500">{st.unchanged}</td>
                          <td className="py-2 pl-3 text-right text-rose-600 dark:text-rose-400">{st.failed}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {activeDailyReport.tlsNotes.length > 0 && (
                  <div className="px-3 py-2 rounded border border-amber-200 dark:border-amber-900/70 bg-amber-50/50 dark:bg-amber-950/20 text-[11px] text-amber-800 dark:text-amber-300 space-y-0.5">
                    <div className="font-semibold">Portal TLS Verification Notes</div>
                    {activeDailyReport.tlsNotes.map((n, i) => (
                      <div key={i}>{n}</div>
                    ))}
                  </div>
                )}

                {activeDailyReport.markdownSummary && (
                  <pre className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap overflow-x-auto leading-relaxed">
                    {activeDailyReport.markdownSummary}
                  </pre>
                )}
              </div>
            ) : (
              <div className="text-xs text-slate-500 dark:text-slate-400 py-4">
                No daily collection report archived yet. Click &quot;Sync Live Agencies&quot; to archive official circulars.
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: OFFICIAL FEED & INSPECTOR */}
      {overview && activeTab === 'feed' && (
        <div className="space-y-4">
          {/* Filter Strip */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5 text-xs">
            <div className="relative lg:col-span-2">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title, summary, or ticker (NABIL, NLIC)…"
                className="w-full pl-8 pr-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
              />
            </div>

            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as 'all' | RegulatorSourceId)}
              className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
            >
              <option value="all">All Agencies ({overview.totalDocuments})</option>
              {ALL_SOURCES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label} ({overview.bySource[s.id] ?? 0})
                </option>
              ))}
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'all' | RegulatoryCategory15)}
              className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
            >
              <option value="all">All 15 Categories</option>
              {CATEGORIES_15.map((c) => (
                <option key={c} value={c}>
                  {c} ({overview.byCategory[c] ?? 0})
                </option>
              ))}
            </select>

            <select
              value={sectorGroupFilter}
              onChange={(e) => setSectorGroupFilter(e.target.value as 'All' | SectorGroup)}
              className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
            >
              <option value="All">All Sectors</option>
              {SECTOR_GROUPS.map((sg) => (
                <option key={sg} value={sg}>
                  {sg}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="number"
                value={minRisk}
                onChange={(e) => setMinRisk(e.target.value)}
                placeholder="Min Risk"
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 font-mono"
              />
              <input
                type="number"
                value={minOpportunity}
                onChange={(e) => setMinOpportunity(e.target.value)}
                placeholder="Min Opp"
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 font-mono"
              />
            </div>

            <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer justify-end">
              <input
                type="checkbox"
                checked={onlyAmended}
                onChange={(e) => setOnlyAmended(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Revised / Amended</span>
            </label>
          </div>

          {/* Master-Detail Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Left Feed List */}
            <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
                <span>Filtered Circulars &amp; Directives ({filteredDocuments.length})</span>
                <span className="font-mono text-[11px] text-slate-400">Latest first</span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[780px] overflow-y-auto">
                {filteredDocuments.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No official regulatory documents match these filters.
                  </div>
                ) : (
                  filteredDocuments.map((doc) => {
                    const isSelected = selectedDoc?.docId === doc.docId;
                    return (
                      <button
                        key={doc.docId}
                        type="button"
                        onClick={() => setSelectedDocId(doc.docId)}
                        className={`w-full text-left px-3.5 py-3 transition-colors space-y-1.5 ${
                          isSelected
                            ? 'bg-blue-50/70 dark:bg-blue-950/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                          <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                            <span className="font-bold text-slate-900 dark:text-slate-100">
                              {doc.agencyCode}
                            </span>
                            <span>·</span>
                            <span>{doc.publishedDateAd || 'Pub date unavailable'}</span>
                            {doc.publishedDateBs && (
                              <span className="text-slate-400">({doc.publishedDateBs})</span>
                            )}
                          </div>
                          {doc.versionCount > 1 && (
                            <span className="text-[10px] font-semibold text-blue-600 dark:text-blue-400">
                              {doc.latestVersion} Revised
                            </span>
                          )}
                        </div>

                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 line-clamp-2">
                          {doc.englishTitle}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums pt-0.5">
                          <span className="font-sans text-slate-500 dark:text-slate-400 truncate max-w-[190px]">
                            {doc.category} · {doc.status}
                          </span>
                          <span className="flex items-center gap-2">
                            <span className={scoreTone(doc.scores.riskScore, 'risk')}>
                              R:{doc.scores.riskScore}
                            </span>
                            <span className={scoreTone(doc.scores.opportunityScore, 'opportunity')}>
                              O:{doc.scores.opportunityScore}
                            </span>
                            <span className="text-slate-500">M:{doc.scores.marketImpactScore}</span>
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right Deep Document Inspector */}
            <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-4">
              {selectedDoc ? (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        <span className="font-bold text-blue-600 dark:text-blue-400">
                          {selectedDoc.agencyName}
                        </span>
                        <span>· {selectedDoc.category}</span>
                        <span>· {selectedDoc.status}</span>
                        <span>· {selectedDoc.latestVersion} ({selectedDoc.versionCount} ver)</span>
                      </div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 leading-snug">
                        {selectedDoc.englishTitle}
                      </h3>
                      {selectedDoc.title !== selectedDoc.englishTitle && (
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          Original title: {selectedDoc.title}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleDistillDocument(selectedDoc.docId)}
                        disabled={distillingDocId === selectedDoc.docId}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 disabled:opacity-50"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>
                          {distillingDocId === selectedDoc.docId
                            ? 'Distilling…'
                            : selectedDoc.aiDistilled
                              ? 'Re-Distill AI'
                              : 'AI Bilingual Distill'}
                        </span>
                      </button>

                      {safeExternalHref(selectedDoc.detailUrl) && (
                        <a
                          href={safeExternalHref(selectedDoc.detailUrl)!}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          <span>Source Portal</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Verified Provenance Row */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 rounded p-2.5">
                    <div>
                      <div className="text-slate-400">Publication (AD / BS)</div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200">
                        {selectedDoc.publishedDateAd || 'Unavailable'}
                        {selectedDoc.publishedDateBs ? ` / ${selectedDoc.publishedDateBs}` : ''}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Extraction / OCR</div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200">
                        {selectedDoc.extractionMethod} {selectedDoc.ocrApplied ? '(OCR)' : ''}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">SHA-256 Fingerprint</div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200">
                        {selectedDoc.contentSha256.slice(0, 14)}…
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Direction Bias</div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200">
                        {selectedDoc.scores.directionBias}
                      </div>
                    </div>
                  </div>

                  {/* Multi-Dimension Score Matrix */}
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-xs font-mono tabular-nums">
                    {[
                      { label: 'Risk', val: selectedDoc.scores.riskScore, tone: scoreTone(selectedDoc.scores.riskScore, 'risk') },
                      { label: 'Opportunity', val: selectedDoc.scores.opportunityScore, tone: scoreTone(selectedDoc.scores.opportunityScore, 'opportunity') },
                      { label: 'Mkt Impact', val: selectedDoc.scores.marketImpactScore, tone: scoreTone(selectedDoc.scores.marketImpactScore, 'impact') },
                      { label: 'Compliance', val: selectedDoc.scores.complianceSeverityScore, tone: 'text-slate-800 dark:text-slate-200' },
                      { label: 'Urgency', val: selectedDoc.scores.urgencyScore, tone: 'text-slate-800 dark:text-slate-200' },
                      { label: 'Credibility', val: selectedDoc.scores.credibilityScore, tone: 'text-emerald-700 dark:text-emerald-400' },
                    ].map((sc) => (
                      <div key={sc.label} className="border border-slate-100 dark:border-slate-800 rounded p-2">
                        <div className="text-[10px] font-sans text-slate-400">{sc.label}</div>
                        <div className={`text-sm mt-0.5 ${sc.tone}`}>{sc.val}/100</div>
                      </div>
                    ))}
                  </div>

                  {/* Executive Summary & Takeaways */}
                  <div className="space-y-2 text-xs">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Executive Summary &amp; Interpretation
                      {selectedDoc.aiDistilled && (
                        <span className="ml-2 text-[10px] font-mono text-blue-600 dark:text-blue-400">
                          [{selectedDoc.aiModel}]
                        </span>
                      )}
                    </div>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                      {selectedDoc.executiveSummary}
                    </p>
                    {selectedDoc.keyRulesAndChanges.length > 0 && (
                      <ul className="space-y-1 text-slate-700 dark:text-slate-300 pt-1">
                        {selectedDoc.keyRulesAndChanges.map((rule, idx) => (
                          <li key={idx} className="leading-snug">
                            • {rule}
                          </li>
                        ))}
                      </ul>
                    )}
                    {selectedDoc.scores.rationale.length > 0 && (
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 pt-1">
                        Scoring basis: {selectedDoc.scores.rationale.join(' · ')}
                      </div>
                    )}
                  </div>

                  {/* Nepali Original vs English Translation */}
                  <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
                    <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        Nepali Original Text Preservation &amp; English Translation
                      </span>
                      <div className="inline-flex rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[11px]">
                        {(['bilingual', 'english', 'nepali'] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => setLanguageView(mode)}
                            className={`px-2 py-0.5 rounded capitalize ${
                              languageView === mode
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {mode}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div
                      className={`grid gap-3 p-3 text-xs ${
                        languageView === 'bilingual' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
                      }`}
                    >
                      {(languageView === 'bilingual' || languageView === 'english') && (
                        <div className="space-y-1">
                          <div className="text-[10px] font-mono uppercase text-slate-400">
                            English Analytical View / Translation
                          </div>
                          <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 text-slate-700 dark:text-slate-300 max-h-48 overflow-y-auto whitespace-pre-wrap leading-relaxed">
                            {selectedDoc.englishTranslation || selectedDoc.rawExtractedExcerpt}
                          </div>
                        </div>
                      )}
                      {(languageView === 'bilingual' || languageView === 'nepali') && (
                        <div className="space-y-1">
                          <div className="text-[10px] font-mono uppercase text-slate-400">
                            Original Nepali / Source Excerpt ({selectedDoc.language})
                          </div>
                          <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 text-slate-700 dark:text-slate-300 max-h-48 overflow-y-auto whitespace-pre-wrap leading-relaxed">
                            {selectedDoc.nepaliOriginalText ||
                              selectedDoc.rawExtractedExcerpt ||
                              'No Nepali Devanagari body extracted in source portal summary.'}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Change Tracker Diff */}
                  <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                        <GitCompare className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                        <span>Version &amp; Amendment Diff Tracker</span>
                      </div>
                      <span className="font-mono text-[11px] text-slate-500">
                        {selectedDoc.changeDiff.previousVersion
                          ? `${selectedDoc.changeDiff.previousVersion} → ${selectedDoc.changeDiff.currentVersion}`
                          : `Baseline ${selectedDoc.changeDiff.currentVersion}`}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">
                      {selectedDoc.changeDiff.diffSummary}
                    </p>
                    {selectedDoc.changeDiff.changedNumericLimits.length > 0 && (
                      <div className="font-mono text-[11px] text-blue-700 dark:text-blue-300">
                        Numeric thresholds noted: {selectedDoc.changeDiff.changedNumericLimits.join(', ')}
                      </div>
                    )}
                  </div>

                  {/* Affected Sectors & Companies */}
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Affected Sectors &amp; Listed Companies ({selectedDoc.affectedCompanies.length} mapped)
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs">
                      {selectedDoc.affectedSectors.map((sec) => (
                        <div
                          key={sec.sectorGroup}
                          className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60"
                        >
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {sec.sectorGroup}
                          </span>{' '}
                          <span className="font-mono text-[11px] text-slate-500">
                            ({sec.impactDirection} · {sec.sensitivityScore}/100)
                          </span>
                        </div>
                      ))}
                    </div>
                    {selectedDoc.affectedCompanies.length > 0 && (
                      <div className="overflow-x-auto max-h-56 overflow-y-auto border border-slate-100 dark:border-slate-800 rounded">
                        <table className="w-full text-xs border-collapse">
                          <thead>
                            <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                              <th className="py-1.5 px-2.5 text-left font-medium">Ticker</th>
                              <th className="py-1.5 px-2.5 text-left font-medium">Match Basis</th>
                              <th className="py-1.5 px-2.5 text-left font-medium">Direction</th>
                              <th className="py-1.5 px-2.5 text-right font-medium">Impact</th>
                              <th className="py-1.5 px-2.5 text-left font-medium">Transmission Mechanism</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {selectedDoc.affectedCompanies.slice(0, 15).map((co) => (
                              <tr key={co.symbol} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                                <td className="py-1.5 px-2.5 font-mono font-semibold">
                                  {onInspectSymbol ? (
                                    <button
                                      type="button"
                                      onClick={() => onInspectSymbol(co.symbol)}
                                      className="text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-0.5"
                                    >
                                      <span>{co.symbol}</span>
                                      <ArrowUpRight className="w-3 h-3" />
                                    </button>
                                  ) : (
                                    co.symbol
                                  )}
                                </td>
                                <td className="py-1.5 px-2.5 text-[11px] text-slate-600 dark:text-slate-300">
                                  {co.matchBasis}
                                </td>
                                <td className="py-1.5 px-2.5 text-[11px] font-medium">
                                  <span
                                    className={
                                      co.impactDirection === 'Positive'
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : co.impactDirection === 'Negative'
                                          ? 'text-rose-600 dark:text-rose-400'
                                          : 'text-amber-600 dark:text-amber-400'
                                    }
                                  >
                                    {co.impactDirection}
                                  </span>
                                </td>
                                <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">
                                  {co.impactScore}
                                </td>
                                <td className="py-1.5 px-2.5 text-[11px] text-slate-600 dark:text-slate-300">
                                  {co.reason}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Causal Impact if available for this doc */}
                  {selectedDocEventImpact && (
                    <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          Post-Event Causal Market Reaction ({selectedDocEventImpact.eventTradingSession})
                        </span>
                        <span className="font-mono text-[11px] text-blue-600 dark:text-blue-400">
                          {selectedDocEventImpact.reactionVerdict}
                        </span>
                      </div>
                      <div className="grid grid-cols-5 gap-2 text-center font-mono tabular-nums">
                        {selectedDocEventImpact.horizons.map((h) => (
                          <div
                            key={h.horizonDays}
                            className="border border-slate-100 dark:border-slate-800 rounded p-2"
                          >
                            <div className="text-[10px] text-slate-400">+{h.horizonDays}D</div>
                            <div className="mt-0.5 text-xs">
                              {h.status === 'Horizon Pending'
                                ? 'Pending'
                                : h.excessReturnPct !== null
                                  ? `${h.excessReturnPct >= 0 ? '+' : ''}${h.excessReturnPct.toFixed(2)}%`
                                  : '—'}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="p-8 text-center text-xs text-slate-500">
                  Select a regulatory circular from the left list to inspect details.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: EVENT-TO-OPPORTUNITY FINDER */}
      {overview && activeTab === 'opportunities' && (
        <div className="space-y-4">
          {overview.opportunities.length === 0 ? (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
              No high-impact regulatory event-to-opportunity shortlists triggered yet.
            </div>
          ) : (
            overview.opportunities.map((op: EventToOpportunityCase) => (
              <section
                key={op.docId}
                className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      <span className="font-bold text-blue-600 dark:text-blue-400">
                        {op.agencyName}
                      </span>
                      <span>· {op.category}</span>
                      <span>· {op.publishedDateAd || 'Recent'}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => inspectDocInFeed(op.docId)}
                      className="text-left text-sm font-bold text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400"
                    >
                      {op.title}
                    </button>
                    <p className="text-xs text-slate-600 dark:text-slate-300">{op.transmissionThesis}</p>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <div className="text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                      Impact {op.marketImpactScore}/100
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {op.neutralPeersCount} neutral peer(s)
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
                  {/* Beneficiaries */}
                  <div className="border border-emerald-200/80 dark:border-emerald-900/60 rounded-md p-3 space-y-2">
                    <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400 font-semibold">
                      <span className="inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Beneficiaries ({op.beneficiaries.length})</span>
                      </span>
                    </div>
                    {op.beneficiaries.length === 0 ? (
                      <div className="text-slate-400 text-[11px]">No clear fundamental beneficiaries matched.</div>
                    ) : (
                      <div className="space-y-2">
                        {op.beneficiaries.map((ent) => (
                          <div
                            key={ent.symbol}
                            className="p-2 rounded bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 space-y-1"
                          >
                            <div className="flex items-center justify-between font-mono">
                              <button
                                type="button"
                                onClick={() => onInspectSymbol?.(ent.symbol)}
                                className="font-bold text-blue-600 dark:text-blue-400 hover:underline"
                              >
                                {ent.symbol}
                              </button>
                              <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                                Conv {ent.convictionScore}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono tabular-nums text-slate-500">
                              LTP {ent.ltp ?? '—'} · ROE {ent.roePct !== null ? `${ent.roePct.toFixed(1)}%` : '—'} · CAR {ent.carPct !== null ? `${ent.carPct.toFixed(1)}%` : '—'} · MoS {ent.marginOfSafetyPct !== null ? `${ent.marginOfSafetyPct.toFixed(0)}%` : '—'}
                            </div>
                            <div className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                              {ent.evidenceSummary}
                            </div>
                            {onOpenValuation && (
                              <button
                                type="button"
                                onClick={() => onOpenValuation(ent.symbol)}
                                className="text-[10px] text-blue-600 dark:text-blue-400 hover:underline"
                              >
                                Open Valuation Dossier →
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Risk Exposures */}
                  <div className="border border-rose-200/80 dark:border-rose-900/60 rounded-md p-3 space-y-2">
                    <div className="flex items-center justify-between text-rose-700 dark:text-rose-400 font-semibold">
                      <span className="inline-flex items-center gap-1">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>Risk Exposures ({op.riskExposures.length})</span>
                      </span>
                    </div>
                    {op.riskExposures.length === 0 ? (
                      <div className="text-slate-400 text-[11px]">No elevated balance-sheet vulnerability flagged.</div>
                    ) : (
                      <div className="space-y-2">
                        {op.riskExposures.map((ent) => (
                          <div
                            key={ent.symbol}
                            className="p-2 rounded bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 space-y-1"
                          >
                            <div className="flex items-center justify-between font-mono">
                              <button
                                type="button"
                                onClick={() => onInspectSymbol?.(ent.symbol)}
                                className="font-bold text-blue-600 dark:text-blue-400 hover:underline"
                              >
                                {ent.symbol}
                              </button>
                              <span className="text-rose-600 dark:text-rose-400 font-semibold">
                                Exp {ent.convictionScore}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono tabular-nums text-slate-500">
                              LTP {ent.ltp ?? '—'} · NPL {ent.nplPct !== null ? `${ent.nplPct.toFixed(2)}%` : '—'} · CAR {ent.carPct !== null ? `${ent.carPct.toFixed(1)}%` : '—'}
                            </div>
                            <div className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                              {ent.evidenceSummary}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Needs Investigation */}
                  <div className="border border-amber-200/80 dark:border-amber-900/60 rounded-md p-3 space-y-2">
                    <div className="flex items-center justify-between text-amber-700 dark:text-amber-400 font-semibold">
                      <span className="inline-flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Needs Investigation ({op.needsInvestigation.length})</span>
                      </span>
                    </div>
                    {op.needsInvestigation.length === 0 ? (
                      <div className="text-slate-400 text-[11px]">No ambiguous cases in this directive.</div>
                    ) : (
                      <div className="space-y-2">
                        {op.needsInvestigation.map((ent) => (
                          <div
                            key={ent.symbol}
                            className="p-2 rounded bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 space-y-1"
                          >
                            <div className="flex items-center justify-between font-mono">
                              <button
                                type="button"
                                onClick={() => onInspectSymbol?.(ent.symbol)}
                                className="font-bold text-blue-600 dark:text-blue-400 hover:underline"
                              >
                                {ent.symbol}
                              </button>
                              <span className="text-amber-600 dark:text-amber-400 font-semibold">
                                Watch {ent.convictionScore}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono tabular-nums text-slate-500">
                              LTP {ent.ltp ?? '—'} · P/E {ent.pe !== null ? `${ent.pe.toFixed(1)}x` : '—'} · P/B {ent.pb !== null ? `${ent.pb.toFixed(2)}x` : '—'}
                            </div>
                            <div className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                              {ent.evidenceSummary}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </section>
            ))
          )}
        </div>
      )}

      {/* TAB 4: CAUSAL EVENT IMPACT HISTORY */}
      {overview && activeTab === 'impact' && (
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Strictly Causal Regulatory Event Impact Study (Sector Return vs NEPSE Avg)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Anchors exclusively to the first NEPSE trading session on/after official publication date. Future unelapsed sessions stay marked Pending (zero look-ahead).
              </p>
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              {overview.eventImpacts.length} dated directive(s)
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                  <th className="py-2 px-3 text-left font-medium">Directive / Agency</th>
                  <th className="py-2 px-2.5 text-left font-medium">Pub Date · Session</th>
                  <th className="py-2 px-2.5 text-left font-medium">Sectors</th>
                  <th className="py-2 px-2.5 text-right font-medium">1D Excess</th>
                  <th className="py-2 px-2.5 text-right font-medium">5D Excess</th>
                  <th className="py-2 px-2.5 text-right font-medium">10D Excess</th>
                  <th className="py-2 px-2.5 text-right font-medium">20D Excess</th>
                  <th className="py-2 px-2.5 text-right font-medium">60D Excess</th>
                  <th className="py-2 px-3 text-left font-medium">Verdict</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {overview.eventImpacts.map((ev) => {
                  const hByDay = new Map(ev.horizons.map((h) => [h.horizonDays, h]));
                  return (
                    <tr key={ev.docId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-3 max-w-xs">
                        <div className="font-mono text-[10px] text-slate-400">
                          {ev.agencyName} · {ev.category}
                        </div>
                        <button
                          type="button"
                          onClick={() => inspectDocInFeed(ev.docId)}
                          className="text-left font-medium text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 line-clamp-2"
                        >
                          {ev.title}
                        </button>
                      </td>
                      <td className="py-2.5 px-2.5 font-mono text-[11px] whitespace-nowrap">
                        <div>{ev.publishedDateAd}</div>
                        <div className="text-[10px] text-slate-400">
                          T0: {ev.eventTradingSession || 'No EOD'}
                        </div>
                      </td>
                      <td className="py-2.5 px-2.5 text-[11px] text-slate-600 dark:text-slate-300">
                        {ev.targetSectorGroups.join(', ')}
                      </td>
                      <td className="py-2.5 px-2.5">{horizonCell(hByDay.get(1))}</td>
                      <td className="py-2.5 px-2.5">{horizonCell(hByDay.get(5))}</td>
                      <td className="py-2.5 px-2.5">{horizonCell(hByDay.get(10))}</td>
                      <td className="py-2.5 px-2.5">{horizonCell(hByDay.get(20))}</td>
                      <td className="py-2.5 px-2.5">{horizonCell(hByDay.get(60))}</td>
                      <td className="py-2.5 px-3 text-[11px] font-medium whitespace-nowrap">
                        <span
                          className={
                            ev.reactionVerdict === 'Confirmed Positive Reaction'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : ev.reactionVerdict === 'Confirmed Negative Reaction'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {ev.reactionVerdict}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 5: DEADLINES & CRAWL HEALTH */}
      {overview && activeTab === 'deadlines' && (
        <div className="space-y-5">
          <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Genuine Compliance &amp; Effective-Date Deadline Radar
                </h3>
              </div>
              <span className="text-[11px] font-mono text-slate-400">
                Extracted strictly from official texts (never fabricated)
              </span>
            </div>

            {overview.deadlines.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No explicit BS/AD compliance cutoff dates extracted across currently archived notices.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                      <th className="py-2 px-3 text-left font-medium">Deadline (AD / BS)</th>
                      <th className="py-2 px-2.5 text-right font-medium">Countdown</th>
                      <th className="py-2 px-2.5 text-left font-medium">Agency &amp; Urgency</th>
                      <th className="py-2 px-2.5 text-left font-medium">Document &amp; Action</th>
                      <th className="py-2 px-3 text-left font-medium">Affected Scope</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {overview.deadlines.map((dl) => (
                      <tr key={dl.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2 px-3 font-mono whitespace-nowrap">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {dl.deadlineDateAd}
                          </div>
                          {dl.deadlineDateBs && (
                            <div className="text-[10px] text-slate-400">BS {dl.deadlineDateBs}</div>
                          )}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          <span
                            className={
                              dl.daysRemaining < 0
                                ? 'text-slate-400'
                                : dl.daysRemaining <= 14
                                  ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                  : 'text-amber-600 dark:text-amber-400 font-medium'
                            }
                          >
                            {dl.daysRemaining >= 0
                              ? `${dl.daysRemaining}d left`
                              : `${Math.abs(dl.daysRemaining)}d ago`}
                          </span>
                        </td>
                        <td className="py-2 px-2.5 text-[11px]">
                          <div className="font-semibold">{dl.sourceId.toUpperCase()}</div>
                          <div className="text-slate-500">{dl.urgency}</div>
                        </td>
                        <td className="py-2 px-2.5 max-w-md">
                          <button
                            type="button"
                            onClick={() => inspectDocInFeed(dl.docId)}
                            className="text-left font-medium text-blue-600 dark:text-blue-400 hover:underline line-clamp-1"
                          >
                            {dl.documentTitle}
                          </button>
                          <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                            {dl.evidenceSnippet || dl.actionRequired}
                          </div>
                        </td>
                        <td className="py-2 px-3 text-[11px] text-slate-600 dark:text-slate-300">
                          <div>{dl.affectedSectorGroups.join(', ')}</div>
                          {dl.affectedSymbols.length > 0 && (
                            <div className="font-mono text-[10px] text-slate-400">
                              {dl.affectedSymbols.slice(0, 6).join(', ')}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Daily Run History & Portal Health */}
          <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
              <History className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Automated Collector Run History &amp; Portal Crawl Diagnostics
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                    <th className="py-2 px-3 text-left font-medium">Run Date</th>
                    <th className="py-2 px-2.5 text-left font-medium">Sources</th>
                    <th className="py-2 px-2.5 text-right font-medium">New</th>
                    <th className="py-2 px-2.5 text-right font-medium">Updated</th>
                    <th className="py-2 px-2.5 text-right font-medium">Unchanged</th>
                    <th className="py-2 px-2.5 text-right font-medium">Failed</th>
                    <th className="py-2 px-3 text-right font-medium">Archive Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                  {overview.runHistory.map((run, idx) => (
                    <tr key={`${run.report_date}-${idx}`}>
                      <td className="py-2 px-3">{run.report_date}</td>
                      <td className="py-2 px-2.5 text-slate-600 dark:text-slate-300">
                        {run.sources.map((s) => s.toUpperCase()).join(', ')}
                      </td>
                      <td className="py-2 px-2.5 text-right text-emerald-600 dark:text-emerald-400">
                        {run.new_count}
                      </td>
                      <td className="py-2 px-2.5 text-right text-blue-600 dark:text-blue-400">
                        {run.updated_count}
                      </td>
                      <td className="py-2 px-2.5 text-right text-slate-500">{run.unchanged_count}</td>
                      <td className="py-2 px-2.5 text-right text-rose-600 dark:text-rose-400">
                        {run.failed_count}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold">
                        {run.total_archived_documents}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
