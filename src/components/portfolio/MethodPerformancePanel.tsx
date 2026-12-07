import React, { useMemo, useState } from 'react';
import {
  Activity,
  Award,
  CheckCircle2,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { PaperTradingState, RiskManagementConfig } from '../../types/liveMarket';
import { TRADE_DESK_METHOD_LABELS, type TradeDeskMethodId } from '../../types/tradeDesk';

interface MethodPerformancePanelProps {
  paperState: PaperTradingState | null;
  loading: boolean;
  availableSymbols: Array<{ symbol: string; companyName: string; ltp?: number | null }>;
  onRefreshState: () => Promise<void>;
  onEvaluateSlTp: () => Promise<void>;
  onManualBuy: (payload: {
    symbol: string;
    shares: number;
    entryPrice: number;
    stopLoss: number;
    targets: number[];
    methodId: TradeDeskMethodId;
    notes?: string;
  }) => Promise<void>;
  onClosePosition: (id: string, exitPrice?: number, lessonNotes?: string) => Promise<void>;
  onUpdateConfig: (patch: Partial<RiskManagementConfig> & { resetAccount?: boolean }) => Promise<void>;
  onInspectSymbol: (symbol: string) => void;
}

function fmtNpr(val: number | null | undefined, decimals = 0): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return val < 0 ? `-Rs ${abs}` : `Rs ${abs}`;
}

function fmtPct(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}%`;
}

export const MethodPerformancePanel: React.FC<MethodPerformancePanelProps> = ({
  paperState,
  loading,
  availableSymbols,
  onRefreshState,
  onEvaluateSlTp,
  onManualBuy,
  onClosePosition,
  onUpdateConfig,
  onInspectSymbol,
}) => {
  const [selectedMethodFilter, setSelectedMethodFilter] = useState<'all' | TradeDeskMethodId>('all');
  const [showQuickOrder, setShowQuickOrder] = useState<boolean>(false);
  const [showSettings, setShowSettings] = useState<boolean>(false);

  // Quick manual paper order state
  const [qSymbol, setQSymbol] = useState<string>('');
  const [qShares, setQShares] = useState<string>('50');
  const [qEntry, setQEntry] = useState<string>('');
  const [qStop, setQStop] = useState<string>('');
  const [qTarget, setQTarget] = useState<string>('');
  const [qMethodId, setQMethodId] = useState<TradeDeskMethodId>('manual');
  const [qNotes, setQNotes] = useState<string>('');
  const [submittingOrder, setSubmittingOrder] = useState<boolean>(false);

  // Inline close modal/row state
  const [closingId, setClosingId] = useState<string | null>(null);
  const [closingExitPrice, setClosingExitPrice] = useState<string>('');
  const [closingLesson, setClosingLesson] = useState<string>('');

  // Settings edit state
  const [capitalInput, setCapitalInput] = useState<string>(
    String(paperState?.startingCapitalNpr ?? 1_000_000)
  );
  const [cgtRateInput, setCgtRateInput] = useState<5 | 7.5>(
    paperState?.riskConfig.cgtRatePct ?? 7.5
  );
  const [autoSlTpInput, setAutoSlTpInput] = useState<boolean>(
    paperState?.riskConfig.autoCloseOnSlTp ?? false
  );

  const methodRows = paperState?.metrics.methodPerformance ?? [];
  const bestMethodId = paperState?.metrics.bestWorkingMethodId ?? null;
  const bestMethodRow = methodRows.find((m) => m.methodId === bestMethodId) ?? null;

  const filteredOpen = useMemo(() => {
    const list = paperState?.openPositions ?? [];
    if (selectedMethodFilter === 'all') return list;
    return list.filter((p) => (p.methodId ?? 'manual') === selectedMethodFilter);
  }, [paperState, selectedMethodFilter]);

  const filteredClosed = useMemo(() => {
    const list = paperState?.closedTrades ?? [];
    if (selectedMethodFilter === 'all') return list;
    return list.filter((t) => (t.methodId ?? 'manual') === selectedMethodFilter);
  }, [paperState, selectedMethodFilter]);

  const maxAbsMethodPnl = useMemo(() => {
    const vals = methodRows.map((r) => Math.abs(r.netTotalPnlNpr));
    return Math.max(1000, ...vals);
  }, [methodRows]);

  const handleSymbolPick = (symRaw: string) => {
    const clean = symRaw.trim().toUpperCase();
    setQSymbol(clean);
    const match = availableSymbols.find((s) => s.symbol === clean);
    if (match?.ltp && match.ltp > 0) {
      setQEntry(String(match.ltp));
      setQStop(String((match.ltp * 0.94).toFixed(1)));
      setQTarget(String((match.ltp * 1.12).toFixed(1)));
    }
  };

  const handleQuickOrderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const sym = qSymbol.trim().toUpperCase();
    const shares = Number(qShares);
    const entry = Number(qEntry);
    const sl = Number(qStop);
    const tp = Number(qTarget);
    if (!sym || !(shares > 0) || !(entry > 0)) return;
    setSubmittingOrder(true);
    try {
      await onManualBuy({
        symbol: sym,
        shares,
        entryPrice: entry,
        stopLoss: sl > 0 ? sl : Number((entry * 0.94).toFixed(1)),
        targets: tp > 0 ? [tp] : [Number((entry * 1.1).toFixed(1))],
        methodId: qMethodId,
        notes: qNotes,
      });
      setQSymbol('');
      setQEntry('');
      setQStop('');
      setQTarget('');
      setQNotes('');
      setShowQuickOrder(false);
    } finally {
      setSubmittingOrder(false);
    }
  };

  const metrics = paperState?.metrics;

  return (
    <div className="space-y-5">
      {/* Paper Account & "What Works Best For Me" Top Strip */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Award className="w-4 h-4 text-emerald-500 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Paper Portfolio &amp; Method-by-Method Performance Tracker
              </h3>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Automatically saved on server across every method &mdash; compare win rate, net after-fee P&amp;L, avg R-multiple, and profit factor side by side to double down on what actually works for you.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => void onRefreshState()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Sync Live MTM</span>
            </button>
            <button
              type="button"
              onClick={() => void onEvaluateSlTp()}
              disabled={loading || (paperState?.openPositions.length ?? 0) === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
              title="Check all open positions against live LTP stop-loss and target levels"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              <span>Auto-Check SL/TP</span>
            </button>
            <button
              type="button"
              onClick={() => setShowQuickOrder((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white font-medium whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Quick Paper Order</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (paperState) {
                  setCapitalInput(String(paperState.startingCapitalNpr));
                  setCgtRateInput(paperState.riskConfig.cgtRatePct);
                  setAutoSlTpInput(paperState.riskConfig.autoCloseOnSlTp);
                }
                setShowSettings((v) => !v);
              }}
              className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Account Setup
            </button>
          </div>
        </div>

        {/* Account Setup Drawer */}
        {showSettings && paperState && (
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-wrap items-end justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-end gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500 block">Starting Capital (NPR)</span>
                <input
                  type="number"
                  min={10000}
                  step={50000}
                  value={capitalInput}
                  onChange={(e) => setCapitalInput(e.target.value)}
                  className="w-36 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500 block">CGT Rate</span>
                <select
                  value={cgtRateInput}
                  onChange={(e) => setCgtRateInput(Number(e.target.value) as 5 | 7.5)}
                  className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value={7.5}>7.5% Short-Term</option>
                  <option value={5}>5.0% Long-Term</option>
                </select>
              </label>
              <label className="inline-flex items-center gap-1.5 pb-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoSlTpInput}
                  onChange={(e) => setAutoSlTpInput(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Auto-close on live SL/T1 trigger</span>
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void onUpdateConfig({
                    accountCapitalNpr: Number(capitalInput) || 1_000_000,
                    cgtRatePct: cgtRateInput,
                    autoCloseOnSlTp: autoSlTpInput,
                  });
                  setShowSettings(false);
                }}
                className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium"
              >
                Save Config
              </button>
              <button
                type="button"
                onClick={() => {
                  void onUpdateConfig({
                    accountCapitalNpr: Number(capitalInput) || 1_000_000,
                    cgtRatePct: cgtRateInput,
                    autoCloseOnSlTp: autoSlTpInput,
                    resetAccount: true,
                  });
                  setShowSettings(false);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-rose-300 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 font-medium"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset Paper Ledger</span>
              </button>
            </div>
          </div>
        )}

        {/* Quick Manual Paper Order Drawer */}
        {showQuickOrder && (
          <form
            onSubmit={(e) => void handleQuickOrderSubmit(e)}
            className="p-3 rounded-md border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/20 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 text-xs"
          >
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 block">Symbol</span>
              <input
                type="text"
                value={qSymbol}
                onChange={(e) => handleSymbolPick(e.target.value)}
                list="paper-symbol-datalist"
                placeholder="NABIL"
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono font-semibold"
              />
              <datalist id="paper-symbol-datalist">
                {availableSymbols.map((s) => (
                  <option key={s.symbol} value={s.symbol}>
                    {s.companyName}
                  </option>
                ))}
              </datalist>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 block">Kitta</span>
              <input
                type="number"
                min={1}
                value={qShares}
                onChange={(e) => setQShares(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 block">Entry (Rs)</span>
              <input
                type="number"
                min={1}
                step="0.1"
                value={qEntry}
                onChange={(e) => setQEntry(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 block">Stop-Loss</span>
              <input
                type="number"
                min={1}
                step="0.1"
                value={qStop}
                onChange={(e) => setQStop(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 block">Target 1</span>
              <input
                type="number"
                min={1}
                step="0.1"
                value={qTarget}
                onChange={(e) => setQTarget(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 block">Method Tag</span>
              <select
                value={qMethodId}
                onChange={(e) => setQMethodId(e.target.value as TradeDeskMethodId)}
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
              >
                {(Object.keys(TRADE_DESK_METHOD_LABELS) as TradeDeskMethodId[]).map((id) => (
                  <option key={id} value={id}>
                    {TRADE_DESK_METHOD_LABELS[id]}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-500 block">Note</span>
              <input
                type="text"
                value={qNotes}
                onChange={(e) => setQNotes(e.target.value)}
                placeholder="Setup thesis…"
                className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
            <div className="flex items-end">
              <button
                type="submit"
                disabled={submittingOrder}
                className="w-full px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-medium whitespace-nowrap"
              >
                {submittingOrder ? 'Placing…' : 'Execute Paper Buy'}
              </button>
            </div>
          </form>
        )}

        {/* 4 Paper Portfolio KPIs */}
        {metrics && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60">
              <div className="text-slate-500">Paper Total Equity</div>
              <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {fmtNpr(metrics.totalEquityNpr)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                Cash {fmtNpr(metrics.cashBalanceNpr)} · Return {fmtPct(metrics.totalReturnPct)}
              </div>
            </div>

            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60">
              <div className="text-slate-500">Realized + Live MTM Net P&amp;L</div>
              <div
                className={`mt-1 text-lg font-bold font-mono tabular-nums ${
                  metrics.realizedPnlNpr + metrics.unrealizedPnlNpr >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {fmtNpr(metrics.realizedPnlNpr + metrics.unrealizedPnlNpr)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                Realized {fmtNpr(metrics.realizedPnlNpr)} · Open {fmtNpr(metrics.unrealizedPnlNpr)}
              </div>
            </div>

            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60">
              <div className="text-slate-500">Win Rate &amp; Profit Factor</div>
              <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {metrics.totalClosedTrades > 0 ? `${metrics.winRatePct.toFixed(0)}%` : '—'}
                <span className="text-xs font-normal text-slate-500 ml-2">
                  PF{' '}
                  {metrics.profitFactor === null
                    ? '∞'
                    : metrics.profitFactor > 0
                      ? metrics.profitFactor.toFixed(2)
                      : '—'}
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                {metrics.totalClosedTrades} closed · Max DD {metrics.maxDrawdownPct.toFixed(1)}%
              </div>
            </div>

            <div className="p-3 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20">
              <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-300">
                <span>Top Working Method</span>
                <Activity className="w-3.5 h-3.5" />
              </div>
              <div className="mt-1 text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                {bestMethodRow ? bestMethodRow.methodLabel : 'Place 1+ paper trades to rank'}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                {bestMethodRow
                  ? `${fmtNpr(bestMethodRow.netTotalPnlNpr)} net · ${
                      bestMethodRow.winRatePct !== null
                        ? `${bestMethodRow.winRatePct.toFixed(0)}% win`
                        : `${bestMethodRow.openCount} active`
                    }`
                  : 'Every buy auto-tags its strategy'}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Method-by-Method Performance Leaderboard */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Strategy &amp; Method Performance Leaderboard (Realized + Live MTM)
            </h4>
            <p className="text-[11px] text-slate-500">
              Click any method row to filter open positions and closed history below.
            </p>
          </div>
          {selectedMethodFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setSelectedMethodFilter('all')}
              className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
            >
              Show All Methods
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 bg-slate-50/70 dark:bg-slate-950/60">
                <th className="py-2.5 px-3 font-medium">Method</th>
                <th className="py-2.5 px-3 font-medium text-right">Trades (O / C)</th>
                <th className="py-2.5 px-3 font-medium text-right">Win Rate</th>
                <th className="py-2.5 px-3 font-medium text-right">Realized P&amp;L</th>
                <th className="py-2.5 px-3 font-medium text-right">Open MTM</th>
                <th className="py-2.5 px-3 font-medium text-right">Total Net P&amp;L</th>
                <th className="py-2.5 px-3 font-medium text-right">Avg R / PF</th>
                <th className="py-2.5 px-3 font-medium text-right">Expectancy</th>
                <th className="py-2.5 px-3 font-medium">Best / Worst Script</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
              {methodRows.map((row) => {
                const isBest = row.methodId === bestMethodId && row.netTotalPnlNpr > 0;
                const isSelected = selectedMethodFilter === row.methodId;
                const barWidth = Math.min(100, (Math.abs(row.netTotalPnlNpr) / maxAbsMethodPnl) * 100);
                return (
                  <tr
                    key={row.methodId}
                    onClick={() =>
                      setSelectedMethodFilter(isSelected ? 'all' : row.methodId)
                    }
                    className={`cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-blue-50/70 dark:bg-blue-950/30'
                        : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <td className="py-2.5 px-3 font-sans">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {row.methodLabel}
                        </span>
                        {isBest && (
                          <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900">
                            TOP METHOD
                          </span>
                        )}
                      </div>
                      {row.totalTrades > 0 && (
                        <div className="mt-1 h-1 w-32 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full ${row.netTotalPnlNpr >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                            style={{ width: `${Math.max(4, barWidth)}%` }}
                          />
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {row.totalTrades} <span className="text-[10px] text-slate-500">({row.openCount}O / {row.closedCount}C)</span>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {row.winRatePct !== null ? `${row.winRatePct.toFixed(0)}%` : '—'}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        row.realizedPnlNpr >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {row.closedCount > 0 ? fmtNpr(row.realizedPnlNpr) : '—'}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        row.unrealizedPnlNpr >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {row.openCount > 0 ? fmtNpr(row.unrealizedPnlNpr) : '—'}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-bold ${
                        row.totalTrades === 0
                          ? 'text-slate-400'
                          : row.netTotalPnlNpr >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {row.totalTrades > 0 ? fmtNpr(row.netTotalPnlNpr) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div>
                        {row.avgRMultiple !== null
                          ? `${row.avgRMultiple >= 0 ? '+' : ''}${row.avgRMultiple.toFixed(2)}R`
                          : '—'}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        PF {row.profitFactor !== null ? (row.profitFactor >= 90 ? '∞' : row.profitFactor.toFixed(2)) : '—'}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {row.expectancyNpr !== null ? fmtNpr(row.expectancyNpr) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-[11px]">
                      {row.bestSymbol ? (
                        <div>
                          <span className="text-emerald-600 dark:text-emerald-400">
                            {row.bestSymbol} ({fmtNpr(row.bestPnlNpr)})
                          </span>
                          {row.worstSymbol && row.worstSymbol !== row.bestSymbol && (
                            <div className="text-rose-600 dark:text-rose-400">
                              {row.worstSymbol} ({fmtNpr(row.worstPnlNpr)})
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Active Open Paper Positions */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Open Paper Positions ({filteredOpen.length})
          </h4>
          <span className="text-[11px] text-slate-500">
            Marked after NEPSE fees &amp; {paperState?.riskConfig.cgtRatePct ?? 7.5}% CGT
          </span>
        </div>
        {filteredOpen.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No open paper trades{selectedMethodFilter !== 'all' ? ' for this method' : ''}. Use 1-Click &ldquo;Paper Buy&rdquo; on Today&apos;s Winning Scripts or &ldquo;Deploy Basket&rdquo; in Smart Capital Deployer to start tracking!
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 bg-slate-50/70 dark:bg-slate-950/60">
                  <th className="py-2.5 px-3 font-medium">Ticker &amp; Method</th>
                  <th className="py-2.5 px-3 font-medium text-right">Kitta</th>
                  <th className="py-2.5 px-3 font-medium text-right">Entry / Cost</th>
                  <th className="py-2.5 px-3 font-medium text-right">Live LTP</th>
                  <th className="py-2.5 px-3 font-medium text-right">SL / Targets</th>
                  <th className="py-2.5 px-3 font-medium text-right">Live Net P&amp;L / R</th>
                  <th className="py-2.5 px-3 font-medium text-right">Close Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                {filteredOpen.map((pos) => {
                  const pnl = pos.unrealizedNetPnlNpr ?? 0;
                  const ltp = pos.liveLtp ?? pos.entryPrice;
                  const isClosingRow = closingId === pos.id;
                  return (
                    <tr key={pos.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 align-top">
                      <td className="py-2.5 px-3 font-sans">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onInspectSymbol(pos.symbol)}
                            className="font-mono font-bold text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            {pos.symbol}
                          </button>
                          {pos.liveAlertFlag && (
                            <span
                              className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border ${
                                pos.liveAlertFlag === 'Target 1 Reached'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900'
                                  : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900'
                              }`}
                            >
                              {pos.liveAlertFlag}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                          {pos.methodLabel || TRADE_DESK_METHOD_LABELS[pos.methodId ?? 'manual']}
                        </div>
                        {pos.notes && (
                          <div className="text-[10px] text-slate-500 truncate max-w-[200px]">
                            {pos.notes}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold">{pos.shares}</td>
                      <td className="py-2.5 px-3 text-right">
                        <div>Rs {pos.entryPrice.toFixed(1)}</div>
                        <div className="text-[10px] text-slate-500">{fmtNpr(pos.totalBuyCostNpr)}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold">
                        Rs {ltp.toFixed(1)}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="text-rose-600 dark:text-rose-400">SL {pos.stopLoss}</div>
                        <div className="text-emerald-600 dark:text-emerald-400">
                          T1 {pos.targets[0] ?? '—'}{pos.targets[1] ? ` · T2 ${pos.targets[1]}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div
                          className={`font-semibold ${
                            pnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {fmtNpr(pnl)} ({fmtPct(pos.unrealizedNetPnlPct)})
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {pos.rMultiple !== null && pos.rMultiple !== undefined
                            ? `${pos.rMultiple >= 0 ? '+' : ''}${pos.rMultiple.toFixed(2)}R`
                            : '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-sans">
                        {isClosingRow ? (
                          <div className="space-y-1 text-right">
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="number"
                                value={closingExitPrice}
                                onChange={(e) => setClosingExitPrice(e.target.value)}
                                className="w-20 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-right"
                                placeholder="Exit Rs"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const px = Number(closingExitPrice);
                                  void onClosePosition(pos.id, px > 0 ? px : ltp, closingLesson);
                                  setClosingId(null);
                                  setClosingLesson('');
                                }}
                                className="px-2 py-1 rounded bg-emerald-600 text-white font-medium"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setClosingId(null)}
                                className="px-1.5 py-1 text-slate-500"
                              >
                                Cancel
                              </button>
                            </div>
                            <input
                              type="text"
                              value={closingLesson}
                              onChange={(e) => setClosingLesson(e.target.value)}
                              placeholder="Optional trade lesson note…"
                              className="w-44 px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-[11px]"
                            />
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1 justify-end">
                            <button
                              type="button"
                              onClick={() => void onClosePosition(pos.id, ltp)}
                              className="px-2 py-1 rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-[11px] font-medium hover:opacity-90 whitespace-nowrap"
                              title={`Close immediately at live LTP Rs ${ltp.toFixed(1)}`}
                            >
                              <CheckCircle2 className="w-3 h-3 inline mr-1" />
                              Close @ LTP
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setClosingId(pos.id);
                                setClosingExitPrice(String(ltp));
                                setClosingLesson('');
                              }}
                              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                            >
                              Custom
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Closed Trades Audit Ledger */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Closed Paper Trades History ({filteredClosed.length})
          </h4>
        </div>
        {filteredClosed.length === 0 ? (
          <div className="p-5 text-center text-xs text-slate-500">
            No closed paper trades recorded yet{selectedMethodFilter !== 'all' ? ' for this method' : ''}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 bg-slate-50/70 dark:bg-slate-950/60">
                  <th className="py-2 px-3 font-medium">Ticker &amp; Method</th>
                  <th className="py-2 px-3 font-medium">Exit Reason</th>
                  <th className="py-2 px-3 font-medium text-right">Kitta</th>
                  <th className="py-2 px-3 font-medium text-right">Entry → Exit</th>
                  <th className="py-2 px-3 font-medium text-right">Fees + CGT</th>
                  <th className="py-2 px-3 font-medium text-right">Net P&amp;L</th>
                  <th className="py-2 px-3 font-medium text-right">R-Mult</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                {filteredClosed.slice(0, 50).map((tr) => (
                  <tr key={tr.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2 px-3 font-sans">
                      <div className="flex items-center gap-1.5">
                        {tr.netPnlNpr >= 0 ? (
                          <TrendingUp className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        ) : (
                          <TrendingDown className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                        )}
                        <button
                          type="button"
                          onClick={() => onInspectSymbol(tr.symbol)}
                          className="font-mono font-bold text-blue-600 dark:text-blue-400 hover:underline"
                        >
                          {tr.symbol}
                        </button>
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-300">
                        {tr.methodLabel || TRADE_DESK_METHOD_LABELS[tr.methodId ?? 'manual']}
                      </div>
                      {tr.lessonNotes && (
                        <div className="text-[10px] text-slate-500 truncate max-w-[200px]">
                          {tr.lessonNotes}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 font-sans text-slate-600 dark:text-slate-300">
                      <div>{tr.exitReason}</div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {tr.closedAt.slice(0, 10)}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right">{tr.shares}</td>
                    <td className="py-2 px-3 text-right">
                      {tr.entryPrice.toFixed(1)} &rarr; {tr.exitPrice.toFixed(1)}
                    </td>
                    <td className="py-2 px-3 text-right text-slate-500">
                      Rs {Math.round(tr.buyFeesNpr + tr.sellFeesNpr + tr.cgtNpr).toLocaleString()}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-semibold ${
                        tr.netPnlNpr >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {fmtNpr(tr.netPnlNpr)} ({fmtPct(tr.netPnlPct)})
                    </td>
                    <td className="py-2 px-3 text-right">
                      {tr.rMultiple !== null && tr.rMultiple !== undefined
                        ? `${tr.rMultiple >= 0 ? '+' : ''}${tr.rMultiple.toFixed(2)}R`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
