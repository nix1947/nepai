import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Database,
  Play,
  Radar,
  RefreshCw,
  Search,
  Server,
} from 'lucide-react';
import type {
  Phase5ArchiveDashboardResponse,
  Phase5SourcePortal,
} from '../types/phase5';

interface CompanyArchiveDashboardViewProps {
  onInspectSymbol: (symbol: string) => void;
  onInspectInScreener: (symbol: string) => void;
}

type ActiveSection = 'overview' | 'radar' | 'coverage' | 'unmatched' | 'runs';

export const CompanyArchiveDashboardView: React.FC<CompanyArchiveDashboardViewProps> = ({
  onInspectSymbol,
  onInspectInScreener,
}) => {
  const [data, setData] = useState<Phase5ArchiveDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<ActiveSection>('overview');
  const [runningHarvest, setRunningHarvest] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [coverageQuery, setCoverageQuery] = useState('');
  const [selectedPortals, setSelectedPortals] = useState<Phase5SourcePortal[]>([
    'sharesansar',
    'merolagani',
    'nepsealpha',
  ]);
  const [targetSymbolInput, setTargetSymbolInput] = useState('');
  const [resolveInputs, setResolveInputs] = useState<Record<string, string>>({});

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/phase5/dashboard');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setData(body as Phase5ArchiveDashboardResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Phase 5 archive dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const triggerHarvest = async (mode: 'incremental' | 'backfill' | 'retry_failed' | 'targeted') => {
    setRunningHarvest(true);
    setActionMessage(null);
    try {
      const symbols = targetSymbolInput
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const res = await fetch('/api/phase5/harvest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          sources: selectedPortals,
          symbols: symbols.length > 0 ? symbols : undefined,
          maxCompanies: mode === 'backfill' ? 15 : 8,
          maxPagesPerSection: mode === 'backfill' ? 4 : 2,
          force: mode === 'retry_failed',
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Archive collection failed');
      const r = body.run;
      setActionMessage(
        `${mode.toUpperCase()} completed (${r.status}): discovered ${r.documentsDiscovered}, archived ${r.documentsArchived}, updated ${r.documentsUpdated}, skipped unchanged ${r.documentsSkippedUnchanged}, unmatched ${r.unmatchedQueued}.`
      );
      await loadDashboard();
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Collection request failed');
    } finally {
      setRunningHarvest(false);
    }
  };

  const handleResolveQueue = async (queueId: string, action: 'resolved' | 'ignored') => {
    const sym = resolveInputs[queueId]?.trim().toUpperCase() || '';
    if (action === 'resolved' && !sym) {
      setActionMessage('Enter a valid NEPSE ticker symbol before resolving.');
      return;
    }
    try {
      const res = await fetch(`/api/phase5/unmatched/${encodeURIComponent(queueId)}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          symbol: action === 'resolved' ? sym : undefined,
          saveAlias: true,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Failed to update queue item');
      setActionMessage(
        action === 'resolved'
          ? `Resolved item to ${sym} and saved alias mapping.`
          : 'Marked unmatched item as ignored.'
      );
      await loadDashboard();
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Queue resolution failed');
    }
  };

  const togglePortal = (portal: Phase5SourcePortal) => {
    setSelectedPortals((prev) =>
      prev.includes(portal)
        ? prev.length > 1
          ? prev.filter((p) => p !== portal)
          : prev
        : [...prev, portal]
    );
  };

  const filteredCoverage = useMemo(() => {
    if (!data) return [];
    const q = coverageQuery.trim().toLowerCase();
    const list = data.companiesCoverage;
    const filtered = !q
      ? list
      : list.filter(
          (c) =>
            c.symbol.toLowerCase().includes(q) ||
            c.companyName.toLowerCase().includes(q) ||
            c.sector.toLowerCase().includes(q)
        );
    return [...filtered].sort(
      (a, b) => b.documentCount + b.financialPeriodsCount - (a.documentCount + a.financialPeriodsCount)
    );
  }, [data, coverageQuery]);

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-72 animate-pulse bg-slate-200 dark:bg-slate-800 rounded" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse bg-slate-200 dark:bg-slate-800 rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-6 space-y-3">
        <div className="text-sm font-semibold text-rose-800 dark:text-rose-200">
          Archive &amp; Monitoring Dashboard Error
        </div>
        <p className="text-xs text-rose-700 dark:text-rose-300">{error}</p>
        <button
          type="button"
          onClick={() => void loadDashboard()}
          className="px-4 py-2 text-xs font-medium rounded-md bg-rose-700 text-white hover:bg-rose-800"
        >
          Retry Load
        </button>
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-medium text-blue-700 dark:text-blue-400">
              NepseAlpha · ShareSansar · MeroLagani
            </span>
            <span aria-hidden="true">·</span>
            <span>{data.monitoringSchedule.nextRunsDescription}</span>
          </div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            Company Intelligence Archive &amp; Monitoring Console
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            Store: {data.sqliteDbPath}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void triggerHarvest('incremental')}
            disabled={runningHarvest}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningHarvest ? 'animate-spin' : ''}`} />
            <span>{runningHarvest ? 'Collecting…' : 'Run Incremental Sync'}</span>
          </button>
          <button
            type="button"
            onClick={() => void triggerHarvest('backfill')}
            disabled={runningHarvest}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Resume Historical Backfill</span>
          </button>
          <button
            type="button"
            onClick={() => void loadDashboard()}
            className="px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            Refresh View
          </button>
        </div>
      </div>

      {actionMessage && (
        <div className="rounded-md border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 px-4 py-2.5 text-xs text-blue-800 dark:text-blue-200 flex items-center justify-between gap-4">
          <span>{actionMessage}</span>
          <button
            type="button"
            onClick={() => setActionMessage(null)}
            className="text-current opacity-70 hover:opacity-100 whitespace-nowrap"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
        {[
          { label: 'Companies Tracked', value: data.totals.companiesTracked },
          { label: 'Docs Archived', value: data.totals.totalSourceDocuments },
          { label: 'Immutable Versions', value: data.totals.totalDocumentVersions },
          { label: 'Financial Filings', value: data.totals.totalFinancialStatements },
          { label: 'News & Actions', value: data.totals.totalNewsItems + data.totals.totalCorporateActions },
          { label: 'Pending Review', value: data.totals.pendingUnmatchedCount },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4"
          >
            <div className="text-[11px] text-slate-500 dark:text-slate-400">{kpi.label}</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {kpi.value.toLocaleString()}
            </div>
          </div>
        ))}
      </div>

      {/* Portal Selection + Targeted Controls */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="font-semibold text-slate-700 dark:text-slate-300">Active Portals:</span>
          {(['sharesansar', 'merolagani', 'nepsealpha'] as Phase5SourcePortal[]).map((portal) => (
            <label key={portal} className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedPortals.includes(portal)}
                onChange={() => togglePortal(portal)}
                className="rounded border-slate-300 text-blue-600"
              />
              <span className="capitalize text-slate-700 dark:text-slate-300">{portal}</span>
            </label>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={targetSymbolInput}
            onChange={(e) => setTargetSymbolInput(e.target.value)}
            placeholder="Optional symbols (e.g. NABIL,SHPC)"
            className="px-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 w-60"
          />
          <button
            type="button"
            onClick={() => void triggerHarvest('targeted')}
            disabled={runningHarvest}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            Run Targeted
          </button>
          <button
            type="button"
            onClick={() => void triggerHarvest('retry_failed')}
            disabled={runningHarvest}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            Retry Failed
          </button>
        </div>
      </div>

      {/* Section Switcher */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg w-fit">
        {(
          [
            { id: 'overview', label: 'Source Health & Monitoring', icon: Server },
            { id: 'radar', label: `Change Radar (${data.radarHighlights.length})`, icon: Radar },
            { id: 'coverage', label: `Company Coverage (${data.companiesCoverage.length})`, icon: Database },
            { id: 'unmatched', label: `Unmatched Queue (${data.unmatchedQueue.length})`, icon: AlertTriangle },
            { id: 'runs', label: `Collection Runs (${data.recentRuns.length})`, icon: Archive },
          ] as Array<{ id: ActiveSection; label: string; icon: React.ComponentType<{ className?: string }> }>
        ).map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSection(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                section === tab.id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB: SOURCE HEALTH */}
      {section === 'overview' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {data.sourceHealth.map((src) => (
            <div
              key={src.sourcePortal}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold capitalize text-slate-900 dark:text-slate-100">
                  {src.sourcePortal}
                </div>
                <span
                  className={`text-xs font-medium ${
                    src.status === 'Healthy'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : src.status === 'Blocked'
                        ? 'text-rose-700 dark:text-rose-400'
                        : src.status === 'Degraded'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-500'
                  }`}
                >
                  {src.status}
                </span>
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">{src.baseUrl}</div>
              <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <span className="text-slate-500 block">Archived Docs</span>
                  <span className="font-mono font-semibold tabular-nums">{src.totalDocuments}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Failures</span>
                  <span className="font-mono font-semibold tabular-nums">{src.totalFailures}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Last Run</span>
                  <span className="font-mono text-[11px] tabular-nums">
                    {src.lastRunAt ? src.lastRunAt.slice(0, 16).replace('T', ' ') : 'Never'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">HTTP Status</span>
                  <span className="font-mono tabular-nums">{src.lastHttpStatus ?? '—'}</span>
                </div>
              </div>
              {src.lastError && (
                <div className="text-[11px] text-amber-700 dark:text-amber-400 pt-1">
                  Note: {src.lastError}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* TAB: UNIVERSE CHANGE RADAR */}
      {section === 'radar' && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
          {data.radarHighlights.length === 0 ? (
            <div className="p-6 text-xs text-slate-500 text-center">
              No Change Radar signals detected across indexed companies yet.
            </div>
          ) : (
            data.radarHighlights.map((item) => (
              <div key={item.id} className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{item.category}</span>
                    <span> · {item.sectorGroup} · {item.urgency}</span>
                    <span className="font-mono"> · Importance {item.importanceScore}</span>
                  </div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{item.headline}</div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{item.summary}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onInspectInScreener(item.symbol)}
                    className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    Fundamentals
                  </button>
                  <button
                    type="button"
                    onClick={() => onInspectSymbol(item.symbol)}
                    className="px-3 py-1.5 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 whitespace-nowrap"
                  >
                    Explorer
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB: COMPANY COVERAGE */}
      {section === 'coverage' && (
        <div className="space-y-3">
          <div className="relative max-w-sm">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={coverageQuery}
              onChange={(e) => setCoverageQuery(e.target.value)}
              placeholder="Filter ticker, company, or sector…"
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 font-medium">Ticker</th>
                  <th className="py-2.5 px-3 font-medium">Company &amp; Sector</th>
                  <th className="py-2.5 px-3 font-medium text-right">ShareSansar</th>
                  <th className="py-2.5 px-3 font-medium text-right">MeroLagani</th>
                  <th className="py-2.5 px-3 font-medium text-right">NepseAlpha</th>
                  <th className="py-2.5 px-3 font-medium text-right">Statements</th>
                  <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                  <th className="py-2.5 px-3 font-medium">Date Span</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredCoverage.slice(0, 100).map((c) => (
                  <tr key={c.symbol} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2 px-3 font-mono font-semibold text-blue-700 dark:text-blue-400">
                      <button
                        type="button"
                        onClick={() => onInspectInScreener(c.symbol)}
                        className="hover:underline"
                      >
                        {c.symbol}
                      </button>
                    </td>
                    <td className="py-2 px-3">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{c.companyName}</div>
                      <div className="text-[11px] text-slate-500">{c.sector}</div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{c.sourceCoverage.sharesansar}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{c.sourceCoverage.merolagani}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{c.sourceCoverage.nepsealpha}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{c.financialPeriodsCount}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{c.corporateActionsCount}</td>
                    <td className="py-2 px-3 font-mono tabular-nums text-[11px] text-slate-500">
                      {c.earliestRecordDate || '—'} → {c.latestRecordDate || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: UNMATCHED REVIEW QUEUE */}
      {section === 'unmatched' && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
          {data.unmatchedQueue.length === 0 ? (
            <div className="p-6 text-xs text-slate-500 text-center flex items-center justify-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>Unmatched entity queue is empty.</span>
            </div>
          ) : (
            data.unmatchedQueue.map((u) => (
              <div key={u.queueId} className="p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    {u.sourcePortal} · {u.category} · {u.publishedDateAd || 'Undated'}
                  </span>
                  <span>{u.reason}</span>
                </div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{u.title}</div>
                <p className="text-xs text-slate-600 dark:text-slate-300">{u.excerpt.slice(0, 260)}</p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {u.candidateSymbols.slice(0, 3).map((cand) => (
                    <button
                      key={cand.symbol}
                      type="button"
                      onClick={() =>
                        setResolveInputs((prev) => ({ ...prev, [u.queueId]: cand.symbol }))
                      }
                      className="px-2.5 py-1 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Suggest {cand.symbol} ({cand.score}%)
                    </button>
                  ))}
                  <input
                    type="text"
                    value={resolveInputs[u.queueId] || ''}
                    onChange={(e) =>
                      setResolveInputs((prev) => ({ ...prev, [u.queueId]: e.target.value }))
                    }
                    placeholder="Ticker"
                    className="px-2.5 py-1 text-xs font-mono rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 w-24"
                  />
                  <button
                    type="button"
                    onClick={() => void handleResolveQueue(u.queueId, 'resolved')}
                    className="px-3 py-1 text-xs font-medium rounded bg-blue-600 text-white hover:bg-blue-700"
                  >
                    Attach &amp; Save Alias
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResolveQueue(u.queueId, 'ignored')}
                    className="px-3 py-1 text-xs rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Ignore
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB: COLLECTION RUN HISTORY */}
      {section === 'runs' && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3 font-medium">Started</th>
                <th className="py-2.5 px-3 font-medium">Mode / Trigger</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 px-3 font-medium text-right">Discovered</th>
                <th className="py-2.5 px-3 font-medium text-right">Archived</th>
                <th className="py-2.5 px-3 font-medium text-right">Updated</th>
                <th className="py-2.5 px-3 font-medium text-right">Unmatched</th>
                <th className="py-2.5 px-3 font-medium text-right">Failures</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.recentRuns.map((r) => (
                <tr key={r.runId}>
                  <td className="py-2 px-3 font-mono tabular-nums text-[11px]">
                    {r.startedAt.slice(0, 19).replace('T', ' ')}
                  </td>
                  <td className="py-2 px-3">
                    {r.mode} · {r.trigger}
                  </td>
                  <td className="py-2 px-3 font-medium">{r.status}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{r.documentsDiscovered}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{r.documentsArchived}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{r.documentsUpdated}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{r.unmatchedQueued}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{r.failuresCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
