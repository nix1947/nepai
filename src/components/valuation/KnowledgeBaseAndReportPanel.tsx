import React, { useEffect, useState } from 'react';
import {
  Bell,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  FileText,
  FolderOpen,
  History,
  Play,
  RefreshCw,
  Search,
  Upload,
} from 'lucide-react';
import type {
  KnowledgeBaseCompanyMetadata,
  KnowledgeBaseFileItem,
  PipelineExecutionStatus,
  PostFyMonitorResponse,
  ReportDocumentType,
  ReportRegistryEntry,
  ReportSourceCategory,
} from '../../types/valuation';

interface KnowledgeBaseAndReportPanelProps {
  symbol: string;
  metadata: KnowledgeBaseCompanyMetadata;
  kbFiles: KnowledgeBaseFileItem[];
  reports: ReportRegistryEntry[];
  monitor: PostFyMonitorResponse | null;
  automationStatus: PipelineExecutionStatus | null;
  runningResearch: boolean;
  analyzingReport: boolean;
  runningMonitor: boolean;
  runningAutomation: boolean;
  onRunGeminiResearch: () => Promise<void>;
  onAnalyzeReport: (payload: {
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
  }) => Promise<void>;
  onRunMonitor: (runGemini: boolean) => Promise<void>;
  onRunGather: (opts: { scope: 'all' | 'company'; symbol?: string }) => Promise<void>;
  onRunDistill: (opts: {
    scope: 'only_new' | 'company' | 'full_historical';
    symbol?: string;
  }) => Promise<void>;
  onUpdateNotifications: (settings: {
    notifyCriticalRisks?: boolean;
    notifyMajorDiscoveries?: boolean;
  }) => Promise<void>;
  onAcknowledgeAlert: (alertId: string) => Promise<void>;
}

function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const KnowledgeBaseAndReportPanel: React.FC<KnowledgeBaseAndReportPanelProps> = ({
  symbol,
  metadata,
  kbFiles,
  reports,
  monitor,
  automationStatus,
  runningResearch,
  analyzingReport,
  runningMonitor,
  runningAutomation,
  onRunGeminiResearch,
  onAnalyzeReport,
  onRunMonitor,
  onRunGather,
  onRunDistill,
  onUpdateNotifications,
  onAcknowledgeAlert,
}) => {
  const [selectedFile, setSelectedFile] = useState<string>(
    kbFiles.find((f) => f.relativePath.includes('investment_thesis.md'))?.relativePath ||
      kbFiles[0]?.relativePath ||
      ''
  );
  const [fileContent, setFileContent] = useState<string>('');
  const [loadingFile, setLoadingFile] = useState<boolean>(false);

  // Report Ingestion state
  const [inputMode, setInputMode] = useState<'url' | 'pdf' | 'text'>('url');
  const [fiscalYear, setFiscalYear] = useState<string>(metadata.latestAvailableFy || '2081/82');
  const [documentType, setDocumentType] = useState<ReportDocumentType>('Annual Report');
  const [sourceCategory, setSourceCategory] = useState<ReportSourceCategory>('Official Company Website');
  const [sourceUrl, setSourceUrl] = useState<string>('');
  const [publicationDate, setPublicationDate] = useState<string>('');
  const [agmDate, setAgmDate] = useState<string>('');
  const [rawText, setRawText] = useState<string>('');
  const [pdfFileName, setPdfFileName] = useState<string>('');
  const [pdfBase64, setPdfBase64] = useState<string>('');
  const [forceReprocess, setForceReprocess] = useState<boolean>(false);

  const defaultKbPath =
    kbFiles.find((f) => f.relativePath.includes('investment_thesis.md'))?.relativePath ||
    kbFiles[0]?.relativePath ||
    '';

  useEffect(() => {
    setFiscalYear(metadata.latestAvailableFy || '2081/82');
    setSelectedFile((prev) =>
      prev && kbFiles.some((f) => f.relativePath === prev) ? prev : defaultKbPath
    );
  }, [symbol, metadata.latestAvailableFy, defaultKbPath]);

  useEffect(() => {
    if (!selectedFile) {
      setFileContent('');
      return;
    }
    let cancelled = false;
    setLoadingFile(true);
    fetch(
      `/api/valuation/company/${encodeURIComponent(symbol)}/file?path=${encodeURIComponent(selectedFile)}`
    )
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) {
          setFileContent(d.content || d.error || '');
        }
      })
      .catch(() => {
        if (!cancelled) setFileContent('Unable to read knowledge base file.');
      })
      .finally(() => {
        if (!cancelled) setLoadingFile(false);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, selectedFile]);

  const handlePdfSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPdfFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPdfBase64(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    await onAnalyzeReport({
      fiscalYear,
      documentType,
      sourceCategory,
      sourceUrl: inputMode === 'url' ? sourceUrl : undefined,
      publicationDate: publicationDate || undefined,
      agmDate: agmDate || undefined,
      fileName: inputMode === 'pdf' ? pdfFileName : undefined,
      fileBase64Pdf: inputMode === 'pdf' ? pdfBase64 : undefined,
      rawText: inputMode === 'text' ? rawText : undefined,
      force: forceReprocess,
    });
  };

  return (
    <div className="space-y-6">
      {/* Gemini Search Research & Report Ingestion */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Live Gemini Research Trigger */}
        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Search className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Automated Gemini Report &amp; IR Discovery</span>
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Searches official IR portals, NEPSE/SEBON announcements, AGM disclosures, and distills structured FY intelligence without overwriting historical FY analyses.
              </p>
            </div>
          </div>

          <div className="text-xs space-y-1 text-slate-600 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 pt-2.5">
            <div>
              Official Website:{' '}
              {isSafeHttpUrl(metadata.officialWebsiteUrl) ? (
                <a
                  href={metadata.officialWebsiteUrl!}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1"
                >
                  <span>{metadata.officialWebsiteUrl}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              ) : (
                'Not recorded yet'
              )}
            </div>
            <div>
              Investor Relations:{' '}
              {isSafeHttpUrl(metadata.investorRelationsUrl) ? (
                <a
                  href={metadata.investorRelationsUrl!}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1"
                >
                  <span>{metadata.investorRelationsUrl}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              ) : (
                'Not recorded yet'
              )}
            </div>
            <div className="font-mono text-[11px]">
              FY Convention: {metadata.fiscalYearEndConvention} · Window: {metadata.expectedAnnualReportMonths}
            </div>
          </div>

          <button
            type="button"
            disabled={runningResearch}
            onClick={() => void onRunGeminiResearch()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningResearch ? 'animate-spin' : ''}`} />
            <span>{runningResearch ? 'Running Gemini Discovery…' : `Run Deep Gemini Research for ${symbol}`}</span>
          </button>
        </div>

        {/* Report URL / PDF OCR / Text Ingestion */}
        <form
          onSubmit={(e) => void handleSubmitReport(e)}
          className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Upload className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Ingest &amp; Analyze Report (URL / PDF OCR / Text)</span>
            </h4>
            <div className="flex items-center gap-1 text-[11px]">
              {(['url', 'pdf', 'text'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setInputMode(m)}
                  className={`px-2 py-1 rounded font-medium uppercase ${
                    inputMode === m
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Fiscal Year</span>
              <input
                type="text"
                value={fiscalYear}
                onChange={(e) => setFiscalYear(e.target.value)}
                placeholder="2081/82"
                className="w-full px-2 py-1.5 font-mono rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Document Type</span>
              <select
                value={documentType}
                onChange={(e) => setDocumentType(e.target.value as ReportDocumentType)}
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              >
                <option value="Annual Report">Annual Report</option>
                <option value="Quarterly Report">Quarterly Report</option>
                <option value="Half-Yearly Statement">Half-Yearly Statement</option>
                <option value="AGM Announcement">AGM Announcement</option>
                <option value="Regulatory Filing">Regulatory Filing</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Source Category</span>
              <select
                value={sourceCategory}
                onChange={(e) => setSourceCategory(e.target.value as ReportSourceCategory)}
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              >
                <option value="Official Company Website">Official Company Website</option>
                <option value="Stock Exchange">Stock Exchange</option>
                <option value="Regulatory Portal">Regulatory Portal</option>
                <option value="Investor Relations">Investor Relations</option>
                <option value="User Upload">User Upload</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Publication Date</span>
              <input
                type="date"
                value={publicationDate}
                onChange={(e) => setPublicationDate(e.target.value)}
                className="w-full px-2 py-1.5 font-mono rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">AGM Date (Separate)</span>
              <input
                type="date"
                value={agmDate}
                onChange={(e) => setAgmDate(e.target.value)}
                className="w-full px-2 py-1.5 font-mono rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </label>
            <label className="flex items-end gap-1.5 pb-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={forceReprocess}
                onChange={(e) => setForceReprocess(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Re-analyze duplicate hash</span>
            </label>
          </div>

          {inputMode === 'url' && (
            <input
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://company.com.np/reports/annual-report-2081-82.pdf"
              className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
            />
          )}
          {inputMode === 'pdf' && (
            <div className="space-y-1">
              <input
                type="file"
                accept="application/pdf"
                onChange={handlePdfSelect}
                className="block w-full text-xs text-slate-600 dark:text-slate-300"
              />
              {pdfFileName && (
                <div className="text-[11px] font-mono text-slate-500">
                  Selected PDF ready for Gemini multimodal OCR: {pdfFileName}
                </div>
              )}
            </div>
          )}
          {inputMode === 'text' && (
            <textarea
              rows={3}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Paste annual report notes, Chairman statement, contingent liability footnotes, or extracted text…"
              className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
            />
          )}

          <button
            type="submit"
            disabled={analyzingReport}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>{analyzingReport ? 'Extracting & Analyzing…' : 'Analyze Report & Update KB'}</span>
          </button>
        </form>
      </div>

      {/* Knowledge Base Browser (`financial/<SYMBOL>/`) */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Distilled Knowledge Base Explorer (financial/{symbol}/)</span>
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              FY Directories: {metadata.fyDirectories.join(', ') || 'None'} · Quarterly JSONs: {metadata.quarterlyFiles.length}
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
            {kbFiles.length} distilled file(s)
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {kbFiles.map((f) => (
              <button
                key={f.relativePath}
                type="button"
                onClick={() => setSelectedFile(f.relativePath)}
                className={`w-full px-3 py-2 text-left text-xs transition-colors flex items-center justify-between gap-2 ${
                  selectedFile === f.relativePath
                    ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-medium'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <span className="truncate font-mono text-[11px]">{f.relativePath}</span>
                <span className="text-[10px] font-mono text-slate-400 shrink-0">
                  {(f.sizeBytes / 1024).toFixed(1)}KB
                </span>
              </button>
            ))}
          </div>

          <div className="lg:col-span-2 border border-slate-200 dark:border-slate-800 rounded bg-slate-50 dark:bg-slate-950 p-3 max-h-80 overflow-auto">
            {loadingFile ? (
              <div className="text-xs text-slate-500">Loading {selectedFile}…</div>
            ) : (
              <pre className="text-[11px] font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
                {fileContent || 'Select a file from the left tree to inspect its distilled markdown or JSON.'}
              </pre>
            )}
          </div>
        </div>
      </div>

      {/* Version History & Processed Reports + Post-FY Monitor */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Version History & Tracked Reports */}
        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <History className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <span>Version History &amp; Tracked Report Registry</span>
          </h4>
          <div className="space-y-2 max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {metadata.versionHistory.map((v) => (
              <div key={v.version} className="pt-2 first:pt-0 text-xs space-y-0.5">
                <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    v{v.version} · {v.eventType} ({v.fiscalYear})
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    {v.timestamp.slice(0, 10)}
                  </span>
                </div>
                <div className="text-slate-700 dark:text-slate-300">{v.summary}</div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  Verdict: {v.verdictAfter} · Base IV: {v.intrinsicValueAfter !== null ? `Rs ${v.intrinsicValueAfter}` : 'N/A'}
                </div>
              </div>
            ))}
          </div>

          {reports.length > 0 && (
            <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5 space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Deduplicated Source Reports ({reports.length})
              </div>
              {reports.slice(0, 6).map((r) => (
                <div key={r.reportId} className="text-[11px] flex items-center justify-between gap-2">
                  <span className="text-slate-700 dark:text-slate-300 truncate">
                    {r.documentType} · {r.reportingPeriod} ({r.sourceCategory})
                  </span>
                  <span className="font-mono text-slate-500 shrink-0">
                    {r.status} · #{r.contentHash.slice(0, 8)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Post-FY-End Automated Monitor */}
        <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Automated Post-FY-End Research Monitor</span>
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Active FY {monitor?.activeNepalFy || 'N/A'} ({monitor?.activeQuarter || 'N/A'}) · Tracked {monitor?.summary.totalTracked ?? 0} · Up to Date {monitor?.summary.upToDate ?? 0} · Annual Due {monitor?.summary.annualDue ?? 0}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={runningMonitor}
                onClick={() => void onRunMonitor(false)}
                className="px-3 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {runningMonitor ? 'Syncing…' : 'Sync KB Index'}
              </button>
              <button
                type="button"
                disabled={runningMonitor}
                onClick={() => void onRunMonitor(true)}
                className="px-3 py-1.5 text-xs font-medium rounded bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 whitespace-nowrap"
              >
                Run Gemini Cycle
              </button>
            </div>
          </div>

          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            Last Cycle: {monitor?.lastRunAt ? new Date(monitor.lastRunAt).toLocaleString() : 'Not yet run in this session'}
          </div>

          <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {(monitor?.recentLogs ?? []).slice(0, 8).map((log, i) => (
              <div key={i} className="py-1.5 flex items-baseline justify-between gap-2">
                <span className="truncate text-slate-700 dark:text-slate-300">
                  <span className="font-mono font-semibold">{log.symbol}</span> · {log.message}
                </span>
                <span
                  className={`font-mono text-[10px] shrink-0 ${
                    log.status === 'success'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : log.status === 'error'
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-slate-400'
                  }`}
                >
                  {log.status.toUpperCase()}
                </span>
              </div>
            ))}
            {(monitor?.recentLogs?.length ?? 0) === 0 && (
              <div className="py-3 text-xs text-slate-500 dark:text-slate-400">
                Click Sync KB Index or Run Gemini Cycle to check pending FY disclosures and update screening indexes.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Automated GitHub Actions Gathering & Daily Distillation Status */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Bell className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Automated Gathering &amp; Daily Knowledge Distillation (Asia/Kathmandu)</span>
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Weekly Gathering runs Sunday 2:00 AM NPT (cron <code className="font-mono">0 20 * * 6</code>) into staging; Daily Distillation runs 11:00 PM NPT (cron <code className="font-mono">15 17 * * *</code>) via <code className="font-mono">scripts/distill_financial_knowledge.py</code>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningAutomation}
              onClick={() => void onRunGather({ scope: 'all' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <Play className="w-3 h-3" />
              <span>{runningAutomation ? 'Running…' : 'Run Weekly Gather'}</span>
            </button>
            <button
              type="button"
              disabled={runningAutomation}
              onClick={() => void onRunDistill({ scope: 'only_new' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
            >
              <Play className="w-3 h-3" />
              <span>Distill Pending Queue</span>
            </button>
            <button
              type="button"
              disabled={runningAutomation}
              onClick={() => void onRunDistill({ scope: 'company', symbol })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/30 disabled:opacity-50"
            >
              <span>Distill {symbol}</span>
            </button>
          </div>
        </div>

        {/* 2 Workflow Summary Cards + 8 Required Metrics */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded p-3 space-y-2 bg-slate-50/50 dark:bg-slate-950/30">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                Workflow A · Weekly Gathering
              </span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {automationStatus?.weeklyGathering.scheduleDescriptionNpt || 'Every Sunday 2:00 AM NPT'} ·{' '}
                {automationStatus?.weeklyGathering.status || 'idle'}
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Last Run: {automationStatus?.weeklyGathering.lastRunAt || 'Not yet run'}
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums pt-1">
              <div>
                <div className="text-[10px] font-sans text-slate-500">Scanned</div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {automationStatus?.weeklyGathering.companiesScanned ?? 0}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-sans text-slate-500">Discovered / Changed</div>
                <div className="font-semibold text-blue-600 dark:text-blue-400">
                  {automationStatus?.weeklyGathering.newReportsDiscovered ?? 0}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-sans text-slate-500">Queue Pending</div>
                <div className="font-semibold text-amber-600 dark:text-amber-400">
                  {automationStatus?.queueSummary.pending ?? 0}
                </div>
              </div>
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              {automationStatus?.weeklyGathering.summaryNotes}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded p-3 space-y-2 bg-slate-50/50 dark:bg-slate-950/30">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                Workflow B · Daily Distillation
              </span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {automationStatus?.dailyDistillation.scheduleDescriptionNpt || 'Daily 11:00 PM NPT'} ·{' '}
                {automationStatus?.dailyDistillation.status || 'idle'}
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Last Run: {automationStatus?.dailyDistillation.lastRunAt || 'Not yet run'}
            </div>
            <div className="grid grid-cols-4 gap-2 text-xs font-mono tabular-nums pt-1">
              <div>
                <div className="text-[10px] font-sans text-slate-500">Processed</div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {automationStatus?.dailyDistillation.documentsProcessed ?? 0}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-sans text-slate-500">FY KBs</div>
                <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                  {automationStatus?.dailyDistillation.fyKnowledgeBasesUpdated ?? 0}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-sans text-slate-500">Insights / Risks</div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {automationStatus?.dailyDistillation.newInsightsDiscovered ?? 0} /{' '}
                  {automationStatus?.dailyDistillation.newRisksIdentified ?? 0}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-sans text-slate-500">Val / Failed</div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {automationStatus?.dailyDistillation.valuationRecordsUpdated ?? 0} /{' '}
                  <span
                    className={
                      (automationStatus?.dailyDistillation.failedProcessingJobs ?? 0) > 0
                        ? 'text-red-600 dark:text-red-400'
                        : ''
                    }
                  >
                    {automationStatus?.dailyDistillation.failedProcessingJobs ?? 0}
                  </span>
                </div>
              </div>
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              {automationStatus?.dailyDistillation.summaryNotes}
            </div>
          </div>
        </div>

        {/* Notification Settings & Critical/Discovery Alerts */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={automationStatus?.notificationSettings.notifyCriticalRisks ?? true}
                onChange={(e) =>
                  void onUpdateNotifications({ notifyCriticalRisks: e.target.checked })
                }
                className="rounded border-slate-300"
              />
              <span>Alert on Critical Risks</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={automationStatus?.notificationSettings.notifyMajorDiscoveries ?? true}
                onChange={(e) =>
                  void onUpdateNotifications({ notifyMajorDiscoveries: e.target.checked })
                }
                className="rounded border-slate-300"
              />
              <span>Alert on Major Investment Discoveries</span>
            </label>
          </div>
          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
            Staged Total: {automationStatus?.queueSummary.totalStaged ?? 0} · Processed:{' '}
            {automationStatus?.queueSummary.processed ?? 0} · Skipped Duplicates:{' '}
            {automationStatus?.queueSummary.skippedDuplicates ?? 0} · Failed:{' '}
            {automationStatus?.queueSummary.failed ?? 0}
          </span>
        </div>

        {(automationStatus?.alerts?.length ?? 0) > 0 && (
          <div className="space-y-1.5 pt-1">
            {automationStatus!.alerts.slice(0, 5).map((al) => (
              <div
                key={al.id}
                className={`px-3 py-2 rounded border text-xs flex flex-wrap items-center justify-between gap-2 ${
                  al.severity === 'critical_risk'
                    ? 'border-red-200 dark:border-red-900 bg-red-50/60 dark:bg-red-950/20 text-red-800 dark:text-red-300'
                    : 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-300'
                }`}
              >
                <div className="min-w-0">
                  <span className="font-semibold">{al.title}</span> — {al.summary}{' '}
                  <span className="font-mono text-[10px] opacity-75">({al.verdict})</span>
                </div>
                {!al.acknowledged ? (
                  <button
                    type="button"
                    onClick={() => void onAcknowledgeAlert(al.id)}
                    className="px-2 py-0.5 text-[11px] font-medium rounded border border-current/30 hover:bg-white/40 dark:hover:bg-black/20 shrink-0"
                  >
                    Acknowledge
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono opacity-70 shrink-0">
                    <CheckCircle2 className="w-3 h-3" />
                    Ack
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
