import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Database,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import type {
  BrokerClassificationTier,
  FloorSheetSessionValidation,
  MetricFormulaDoc,
} from '../../types/floorSheet';

export function formatNprCompact(val: number | null | undefined, showPlus = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '–';
  const sign = val < 0 ? '-' : showPlus && val > 0 ? '+' : '';
  const abs = Math.abs(val);
  if (abs >= 1e7) return `${sign}Rs ${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}Rs ${(abs / 1e5).toFixed(2)} L`;
  return `${sign}Rs ${Math.round(abs).toLocaleString('en-US')}`;
}

export function tierBadgeClass(tier: BrokerClassificationTier): string {
  switch (tier) {
    case 'Strong Accumulation':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
    case 'Moderate Accumulation':
      return 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30';
    case 'Neutral / Hold':
      return 'bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700';
    case 'Moderate Distribution':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
    case 'Strong Distribution':
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
  }
}

interface FloorSheetToolbarProps {
  title: string;
  subtitle: string;
  selectedDate: string;
  availableDates: string[];
  validation: FloorSheetSessionValidation | null;
  onDateChange: (date: string) => void;
  onDataUpdated: (newDate?: string) => void;
  rightExtra?: React.ReactNode;
}

export const FloorSheetToolbar: React.FC<FloorSheetToolbarProps> = ({
  title,
  subtitle,
  selectedDate,
  availableDates,
  validation,
  onDateChange,
  onDataUpdated,
  rightExtra,
}) => {
  const [syncing, setSyncing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importDate, setImportDate] = useState(selectedDate || '');
  const [importing, setImporting] = useState(false);
  const [formulaModalOpen, setFormulaModalOpen] = useState(false);
  const [formulas, setFormulas] = useState<MetricFormulaDoc[]>([]);

  useEffect(() => {
    if (!importDate && selectedDate) setImportDate(selectedDate);
  }, [selectedDate, importDate]);

  useEffect(() => {
    if (!formulaModalOpen || formulas.length > 0) return;
    fetch('/api/floorsheet/formulas')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.formulas)) setFormulas(d.formulas);
      })
      .catch(() => {});
  }, [formulaModalOpen, formulas.length]);

  const handleSyncOfficial = async () => {
    setSyncing(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/floorsheet/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || `Sync failed (HTTP ${res.status})`);
      }
      if (!json.synced) {
        setStatusMsg({
          kind: 'err',
          text: json.reason || 'NEPSE floor sheet not published yet for current session.',
        });
      } else {
        setStatusMsg({
          kind: 'ok',
          text: `${json.tradingDate}: ${json.contractsCount.toLocaleString()} contracts synced (${json.source}, ${json.validationStatus}).`,
        });
        onDataUpdated(json.tradingDate);
      }
    } catch (err) {
      setStatusMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Official NEPSE sync failed',
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importText.trim()) return;
    setImporting(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/floorsheet/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: importText,
          tradingDate: importDate.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || `Import failed (HTTP ${res.status})`);
      }
      setStatusMsg({
        kind: 'ok',
        text: `Imported ${json.contractsCount.toLocaleString()} validated contracts for ${json.tradingDate}.`,
      });
      setImportText('');
      setImportOpen(false);
      onDataUpdated(json.tradingDate);
    } catch (err) {
      setStatusMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Floor sheet import failed',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const sortedDescDates = [...availableDates].sort((a, b) => b.localeCompare(a));

  return (
    <div className="space-y-3">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {title}
            </h1>
            {validation && (
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border ${
                  validation.status === 'Complete'
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : validation.status === 'Partial'
                      ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30'
                      : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30'
                }`}
              >
                {validation.status === 'Complete' ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5" />
                )}
                {validation.source} · {validation.status} (
                {validation.validRowCount.toLocaleString()} contracts)
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {subtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {rightExtra}

          {sortedDescDates.length > 0 && (
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
              <span>Session</span>
              <select
                value={selectedDate}
                onChange={(e) => onDateChange(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {sortedDescDates.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          )}

          <button
            type="button"
            onClick={() => setFormulaModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
          >
            <BookOpen className="w-3.5 h-3.5" />
            10 Metrics Formulas
          </button>

          <button
            type="button"
            onClick={() => setImportOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            Import CSV / JSON
          </button>

          <button
            type="button"
            disabled={syncing}
            onClick={handleSyncOfficial}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 px-3 py-1.5 text-xs font-medium text-white transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Syncing NEPSE…' : 'Sync Official Floor Sheet'}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
            statusMsg.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
          }`}
        >
          <span>{statusMsg.text}</span>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="p-0.5 hover:opacity-70"
            aria-label="Dismiss status message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {importOpen && (
        <form
          onSubmit={handleImportSubmit}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Import NEPSE Floor Sheet CSV or JSON Export
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Accepts NEPSE floor sheet CSV (Contract No, Symbol, Buyer, Seller, Quantity, Rate, Amount) or JSON array/response.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              aria-label="Close import panel"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2">
              <span>Fallback Trading Date (YYYY-MM-DD):</span>
              <input
                type="date"
                value={importDate}
                onChange={(e) => setImportDate(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1 text-xs text-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-700">
              <Database className="w-3.5 h-3.5" />
              Choose CSV/JSON File
              <input
                type="file"
                accept=".csv,.json,.txt"
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>
          </div>

          <textarea
            rows={5}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder="Paste NEPSE floor sheet CSV lines or JSON contract array here..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-2.5 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={importing || !importText.trim()}
              className="rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-white"
            >
              {importing ? 'Validating & Saving…' : 'Validate & Archive Session'}
            </button>
          </div>
        </form>
      )}

      {formulaModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60">
          <div className="w-full max-w-3xl max-h-[85vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Documented Floor Sheet Metrics & Formulas
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Transparent calculations & limitations across broker concentration, flow imbalance, and multi-session persistence.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFormulaModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Close formulas modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              {formulas.map((f) => (
                <div
                  key={f.key}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {f.code} — {f.name}
                    </span>
                    <span className="text-xs font-mono text-indigo-600 dark:text-indigo-400">
                      Range: {f.range}
                    </span>
                  </div>
                  <p className="text-xs font-mono text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded px-2 py-1">
                    {f.formula}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {f.interpretation}
                  </p>
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    Caveat: {f.caveats}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const EmptyFloorSheetState: React.FC<{
  note?: string | null;
}> = ({ note }) => (
  <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-8 text-center space-y-2">
    <Database className="w-8 h-8 mx-auto text-slate-400" />
    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
      No Floor Sheet Snapshot Archived Yet
    </h3>
    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xl mx-auto leading-relaxed">
      {note ||
        'Use "Sync Official Floor Sheet" above to pull today’s NEPSE floor sheet & closing prices, or "Import CSV / JSON" to archive an exported NEPSE floor sheet file. No synthetic floor sheet trades are ever fabricated.'}
    </p>
  </div>
);
