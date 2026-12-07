import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  Moon,
  Radio,
  RefreshCw,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  BaselineHorizon,
  LiveMarketCommandSummary,
} from '../../types/liveMarket';
import { formatCrore, formatInt, formatNum, formatPct } from '../../utils/format';
import type { LiveThemeMode, LiveThemeTokens } from './liveTheme';

interface LiveCommandCenterProps {
  summary: LiveMarketCommandSummary;
  streamConnected: boolean;
  pollingNow: boolean;
  soundEnabled: boolean;
  themeMode: LiveThemeMode;
  theme: LiveThemeTokens;
  onChangeTheme: (mode: LiveThemeMode) => void;
  onToggleSound: () => void;
  onForcePoll: () => void;
  onChangeBaseline: (horizon: BaselineHorizon) => void;
  onChangePollInterval: (ms: number) => void;
  onFilterSector: (sector: string) => void;
  selectedSector: string;
}

export const LiveCommandCenter: React.FC<LiveCommandCenterProps> = ({
  summary,
  streamConnected,
  pollingNow,
  soundEnabled,
  themeMode,
  theme,
  onChangeTheme,
  onToggleSound,
  onForcePoll,
  onChangeBaseline,
  onChangePollInterval,
  onFilterSector,
  selectedSector,
}) => {
  const modeMeta: Record<
    LiveMarketCommandSummary['dataMode'],
    { label: string; toneClass: string }
  > = {
    LIVE: { label: 'LIVE FEED', toneClass: theme.badgeLive },
    DELAYED: { label: 'PORTAL DELAYED', toneClass: theme.badgeDelayed },
    CACHED: { label: 'CACHED SNAPSHOT', toneClass: theme.badgeDelayed },
    MARKET_CLOSED: { label: 'MARKET CLOSED · LAST SESSION', toneClass: theme.badgeClosed },
    HISTORICAL_EOD: { label: 'HISTORICAL EOD', toneClass: theme.badgeHistorical },
  };

  const activeMode = modeMeta[summary.dataMode];
  const nepse = summary.nepseIndex;
  const sens = summary.sensitiveIndex;
  const flt = summary.floatIndex;

  const observedTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kathmandu',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(summary.observedAt));

  const sentimentColor =
    summary.sentimentLabel === 'Bullish'
      ? theme.positiveText
      : summary.sentimentLabel === 'Constructive'
        ? theme.accentText
        : summary.sentimentLabel === 'Bearish'
          ? theme.negativeText
          : theme.warningText;

  return (
    <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
      {/* Top Terminal Status & Controls Bar */}
      <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0">
          <div className="flex items-center gap-2">
            <Radio
              className={`w-4 h-4 shrink-0 ${
                streamConnected && summary.dataMode === 'LIVE'
                  ? theme.positiveText
                  : streamConnected
                    ? theme.accentText
                    : theme.warningText
              }`}
            />
            <h2 className={`font-display text-base sm:text-lg font-bold tracking-tight whitespace-nowrap ${theme.headingText}`}>
              NEPSE Quantum Terminal
            </h2>
          </div>

          <span
            className={`px-2 py-0.5 text-[11px] font-mono font-semibold border rounded ${activeMode.toneClass} whitespace-nowrap`}
          >
            {activeMode.label}
          </span>

          <span className={`text-xs font-mono tabular-nums whitespace-nowrap ${theme.mutedText}`}>
            Session {summary.tradingDate} · Obs {observedTime} NPT
            {summary.nepseAsOf ? ` · NEPSE ${summary.nepseAsOf.slice(11, 19)}` : ''}
          </span>

          <span className={`text-xs hidden xl:inline truncate max-w-xs ${theme.subtleText}`}>
            Source: {summary.sourceName} ({summary.sourceLatencyMs}ms)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Dark / Light Theme Switcher */}
          <div
            role="group"
            aria-label="Live terminal theme"
            className={`inline-flex items-center p-0.5 rounded-md border text-xs ${theme.segmentedBg}`}
          >
            <button
              type="button"
              onClick={() => onChangeTheme('dark')}
              aria-pressed={themeMode === 'dark'}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                themeMode === 'dark' ? theme.activeTab : theme.inactiveTab
              }`}
            >
              <Moon className="w-3 h-3" />
              <span>Dark</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeTheme('light')}
              aria-pressed={themeMode === 'light'}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                themeMode === 'light' ? theme.activeTab : theme.inactiveTab
              }`}
            >
              <Sun className="w-3 h-3" />
              <span>Light</span>
            </button>
          </div>

          {/* Historical Baseline Switcher */}
          <div className={`inline-flex items-center p-0.5 rounded-md border text-xs ${theme.segmentedBg}`}>
            {(['1d', '5d', '20d'] as BaselineHorizon[]).map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => onChangeBaseline(h)}
                className={`px-2.5 py-1 rounded text-[11px] font-mono font-medium transition-colors whitespace-nowrap shrink-0 ${
                  summary.baselineHorizon === h ? theme.activeTab : theme.inactiveTab
                }`}
              >
                {h.toUpperCase()} Base
              </button>
            ))}
          </div>

          {/* Refresh Interval Selector */}
          <select
            aria-label="Live polling interval"
            value={summary.pollIntervalMs}
            onChange={(e) => onChangePollInterval(Number(e.target.value))}
            className={`px-2.5 py-1.5 text-xs font-mono rounded-md border focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
          >
            <option value={1000}>1.0s Live Cadence</option>
            <option value={1500}>1.5s Live Cadence</option>
            <option value={3000}>3.0s Cadence</option>
            <option value={5000}>5.0s Cadence</option>
            <option value={10000}>10.0s Cadence</option>
          </select>

          <button
            type="button"
            onClick={onToggleSound}
            title={soundEnabled ? 'Mute sound alerts' : 'Enable sound alerts'}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              soundEnabled
                ? theme.badgeDelayed
                : `${theme.subSurface} ${theme.mutedText} ${theme.subSurfaceHover}`
            }`}
          >
            {soundEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            <span>{soundEnabled ? 'Sound On' : 'Muted'}</span>
          </button>

          <button
            type="button"
            onClick={onForcePoll}
            disabled={pollingNow}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${theme.accentButton}`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${pollingNow ? 'animate-spin' : ''}`} />
            <span>{pollingNow ? 'Syncing…' : 'Sync Live'}</span>
          </button>
        </div>
      </div>

      {summary.lastError && (
        <div className={`px-3 py-2 rounded-md border text-xs flex items-center gap-2 ${theme.badgeDelayed}`}>
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>Feed warning: {summary.lastError}</span>
        </div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className={`border rounded-lg p-3 space-y-1 ${theme.subSurface}`}>
          <div className={`text-[11px] font-medium ${theme.mutedText}`}>NEPSE Index</div>
          <div className={`font-mono text-lg font-bold tabular-nums ${theme.headingText}`}>
            {nepse ? formatNum(nepse.currentValue, 2) : 'Unavailable'}
          </div>
          {nepse && (
            <div
              className={`font-mono text-xs tabular-nums flex items-center gap-1 ${
                nepse.perChange >= 0 ? theme.positiveText : theme.negativeText
              }`}
            >
              {nepse.perChange >= 0 ? (
                <ArrowUpRight className="w-3.5 h-3.5" />
              ) : (
                <ArrowDownRight className="w-3.5 h-3.5" />
              )}
              <span>
                {nepse.change >= 0 ? '+' : ''}
                {formatNum(nepse.change, 2)} ({formatPct(nepse.perChange)})
              </span>
            </div>
          )}
        </div>

        <div className={`border rounded-lg p-3 space-y-1 ${theme.subSurface}`}>
          <div className={`text-[11px] font-medium ${theme.mutedText}`}>Sensitive · Float</div>
          <div className={`font-mono text-lg font-bold tabular-nums ${theme.headingText}`}>
            {sens ? formatNum(sens.currentValue, 2) : 'Unavailable'}
          </div>
          <div className={`font-mono text-xs tabular-nums flex items-center gap-2 ${theme.mutedText}`}>
            {sens && (
              <span className={sens.perChange >= 0 ? theme.positiveText : theme.negativeText}>
                {formatPct(sens.perChange)}
              </span>
            )}
            {flt && <span>· Flt {formatNum(flt.currentValue, 2)}</span>}
          </div>
        </div>

        <div className={`border rounded-lg p-3 space-y-1 ${theme.subSurface}`}>
          <div className={`text-[11px] font-medium ${theme.mutedText}`}>Total Market Turnover</div>
          <div className={`font-mono text-lg font-bold tabular-nums ${theme.headingText}`}>
            Rs {formatCrore(summary.totalTurnover)} Cr
          </div>
          <div className={`font-mono text-xs tabular-nums ${theme.mutedText}`}>
            {formatInt(summary.totalScripsTraded)} active scrips
          </div>
        </div>

        <div className={`border rounded-lg p-3 space-y-1 ${theme.subSurface}`}>
          <div className={`text-[11px] font-medium ${theme.mutedText}`}>Volume &amp; Trades</div>
          <div className={`font-mono text-lg font-bold tabular-nums ${theme.headingText}`}>
            {formatInt(summary.totalVolume)}
          </div>
          <div className={`font-mono text-xs tabular-nums ${theme.mutedText}`}>
            {summary.totalTransactions > 0
              ? `${formatInt(summary.totalTransactions)} transactions`
              : 'Trades count unavailable'}
          </div>
        </div>

        <div className={`border rounded-lg p-3 space-y-1.5 ${theme.subSurface}`}>
          <div className={`flex items-center justify-between text-[11px] font-medium ${theme.mutedText}`}>
            <span>Market Breadth</span>
            <span className={`font-mono tabular-nums ${theme.bodyText}`}>
              {summary.adRatio.toFixed(2)}x A/D
            </span>
          </div>
          <div className="font-mono text-xs tabular-nums flex items-center justify-between">
            <span className={theme.positiveText}>{summary.advancers} Up</span>
            <span className={theme.negativeText}>{summary.decliners} Down</span>
            <span className={theme.mutedText}>{summary.unchanged} Flat</span>
          </div>
          <div className={`h-2 rounded overflow-hidden flex ${theme.barTrack}`}>
            <div
              style={{
                width: `${
                  summary.advancers + summary.decliners + summary.unchanged > 0
                    ? (summary.advancers /
                        (summary.advancers + summary.decliners + summary.unchanged)) *
                      100
                    : 50
                }%`,
              }}
              className="bg-emerald-500"
            />
            <div
              style={{
                width: `${
                  summary.advancers + summary.decliners + summary.unchanged > 0
                    ? (summary.decliners /
                        (summary.advancers + summary.decliners + summary.unchanged)) *
                      100
                    : 50
                }%`,
              }}
              className="bg-rose-500"
            />
          </div>
        </div>

        <div className={`border rounded-lg p-3 space-y-1.5 ${theme.subSurface}`}>
          <div className={`flex items-center justify-between text-[11px] font-medium ${theme.mutedText}`}>
            <span>Turnover Pressure</span>
            <span className={`font-mono font-semibold ${sentimentColor}`}>
              {summary.sentimentLabel}
            </span>
          </div>
          <div className="font-mono text-xs tabular-nums flex items-center justify-between">
            <span className={theme.positiveText}>Buy {summary.buyingPressurePct.toFixed(0)}%</span>
            <span className={theme.mutedText}>Bal {summary.neutralPressurePct.toFixed(0)}%</span>
            <span className={theme.negativeText}>Sell {summary.sellingPressurePct.toFixed(0)}%</span>
          </div>
          <div className={`h-2 rounded overflow-hidden flex ${theme.barTrack}`}>
            <div style={{ width: `${summary.buyingPressurePct}%` }} className="bg-emerald-500" />
            <div style={{ width: `${summary.neutralPressurePct}%` }} className="bg-slate-500" />
            <div style={{ width: `${summary.sellingPressurePct}%` }} className="bg-rose-500" />
          </div>
        </div>
      </div>

      {/* Market Sentiment + 5-Min Shift + Time Normalization Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 text-xs">
        <div className={`lg:col-span-6 border rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 ${theme.subSurface}`}>
          <Activity className={`w-4 h-4 mt-0.5 shrink-0 ${sentimentColor}`} />
          <div className="space-y-0.5">
            <div className={`font-semibold ${theme.bodyText}`}>
              Sentiment Meter: <span className={sentimentColor}>{summary.sentimentLabel}</span>{' '}
              <span className={`font-mono tabular-nums ${theme.mutedText}`}>
                ({summary.sentimentScore.toFixed(0)}/100)
              </span>
            </div>
            <p className={`leading-relaxed ${theme.mutedText}`}>{summary.sentimentExplanation}</p>
          </div>
        </div>

        <div className={`lg:col-span-6 border rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 ${theme.subSurface}`}>
          <Clock className={`w-4 h-4 mt-0.5 shrink-0 ${theme.accentText}`} />
          <div className="space-y-0.5">
            <div className={`font-semibold flex flex-wrap items-center gap-x-2 ${theme.bodyText}`}>
              <span>5-Min Shift &amp; Session Normalization</span>
              <span className={`font-mono text-[11px] tabular-nums ${theme.accentText}`}>
                ({summary.sessionProgressPct.toFixed(0)}% session elapsed)
              </span>
            </div>
            <p className={`leading-relaxed ${theme.mutedText}`}>
              {summary.fiveMinuteShiftSummary} · {summary.baselineWindowLabel}.
            </p>
          </div>
        </div>
      </div>

      {/* Interactive Sector Sub-Indices Bar */}
      <div className="space-y-1.5">
        <div className={`flex items-center justify-between text-[11px] ${theme.mutedText}`}>
          <span>Sector Indices &amp; Turnover Share (click a sector to filter Radar &amp; Heatmap)</span>
          {selectedSector !== 'ALL' && (
            <button
              type="button"
              onClick={() => onFilterSector('ALL')}
              className={`hover:underline font-medium ${theme.accentText}`}
            >
              Reset sector filter ({selectedSector})
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
          {summary.sectorIndices.slice(0, 12).map((sec) => {
            const active = selectedSector === sec.sector;
            const chg = sec.indexChangePct ?? sec.avgChangePct;
            return (
              <button
                key={sec.sector}
                type="button"
                onClick={() => onFilterSector(active ? 'ALL' : sec.sector)}
                className={`text-left px-2.5 py-2 rounded-md border transition-colors ${
                  active
                    ? theme.activeChip
                    : `${theme.subSurface} ${theme.subSurfaceHover}`
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[11px]">
                  <span className={`font-medium truncate ${theme.bodyText}`}>{sec.sector}</span>
                  <span
                    className={`font-mono tabular-nums shrink-0 ${
                      chg >= 0 ? theme.positiveText : theme.negativeText
                    }`}
                  >
                    {chg >= 0 ? '+' : ''}
                    {chg.toFixed(2)}%
                  </span>
                </div>
                <div className={`mt-1 flex items-center justify-between font-mono text-[10px] tabular-nums ${theme.mutedText}`}>
                  <span>{formatCrore(sec.turnover, 1)} Cr ({sec.turnoverSharePct}%)</span>
                  <span>
                    {sec.advancers}↑/{sec.decliners}↓
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
};
