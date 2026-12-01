import React, { useState } from 'react';
import {
  Bell,
  CheckCheck,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  AlertMetricType,
  AlertSeverity,
  LiveAlertEvent,
  LiveAlertRule,
} from '../../types/liveMarket';
import { formatNum, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LiveAlertsPanelProps {
  alerts: LiveAlertEvent[];
  rules: LiveAlertRule[];
  theme: LiveThemeTokens;
  onOpenDeepDive: (symbol: string) => void;
  onAcknowledgeAll: () => Promise<void>;
  onCreateRule: (input: {
    name?: string;
    symbol: string;
    metric: AlertMetricType;
    threshold: number;
    severity: AlertSeverity;
    cooldownMinutes: number;
  }) => Promise<void>;
  onToggleRule: (id: string, enabled: boolean) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
}

const METRIC_LABELS: Array<{ id: AlertMetricType; label: string; defaultThreshold: number }> = [
  { id: 'opportunity_score', label: 'Opportunity Score (>= 0-100)', defaultThreshold: 75 },
  { id: 'rvol', label: 'Relative Volume (RVOL >= x)', defaultThreshold: 3.0 },
  { id: 'rto', label: 'Relative Turnover (RTO >= x)', defaultThreshold: 3.0 },
  { id: 'anomaly_score', label: 'Anomaly Score (>= 0-100)', defaultThreshold: 80 },
  { id: 'change_pct', label: 'Price Change % (>= %)', defaultThreshold: 4.0 },
  { id: 'ltp_above', label: 'LTP Above (NPR >=)', defaultThreshold: 500 },
  { id: 'ltp_below', label: 'LTP Below (NPR <=)', defaultThreshold: 250 },
  { id: 'turnover', label: 'Turnover (NPR >=)', defaultThreshold: 50000000 },
  { id: 'volume', label: 'Volume (Shares >=)', defaultThreshold: 100000 },
];

export const LiveAlertsPanel: React.FC<LiveAlertsPanelProps> = ({
  alerts,
  rules,
  theme,
  onOpenDeepDive,
  onAcknowledgeAll,
  onCreateRule,
  onToggleRule,
  onDeleteRule,
}) => {
  const [tab, setTab] = useState<'feed' | 'rules'>('feed');
  const [symbol, setSymbol] = useState('MARKET');
  const [metric, setMetric] = useState<AlertMetricType>('rvol');
  const [threshold, setThreshold] = useState('3.0');
  const [severity, setSeverity] = useState<AlertSeverity>('High');
  const [cooldown, setCooldown] = useState('15');
  const [ruleName, setRuleName] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const severityStyles: Record<AlertSeverity, string> = theme.isDark
    ? {
        Critical: 'text-rose-300 border-rose-800 bg-rose-950/60',
        High: 'text-amber-300 border-amber-800 bg-amber-950/50',
        Medium: 'text-sky-300 border-sky-800 bg-sky-950/50',
        Info: 'text-slate-300 border-slate-700 bg-slate-900',
      }
    : {
        Critical: 'text-rose-800 border-rose-300 bg-rose-50',
        High: 'text-amber-800 border-amber-300 bg-amber-50',
        Medium: 'text-blue-800 border-blue-300 bg-blue-50',
        Info: 'text-slate-700 border-slate-300 bg-slate-100',
      };

  const unreadCount = alerts.filter((a) => !a.acknowledged).length;

  const formatTimeNpt = (iso: string) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kathmandu',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(iso));

  const handleSubmitRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const numThreshold = Number(threshold);
    const numCooldown = Number(cooldown);
    if (!Number.isFinite(numThreshold)) {
      setFormError('Enter a valid numeric threshold.');
      return;
    }
    setSaving(true);
    try {
      await onCreateRule({
        name: ruleName.trim() || undefined,
        symbol: symbol.trim().toUpperCase() || 'MARKET',
        metric,
        threshold: numThreshold,
        severity,
        cooldownMinutes: Number.isFinite(numCooldown) ? numCooldown : 15,
      });
      setRuleName('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save alert rule');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
      <div className={`flex flex-wrap items-center justify-between gap-2 pb-3 border-b ${theme.border}`}>
        <div className="flex items-center gap-2">
          <Bell className={`w-4 h-4 shrink-0 ${theme.warningText}`} />
          <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
            Live Surveillance Alerts
          </h3>
          {unreadCount > 0 && (
            <span className={`px-2 py-0.5 text-[11px] font-mono font-semibold border rounded tabular-nums ${theme.badgeDelayed}`}>
              {unreadCount} unread
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('feed')}
            className={`px-2.5 py-1 text-xs font-medium rounded border whitespace-nowrap ${
              tab === 'feed' ? theme.activeChip : theme.inactiveChip
            }`}
          >
            Event Feed ({alerts.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('rules')}
            className={`px-2.5 py-1 text-xs font-medium rounded border whitespace-nowrap ${
              tab === 'rules' ? theme.activeChip : theme.inactiveChip
            }`}
          >
            Rules ({rules.length})
          </button>
          {unreadCount > 0 && tab === 'feed' && (
            <button
              type="button"
              onClick={() => void onAcknowledgeAll()}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
            >
              <CheckCheck className={`w-3.5 h-3.5 ${theme.positiveText}`} />
              <span>Acknowledge</span>
            </button>
          )}
        </div>
      </div>

      {tab === 'feed' ? (
        <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
          {alerts.length === 0 ? (
            <div className={`py-8 text-center text-xs ${theme.mutedText}`}>
              No live surveillance alerts triggered in the current session yet.
            </div>
          ) : (
            alerts.slice(0, 40).map((ev) => (
              <div
                key={ev.id}
                className={`p-3 rounded-md border flex flex-wrap items-start justify-between gap-2 ${
                  ev.acknowledged ? `${theme.subSurface} opacity-75` : `${theme.sectionCard}`
                }`}
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded ${
                        severityStyles[ev.severity]
                      }`}
                    >
                      {ev.severity}
                    </span>
                    <span className={`text-[11px] font-mono ${theme.mutedText}`}>
                      {ev.category}
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenDeepDive(ev.symbol)}
                      className={`font-mono font-bold text-xs hover:underline ${theme.accentText}`}
                    >
                      {ev.symbol}
                    </button>
                    <span className={`font-mono text-[11px] tabular-nums ${theme.bodyText}`}>
                      LTP {formatNum(ev.ltp)} ({formatPct(ev.changePct)})
                    </span>
                  </div>
                  <div className={`text-xs font-semibold ${theme.headingText}`}>{ev.title}</div>
                  <div className={`text-[11px] ${theme.mutedText}`}>{ev.message}</div>
                  {ev.isProbabilistic && (
                    <div className="pt-1 space-y-1">
                      <div className={`text-[10px] font-mono font-semibold ${theme.accentText}`}>
                        Probabilistic Signal · {ev.probabilityBand || 'Multi-Factor Confluence'} (Not a guarantee)
                      </div>
                      {ev.confluenceFactors && ev.confluenceFactors.length > 0 && (
                        <div className={`text-[11px] font-mono ${theme.mutedText}`}>
                          Factors: {ev.confluenceFactors.join(' · ')}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div className={`text-[11px] font-mono tabular-nums whitespace-nowrap ${theme.subtleText}`}>
                  {formatTimeNpt(ev.timestamp)} NPT
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <form
            onSubmit={handleSubmitRule}
            className={`grid grid-cols-1 sm:grid-cols-6 gap-2 pb-3 border-b ${theme.border}`}
          >
            <input
              type="text"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              placeholder="Ticker or MARKET"
              aria-label="Alert target symbol or MARKET"
              className={`px-2.5 py-1.5 text-xs font-mono rounded border focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
            />
            <select
              value={metric}
              onChange={(e) => {
                const next = e.target.value as AlertMetricType;
                setMetric(next);
                const preset = METRIC_LABELS.find((m) => m.id === next);
                if (preset) setThreshold(String(preset.defaultThreshold));
              }}
              aria-label="Alert metric"
              className={`sm:col-span-2 px-2.5 py-1.5 text-xs rounded border focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
            >
              {METRIC_LABELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <input
              type="number"
              step="any"
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              placeholder="Threshold"
              aria-label="Threshold"
              className={`px-2.5 py-1.5 text-xs font-mono rounded border tabular-nums focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
            />
            <select
              value={severity}
              onChange={(e) => setSeverity(e.target.value as AlertSeverity)}
              aria-label="Severity"
              className={`px-2.5 py-1.5 text-xs rounded border focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
            >
              <option value="Critical">Critical</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
              <option value="Info">Info</option>
            </select>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={180}
                value={cooldown}
                onChange={(e) => setCooldown(e.target.value)}
                title="Cooldown minutes"
                aria-label="Cooldown minutes"
                className={`w-16 px-2 py-1.5 text-xs font-mono rounded border tabular-nums focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
              />
              <button
                type="submit"
                disabled={saving}
                className={`flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded whitespace-nowrap disabled:opacity-50 ${theme.accentButton}`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>
            <input
              type="text"
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
              placeholder="Optional rule label (e.g. Hydro volume surge)"
              className={`sm:col-span-6 px-2.5 py-1.5 text-xs rounded border focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
            />
          </form>

          {formError && (
            <div className={`text-xs ${theme.negativeText}`}>{formError}</div>
          )}

          <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1">
            {rules.map((rule) => (
              <div
                key={rule.id}
                className={`px-3 py-2 rounded-md border flex flex-wrap items-center justify-between gap-2 text-xs ${theme.subSurface}`}
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) => void onToggleRule(rule.id, e.target.checked)}
                    className="rounded border-slate-500 text-blue-600"
                    aria-label={`Toggle rule ${rule.name}`}
                  />
                  <span
                    className={`px-1.5 py-0.5 text-[10px] font-mono border rounded ${
                      severityStyles[rule.severity]
                    }`}
                  >
                    {rule.severity}
                  </span>
                  <span className={`font-mono font-bold ${theme.accentText}`}>{rule.symbol}</span>
                  <span className={`truncate ${theme.bodyText}`}>{rule.name}</span>
                  <span className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
                    ({rule.metric} · {rule.threshold} · {rule.cooldownMinutes}m cooldown)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void onDeleteRule(rule.id)}
                  aria-label={`Delete rule ${rule.name}`}
                  className={`p-1 ${theme.subtleText} hover:text-rose-500`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
