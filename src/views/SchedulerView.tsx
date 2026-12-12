import React, { useEffect, useState } from 'react';
import {
  CalendarClock,
  Database,
  Download,
  GitBranch,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { DataTable, type ColumnDef } from '../components/DataTable';
import type {
  CompanyIntelSummaryResponse,
  KnowledgeBaseSummary,
} from '../types/fundamental';
import type {
  BackfillStatus,
  SchedulerLogEntry,
  SchedulerSourceMode,
  SchedulerStatus,
} from '../types/market';
import { formatDateTimeLocal, formatTimeUntil } from '../utils/format';

interface SchedulerViewProps {
  onDataChanged: () => void;
}

const WEEKDAYS = [
  { id: 0, label: 'Sun' },
  { id: 1, label: 'Mon' },
  { id: 2, label: 'Tue' },
  { id: 3, label: 'Wed' },
  { id: 4, label: 'Thu' },
  { id: 5, label: 'Fri' },
  { id: 6, label: 'Sat' },
];

export const SchedulerView: React.FC<SchedulerViewProps> = ({ onDataChanged }) => {
  const [status, setStatus] = useState<SchedulerStatus | null>(null);
  const [backfill, setBackfill] = useState<BackfillStatus | null>(null);

  // Form states synced from backend config
  const [enabled, setEnabled] = useState(true);
  const [time, setTime] = useState('15:40');
  const [timezone, setTimezone] = useState('Asia/Kathmandu');
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [retryIfNotUpdated, setRetryIfNotUpdated] = useState(true);
  const [retryDelayMinutes, setRetryDelayMinutes] = useState(20);
  const [sourceMode, setSourceMode] = useState<SchedulerSourceMode>('github');
  const [githubRepo, setGithubRepo] = useState('nix1947/nepai');
  const [githubBranch, setGithubBranch] = useState('data-archive');
  const [githubDataPath, setGithubDataPath] = useState('data');
  const [pushToGitHub, setPushToGitHub] = useState(true);
  const [crawlKbDaily, setCrawlKbDaily] = useState(true);
  const [autoCrawlOnSearch, setAutoCrawlOnSearch] = useState(true);
  const [autoPushOnSearchUpdate, setAutoPushOnSearchUpdate] = useState(true);
  const [morningIntelEnabled, setMorningIntelEnabled] = useState(true);
  const [morningIntelTime, setMorningIntelTime] = useState('10:00');
  const [morningIntelBatchSize, setMorningIntelBatchSize] = useState(12);
  const [morningTestSymbol, setMorningTestSymbol] = useState('');
  const [runningMorningIntel, setRunningMorningIntel] = useState(false);

  // Backfill states
  const todayIso = new Date().toISOString().slice(0, 10);
  const monthStartIso = `${todayIso.slice(0, 8)}01`;
  const [bfFrom, setBfFrom] = useState(monthStartIso);
  const [bfTo, setBfTo] = useState(todayIso);
  const [bfForce, setBfForce] = useState(false);

  const [saving, setSaving] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pullingNepse, setPullingNepse] = useState(false);
  const [syncingGh, setSyncingGh] = useState(false);
  const [pushingData, setPushingData] = useState(false);
  const [pushingProj, setPushingProj] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [ghAccount, setGhAccount] = useState<{
    authenticated: boolean;
    login: string | null;
    repos: Array<{ full_name: string; private: boolean; default_branch: string; html_url: string }>;
  } | null>(null);
  const [pushRepoName, setPushRepoName] = useState('nix1947/nepai');
  const [pushBranchName, setPushBranchName] = useState('main');
  const [pushPrivate, setPushPrivate] = useState(false);
  const [pushForce, setPushForce] = useState(false);
  const [kbSummary, setKbSummary] = useState<KnowledgeBaseSummary | null>(null);
  const [intelSummary, setIntelSummary] = useState<CompanyIntelSummaryResponse | null>(null);
  const [crawlingKb, setCrawlingKb] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null);

  const loadStatus = async () => {
    try {
      const [res, kbRes, intelRes] = await Promise.all([
        fetch('/api/scheduler/status'),
        fetch('/api/screener/knowledge-base?agency=ALL'),
        fetch('/api/company-intel'),
      ]);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setStatus(data);
      setBackfill(data.backfill ?? null);
      if (kbRes.ok) {
        const kbJson = await kbRes.json();
        if (kbJson?.summary) setKbSummary(kbJson.summary as KnowledgeBaseSummary);
      }
      if (intelRes.ok) {
        const intelJson = (await intelRes.json()) as CompanyIntelSummaryResponse;
        setIntelSummary(intelJson);
      }
      if (data.config) {
        setEnabled(data.config.enabled);
        setTime(data.config.time);
        setTimezone(data.config.timezone);
        setDays(data.config.days);
        setRetryIfNotUpdated(data.config.retryIfNotUpdated);
        setRetryDelayMinutes(data.config.retryDelayMinutes);
        setSourceMode(data.config.sourceMode || 'sharesansar');
        setGithubRepo(data.config.githubRepo || '');
        setGithubBranch(data.config.githubBranch || 'data-archive');
        setGithubDataPath(data.config.githubDataPath || 'data');
        setPushToGitHub(Boolean(data.config.pushToGitHub ?? true));
        setCrawlKbDaily(Boolean(data.config.crawlKbDaily ?? true));
        setAutoCrawlOnSearch(Boolean(data.config.autoCrawlOnSearch ?? true));
        setAutoPushOnSearchUpdate(Boolean(data.config.autoPushOnSearchUpdate ?? true));
        setMorningIntelEnabled(Boolean(data.config.morningIntelEnabled ?? true));
        setMorningIntelTime(data.config.morningIntelTime || '10:00');
        setMorningIntelBatchSize(
          typeof data.config.morningIntelBatchSize === 'number'
            ? data.config.morningIntelBatchSize
            : 12
        );
        if (data.config.githubRepo) {
          setPushRepoName(data.config.githubRepo);
        }
      }
      if (data.hasGitHubToken) {
        fetch('/api/github/account')
          .then((r) => (r.ok ? r.json() : null))
          .then((acc) => {
            if (acc) setGhAccount(acc);
          })
          .catch(() => null);
      }
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load scheduler status',
      });
    }
  };

  useEffect(() => {
    void loadStatus();
  }, []);

  // Poll backfill progress while active
  useEffect(() => {
    if (!backfill?.active) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/scraper/backfill/status');
        if (!res.ok) return;
        const bf: BackfillStatus = await res.json();
        setBackfill(bf);
        if (!bf.active) {
          await loadStatus();
          onDataChanged();
        }
      } catch {
        // ignore transient poll failures
      }
    }, 1200);
    return () => clearInterval(timer);
  }, [backfill?.active]);

  const saveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch('/api/scheduler/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          time,
          timezone,
          days,
          retryIfNotUpdated,
          retryDelayMinutes,
          sourceMode,
          githubRepo,
          githubBranch,
          githubDataPath,
          pushToGitHub,
          crawlKbDaily,
          autoCrawlOnSearch,
          autoPushOnSearchUpdate,
          morningIntelEnabled,
          morningIntelTime,
          morningIntelBatchSize,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save schedule');
      setNotice({ kind: 'success', text: 'Daily scheduler, 10 AM Morning Intel, KB auto-crawl, and GitHub auto-push settings saved.' });
      await loadStatus();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Save failed' });
    } finally {
      setSaving(false);
    }
  };

  const pullNow = async () => {
    setPulling(true);
    setNotice(null);
    try {
      const res = await fetch('/api/scraper/latest', { method: 'POST' });
      const data = await res.json();
      const entry: SchedulerLogEntry = data.entry;
      setNotice({
        kind: entry.status === 'error' ? 'error' : 'success',
        text: entry.message,
      });
      await loadStatus();
      if (entry.status === 'success') onDataChanged();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Pull failed' });
    } finally {
      setPulling(false);
    }
  };

  const pullOfficialNepseNow = async () => {
    setPullingNepse(true);
    setNotice(null);
    try {
      const res = await fetch('/api/eod/nepse-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Official NEPSE EOD pull failed');
      const entry: SchedulerLogEntry = data.entry;
      setNotice({
        kind: entry.status === 'error' ? 'error' : entry.status === 'success' ? 'success' : 'info',
        text: entry.message,
      });
      await loadStatus();
      if (entry.status === 'success') onDataChanged();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Official NEPSE EOD pull failed',
      });
    } finally {
      setPullingNepse(false);
    }
  };

  const syncGitHubNow = async () => {
    setSyncingGh(true);
    setNotice(null);
    try {
      // Save repo settings first if edited
      if (githubRepo.trim()) {
        const saveRes = await fetch('/api/scheduler/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ githubRepo, githubBranch, githubDataPath }),
        });
        if (!saveRes.ok) {
          const errData = await saveRes.json();
          throw new Error(errData.error || 'Invalid GitHub repository settings');
        }
      }
      const res = await fetch('/api/github/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: false }),
      });
      const data = await res.json();
      const entry: SchedulerLogEntry = data.entry;
      setNotice({
        kind: entry.status === 'error' ? 'error' : 'success',
        text: entry.message,
      });
      await loadStatus();
      if (entry.status === 'success') onDataChanged();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'GitHub sync failed' });
    } finally {
      setSyncingGh(false);
    }
  };

  const pushDataToGitHubNow = async () => {
    setPushingData(true);
    setNotice(null);
    try {
      const res = await fetch('/api/github/push-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to push data/ to GitHub');
      setNotice({
        kind: data.result?.committed ? 'success' : 'info',
        text: data.result?.message || 'Data directory checked against GitHub.',
      });
      await loadStatus();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Push data/ to GitHub failed',
      });
    } finally {
      setPushingData(false);
    }
  };

  const pushProject = async () => {
    setPushingProj(true);
    setNotice(null);
    try {
      const target = pushRepoName.trim() || githubRepo.trim();
      const res = await fetch('/api/github/push-project', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repo: target,
          branch: pushBranchName.trim() || 'main',
          isPrivate: pushPrivate,
          force: pushForce,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to push project to GitHub');
      setNotice({
        kind: 'success',
        text: `${data.result.createdRepo ? 'Created' : 'Updated'} ${data.result.repoFullName} (${data.result.filesUploaded} files committed). GitHub Actions handles daily pulls and this app syncs from GitHub.`,
      });
      await loadStatus();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Push failed' });
    } finally {
      setPushingProj(false);
    }
  };

  const runGeminiKbCrawl = async () => {
    setCrawlingKb(true);
    setNotice(null);
    try {
      const res = await fetch('/api/knowledge-base/crawl-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agencies: ['ICRA', 'CARE', 'NRB', 'NIA', 'SEBON', 'NEPSE', 'CDSC'],
          enrichLimit: 6,
          annualDistillLimit: 2,
          intelLimit: 6,
          includeQuarterly: true,
          force: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Knowledge Base crawl failed');
      if (json.summary) setKbSummary(json.summary as KnowledgeBaseSummary);
      if (json.companyIntelSummary) {
        setIntelSummary(json.companyIntelSummary as CompanyIntelSummaryResponse);
      }

      const parts = [
        `Indexed ${json.addedNotices ?? 0} notice(s) across NRB, NIA, SEBON, CDSC, ICRA, CARE & NEPSE`,
      ];
      if (json.companyIntelSymbols?.length) {
        parts.push(`archived NepseAlpha + ShareSansar (${json.companyIntelSymbols.join(', ')})`);
      }
      if (json.enrichedSymbols?.length) {
        parts.push(`enriched ${json.enrichedSymbols.join(', ')}`);
      }
      if (json.annualDistilledSymbols?.length) {
        parts.push(`distilled Annual Reports (${json.annualDistilledSymbols.join(', ')})`);
      }
      if (json.quarterlyRefreshed?.length) {
        parts.push(`pulled quarterly filings (${json.quarterlyRefreshed.join(', ')})`);
      }
      if (json.githubPushed) {
        parts.push('pushed updates to GitHub');
      }
      const warnSuffix =
        Array.isArray(json.warnings) && json.warnings.length > 0
          ? ` Notes: ${json.warnings.slice(0, 2).join(' · ')}`
          : '';
      setNotice({
        kind: json.geminiConfigured ? 'success' : 'info',
        text: `${parts.join(' · ')}.${warnSuffix}`,
      });
      await loadStatus();
      onDataChanged();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Knowledge Base crawl failed',
      });
    } finally {
      setCrawlingKb(false);
    }
  };

  const runMorningIntelNow = async () => {
    setRunningMorningIntel(true);
    setNotice(null);
    try {
      const sym = morningTestSymbol.trim().toUpperCase();
      const res = await fetch('/api/scheduler/run-morning-intel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          force: true,
          batchSize: morningIntelBatchSize,
          symbol: sym || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Morning intel job failed');
      const entry: SchedulerLogEntry | undefined = data.entry;
      setNotice({
        kind: entry?.status === 'error' ? 'error' : 'success',
        text: entry?.message || 'Morning ShareSansar + NepseAlpha + Quarterly crawl completed.',
      });
      await loadStatus();
      onDataChanged();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Morning intel job failed',
      });
    } finally {
      setRunningMorningIntel(false);
    }
  };

  const startBackfill = async () => {
    setNotice(null);
    try {
      const res = await fetch('/api/scraper/backfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: bfFrom, to: bfTo, force: bfForce }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start backfill');
      setBackfill(data);
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Backfill error' });
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    setNotice(null);
    try {
      const files = await Promise.all(
        Array.from(fileList).map(async (f) => ({
          name: f.name,
          content: await f.text(),
        }))
      );
      const res = await fetch('/api/data/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'CSV upload failed');
      setNotice({
        kind: data.errors?.length ? 'info' : 'success',
        text: `Imported ${data.totalRows} rows from ${data.savedFiles} file(s).${
          data.errors?.length ? ` Warnings: ${data.errors.join('; ')}` : ''
        }`,
      });
      await loadStatus();
      onDataChanged();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Upload failed' });
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleDeleteDate = async (d: string) => {
    try {
      const res = await fetch(`/api/data/${encodeURIComponent(d)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`Delete failed (${res.status})`);
      await loadStatus();
      onDataChanged();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to delete session CSV',
      });
    }
  };

  const toggleDay = (id: number) => {
    setDays((prev) =>
      prev.includes(id)
        ? prev.length > 1
          ? prev.filter((x) => x !== id)
          : prev
        : [...prev, id].sort((a, b) => a - b)
    );
  };

  const logCols: ColumnDef<SchedulerLogEntry>[] = [
    {
      key: 'timestamp',
      label: 'Executed At',
      align: 'left',
      render: (r) => <span className="font-mono text-xs">{formatDateTimeLocal(r.timestamp)}</span>,
    },
    { key: 'trigger', label: 'Trigger', align: 'left', render: (r) => <span className="capitalize">{r.trigger}</span> },
    {
      key: 'status',
      label: 'Outcome',
      align: 'left',
      render: (r) => (
        <span
          className={`font-medium ${
            r.status === 'success'
              ? 'text-emerald-600 dark:text-emerald-400'
              : r.status === 'error'
                ? 'text-red-600 dark:text-red-400'
                : 'text-amber-600 dark:text-amber-400'
          }`}
        >
          {r.status}
        </span>
      ),
    },
    { key: 'tradingDate', label: 'Date', align: 'left', render: (r) => <span className="font-mono">{r.tradingDate || '–'}</span> },
    { key: 'rowsSaved', label: 'Rows', align: 'right', render: (r) => r.rowsSaved },
    { key: 'durationMs', label: 'Duration', align: 'right', render: (r) => `${(r.durationMs / 1000).toFixed(1)}s` },
    {
      key: 'message',
      label: 'Details',
      align: 'left',
      render: (r) => <span className="text-xs text-slate-600 dark:text-slate-300">{r.message}</span>,
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          Daily Scheduler, GitHub Sync &amp; Data Ingestion
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Pull daily NEPSE prices automatically, sync CSV archives daily from a GitHub repository, or backfill historical dates
        </p>
      </div>

      {notice && (
        <div
          className={`px-4 py-3 rounded-lg border text-xs ${
            notice.kind === 'error'
              ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
              : notice.kind === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300'
                : 'bg-blue-50 dark:bg-blue-950/30 border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Status summary row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Once-a-Day Pull &amp; Morning Intel</div>
          <div className="mt-1 text-base font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {status?.config.enabled ? `EOD ${status.config.time}` : 'EOD Paused'}
            {' · '}
            {status?.config.morningIntelEnabled !== false
              ? `AM ${status?.config.morningIntelTime || '10:00'}`
              : 'AM Paused'}
          </div>
          <div className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Next EOD: {status?.nextRunIso ? `${formatDateTimeLocal(status.nextRunIso)} (${formatTimeUntil(status.nextRunIso)})` : '–'}
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Next 10 AM Intel: {status?.nextMorningIntelIso ? `${formatDateTimeLocal(status.nextMorningIntelIso)} (${formatTimeUntil(status.nextMorningIntelIso)})` : 'Paused'}
            {' · '}
            Last: {status?.lastMorningIntelDate || status?.lastKbCrawlDate || 'Pending'}
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">GitHub Auto-Sync &amp; Push</div>
          <div className="mt-1 text-base font-semibold text-slate-900 dark:text-slate-100">
            {status?.config.sourceMode === 'github'
              ? 'GitHub Repository'
              : status?.config.sourceMode === 'both'
                ? 'Direct Feed + GitHub'
                : 'Direct Feed'}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 truncate">
            {status?.config.githubRepo
              ? `${status.config.githubRepo}@${status.config.githubBranch}/${status.config.githubDataPath}`
              : 'Configure a GitHub repo below to enable daily GitHub sync'}
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Last Push: {status?.lastGitHubPushAt ? formatDateTimeLocal(status.lastGitHubPushAt) : status?.lastGitHubPushDate || 'Not pushed yet'}
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Stored Days &amp; Search Dedup</div>
          <div className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {status?.loadedDates.length ?? 0} session(s) · {status?.todaySearchedSymbolsCount ?? 0} searched today
          </div>
          <div className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {status && status.loadedDates.length > 0
              ? `${status.loadedDates[0]} → ${status.loadedDates[status.loadedDates.length - 1]}`
              : 'Empty data directory'}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            Repeat searches on the same day skip re-crawling
          </div>
        </div>
      </div>

      {/* Gemini Knowledge Base & Multi-Agency Daily Workflow Section */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                10:00 AM Morning Company Intel &amp; Multi-Agency Knowledge Base Crawler
              </h3>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-3xl">
              Runs daily at <span className="font-mono font-medium">10:00 AM ({timezone})</span> to scrape ShareSansar company tabs (News, Events, Announcements, Dividends, AGM, Right Shares, Auctions), NepseAlpha quarterly metrics, and regulators (
              <span className="font-mono font-medium">NRB, NIA, SEBON, CDSC, ICRA, CARE, NEPSE</span>
              ), distill takeaways into the Knowledge Base, and push updated archives to GitHub automatically.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              type="text"
              value={morningTestSymbol}
              onChange={(e) => setMorningTestSymbol(e.target.value.toUpperCase())}
              placeholder="Optional ticker (e.g. SNLI)"
              aria-label="Optional ticker for morning intel crawl"
              className="w-40 px-2.5 py-2 text-xs font-mono rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              disabled={runningMorningIntel || crawlingKb}
              onClick={() => void runMorningIntelNow()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${runningMorningIntel ? 'animate-spin' : ''}`} />
              <span>
                {runningMorningIntel
                  ? 'Running Morning Intel…'
                  : morningTestSymbol.trim()
                    ? `Scrape & Distill ${morningTestSymbol.trim().toUpperCase()}`
                    : 'Run 10 AM Intel Job Now'}
              </span>
            </button>
            <button
              type="button"
              disabled={crawlingKb || runningMorningIntel}
              onClick={() => void runGeminiKbCrawl()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-700 text-white transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {crawlingKb ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>
                {crawlingKb
                  ? 'Crawling All Agencies…'
                  : 'Crawl All Agencies & Update KB'}
              </span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="border border-slate-100 dark:border-slate-800 rounded p-3 space-y-1">
            <div className="font-medium text-slate-800 dark:text-slate-200">
              Morning Company &amp; Quarterly Feed
            </div>
            <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              Daily 10:00 NPT · GitHub Action + In-App Cron
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-300">
              Scrapes ShareSansar company news/disclosures, NepseAlpha quarterly ratios &amp; archives permanently.
            </div>
          </div>

          <div className="border border-slate-100 dark:border-slate-800 rounded p-3 space-y-1">
            <div className="font-medium text-slate-800 dark:text-slate-200">
              Evening Regulatory &amp; Qtr Audit (GitHub)
            </div>
            <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              knowledge-base-crawl.yml · 10:00 &amp; 18:08 NPT
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-300">
              Collects NRB, NIA, SEBON, CDSC, ICRA, CARE, due quarterly filings &amp; Gemini annual distillations.
            </div>
          </div>

          <div className="border border-slate-100 dark:border-slate-800 rounded p-3 space-y-1">
            <div className="font-medium text-slate-800 dark:text-slate-200">
              Knowledge Base &amp; Company Intel Index
            </div>
            <div className="font-mono text-[11px] tabular-nums text-slate-700 dark:text-slate-300">
              {kbSummary
                ? `${kbSummary.totalNotices} notices · ${kbSummary.totalCompaniesIndexed} companies`
                : 'Loading index…'}
            </div>
            <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
              {intelSummary
                ? `Archive: ${intelSummary.totalArchivedCompanies} co. (${intelSummary.nepseAlphaBypassedCount} NepseAlpha live)`
                : kbSummary
                  ? `NRB ${kbSummary.byAgency.NRB} · NIA ${kbSummary.byAgency.NIA} · SEBON ${kbSummary.byAgency.SEBON}`
                  : 'NRB · NIA · SEBON · CDSC'}
            </div>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Daily Cron + GitHub Config Form */}
        <form
          onSubmit={saveConfig}
          className="lg:col-span-6 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Daily Auto-Pull &amp; GitHub Sync
              </h3>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Enabled</span>
            </label>
          </div>

          <div className="space-y-2 text-xs">
            <span className="block font-medium text-slate-600 dark:text-slate-300">
              Daily Data Source
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
              {(
                [
                  { id: 'nepse', label: 'NEPSE Official' },
                  { id: 'github', label: 'GitHub Repo' },
                  { id: 'sharesansar', label: 'Direct + SS' },
                  { id: 'both', label: 'GH + NEPSE' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSourceMode(opt.id)}
                  className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    sourceMode === opt.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <label className="space-y-1">
              <span className="block font-medium text-slate-600 dark:text-slate-300">
                Run Time (24h)
              </span>
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-slate-100"
              />
            </label>

            <label className="space-y-1">
              <span className="block font-medium text-slate-600 dark:text-slate-300">
                Timezone
              </span>
              <select
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="Asia/Kathmandu">Asia/Kathmandu (NPT, UTC+5:45)</option>
                <option value="UTC">UTC</option>
                <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                <option value="America/Los_Angeles">America/Los_Angeles (PT)</option>
                <option value="America/New_York">America/New_York (ET)</option>
              </select>
            </label>
          </div>

          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-600 dark:text-slate-300">Trading Days</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDays([1, 2, 3, 4, 5])}
                  className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
                >
                  Mon–Fri
                </button>
                <span className="text-slate-300 dark:text-slate-700">|</span>
                <button
                  type="button"
                  onClick={() => setDays([0, 1, 2, 3, 4])}
                  className="text-blue-600 dark:text-blue-400 hover:underline"
                >
                  Sun–Thu
                </button>
                <span className="text-slate-300 dark:text-slate-700">|</span>
                <button
                  type="button"
                  onClick={() => setDays([0, 1, 2, 3, 4, 5, 6])}
                  className="text-blue-600 dark:text-blue-400 hover:underline"
                >
                  Every day
                </button>
              </div>
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {WEEKDAYS.map((d) => {
                const active = days.includes(d.id);
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => toggleDay(d.id)}
                    className={`py-2 rounded-md text-xs font-medium border transition-colors ${
                      active
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-300'
                    }`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* GitHub Repository Settings */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                <GitBranch className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>GitHub Data Repository</span>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {status?.hasGitHubToken
                  ? 'GITHUB_TOKEN configured on server'
                  : 'Public repos work without a token'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="sm:col-span-2 space-y-1">
                <span className="block font-medium text-slate-600 dark:text-slate-300">
                  Repository (owner/repo)
                </span>
                <input
                  type="text"
                  value={githubRepo}
                  onChange={(e) => setGithubRepo(e.target.value)}
                  placeholder="nix1947/nepai"
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1">
                <span className="block font-medium text-slate-600 dark:text-slate-300">Branch</span>
                <input
                  type="text"
                  value={githubBranch}
                  onChange={(e) => setGithubBranch(e.target.value)}
                  placeholder="main"
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <label className="space-y-1">
                <span className="block font-medium text-slate-600 dark:text-slate-300">
                  CSV Folder Path
                </span>
                <input
                  type="text"
                  value={githubDataPath}
                  onChange={(e) => setGithubDataPath(e.target.value)}
                  placeholder="data"
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300 sm:mt-5">
                <input
                  type="checkbox"
                  checked={pushToGitHub}
                  onChange={(e) => setPushToGitHub(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Commit updated data &amp; CSVs to GitHub (requires GITHUB_TOKEN)</span>
              </label>
            </div>

            <div className="pt-2 space-y-2 border-t border-slate-100 dark:border-slate-800">
              <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={crawlKbDaily}
                  onChange={(e) => setCrawlKbDaily(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Crawl Regulatory KB &amp; due quarterly data automatically once per day</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={autoCrawlOnSearch}
                  onChange={(e) => setAutoCrawlOnSearch(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Auto-crawl &amp; update Knowledge Base when searching a stock (skip repeats same day)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={autoPushOnSearchUpdate}
                  onChange={(e) => setAutoPushOnSearchUpdate(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Auto-push updated Knowledge Base &amp; data files to GitHub on stock searches</span>
              </label>

              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                <label className="sm:col-span-6 flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={morningIntelEnabled}
                    onChange={(e) => setMorningIntelEnabled(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Daily Morning ShareSansar + NepseAlpha + Quarterly Job</span>
                </label>
                <label className="sm:col-span-3 flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <span>AM Time:</span>
                  <input
                    type="time"
                    value={morningIntelTime}
                    onChange={(e) => setMorningIntelTime(e.target.value)}
                    className="px-2 py-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono"
                  />
                </label>
                <label className="sm:col-span-3 flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <span>Batch:</span>
                  <input
                    type="number"
                    min={1}
                    max={35}
                    value={morningIntelBatchSize}
                    onChange={(e) => setMorningIntelBatchSize(Number(e.target.value))}
                    className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono"
                  />
                </label>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={retryIfNotUpdated}
                onChange={(e) => setRetryIfNotUpdated(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Auto-retry if today&apos;s CSV isn&apos;t posted yet</span>
            </label>
            {retryIfNotUpdated && (
              <div className="flex items-center gap-1.5">
                <span className="text-slate-500">Delay:</span>
                <input
                  type="number"
                  min={5}
                  max={120}
                  value={retryDelayMinutes}
                  onChange={(e) => setRetryDelayMinutes(Number(e.target.value))}
                  className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono"
                />
                <span className="text-slate-500">min</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {saving ? 'Saving…' : 'Save Schedule'}
            </button>
            <button
              type="button"
              onClick={pullOfficialNepseNow}
              disabled={pullingNepse || pulling}
              title="Pull closing EOD table directly from nepalstock.com.np/today-price"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {pullingNepse ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span>{pullingNepse ? 'Pulling NEPSE EOD…' : 'Pull Official NEPSE EOD'}</span>
            </button>
            <button
              type="button"
              onClick={pullNow}
              disabled={pulling || pullingNepse}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {pulling ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              <span>{pulling ? 'Running…' : 'Run Scheduled Pull Now'}</span>
            </button>
            <button
              type="button"
              onClick={syncGitHubNow}
              disabled={syncingGh || !githubRepo.trim()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>{syncingGh ? 'Syncing…' : 'Pull from GitHub Now'}</span>
            </button>
            <button
              type="button"
              onClick={pushDataToGitHubNow}
              disabled={pushingData || !githubRepo.trim() || !status?.hasGitHubToken}
              title={
                status?.hasGitHubToken
                  ? 'Push changed CSVs, quarterly financials, and Knowledge Base to GitHub'
                  : 'Requires GITHUB_TOKEN secret on server'
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{pushingData ? 'Pushing Data…' : 'Push Data to GitHub Now'}</span>
            </button>
          </div>
        </form>

        {/* Backfill, CSV Import & GitHub Actions Info */}
        <div className="lg:col-span-6 space-y-6">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Download className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Historical Date-Range Backfill
                </h3>
              </div>
              <div className="flex items-center gap-2 text-xs">
                {[30, 90, 180].map((span) => (
                  <button
                    key={span}
                    type="button"
                    onClick={() => {
                      const end = new Date();
                      const start = new Date(end.getTime() - span * 86400 * 1000);
                      setBfFrom(start.toISOString().slice(0, 10));
                      setBfTo(end.toISOString().slice(0, 10));
                    }}
                    className="text-blue-600 dark:text-blue-400 hover:underline font-mono"
                  >
                    Last {span}d
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <label className="space-y-1">
                <span className="block font-medium text-slate-600 dark:text-slate-300">From</span>
                <input
                  type="date"
                  value={bfFrom}
                  onChange={(e) => setBfFrom(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-medium text-slate-600 dark:text-slate-300">To</span>
                <input
                  type="date"
                  value={bfTo}
                  onChange={(e) => setBfTo(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={bfForce}
                  onChange={(e) => setBfForce(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Re-download already loaded days</span>
              </label>

              <button
                type="button"
                onClick={startBackfill}
                disabled={backfill?.active}
                className="px-4 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {backfill?.active ? 'Backfilling…' : 'Download Range'}
              </button>
            </div>

            {backfill && (backfill.active || backfill.processedDays > 0) && (
              <div className="space-y-1.5 pt-1 text-xs">
                <div className="flex justify-between font-mono text-slate-600 dark:text-slate-300">
                  <span>{backfill.message}</span>
                  <span>
                    {backfill.processedDays}/{backfill.totalDays}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all"
                    style={{
                      width: `${
                        backfill.totalDays > 0
                          ? Math.round((backfill.processedDays / backfill.totalDays) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Upload className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Import Local Daily CSV Files
              </h3>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Upload one or more <code className="font-mono">YYYY-MM-DD.csv</code> files matching the NEPSE / analysis.py column layout.
            </p>
            <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors">
              <Upload className="w-3.5 h-3.5" />
              <span>{uploading ? 'Importing…' : 'Select CSV File(s)'}</span>
              <input
                type="file"
                accept=".csv,text/csv"
                multiple
                onChange={handleCsvUpload}
                className="sr-only"
                disabled={uploading}
              />
            </label>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <GitBranch className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Push Code &amp; Daily Pipeline to GitHub
                </h3>
              </div>
              {ghAccount?.login && (
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  @{ghAccount.login}
                </span>
              )}
            </div>

            {status?.hasGitHubToken ? (
              <div className="space-y-3 text-xs">
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  Pushes the full app, loaded <code className="font-mono">data/*.csv</code> files, and the automated daily GitHub Actions workflow directly to GitHub (creating the repo if it doesn&apos;t exist) and enables daily GitHub sync.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="sm:col-span-2 space-y-1">
                    <span className="block font-medium text-slate-600 dark:text-slate-300">
                      Target Repo (name or owner/name)
                    </span>
                    <input
                      type="text"
                      list="gh-existing-repos"
                      value={pushRepoName}
                      onChange={(e) => setPushRepoName(e.target.value)}
                      placeholder="nix1947/nepai"
                      className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-slate-100"
                    />
                    <datalist id="gh-existing-repos">
                      {(ghAccount?.repos || []).map((r) => (
                        <option key={r.full_name} value={r.full_name} />
                      ))}
                    </datalist>
                  </label>
                  <label className="space-y-1">
                    <span className="block font-medium text-slate-600 dark:text-slate-300">Branch</span>
                    <input
                      type="text"
                      value={pushBranchName}
                      onChange={(e) => setPushBranchName(e.target.value)}
                      placeholder="main"
                      className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-slate-100"
                    />
                  </label>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={pushPrivate}
                        onChange={(e) => setPushPrivate(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      <span>Private repository (when creating new)</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer text-amber-700 dark:text-amber-300">
                      <input
                        type="checkbox"
                        checked={pushForce}
                        onChange={(e) => setPushForce(e.target.checked)}
                        className="rounded border-slate-300 text-amber-600"
                      />
                      <span>Force override remote branch</span>
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={pushProject}
                    disabled={pushingProj || !pushRepoName.trim()}
                    className="px-4 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white transition-colors disabled:opacity-50 whitespace-nowrap"
                  >
                    {pushingProj
                      ? 'Pushing to GitHub…'
                      : pushForce
                        ? 'Force Push & Override GitHub'
                        : 'Push Project to GitHub'}
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Add <code className="font-mono">GITHUB_TOKEN</code> in AI Studio Secrets or use the AI Studio GitHub export button to push this repository (including the daily GitHub Actions workflow) to GitHub.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Sync Run History */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Scheduler &amp; Sync Run History
        </h3>
        <DataTable
          rows={status?.history || []}
          columns={logCols}
          rowKey={(r) => r.id}
          emptyMessage="No sync runs recorded yet."
          maxHeightClass="max-h-[300px]"
        />
      </div>

      {/* Loaded Trading Dates */}
      {status && status.loadedDates.length > 0 && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Loaded Trading Date Files ({status.loadedDates.length})
            </h3>
            <span className="text-xs text-slate-400">Stored in ./data/YYYY-MM-DD.csv</span>
          </div>
          <div className="flex flex-wrap gap-2 max-h-40 overflow-y-auto">
            {[...status.loadedDates].reverse().map((d) => (
              <div
                key={d}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-700 dark:text-slate-300"
              >
                <span>{d}</span>
                <button
                  type="button"
                  onClick={() => handleDeleteDate(d)}
                  title={`Remove ${d}`}
                  className="text-slate-400 hover:text-red-600 transition-colors"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
