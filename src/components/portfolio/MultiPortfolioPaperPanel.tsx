import React, { useMemo, useState } from 'react';
import {
  Award,
  CheckCircle2,
  Play,
  RefreshCw,
  RotateCcw,
  Shield,
  Sliders,
  XCircle,
} from 'lucide-react';
import type { PaperTradingState } from '../../types/liveMarket';
import type {
  MultiPortfolioDashboardResponse,
  PaperPortfolioProfileId,
} from '../../types/tradeDeskIntel';

interface MultiPortfolioPaperPanelProps {
  dashboard: MultiPortfolioDashboardResponse | null;
  activeState: PaperTradingState | null;
  activeAccountId: PaperPortfolioProfileId;
  loading: boolean;
  onSelectAccount: (accountId: PaperPortfolioProfileId) => void;
  onRefresh: () => void;
  onUpdateAccountConfig: (
    accountId: PaperPortfolioProfileId,
    patch: { autoExecute?: boolean; requireApproval?: boolean; resetAccount?: boolean; accountCapitalNpr?: number }
  ) => Promise<void>;
  onApproveQueue: (queueId: string, note?: string) => Promise<void>;
  onRejectQueue: (queueId: string, note?: string) => Promise<void>;
  onAutoExecuteTopSignals: () => Promise<void>;
  onClosePosition: (accountId: PaperPortfolioProfileId, posId: string, exitPrice?: number) => Promise<void>;
  onInspectSymbol: (symbol: string) => void;
}

function fmtNpr(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(Math.round(val)).toLocaleString('en-US');
  return val < 0 ? `-NPR ${abs}` : `NPR ${abs}`;
}

export const MultiPortfolioPaperPanel: React.FC<MultiPortfolioPaperPanelProps> = ({
  dashboard,
  activeState,
  activeAccountId,
  loading,
  onSelectAccount,
  onRefresh,
  onUpdateAccountConfig,
  onApproveQueue,
  onRejectQueue,
  onAutoExecuteTopSignals,
  onClosePosition,
  onInspectSymbol,
}) => {
  const [subView, setSubView] = useState<'overview' | 'queue' | 'attribution' | 'audit'>('overview');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedOverview = useMemo(
    () =>
      dashboard?.portfolios.find((p) => p.profile.accountId === activeAccountId) ??
      dashboard?.portfolios[0] ??
      null,
    [dashboard, activeAccountId]
  );

  const pendingQueue = useMemo(
    () => (dashboard?.approvalQueue ?? []).filter((q) => q.status === 'PENDING'),
    [dashboard]
  );

  const runAction = async (key: string, fn: () => Promise<void>, successMsg: string) => {
    setBusyAction(key);
    setNotice(null);
    try {
      await fn();
      setNotice(successMsg);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Separation Guard Banner */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <Shield className="w-4 h-4 text-blue-500" />
            <span>Multi-Portfolio Virtual Paper Sandbox (8 Accounts)</span>
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Virtual paper trading ledgers with full NEPSE brokerage, SEBON, DP Rs 25 &amp; CGT — strictly separated from your Real MeroShare / TMS Holdings.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() =>
              void runAction(
                'auto_exec',
                onAutoExecuteTopSignals,
                'Auto-signal evaluation sweep finished.'
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Auto-Execute Top Signals</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className="border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 rounded-lg px-3 py-2 text-xs flex items-center justify-between">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* 8-Portfolio Comparison Matrix */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {(dashboard?.portfolios ?? []).map((p) => {
          const isSelected = p.profile.accountId === activeAccountId;
          return (
            <button
              key={p.profile.accountId}
              type="button"
              onClick={() => onSelectAccount(p.profile.accountId)}
              className={`text-left border rounded-lg p-3.5 transition-colors ${
                isSelected
                  ? 'border-blue-600 bg-blue-50/40 dark:bg-blue-950/20'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {p.profile.displayName}
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  {p.profile.autoExecute ? 'AUTO' : 'MANUAL'}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {p.profile.strategyFocus}
              </div>
              <div className="mt-2 flex items-baseline justify-between font-mono tabular-nums">
                <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {fmtNpr(p.totalEquityNpr)}
                </span>
                <span
                  className={`text-xs font-semibold ${
                    p.totalReturnPct >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {p.totalReturnPct >= 0 ? '+' : ''}
                  {p.totalReturnPct.toFixed(2)}%
                </span>
              </div>
              <div className="mt-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Open {p.openCount} · Closed {p.closedCount} · WR {p.winRatePct.toFixed(0)}% · DD{' '}
                {p.maxDrawdownPct.toFixed(1)}%
              </div>
            </button>
          );
        })}
      </div>

      {/* Sub-Navigation */}
      <div className="flex flex-wrap gap-1.5 text-xs">
        {[
          { id: 'overview' as const, label: `Active Account (${selectedOverview?.profile.displayName ?? activeAccountId})` },
          { id: 'queue' as const, label: `Approval Queue (${pendingQueue.length} pending)` },
          { id: 'attribution' as const, label: 'Stock Attribution & Comparison' },
          { id: 'audit' as const, label: `Audit Trail (${dashboard?.auditLogs.length ?? 0})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubView(t.id)}
            className={`px-3 py-1.5 rounded border font-medium whitespace-nowrap shrink-0 ${
              subView === t.id
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Active Account Ledger & Controls */}
      {subView === 'overview' && selectedOverview && (
        <div className="space-y-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {selectedOverview.profile.displayName} ({selectedOverview.profile.accountId})
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {selectedOverview.profile.description}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction(
                      'toggle_auto',
                      () =>
                        onUpdateAccountConfig(activeAccountId, {
                          autoExecute: !selectedOverview.profile.autoExecute,
                        }),
                      `Auto-execute set to ${!selectedOverview.profile.autoExecute}.`
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span>Auto-Exec: {selectedOverview.profile.autoExecute ? 'ON' : 'OFF'}</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction(
                      'reset_acct',
                      () => onUpdateAccountConfig(activeAccountId, { resetAccount: true }),
                      `Reset virtual ledger ${activeAccountId}.`
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset Ledger</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs font-mono tabular-nums">
              <div>
                <div className="text-[11px] text-slate-500 font-sans">Total Equity</div>
                <div className="font-bold text-slate-900 dark:text-slate-100">{fmtNpr(selectedOverview.totalEquityNpr)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 font-sans">Available Cash</div>
                <div>{fmtNpr(selectedOverview.cashBalanceNpr)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 font-sans">Realized / Unrealized</div>
                <div>
                  {fmtNpr(selectedOverview.realizedPnlNpr)} / {fmtNpr(selectedOverview.unrealizedPnlNpr)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 font-sans">Profit Factor</div>
                <div>{selectedOverview.profitFactor !== null ? selectedOverview.profitFactor.toFixed(2) : '—'}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 font-sans">Expectancy / Trade</div>
                <div>{fmtNpr(selectedOverview.expectancyNpr)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 font-sans">Avg Hold Days</div>
                <div>{selectedOverview.avgHoldingDays !== null ? `${selectedOverview.avgHoldingDays}d` : '—'}</div>
              </div>
            </div>
          </div>

          {/* Open Positions */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2">
            <h5 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Open Paper Positions ({activeState?.openPositions.length ?? 0})
            </h5>
            {(activeState?.openPositions ?? []).length === 0 ? (
              <p className="text-xs text-slate-500 py-3">
                No open positions in this account. Execute from Live Recommendations or approve a staged setup in the Queue.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Symbol</th>
                      <th className="py-2 px-2 text-right">Shares</th>
                      <th className="py-2 px-2 text-right">Entry</th>
                      <th className="py-2 px-2 text-right">LTP</th>
                      <th className="py-2 px-2 text-right">SL / T1</th>
                      <th className="py-2 px-2 text-right">Net MTM</th>
                      <th className="py-2 pl-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                    {(activeState?.openPositions ?? []).map((pos) => (
                      <tr key={pos.id}>
                        <td className="py-2 pr-3">
                          <button
                            type="button"
                            onClick={() => onInspectSymbol(pos.symbol)}
                            className="font-bold text-slate-900 dark:text-slate-100 hover:text-blue-600"
                          >
                            {pos.symbol}
                          </button>
                          <div className="text-[11px] font-sans text-slate-500">{pos.methodLabel}</div>
                        </td>
                        <td className="py-2 px-2 text-right">{pos.shares}</td>
                        <td className="py-2 px-2 text-right">{pos.entryPrice.toFixed(1)}</td>
                        <td className="py-2 px-2 text-right">{(pos.liveLtp ?? pos.entryPrice).toFixed(1)}</td>
                        <td className="py-2 px-2 text-right">
                          {pos.stopLoss.toFixed(1)} / {pos.targets[0]?.toFixed(1) ?? '—'}
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-semibold ${
                            (pos.unrealizedNetPnlNpr ?? 0) >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {fmtNpr(pos.unrealizedNetPnlNpr)} ({(pos.unrealizedNetPnlPct ?? 0).toFixed(1)}%)
                        </td>
                        <td className="py-2 pl-2 text-right font-sans">
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void runAction(
                                `close:${pos.id}`,
                                () => onClosePosition(activeAccountId, pos.id, pos.liveLtp),
                                `Closed ${pos.symbol} in ${activeAccountId}.`
                              )
                            }
                            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            Close at LTP
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Manual Approval Queue */}
      {subView === 'queue' && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Manual Signal Approval Queue
          </h4>
          {(dashboard?.approvalQueue ?? []).length === 0 ? (
            <p className="text-xs text-slate-500 py-4">
              No setups staged yet. Click &quot;Stage to Queue&quot; inside Live Recommendations to review setups before executing.
            </p>
          ) : (
            <div className="space-y-2.5">
              {(dashboard?.approvalQueue ?? []).map((q) => (
                <div
                  key={q.id}
                  className="border border-slate-200 dark:border-slate-800 rounded-md p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1 max-w-2xl">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onInspectSymbol(q.symbol)}
                        className="font-mono font-bold text-sm text-slate-900 dark:text-slate-100 hover:text-blue-600"
                      >
                        {q.symbol}
                      </button>
                      <span className="font-mono text-slate-500">Account: {q.accountId}</span>
                      <span>·</span>
                      <span className="font-mono text-blue-600 dark:text-blue-400">
                        Score {q.consolidatedScore}/100 ({q.tabId})
                      </span>
                      <span>·</span>
                      <span
                        className={`font-semibold ${
                          q.status === 'APPROVED'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : q.status === 'REJECTED'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {q.status}
                      </span>
                    </div>
                    <div className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {q.shares} kitta @ NPR {q.entryPrice.toFixed(1)} · SL {q.stopLoss.toFixed(1)} · T1{' '}
                      {q.target1.toFixed(1)} · T2 {q.target2.toFixed(1)}
                    </div>
                    <p className="text-slate-500 dark:text-slate-400">{q.rationale}</p>
                  </div>

                  {q.status === 'PENDING' && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          void runAction(
                            `app:${q.id}`,
                            () => onApproveQueue(q.id, 'Approved from Desk Queue'),
                            `Approved & executed paper buy for ${q.symbol}.`
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Approve &amp; Buy</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          void runAction(
                            `rej:${q.id}`,
                            () => onRejectQueue(q.id, 'Skipped by trader'),
                            `Rejected queued setup ${q.symbol}.`
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Stock Attribution & Comparison */}
      {subView === 'attribution' && selectedOverview && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Award className="w-4 h-4 text-amber-500" />
            <span>Stock-Wise P&amp;L Attribution ({selectedOverview.profile.displayName})</span>
          </h4>
          {selectedOverview.stockAttribution.length === 0 ? (
            <p className="text-xs text-slate-500">No trade history recorded yet for this account.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Symbol</th>
                    <th className="py-2 px-2 text-right">Trades</th>
                    <th className="py-2 px-2 text-right">Open Kitta</th>
                    <th className="py-2 px-2 text-right">W / L</th>
                    <th className="py-2 px-2 text-right">Realized</th>
                    <th className="py-2 px-2 text-right">Unrealized</th>
                    <th className="py-2 px-2 text-right">Net Total</th>
                    <th className="py-2 pl-2 text-right">Avg Hold</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                  {selectedOverview.stockAttribution.map((a) => (
                    <tr key={a.symbol}>
                      <td className="py-2 pr-3 font-bold">{a.symbol}</td>
                      <td className="py-2 px-2 text-right">{a.tradesCount}</td>
                      <td className="py-2 px-2 text-right">{a.openShares}</td>
                      <td className="py-2 px-2 text-right">
                        {a.wins}/{a.losses}
                      </td>
                      <td className="py-2 px-2 text-right">{fmtNpr(a.realizedPnlNpr)}</td>
                      <td className="py-2 px-2 text-right">{fmtNpr(a.unrealizedPnlNpr)}</td>
                      <td
                        className={`py-2 px-2 text-right font-semibold ${
                          a.netTotalPnlNpr >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {fmtNpr(a.netTotalPnlNpr)}
                      </td>
                      <td className="py-2 pl-2 text-right">
                        {a.avgHoldingDays !== null ? `${a.avgHoldingDays}d` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Audit Logs */}
      {subView === 'audit' && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Virtual Paper Ledger Audit Trail
          </h4>
          {(dashboard?.auditLogs ?? []).length === 0 ? (
            <p className="text-xs text-slate-500">No audit events logged yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {(dashboard?.auditLogs ?? []).slice(0, 40).map((log) => (
                <div key={log.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-semibold text-blue-600 dark:text-blue-400 mr-2">
                      [{log.eventType}]
                    </span>
                    <span className="font-mono text-slate-500 mr-2">{log.accountId}</span>
                    <span className="text-slate-800 dark:text-slate-200">{log.summary}</span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400">
                    {log.createdAt.slice(0, 19).replace('T', ' ')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
