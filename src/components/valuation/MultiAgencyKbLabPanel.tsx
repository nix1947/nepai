import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CandlestickChart,
  Crosshair,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { AnnualReportIntelligencePanel } from './AnnualReportIntelligencePanel';
import { GemDiscoveryPanel } from './GemDiscoveryPanel';
import { KnowledgeBaseAndReportPanel } from './KnowledgeBaseAndReportPanel';
import { ValuationCalculatorPanel } from './ValuationCalculatorPanel';
import type { SymbolInfo } from '../../types/market';
import type {
  GemScreeningResponse,
  PipelineExecutionStatus,
  PostFyMonitorResponse,
  ReportDocumentType,
  ReportSourceCategory,
  ValuationAssumptionsConfig,
  ValuationWorkspaceResponse,
} from '../../types/valuation';

interface MultiAgencyKbLabPanelProps {
  allSymbols: SymbolInfo[];
  initialSymbol?: string | null;
  onInspectSymbol?: (symbol: string) => void;
  onInspectInAnalyzer?: (symbol: string) => void;
}

type ValuationTab =
  | 'valuation'
  | 'intelligence'
  | 'performance'
  | 'gems'
  | 'knowledge_base';

function formatMarketCap(npr: number | null): string {
  if (npr === null || !Number.isFinite(npr) || npr <= 0) return 'Unavailable';
  const cr = npr / 1e7;
  if (cr >= 100) return `Rs ${cr.toLocaleString('en-IN', { maximumFractionDigits: 1 })} Cr`;
  return `Rs ${cr.toFixed(2)} Cr`;
}

function verdictStyle(verdict: ValuationWorkspaceResponse['intelligence']['verdict']): string {
  switch (verdict) {
    case 'Potential Undervalued Opportunity':
      return 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300';
    case 'High-Quality Business at Fair Value':
      return 'border-blue-300 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300';
    case 'Growth Opportunity – Expensive Valuation':
      return 'border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300';
    case 'Potential Value Trap':
      return 'border-orange-300 dark:border-orange-800 bg-orange-50/70 dark:bg-orange-950/30 text-orange-800 dark:text-orange-300';
    case 'High Risk – Avoid Further Consideration':
      return 'border-red-300 dark:border-red-800 bg-red-50/70 dark:bg-red-950/30 text-red-800 dark:text-red-300';
    default:
      return 'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300';
  }
}

export const MultiAgencyKbLabPanel: React.FC<MultiAgencyKbLabPanelProps> = ({
  allSymbols,
  initialSymbol,
  onInspectSymbol,
  onInspectInAnalyzer,
}) => {
  const [selectedSymbol, setSelectedSymbol] = useState<string>(initialSymbol || 'NABIL');
  const [symbolQuery, setSymbolQuery] = useState<string>('');
  const [activeSubTab, setActiveSubTab] = useState<ValuationTab>('valuation');
  const [workspace, setWorkspace] = useState<ValuationWorkspaceResponse | null>(null);
  const [screening, setScreening] = useState<GemScreeningResponse | null>(null);
  const [monitor, setMonitor] = useState<PostFyMonitorResponse | null>(null);
  const [automationStatus, setAutomationStatus] = useState<PipelineExecutionStatus | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState<boolean>(true);
  const [loadingScreener, setLoadingScreener] = useState<boolean>(false);
  const [recalculating, setRecalculating] = useState<boolean>(false);
  const [runningResearch, setRunningResearch] = useState<boolean>(false);
  const [analyzingReport, setAnalyzingReport] = useState<boolean>(false);
  const [runningMonitor, setRunningMonitor] = useState<boolean>(false);
  const [runningAutomation, setRunningAutomation] = useState<boolean>(false);
  const [statusNotice, setStatusNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (initialSymbol) setSelectedSymbol(initialSymbol);
  }, [initialSymbol]);

  const loadWorkspace = useCallback(async (sym: string) => {
    setLoadingWorkspace(true);
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/valuation/workspace/${encodeURIComponent(sym)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Unable to load valuation for ${sym}`);
      setWorkspace(data as ValuationWorkspaceResponse);
    } catch (err) {
      setWorkspace(null);
      setStatusNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : `Failed to load ${sym}`,
      });
    } finally {
      setLoadingWorkspace(false);
    }
  }, []);

  const loadScreenerAndMonitor = useCallback(async () => {
    setLoadingScreener(true);
    try {
      const [scrRes, monRes, autoRes] = await Promise.all([
        fetch('/api/valuation/screener'),
        fetch('/api/valuation/monitor'),
        fetch('/api/valuation/automation/status'),
      ]);
      if (scrRes.ok) setScreening(await scrRes.json());
      if (monRes.ok) setMonitor(await monRes.json());
      if (autoRes.ok) setAutomationStatus(await autoRes.json());
    } catch {
      // non-fatal
    } finally {
      setLoadingScreener(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace(selectedSymbol);
  }, [selectedSymbol, loadWorkspace]);

  useEffect(() => {
    void loadScreenerAndMonitor();
  }, [loadScreenerAndMonitor]);

  const symbolOptions = useMemo(() => {
    const q = symbolQuery.trim().toLowerCase();
    const base =
      screening?.items?.map((i) => ({ symbol: i.symbol, name: i.companyName })) ??
      allSymbols.map((s) => ({ symbol: s.symbol, name: s.name }));
    const seen = new Set<string>();
    const deduped = base.filter((b) => {
      if (seen.has(b.symbol)) return false;
      seen.add(b.symbol);
      return true;
    });
    if (!q) return deduped;
    return deduped.filter(
      (s) => s.symbol.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)
    );
  }, [screening, allSymbols, symbolQuery]);

  const handleRecalculate = async (assumptions: ValuationAssumptionsConfig) => {
    setRecalculating(true);
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/valuation/company/${encodeURIComponent(selectedSymbol)}/calculate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assumptions }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Recalculation failed');
      setWorkspace(data as ValuationWorkspaceResponse);
      setStatusNotice({ kind: 'ok', text: `Recalculated intrinsic scenarios for ${selectedSymbol}.` });
    } catch (err) {
      setStatusNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Recalculation error',
      });
    } finally {
      setRecalculating(false);
    }
  };

  const handleRunGeminiResearch = async () => {
    setRunningResearch(true);
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/valuation/company/${encodeURIComponent(selectedSymbol)}/research`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gemini research failed');
      setWorkspace(data as ValuationWorkspaceResponse);
      await loadScreenerAndMonitor();
      setStatusNotice({
        kind: 'ok',
        text: `Completed Gemini grounded intelligence & updated financial/${selectedSymbol}/.`,
      });
    } catch (err) {
      setStatusNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Gemini research error',
      });
    } finally {
      setRunningResearch(false);
    }
  };

  const handleAnalyzeReport = async (payload: {
    fiscalYear: string;
    documentType: ReportDocumentType;
    sourceCategory: ReportSourceCategory;
    sourceUrl?: string;
    publicationDate?: string;
    agmDate?: string;
    fileName?: string;
    fileBase64Pdf?: string;
    rawText?: string;
    force?: boolean;
  }) => {
    setAnalyzingReport(true);
    setStatusNotice(null);
    try {
      const res = await fetch(
        `/api/valuation/company/${encodeURIComponent(selectedSymbol)}/analyze-report`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Report analysis failed');
      if (data.workspace) setWorkspace(data.workspace as ValuationWorkspaceResponse);
      await loadScreenerAndMonitor();
      setStatusNotice({
        kind: 'ok',
        text: data.skippedDuplicate
          ? `Report already processed (SHA-256 deduplicated) for ${selectedSymbol}.`
          : `Analyzed ${payload.documentType} (${payload.fiscalYear}) and updated cumulative KB & What Changed My Mind.`,
      });
    } catch (err) {
      setStatusNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Report ingestion failed',
      });
    } finally {
      setAnalyzingReport(false);
    }
  };

  const handleRebuildIndex = async () => {
    setLoadingScreener(true);
    setStatusNotice(null);
    try {
      const res = await fetch('/api/valuation/knowledge-base/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seedTopN: 30 }),
      });
      if (!res.ok) throw new Error('Index rebuild failed');
      await loadScreenerAndMonitor();
      setStatusNotice({ kind: 'ok', text: 'Rebuilt financial/index/ registries from verified Vault & KB.' });
    } catch (err) {
      setStatusNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Rebuild error',
      });
    } finally {
      setLoadingScreener(false);
    }
  };

  const handleRunMonitor = async (runGemini: boolean) => {
    setRunningMonitor(true);
    setStatusNotice(null);
    try {
      const res = await fetch('/api/valuation/monitor/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runGeminiForDue: runGemini, limit: 5 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Monitor cycle failed');
      setMonitor(data as PostFyMonitorResponse);
      await loadScreenerAndMonitor();
      setStatusNotice({
        kind: 'ok',
        text: `Post-FY Monitor cycle finished (${data.summary?.upToDate ?? 0} up-to-date).`,
      });
    } catch (err) {
      setStatusNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Monitor failed',
      });
    } finally {
      setRunningMonitor(false);
    }
  };

  const handleRunGather = async (opts: { scope: 'all' | 'company'; symbol?: string }) => {
    setRunningAutomation(true);
    setStatusNotice(null);
    try {
      const res = await fetch('/api/valuation/automation/run-gather', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Weekly gathering run failed');
      setAutomationStatus(data as PipelineExecutionStatus);
      setStatusNotice({
        kind: 'ok',
        text: data.weeklyGathering?.summaryNotes || 'Weekly staging discovery finished.',
      });
    } catch (err) {
      setStatusNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Gathering run failed',
      });
    } finally {
      setRunningAutomation(false);
    }
  };

  const handleRunDistill = async (opts: {
    scope: 'only_new' | 'company' | 'full_historical';
    symbol?: string;
  }) => {
    setRunningAutomation(true);
    setStatusNotice(null);
    try {
      const res = await fetch('/api/valuation/automation/run-distill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Distillation run failed');
      setAutomationStatus(data as PipelineExecutionStatus);
      await Promise.all([loadWorkspace(selectedSymbol), loadScreenerAndMonitor()]);
      setStatusNotice({
        kind: 'ok',
        text: data.dailyDistillation?.summaryNotes || 'Daily knowledge distillation finished.',
      });
    } catch (err) {
      setStatusNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Distillation run failed',
      });
    } finally {
      setRunningAutomation(false);
    }
  };

  const handleUpdateNotifications = async (settings: {
    notifyCriticalRisks?: boolean;
    notifyMajorDiscoveries?: boolean;
  }) => {
    try {
      const res = await fetch('/api/valuation/automation/notifications', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      if (res.ok) setAutomationStatus(await res.json());
    } catch {
      // non-fatal
    }
  };

  const handleAcknowledgeAlert = async (alertId: string) => {
    try {
      const res = await fetch(
        `/api/valuation/automation/alerts/${encodeURIComponent(alertId)}/acknowledge`,
        { method: 'POST' }
      );
      if (res.ok) setAutomationStatus(await res.json());
    } catch {
      // non-fatal
    }
  };

  const unacknowledgedAlerts = useMemo(
    () => (automationStatus?.alerts ?? []).filter((a) => !a.acknowledged),
    [automationStatus]
  );

  const pillarList = workspace
    ? [
        { label: 'Business Quality', score: workspace.scores.businessQuality },
        { label: 'Financial Strength', score: workspace.scores.financialStrength },
        { label: 'Management Quality', score: workspace.scores.managementQuality },
        { label: 'Corporate Governance', score: workspace.scores.corporateGovernance },
        { label: 'Growth Potential', score: workspace.scores.growthPotential },
        { label: 'Competitive Advantage', score: workspace.scores.competitiveAdvantage },
        { label: 'Risk Control', score: workspace.scores.riskExposure },
        { label: 'Valuation Attractiveness', score: workspace.scores.valuationAttractiveness },
      ]
    : [];

  return (
    <div className="space-y-6">
      {/* Top Security Selector & Cross-Navigation */}
      <div className="flex flex-wrap items-end justify-between gap-4 border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
          <div className="relative w-44">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={symbolQuery}
              onChange={(e) => {
                const v = e.target.value;
                setSymbolQuery(v);
                const q = v.trim().toLowerCase();
                if (q) {
                  const exact = symbolOptions.find((s) => s.symbol.toLowerCase() === q);
                  if (exact) setSelectedSymbol(exact.symbol);
                }
              }}
              placeholder="Filter ticker (NABIL)…"
              className="w-full pl-8 pr-2.5 py-2 text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>

          <select
            value={selectedSymbol}
            onChange={(e) => setSelectedSymbol(e.target.value)}
            className="min-w-[220px] max-w-sm px-3 py-2 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            {symbolOptions.map((s) => (
              <option key={s.symbol} value={s.symbol}>
                {s.symbol} {s.name ? `— ${s.name}` : ''}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void loadWorkspace(selectedSymbol)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingWorkspace ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onInspectSymbol && (
            <button
              type="button"
              onClick={() => onInspectSymbol(selectedSymbol)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <CandlestickChart className="w-3.5 h-3.5" />
              <span>Stock Explorer</span>
            </button>
          )}
          {onInspectInAnalyzer && (
            <button
              type="button"
              onClick={() => onInspectInAnalyzer(selectedSymbol)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>Auto Analyzer</span>
            </button>
          )}
        </div>
      </div>

      {statusNotice && (
        <div
          className={`px-4 py-2.5 rounded-md border text-xs flex items-center justify-between gap-3 ${
            statusNotice.kind === 'err'
              ? 'border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
              : 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span>{statusNotice.text}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="text-current opacity-75 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {unacknowledgedAlerts.length > 0 && (
        <div className="border border-amber-200 dark:border-amber-900 rounded-md bg-amber-50/70 dark:bg-amber-950/20 p-3 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs font-semibold text-amber-900 dark:text-amber-200">
            <span>
              Pipeline Alerts ({unacknowledgedAlerts.length} new critical risk / investment discovery notification(s))
            </span>
            <button
              type="button"
              onClick={() => setActiveSubTab('knowledge_base')}
              className="text-[11px] font-medium underline"
            >
              Manage Notification Settings
            </button>
          </div>
          {unacknowledgedAlerts.slice(0, 3).map((al) => (
            <div
              key={al.id}
              className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-800 dark:text-slate-200 pt-1 border-t border-amber-200/60 dark:border-amber-900/50"
            >
              <div className="min-w-0">
                <button
                  type="button"
                  onClick={() => setSelectedSymbol(al.symbol)}
                  className="font-mono font-bold text-blue-700 dark:text-blue-400 hover:underline mr-1.5"
                >
                  {al.symbol}
                </button>
                <span className="font-semibold">{al.title}</span> — {al.summary}
              </div>
              <button
                type="button"
                onClick={() => void handleAcknowledgeAlert(al.id)}
                className="px-2 py-0.5 text-[11px] rounded border border-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/40 shrink-0"
              >
                Acknowledge
              </button>
            </div>
          ))}
        </div>
      )}

      {loadingWorkspace ? (
        <div className="space-y-4">
          <div className="h-28 rounded-md bg-slate-200 dark:bg-slate-800 animate-pulse" />
          <div className="h-64 rounded-md bg-slate-200 dark:bg-slate-800 animate-pulse" />
        </div>
      ) : !workspace ? (
        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-6 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            No fundamental statement ledger available for {selectedSymbol} yet
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Select an equity from the Gem Discovery Screener tab or scrape ShareSansar quarterly reports in Fundamental Screener first.
          </p>
          <button
            type="button"
            onClick={() => setActiveSubTab('gems')}
            className="px-3.5 py-2 text-xs font-medium rounded bg-blue-600 text-white"
          >
            Browse Undervalued Gem Screener
          </button>
        </div>
      ) : (
        <>
          {/* Company Overview + Verdict Banner */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-baseline gap-2.5">
                  <h2 className="text-xl font-bold font-mono text-slate-900 dark:text-slate-100">
                    {workspace.symbol}
                  </h2>
                  <span className="text-base font-semibold text-slate-700 dark:text-slate-200">
                    {workspace.companyName}
                  </span>
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {workspace.sector} ({workspace.sectorGroup}) · Latest FY: {workspace.latestAvailableFy || 'Unavailable'} · Market Price:{' '}
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                    {workspace.latestMarketPrice !== null ? `Rs ${workspace.latestMarketPrice.toFixed(1)}` : 'Unavailable'}
                  </span>{' '}
                  · Market Cap:{' '}
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                    {formatMarketCap(workspace.marketCapNpr)}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  Report Published: {workspace.latestReportPublicationDate || 'Not disclosed'} · AGM Date:{' '}
                  {workspace.lastAgmDate || 'Not disclosed'} · Last KB Update:{' '}
                  {workspace.lastAnalysisUpdate.slice(0, 10)}
                </div>
              </div>

              <div className="flex flex-wrap items-stretch gap-3">
                <div className="border border-slate-200 dark:border-slate-800 rounded-md px-4 py-2.5 text-right">
                  <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Intelligence Score
                  </div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {workspace.scores.overallScore.toFixed(1)}
                    <span className="text-xs font-normal text-slate-400"> / 100</span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    Completeness {workspace.scores.dataCompletenessPct.toFixed(0)}%
                  </div>
                </div>

                <div
                  className={`border rounded-md px-4 py-2.5 max-w-xs flex flex-col justify-center ${verdictStyle(
                    workspace.intelligence.verdict
                  )}`}
                >
                  <div className="text-[10px] uppercase tracking-wider font-semibold opacity-80">
                    Research Verdict
                  </div>
                  <div className="text-xs font-bold leading-snug mt-0.5">
                    {workspace.intelligence.verdict}
                  </div>
                </div>
              </div>
            </div>

            {/* 8-Pillar Investment Intelligence Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              {pillarList.map((p) => (
                <div
                  key={p.label}
                  className="border border-slate-100 dark:border-slate-800 rounded px-2.5 py-2 bg-slate-50/70 dark:bg-slate-950/40"
                >
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                    {p.label}
                  </div>
                  <div
                    className={`mt-0.5 text-sm font-bold font-mono tabular-nums ${
                      p.score >= 70
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : p.score >= 50
                          ? 'text-slate-900 dark:text-slate-100'
                          : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {p.score.toFixed(0)}
                  </div>
                </div>
              ))}
            </div>

            {workspace.scores.safeguardsTriggered.length > 0 && (
              <div className="border border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/20 rounded px-3 py-2 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">Scoring Safeguards Active:</span>{' '}
                  {workspace.scores.safeguardsTriggered.join(' ')}
                </div>
              </div>
            )}
          </div>

          {/* Sub-Tab Selector */}
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-2">
            {[
              { id: 'valuation' as const, label: 'Multi-Method Valuation' },
              {
                id: 'intelligence' as const,
                label: `Annual Report Intelligence (${workspace.intelligence.redFlags.length} Flags)`,
              },
              {
                id: 'performance' as const,
                label: `Multi-Year Performance (${workspace.performanceHistory.length})`,
              },
              {
                id: 'gems' as const,
                label: `Gem & Value Trap Screener (${screening?.gemsCount ?? 0})`,
              },
              {
                id: 'knowledge_base' as const,
                label: `Knowledge Base & Ingestion (${workspace.kbFiles.length})`,
              },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveSubTab(tab.id)}
                className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeSubTab === tab.id
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Active Sub-Tab Body */}
          {activeSubTab === 'valuation' && (
            <ValuationCalculatorPanel
              symbol={workspace.symbol}
              valuation={workspace.valuation}
              sectorBenchmark={workspace.sectorBenchmark}
              recalculating={recalculating}
              onRecalculate={handleRecalculate}
              onReset={() => loadWorkspace(workspace.symbol)}
            />
          )}

          {activeSubTab === 'intelligence' && (
            <AnnualReportIntelligencePanel intelligence={workspace.intelligence} />
          )}

          {activeSubTab === 'performance' && (
            <div className="space-y-4">
              <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>Trend Direction &amp; Quality Summary</span>
                </h3>
                <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4">
                  {workspace.trendDirectionSummary.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-sans bg-slate-50/70 dark:bg-slate-950/40">
                      <th className="px-3 py-2 text-left font-medium">Period</th>
                      <th className="px-3 py-2 text-right font-medium">Revenue (Cr)</th>
                      <th className="px-3 py-2 text-right font-medium">Net Profit (Cr)</th>
                      <th className="px-3 py-2 text-right font-medium">EPS (Rs)</th>
                      <th className="px-3 py-2 text-right font-medium">YoY EPS</th>
                      <th className="px-3 py-2 text-right font-medium">BVPS</th>
                      <th className="px-3 py-2 text-right font-medium">ROE %</th>
                      <th className="px-3 py-2 text-right font-medium">Net Margin</th>
                      <th className="px-3 py-2 text-right font-medium">OCF / FCF (Cr)</th>
                      <th className="px-3 py-2 text-right font-medium">D/E · NPL · CAR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {workspace.performanceHistory.map((row) => (
                      <tr key={row.periodLabel}>
                        <td className="px-3 py-2 font-sans">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {row.periodLabel}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {row.dataSource} · {row.validationStatus}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right">
                          {row.revenueCr !== null ? row.revenueCr.toFixed(2) : 'N/A'}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {row.netProfitCr !== null ? row.netProfitCr.toFixed(2) : 'N/A'}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold">
                          {row.eps !== null ? row.eps.toFixed(2) : 'N/A'}
                        </td>
                        <td
                          className={`px-3 py-2 text-right ${
                            row.epsYoyPct === null
                              ? 'text-slate-400'
                              : row.epsYoyPct >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {row.epsYoyPct !== null
                            ? `${row.epsYoyPct >= 0 ? '+' : ''}${row.epsYoyPct.toFixed(1)}%`
                            : 'N/A'}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {row.bvps !== null ? row.bvps.toFixed(2) : 'N/A'}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {row.roePct !== null ? `${row.roePct.toFixed(2)}%` : 'N/A'}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {row.netMarginPct !== null ? `${row.netMarginPct.toFixed(2)}%` : 'N/A'}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {row.ocfCr !== null ? `${row.ocfCr.toFixed(1)}` : 'N/A'} /{' '}
                          {row.fcfCr !== null ? `${row.fcfCr.toFixed(1)}` : 'N/A'}
                        </td>
                        <td className="px-3 py-2 text-right text-[11px]">
                          {row.debtToEquity !== null ? `D/E ${row.debtToEquity.toFixed(2)}x` : ''}
                          {row.nplPct !== null ? `NPL ${row.nplPct.toFixed(2)}%` : ''}
                          {row.carPct !== null ? ` · CAR ${row.carPct.toFixed(1)}%` : ''}
                          {row.debtToEquity === null && row.nplPct === null && row.carPct === null
                            ? 'N/A'
                            : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {workspace.valuationHistory.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                    Valuation History Snapshots
                  </h4>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs font-mono">
                    {workspace.valuationHistory.map((h, i) => (
                      <div key={i} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          {h.date} · {h.fiscalYear} · Verdict: {h.verdict}
                        </span>
                        <span>
                          LTP {h.marketPrice !== null ? `Rs ${h.marketPrice}` : 'N/A'} · Base IV{' '}
                          {h.intrinsicValueBase !== null ? `Rs ${h.intrinsicValueBase}` : 'N/A'} · MoS{' '}
                          {h.marginOfSafetyPct !== null ? `${h.marginOfSafetyPct}%` : 'N/A'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeSubTab === 'gems' && (
            <GemDiscoveryPanel
              screening={screening}
              loading={loadingScreener}
              onSelectSymbol={(sym) => {
                setSelectedSymbol(sym);
                setActiveSubTab('valuation');
              }}
              onInspectInAnalyzer={onInspectInAnalyzer}
              onRefreshScreener={handleRebuildIndex}
              onScreeningUpdated={(next) => setScreening(next)}
            />
          )}

          {activeSubTab === 'knowledge_base' && (
            <KnowledgeBaseAndReportPanel
              symbol={workspace.symbol}
              metadata={workspace.metadata}
              kbFiles={workspace.kbFiles}
              reports={workspace.reports}
              monitor={monitor}
              automationStatus={automationStatus}
              runningResearch={runningResearch}
              analyzingReport={analyzingReport}
              runningMonitor={runningMonitor}
              runningAutomation={runningAutomation}
              onRunGeminiResearch={handleRunGeminiResearch}
              onAnalyzeReport={handleAnalyzeReport}
              onRunMonitor={handleRunMonitor}
              onRunGather={handleRunGather}
              onRunDistill={handleRunDistill}
              onUpdateNotifications={handleUpdateNotifications}
              onAcknowledgeAlert={handleAcknowledgeAlert}
            />
          )}
        </>
      )}

      <footer className="text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-200 dark:border-slate-800">
        Independent fundamental research &amp; valuation workbench. Quantitative signals and AI report interpretations are strictly separated from verified exchange disclosures and do not constitute investment advice.
      </footer>
    </div>
  );
};
