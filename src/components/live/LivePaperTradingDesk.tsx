import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  Check,
  RefreshCw,
  RotateCcw,
  Shield,
  Sliders,
  Wallet,
} from 'lucide-react';
import type {
  PaperTradeClosedEntry,
  PaperTradingState,
  RiskManagementConfig,
} from '../../types/liveMarket';
import { formatInt, formatNum } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LivePaperTradingDeskProps {
  paperState: PaperTradingState | null;
  loading: boolean;
  theme: LiveThemeTokens;
  onRefresh: () => void;
  onOpenDeepDive: (symbol: string) => void;
}

export const LivePaperTradingDesk: React.FC<LivePaperTradingDeskProps> = ({
  paperState,
  loading,
  theme,
  onRefresh,
  onOpenDeepDive,
}) => {
  const [cfg, setCfg] = useState<RiskManagementConfig | null>(
    paperState?.riskConfig ?? null
  );
  const [savingCfg, setSavingCfg] = useState(false);
  const [cfgSavedNote, setCfgSavedNote] = useState<string | null>(null);
  const [journalDrafts, setJournalDrafts] = useState<Record<string, string>>({});
  const [closingId, setClosingId] = useState<string | null>(null);
  const [exitPriceDrafts, setExitPriceDrafts] = useState<Record<string, string>>({});
  const [exitReasonDrafts, setExitReasonDrafts] = useState<
    Record<string, PaperTradeClosedEntry['exitReason']>
  >({});
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (paperState?.riskConfig) {
      setCfg(paperState.riskConfig);
    }
  }, [paperState?.riskConfig]);

  const handleSaveConfig = async (resetAccount = false) => {
    if (!cfg) return;
    setSavingCfg(true);
    setActionError(null);
    setCfgSavedNote(null);
    try {
      const res = await fetch('/api/live/paper/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...cfg, resetAccount }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Failed to update risk configuration');
      setCfgSavedNote(
        resetAccount
          ? 'Paper trading account reset to starting capital.'
          : 'Risk management configuration saved.'
      );
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save config');
    } finally {
      setSavingCfg(false);
    }
  };

  const handleClosePosition = async (id: string, defaultPrice: number) => {
    setClosingId(id);
    setActionError(null);
    try {
      const exitPrice = Number(exitPriceDrafts[id]) || defaultPrice;
      const exitReason = exitReasonDrafts[id] || 'Manual Exit';
      const lessonNotes = journalDrafts[id] || '';
      const res = await fetch(`/api/live/paper/close/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exitPrice, exitReason, lessonNotes }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Failed to close position');
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to close position');
    } finally {
      setClosingId(null);
    }
  };

  const handleSaveJournalNote = async (id: string) => {
    const lessonNotes = journalDrafts[id];
    if (lessonNotes === undefined) return;
    setActionError(null);
    try {
      const res = await fetch(`/api/live/paper/journal/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lessonNotes }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || 'Failed to update trade journal');
      }
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save journal note');
    }
  };

  if (!paperState || !cfg) {
    return (
      <div className={`border rounded-xl p-6 text-xs ${theme.sectionCard} ${theme.mutedText}`}>
        Loading Paper Trading &amp; Risk Management Desk…
      </div>
    );
  }

  const m = paperState.metrics;
  const sectorEntries = Object.entries(m.sectorExposurePct).sort((a, b) => b[1] - a[1]);

  return (
    <div className="space-y-5">
      {/* 1. Portfolio Equity, Performance & Exposure Summary */}
      <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
          <div className="flex items-center gap-2">
            <Wallet className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
            <div>
              <h2 className={`font-display text-base font-bold ${theme.headingText}`}>
                Paper Trading Desk, Risk Controls &amp; Trade Journal
              </h2>
              <p className={`text-xs ${theme.mutedText}`}>
                Tracks after-fee paper executions using real NEPSE brokerage slabs, SEBON 0.015%, DP Rs 25, CGT, slippage, T+2 settlement rules, and sector concentration caps.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Sync Live MTM</span>
          </button>
        </div>

        {actionError && (
          <div className={`p-2.5 rounded border text-xs ${theme.negativeText} ${theme.subSurface}`}>
            {actionError}
          </div>
        )}

        {m.dailyLossLimitBreached && (
          <div className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${theme.badgeDelayed}`}>
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Daily realized loss limit breached ({m.dailyRealizedLossPct.toFixed(2)}% &gt;= {cfg.maxDailyLossPct}%). New paper entries are blocked to enforce capital preservation.
            </span>
          </div>
        )}

        {/* Primary KPI Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs">
          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Total Equity</div>
            <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
              Rs {formatInt(Math.round(m.totalEquityNpr))}
            </div>
            <div className={`font-mono text-[11px] tabular-nums ${m.totalReturnPct >= 0 ? theme.positiveText : theme.negativeText}`}>
              {m.totalReturnPct >= 0 ? '+' : ''}{m.totalReturnPct.toFixed(2)}% vs start
            </div>
          </div>

          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Cash / Open Exposure</div>
            <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
              Rs {formatInt(Math.round(m.cashBalanceNpr))}
            </div>
            <div className={`font-mono text-[11px] tabular-nums ${m.totalExposurePct > cfg.maxTotalExposurePct ? theme.negativeText : theme.mutedText}`}>
              {m.totalExposurePct.toFixed(1)}% deployed (cap {cfg.maxTotalExposurePct}%)
            </div>
          </div>

          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Realized / Unrealized</div>
            <div className={`font-mono text-sm font-bold tabular-nums mt-0.5 ${m.realizedPnlNpr >= 0 ? theme.positiveText : theme.negativeText}`}>
              {m.realizedPnlNpr >= 0 ? '+' : ''}Rs {formatInt(Math.round(m.realizedPnlNpr))}
            </div>
            <div className={`font-mono text-[11px] tabular-nums ${m.unrealizedPnlNpr >= 0 ? theme.positiveText : theme.negativeText}`}>
              MTM {m.unrealizedPnlNpr >= 0 ? '+' : ''}Rs {formatInt(Math.round(m.unrealizedPnlNpr))}
            </div>
          </div>

          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Win Rate ({m.totalClosedTrades} closed)</div>
            <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${m.winRatePct >= 50 ? theme.positiveText : theme.warningText}`}>
              {m.winRatePct.toFixed(1)}%
            </div>
            <div className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
              PF {m.profitFactor !== null ? m.profitFactor.toFixed(2) : '∞'}
            </div>
          </div>

          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Avg Win / Avg Loss</div>
            <div className={`font-mono text-xs font-bold tabular-nums mt-0.5 ${theme.positiveText}`}>
              +{m.avgWinPct.toFixed(2)}% (Rs {formatInt(Math.round(m.avgWinNpr))})
            </div>
            <div className={`font-mono text-[11px] tabular-nums ${theme.negativeText}`}>
              -{m.avgLossPct.toFixed(2)}% (Rs {formatInt(Math.round(m.avgLossNpr))})
            </div>
          </div>

          <div className={`p-3 rounded-lg border ${theme.subSurface}`}>
            <div className={`text-[11px] ${theme.mutedText}`}>Max Drawdown / Expectancy</div>
            <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.negativeText}`}>
              -{m.maxDrawdownPct.toFixed(2)}%
            </div>
            <div className={`font-mono text-[11px] tabular-nums ${m.expectancyNpr >= 0 ? theme.positiveText : theme.negativeText}`}>
              Exp {m.expectancyNpr >= 0 ? '+' : ''}Rs {formatInt(Math.round(m.expectancyNpr))}/tr
            </div>
          </div>
        </div>

        {/* Sector Exposure Meter */}
        {sectorEntries.length > 0 && (
          <div className={`p-3 rounded-lg border space-y-2 ${theme.subSurface}`}>
            <div className="flex items-center justify-between text-xs">
              <span className={`font-semibold inline-flex items-center gap-1.5 ${theme.headingText}`}>
                <Shield className={`w-3.5 h-3.5 ${theme.accentText}`} />
                <span>Portfolio Sector Exposure Monitor (Limit {cfg.maxSectorExposurePct}% / sector)</span>
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px] font-mono tabular-nums">
              {sectorEntries.map(([sec, pct]) => (
                <div key={sec} className="space-y-1">
                  <div className="flex justify-between">
                    <span className={`font-sans ${theme.bodyText}`}>{sec}</span>
                    <span className={pct > cfg.maxSectorExposurePct ? theme.negativeText : theme.headingText}>
                      {pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className={`h-1.5 rounded overflow-hidden ${theme.barTrack}`}>
                    <div
                      style={{ width: `${Math.min(100, pct)}%` }}
                      className={`h-full ${pct > cfg.maxSectorExposurePct ? 'bg-rose-500' : 'bg-blue-500'}`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 2. Configurable Risk Management Rules */}
      <section className={`border rounded-xl p-4 sm:p-5 space-y-3 ${theme.sectionCard}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-sm font-bold">
            <Sliders className={`w-4 h-4 ${theme.accentText}`} />
            <span className={theme.headingText}>Risk Management &amp; Execution Parameters</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={savingCfg}
              onClick={() => void handleSaveConfig(false)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded whitespace-nowrap ${theme.accentButton}`}
            >
              <Check className="w-3.5 h-3.5" />
              <span>Save Rules</span>
            </button>
            <button
              type="button"
              disabled={savingCfg}
              onClick={() => void handleSaveConfig(true)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap ${theme.subSurface} ${theme.negativeText}`}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Paper Account</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>Account Capital (NPR)</span>
            <input
              type="number"
              step={50000}
              value={cfg.accountCapitalNpr}
              onChange={(e) => setCfg({ ...cfg, accountCapitalNpr: Number(e.target.value) || 100_000 })}
              className={`w-full px-2.5 py-1.5 rounded border font-mono ${theme.inputBg}`}
            />
          </label>
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>Risk / Trade (%)</span>
            <input
              type="number"
              step="0.25"
              value={cfg.riskPerTradePct}
              onChange={(e) => setCfg({ ...cfg, riskPerTradePct: Number(e.target.value) || 1 })}
              className={`w-full px-2.5 py-1.5 rounded border font-mono ${theme.inputBg}`}
            />
          </label>
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>Max Daily Loss (%)</span>
            <input
              type="number"
              step="0.5"
              value={cfg.maxDailyLossPct}
              onChange={(e) => setCfg({ ...cfg, maxDailyLossPct: Number(e.target.value) || 3 })}
              className={`w-full px-2.5 py-1.5 rounded border font-mono ${theme.inputBg}`}
            />
          </label>
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>Max Stock / Sector (%)</span>
            <div className="flex gap-1">
              <input
                type="number"
                value={cfg.maxSingleStockPct}
                onChange={(e) => setCfg({ ...cfg, maxSingleStockPct: Number(e.target.value) || 20 })}
                className={`w-1/2 px-2 py-1.5 rounded border font-mono ${theme.inputBg}`}
              />
              <input
                type="number"
                value={cfg.maxSectorExposurePct}
                onChange={(e) => setCfg({ ...cfg, maxSectorExposurePct: Number(e.target.value) || 35 })}
                className={`w-1/2 px-2 py-1.5 rounded border font-mono ${theme.inputBg}`}
              />
            </div>
          </label>
          <label className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>Slippage (%) &amp; Min Net R:R</span>
            <div className="flex gap-1">
              <input
                type="number"
                step="0.05"
                value={cfg.slippagePct}
                onChange={(e) => setCfg({ ...cfg, slippagePct: Number(e.target.value) || 0 })}
                className={`w-1/2 px-2 py-1.5 rounded border font-mono ${theme.inputBg}`}
              />
              <input
                type="number"
                step="0.1"
                value={cfg.minNetRr}
                onChange={(e) => setCfg({ ...cfg, minNetRr: Number(e.target.value) || 1.5 })}
                className={`w-1/2 px-2 py-1.5 rounded border font-mono ${theme.inputBg}`}
              />
            </div>
          </label>
          <div className="space-y-1">
            <span className={`block text-[11px] ${theme.mutedText}`}>CGT &amp; Auto SL/TP</span>
            <div className="flex items-center gap-1.5 pt-1">
              <select
                value={cfg.cgtRatePct}
                onChange={(e) => setCfg({ ...cfg, cgtRatePct: Number(e.target.value) === 5 ? 5 : 7.5 })}
                className={`px-2 py-1.5 rounded border font-mono text-xs ${theme.inputBg}`}
              >
                <option value={7.5}>7.5% ST</option>
                <option value={5}>5.0% LT</option>
              </select>
              <label className={`inline-flex items-center gap-1 text-[11px] cursor-pointer ${theme.bodyText}`}>
                <input
                  type="checkbox"
                  checked={cfg.autoCloseOnSlTp}
                  onChange={(e) => setCfg({ ...cfg, autoCloseOnSlTp: e.target.checked })}
                />
                <span>Auto Exit</span>
              </label>
            </div>
          </div>
        </div>

        {cfgSavedNote && <div className={`text-xs ${theme.positiveText}`}>{cfgSavedNote}</div>}
      </section>

      {/* 3. Open Paper Positions */}
      <section className={`border rounded-xl p-4 sm:p-5 space-y-3 ${theme.sectionCard}`}>
        <div className="flex items-center justify-between">
          <h3 className={`font-display text-sm font-bold ${theme.headingText}`}>
            Open Paper Positions ({paperState.openPositions.length})
          </h3>
          <span className={`text-[11px] ${theme.mutedText}`}>
            Live mark-to-market deducts estimated sell fees &amp; CGT
          </span>
        </div>

        <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                <th className="py-2 px-3 font-medium">Ticker / Setup</th>
                <th className="py-2 px-3 font-medium text-right">Shares</th>
                <th className="py-2 px-3 font-medium text-right">Entry / Live LTP</th>
                <th className="py-2 px-3 font-medium text-right">SL / T1</th>
                <th className="py-2 px-3 font-medium text-right">Unrealized Net P&amp;L</th>
                <th className="py-2 px-3 font-medium">Exit Control</th>
              </tr>
            </thead>
            <tbody className={`divide-y font-mono tabular-nums ${theme.divider}`}>
              {paperState.openPositions.length === 0 ? (
                <tr>
                  <td colSpan={6} className={`py-6 text-center font-sans ${theme.mutedText}`}>
                    No open paper positions. Select any Long Setup in Trade Setups &amp; Depth to size and execute a paper position.
                  </td>
                </tr>
              ) : (
                paperState.openPositions.map((pos) => {
                  const pnl = pos.unrealizedNetPnlNpr ?? 0;
                  const pnlPct = pos.unrealizedNetPnlPct ?? 0;
                  const liveP = pos.liveLtp ?? pos.entryPrice;
                  return (
                    <tr key={pos.id} className={theme.tableRowHover}>
                      <td className="py-2.5 px-3">
                        <button
                          type="button"
                          onClick={() => onOpenDeepDive(pos.symbol)}
                          className={`font-bold hover:underline ${theme.accentText}`}
                        >
                          {pos.symbol}
                        </button>
                        <div className={`font-sans text-[11px] ${theme.mutedText}`}>
                          {pos.setupType} · {pos.confirmationTier}
                        </div>
                        {pos.liveAlertFlag && (
                          <div className={`font-sans text-[11px] font-semibold ${theme.warningText}`}>
                            {pos.liveAlertFlag}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">{formatInt(pos.shares)}</td>
                      <td className="py-2.5 px-3 text-right">
                        <div>Rs {formatNum(pos.entryPrice, 1)}</div>
                        <div className={`text-[11px] ${theme.headingText}`}>LTP Rs {formatNum(liveP, 1)}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className={theme.negativeText}>SL {formatNum(pos.stopLoss, 1)}</div>
                        <div className={theme.positiveText}>T1 {formatNum(pos.targets[0] ?? pos.entryPrice, 1)}</div>
                      </td>
                      <td className={`py-2.5 px-3 text-right font-semibold ${pnl >= 0 ? theme.positiveText : theme.negativeText}`}>
                        <div>{pnl >= 0 ? '+' : ''}Rs {formatInt(Math.round(pnl))}</div>
                        <div className="text-[11px]">{pnlPct >= 0 ? '+' : ''}{pnlPct.toFixed(2)}%</div>
                      </td>
                      <td className="py-2.5 px-3 font-sans">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="number"
                            step="0.1"
                            placeholder={String(liveP)}
                            value={exitPriceDrafts[pos.id] ?? ''}
                            onChange={(e) =>
                              setExitPriceDrafts({ ...exitPriceDrafts, [pos.id]: e.target.value })
                            }
                            className={`w-20 px-2 py-1 rounded border font-mono text-xs ${theme.inputBg}`}
                          />
                          <select
                            value={exitReasonDrafts[pos.id] ?? 'Manual Exit'}
                            onChange={(e) =>
                              setExitReasonDrafts({
                                ...exitReasonDrafts,
                                [pos.id]: e.target.value as PaperTradeClosedEntry['exitReason'],
                              })
                            }
                            className={`px-2 py-1 rounded border text-[11px] ${theme.inputBg}`}
                          >
                            <option value="Manual Exit">Manual Exit</option>
                            <option value="Target Hit">Target Hit</option>
                            <option value="Stop-Loss Hit">Stop-Loss Hit</option>
                            <option value="Exit Warning">Exit Warning</option>
                          </select>
                          <button
                            type="button"
                            disabled={closingId === pos.id}
                            onClick={() => void handleClosePosition(pos.id, liveP)}
                            className={`px-2.5 py-1 text-[11px] font-semibold rounded border whitespace-nowrap ${theme.sectionCard} ${theme.negativeText}`}
                          >
                            {closingId === pos.id ? 'Closing…' : 'Close'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. Closed Trade Journal */}
      <section className={`border rounded-xl p-4 sm:p-5 space-y-3 ${theme.sectionCard}`}>
        <div className="flex items-center gap-2">
          <BookMarked className={`w-4 h-4 ${theme.accentText}`} />
          <h3 className={`font-display text-sm font-bold ${theme.headingText}`}>
            Closed Trade Journal ({paperState.closedTrades.length})
          </h3>
        </div>

        <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                <th className="py-2 px-3 font-medium">Ticker / Setup</th>
                <th className="py-2 px-3 font-medium text-right">Qty</th>
                <th className="py-2 px-3 font-medium text-right">Entry → Exit</th>
                <th className="py-2 px-3 font-medium text-right">Fees + CGT</th>
                <th className="py-2 px-3 font-medium text-right">Net P&amp;L</th>
                <th className="py-2 px-3 font-medium">Post-Trade Review / Notes</th>
              </tr>
            </thead>
            <tbody className={`divide-y font-mono tabular-nums ${theme.divider}`}>
              {paperState.closedTrades.length === 0 ? (
                <tr>
                  <td colSpan={6} className={`py-6 text-center font-sans ${theme.mutedText}`}>
                    Closed paper trades will log automatically here with exact NEPSE fees, CGT, and editable review notes.
                  </td>
                </tr>
              ) : (
                paperState.closedTrades.map((tr) => (
                  <tr key={tr.id} className={theme.tableRowHover}>
                    <td className="py-2 px-3">
                      <button
                        type="button"
                        onClick={() => onOpenDeepDive(tr.symbol)}
                        className={`font-bold hover:underline ${theme.accentText}`}
                      >
                        {tr.symbol}
                      </button>
                      <div className={`font-sans text-[11px] ${theme.mutedText}`}>
                        {tr.setupType} · {tr.exitReason}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right">{formatInt(tr.shares)}</td>
                    <td className="py-2 px-3 text-right">
                      Rs {formatNum(tr.entryPrice, 1)} → Rs {formatNum(tr.exitPrice, 1)}
                    </td>
                    <td className={`py-2 px-3 text-right ${theme.mutedText}`}>
                      Rs {formatInt(Math.round(tr.buyFeesNpr + tr.sellFeesNpr + tr.cgtNpr))}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-semibold ${
                        tr.netPnlNpr >= 0 ? theme.positiveText : theme.negativeText
                      }`}
                    >
                      <div>
                        {tr.netPnlNpr >= 0 ? '+' : ''}Rs {formatInt(Math.round(tr.netPnlNpr))}
                      </div>
                      <div className="text-[11px]">
                        {tr.netPnlPct >= 0 ? '+' : ''}{tr.netPnlPct.toFixed(2)}%
                      </div>
                    </td>
                    <td className="py-2 px-3 font-sans">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={journalDrafts[tr.id] ?? tr.lessonNotes ?? tr.notes ?? ''}
                          onChange={(e) =>
                            setJournalDrafts({ ...journalDrafts, [tr.id]: e.target.value })
                          }
                          placeholder="Add execution lesson…"
                          className={`flex-1 min-w-[160px] px-2 py-1 rounded border text-xs ${theme.inputBg}`}
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveJournalNote(tr.id)}
                          className={`px-2 py-1 text-[11px] rounded border whitespace-nowrap ${theme.sectionCard} ${theme.accentText}`}
                        >
                          Save
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
