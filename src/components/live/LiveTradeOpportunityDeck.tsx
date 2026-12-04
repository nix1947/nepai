import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  BookOpen,
  Calculator,
  CheckCircle2,
  CircleDashed,
  Crosshair,
  RefreshCw,
  Search,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import type {
  LiveSetupsResponse,
  LiveTradeSetupCard,
  OrderBookDepthSnapshot,
  PositionSizingResult,
  SetupConfirmationTier,
  SetupSignalType,
} from '../../types/liveMarket';
import { formatCrore, formatInt, formatNum, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LiveTradeOpportunityDeckProps {
  setupsData: LiveSetupsResponse | null;
  loading: boolean;
  theme: LiveThemeTokens;
  onRefresh: () => void;
  onOpenDeepDive: (symbol: string) => void;
  onPaperTradeExecuted: () => void;
  onAskAiAboutSetup: (setup: LiveTradeSetupCard) => void;
}

const SETUP_TYPES: Array<'ALL' | SetupSignalType> = [
  'ALL',
  'Opening Range Breakout',
  'Early Breakout',
  'Pullback Opportunity',
  'Momentum Continuation',
  'Volume-Price Divergence',
  'Reversal / Exit Warning',
];

function formatNptTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kathmandu',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(11, 19);
  }
}

export const LiveTradeOpportunityDeck: React.FC<LiveTradeOpportunityDeckProps> = ({
  setupsData,
  loading,
  theme,
  onRefresh,
  onOpenDeepDive,
  onPaperTradeExecuted,
  onAskAiAboutSetup,
}) => {
  const [tierFilter, setTierFilter] = useState<'ALL' | SetupConfirmationTier | 'EXIT'>('ALL');
  const [typeFilter, setTypeFilter] = useState<'ALL' | SetupSignalType>('ALL');
  const [sectorFilter, setSectorFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedSetup, setSelectedSetup] = useState<LiveTradeSetupCard | null>(null);
  const [depth, setDepth] = useState<OrderBookDepthSnapshot | null>(null);
  const [depthLoading, setDepthLoading] = useState(false);

  const [sizing, setSizing] = useState<PositionSizingResult | null>(null);
  const [sizingLoading, setSizingLoading] = useState(false);
  const [customEntry, setCustomEntry] = useState('');
  const [customStop, setCustomStop] = useState('');
  const [customTarget, setCustomTarget] = useState('');
  const [customBudget, setCustomBudget] = useState('');
  const [paperNotes, setPaperNotes] = useState('');
  const [executingPaper, setExecutingPaper] = useState(false);
  const [paperFeedback, setPaperFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const setups = setupsData?.setups ?? [];

  const sectors = useMemo(
    () => ['ALL', ...Array.from(new Set(setups.map((s) => s.sector))).sort()],
    [setups]
  );

  const filteredSetups = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    return setups.filter((s) => {
      if (tierFilter === 'EXIT') {
        if (s.direction !== 'Exit / Take-Profit Warning') return false;
      } else if (tierFilter !== 'ALL' && s.confirmationTier !== tierFilter) {
        return false;
      }
      if (typeFilter !== 'ALL' && s.signalType !== typeFilter) return false;
      if (sectorFilter !== 'ALL' && s.sector !== sectorFilter) return false;
      if (q && !s.symbol.includes(q) && !s.companyName.toUpperCase().includes(q)) return false;
      return true;
    });
  }, [setups, tierFilter, typeFilter, sectorFilter, searchQuery]);

  // Keep selectedSetup synced with refreshed setups list
  useEffect(() => {
    if (filteredSetups.length === 0) {
      setSelectedSetup(null);
      return;
    }
    setSelectedSetup((prev) => {
      if (prev) {
        const refreshed = setups.find((s) => s.symbol === prev.symbol && s.signalType === prev.signalType);
        if (refreshed) return refreshed;
      }
      return filteredSetups[0];
    });
  }, [filteredSetups, setups]);

  const loadInspectorDetails = useCallback(async (setup: LiveTradeSetupCard) => {
    setCustomEntry(String(setup.entryZone.ideal));
    setCustomStop(String(setup.stopLoss));
    setCustomTarget(String(setup.targets[0] ?? setup.ltp));
    setPaperNotes(`${setup.confirmationTier} ${setup.signalType}: ${setup.reasons[0] ?? ''}`);
    setPaperFeedback(null);

    setDepthLoading(true);
    setSizingLoading(true);

    const depthPromise = fetch(`/api/live/depth/${encodeURIComponent(setup.symbol)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => setDepth(body as OrderBookDepthSnapshot | null))
      .catch(() => setDepth(null))
      .finally(() => setDepthLoading(false));

    const sizePromise = fetch('/api/live/paper/size', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: setup.symbol,
        entryPrice: setup.entryZone.ideal,
        stopLoss: setup.stopLoss,
        targetPrice: setup.targets[0] ?? setup.ltp,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => setSizing(body as PositionSizingResult | null))
      .catch(() => setSizing(null))
      .finally(() => setSizingLoading(false));

    await Promise.all([depthPromise, sizePromise]);
  }, []);

  useEffect(() => {
    if (selectedSetup) {
      void loadInspectorDetails(selectedSetup);
    }
  }, [selectedSetup?.symbol, selectedSetup?.signalType, loadInspectorDetails]);

  const recalculateSize = async () => {
    if (!selectedSetup) return;
    setSizingLoading(true);
    try {
      const res = await fetch('/api/live/paper/size', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: selectedSetup.symbol,
          entryPrice: Number(customEntry) || selectedSetup.entryZone.ideal,
          stopLoss: Number(customStop) || selectedSetup.stopLoss,
          targetPrice: Number(customTarget) || selectedSetup.targets[0],
          customBudgetNpr: Number(customBudget) > 0 ? Number(customBudget) : undefined,
        }),
      });
      if (res.ok) {
        setSizing((await res.json()) as PositionSizingResult);
      }
    } finally {
      setSizingLoading(false);
    }
  };

  const handleExecutePaperBuy = async () => {
    if (!selectedSetup || !sizing || sizing.recommendedShares <= 0) return;
    setExecutingPaper(true);
    setPaperFeedback(null);
    try {
      const res = await fetch('/api/live/paper/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: selectedSetup.symbol,
          companyName: selectedSetup.companyName,
          sector: selectedSetup.sector,
          shares: sizing.recommendedShares,
          entryPrice: sizing.entryPrice,
          stopLoss: sizing.stopLoss,
          invalidationLevel: selectedSetup.invalidationLevel,
          targets: selectedSetup.targets,
          setupType: selectedSetup.signalType,
          confirmationTier: selectedSetup.confirmationTier,
          notes: paperNotes,
          tags: [selectedSetup.signalType, selectedSetup.confirmationTier],
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body?.error || 'Paper order failed');
      }
      setPaperFeedback({
        ok: true,
        text: `Opened paper long: ${sizing.recommendedShares} ${selectedSetup.symbol} @ Rs ${sizing.entryPrice.toFixed(1)} (total cost Rs ${formatInt(Math.round(sizing.totalBuyCostNpr))}).`,
      });
      onPaperTradeExecuted();
    } catch (err) {
      setPaperFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to execute paper trade',
      });
    } finally {
      setExecutingPaper(false);
    }
  };

  const tierStyle = (tier: SetupConfirmationTier, isExit: boolean) => {
    if (isExit) return theme.badgeDelayed;
    if (tier === 'Confirmed') return theme.badgeLive;
    if (tier === 'Early Warning') return theme.badgeClosed;
    return theme.badgeHistorical;
  };

  return (
    <div className="space-y-5">
      {/* Header & Filter Strip */}
      <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
          <div className="flex items-center gap-2">
            <Crosshair className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
            <div>
              <h2 className={`font-display text-base font-bold ${theme.headingText}`}>
                Intraday Trade Opportunity &amp; Decision Engine
              </h2>
              <p className={`text-xs ${theme.mutedText}`}>
                Scans live NEPSE equities across RVOL, RTO, VWAP, RSI, MACD, RS, S/R, and NEPSE ±10% circuit &amp; liquidity rules. Long-only retail framing: bearish triggers act as exit/take-profit warnings.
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
            <span>Refresh Setups</span>
          </button>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
          <button
            type="button"
            onClick={() => setTierFilter('ALL')}
            className={`p-2.5 rounded-lg border text-left transition-colors ${
              tierFilter === 'ALL' ? theme.activeChip : theme.subSurface
            }`}
          >
            <div className={`text-[11px] ${theme.mutedText}`}>All Detected Setups</div>
            <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
              {setupsData?.counts.total ?? 0}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setTierFilter('Confirmed')}
            className={`p-2.5 rounded-lg border text-left transition-colors ${
              tierFilter === 'Confirmed' ? theme.activeChip : theme.subSurface
            }`}
          >
            <div className={`text-[11px] ${theme.mutedText}`}>Confirmed Setups</div>
            <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.positiveText}`}>
              {setupsData?.counts.confirmed ?? 0}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setTierFilter('Early Warning')}
            className={`p-2.5 rounded-lg border text-left transition-colors ${
              tierFilter === 'Early Warning' ? theme.activeChip : theme.subSurface
            }`}
          >
            <div className={`text-[11px] ${theme.mutedText}`}>Early Warnings</div>
            <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.accentText}`}>
              {setupsData?.counts.earlyWarning ?? 0}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setTierFilter('Speculative')}
            className={`p-2.5 rounded-lg border text-left transition-colors ${
              tierFilter === 'Speculative' ? theme.activeChip : theme.subSurface
            }`}
          >
            <div className={`text-[11px] ${theme.mutedText}`}>Speculative Watch</div>
            <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.mutedText}`}>
              {setupsData?.counts.speculative ?? 0}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setTierFilter('EXIT')}
            className={`p-2.5 rounded-lg border text-left transition-colors ${
              tierFilter === 'EXIT' ? theme.activeChip : theme.subSurface
            }`}
          >
            <div className={`text-[11px] ${theme.mutedText}`}>Exit / TP Warnings</div>
            <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${theme.warningText}`}>
              {setupsData?.counts.exitWarnings ?? 0}
            </div>
          </button>
        </div>

        {/* Filter Controls */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className={`w-3.5 h-3.5 absolute left-2.5 top-2.5 ${theme.mutedText}`} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter ticker or company…"
              className={`w-full pl-8 pr-2.5 py-1.5 rounded border text-xs ${theme.inputBg}`}
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'ALL' | SetupSignalType)}
            aria-label="Filter by setup signal type"
            className={`px-2.5 py-1.5 rounded border text-xs ${theme.inputBg}`}
          >
            {SETUP_TYPES.map((t) => (
              <option key={t} value={t}>
                {t === 'ALL' ? 'All Setup Types' : t}
              </option>
            ))}
          </select>

          <select
            value={sectorFilter}
            onChange={(e) => setSectorFilter(e.target.value)}
            aria-label="Filter by NEPSE sector"
            className={`px-2.5 py-1.5 rounded border text-xs ${theme.inputBg}`}
          >
            {sectors.map((sec) => (
              <option key={sec} value={sec}>
                {sec === 'ALL' ? 'All Sectors' : sec}
              </option>
            ))}
          </select>

          <span className={`text-[11px] font-mono ml-auto ${theme.mutedText}`}>
            Showing {filteredSetups.length} of {setups.length} setups
          </span>
        </div>
      </section>

      {/* Main Split Workspace: Ranked Setup Cards + Execution/Depth Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Interactive Trade Setup Cards */}
        <div className="xl:col-span-7 space-y-3">
          {filteredSetups.length === 0 ? (
            <div className={`border rounded-xl p-8 text-center text-xs ${theme.sectionCard} ${theme.mutedText}`}>
              No setups match the active filters under current NEPSE liquidity and signal thresholds.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredSetups.slice(0, 40).map((card) => {
                const isSelected =
                  selectedSetup?.symbol === card.symbol &&
                  selectedSetup?.signalType === card.signalType;
                const isExit = card.direction === 'Exit / Take-Profit Warning';
                return (
                  <article
                    key={card.id}
                    onClick={() => setSelectedSetup(card)}
                    className={`cursor-pointer border rounded-xl p-3.5 space-y-2.5 transition-colors ${
                      isSelected
                        ? `ring-1 ring-blue-500 ${theme.sectionCard}`
                        : `${theme.sectionCard} ${theme.subSurfaceHover}`
                    }`}
                  >
                    {/* Top Row: Symbol + Tier */}
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className={`font-mono text-sm font-bold ${theme.accentText}`}>
                            {card.symbol}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-mono border rounded whitespace-nowrap ${tierStyle(
                              card.confirmationTier,
                              isExit
                            )}`}
                          >
                            {isExit ? 'Exit Warning' : card.confirmationTier}
                          </span>
                        </div>
                        <div className={`text-[11px] mt-0.5 line-clamp-1 ${theme.mutedText}`}>
                          {card.sector} · {card.signalType} · {formatNptTime(card.detectedAt)} NPT
                        </div>
                      </div>

                      <div className="text-right font-mono tabular-nums">
                        <div className={`text-sm font-bold ${theme.headingText}`}>
                          Rs {formatNum(card.ltp, 1)}
                        </div>
                        <div
                          className={`text-[11px] font-semibold ${
                            card.changePct >= 0 ? theme.positiveText : theme.negativeText
                          }`}
                        >
                          {formatPct(card.changePct)}
                        </div>
                      </div>
                    </div>

                    {/* Key Trade Plan Strip */}
                    <div
                      className={`grid grid-cols-4 gap-1.5 p-2 rounded-md border text-[11px] font-mono tabular-nums ${theme.subSurface}`}
                    >
                      <div>
                        <div className={`text-[10px] font-sans ${theme.mutedText}`}>Entry Zone</div>
                        <div className={theme.headingText}>
                          {formatNum(card.entryZone.min, 0)}–{formatNum(card.entryZone.max, 0)}
                        </div>
                      </div>
                      <div>
                        <div className={`text-[10px] font-sans ${theme.mutedText}`}>
                          {isExit ? 'Invalidation' : 'Stop Loss'}
                        </div>
                        <div className={theme.negativeText}>{formatNum(card.stopLoss, 1)}</div>
                      </div>
                      <div>
                        <div className={`text-[10px] font-sans ${theme.mutedText}`}>
                          {isExit ? 'Support Zone' : 'Target 1'}
                        </div>
                        <div className={theme.positiveText}>
                          {formatNum(card.targets[0] ?? card.ltp, 1)}
                        </div>
                      </div>
                      <div>
                        <div className={`text-[10px] font-sans ${theme.mutedText}`}>Net R:R</div>
                        <div className={`font-bold ${theme.accentText}`}>
                          {card.netAfterCostRr !== null ? `1:${card.netAfterCostRr.toFixed(2)}` : '—'}
                        </div>
                      </div>
                    </div>

                    {/* Telemetry Line */}
                    <div className={`flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums ${theme.mutedText}`}>
                      <span>
                        Conf <strong className={theme.headingText}>{card.confidenceScore}/100</strong> · RVOL{' '}
                        <strong className={theme.warningText}>{card.rvol.toFixed(2)}x</strong> · Turn{' '}
                        {formatCrore(card.turnover)} Cr
                      </span>
                      <span>
                        RSI {card.indicators.rsi14 !== null ? card.indicators.rsi14.toFixed(0) : '—'} · RS{' '}
                        {card.indicators.rsVsNepsePct !== null
                          ? `${card.indicators.rsVsNepsePct >= 0 ? '+' : ''}${card.indicators.rsVsNepsePct.toFixed(1)}%`
                          : '—'}
                      </span>
                    </div>

                    {/* Primary Reason */}
                    {card.reasons[0] && (
                      <p className={`text-[11px] leading-snug line-clamp-2 ${theme.bodyText}`}>
                        {card.reasons[0]}
                      </p>
                    )}

                    {/* Action Footer */}
                    <div className={`pt-2 border-t flex items-center justify-between gap-2 text-[11px] ${theme.border}`}>
                      <span className={theme.mutedText}>
                        {card.confirmationConditions.filter((c) => c.met).length}/
                        {card.confirmationConditions.length} checks met
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenDeepDive(card.symbol);
                          }}
                          className={`inline-flex items-center gap-1 hover:underline ${theme.accentText}`}
                        >
                          <span>Chart</span>
                          <ArrowUpRight className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onAskAiAboutSetup(card);
                          }}
                          className={`inline-flex items-center gap-1 hover:underline ${theme.positiveText}`}
                        >
                          <Bot className="w-3 h-3" />
                          <span>Ask AI</span>
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Selected Setup Inspector, Genuine Depth, Cost-Aware Sizing & Paper Execute */}
        <div className="xl:col-span-5">
          {selectedSetup ? (
            <aside className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
              {/* Header */}
              <div className={`flex flex-wrap items-start justify-between gap-2 pb-3 border-b ${theme.border}`}>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`font-mono text-lg font-bold ${theme.accentText}`}>
                      {selectedSetup.symbol}
                    </span>
                    <span
                      className={`px-2 py-0.5 text-[11px] font-mono border rounded ${tierStyle(
                        selectedSetup.confirmationTier,
                        selectedSetup.direction === 'Exit / Take-Profit Warning'
                      )}`}
                    >
                      {selectedSetup.confirmationTier} · {selectedSetup.direction}
                    </span>
                  </div>
                  <div className={`text-xs mt-0.5 ${theme.mutedText}`}>
                    {selectedSetup.companyName} · {selectedSetup.signalType}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <div className={`text-base font-bold ${theme.headingText}`}>
                    Rs {formatNum(selectedSetup.ltp, 1)}
                  </div>
                  <div className={`text-[11px] ${theme.mutedText}`}>
                    Confidence {selectedSetup.confidenceScore}/100
                    {selectedSetup.historicalWinRateHint !== null &&
                      ` · Hist Win ${selectedSetup.historicalWinRateHint.toFixed(0)}%`}
                  </div>
                </div>
              </div>

              {/* Targets & Invalidation Strip */}
              <div className={`grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 rounded-lg border text-xs font-mono tabular-nums ${theme.subSurface}`}>
                <div>
                  <div className={`text-[10px] font-sans ${theme.mutedText}`}>Entry Zone</div>
                  <div className={theme.headingText}>
                    {formatNum(selectedSetup.entryZone.min, 1)}–{formatNum(selectedSetup.entryZone.max, 1)}
                  </div>
                </div>
                <div>
                  <div className={`text-[10px] font-sans ${theme.mutedText}`}>Stop / Invalidation</div>
                  <div className={theme.negativeText}>
                    {formatNum(selectedSetup.stopLoss, 1)} / {formatNum(selectedSetup.invalidationLevel, 1)}
                  </div>
                </div>
                <div>
                  <div className={`text-[10px] font-sans ${theme.mutedText}`}>Targets (T1/T2)</div>
                  <div className={theme.positiveText}>
                    {selectedSetup.targets.slice(0, 2).map((t) => formatNum(t, 1)).join(' / ')}
                  </div>
                </div>
                <div>
                  <div className={`text-[10px] font-sans ${theme.mutedText}`}>Gross / Net R:R</div>
                  <div className={theme.accentText}>
                    {selectedSetup.grossRr ? `1:${selectedSetup.grossRr.toFixed(2)}` : '—'} /{' '}
                    {selectedSetup.netAfterCostRr !== null
                      ? `1:${selectedSetup.netAfterCostRr.toFixed(2)}`
                      : '—'}
                  </div>
                </div>
              </div>

              {/* Confirmation Checklist */}
              <div className="space-y-1.5">
                <div className={`text-xs font-semibold ${theme.headingText}`}>
                  Confirmation Conditions &amp; Pending Criteria
                </div>
                <div className="space-y-1">
                  {selectedSetup.confirmationConditions.map((cond) => (
                    <div
                      key={cond.label}
                      className={`flex items-start justify-between gap-2 p-2 rounded border text-[11px] ${theme.subSurface}`}
                    >
                      <div className="flex items-start gap-1.5">
                        {cond.met ? (
                          <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${theme.positiveText}`} />
                        ) : (
                          <CircleDashed className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${theme.warningText}`} />
                        )}
                        <span className={`font-medium ${theme.headingText}`}>{cond.label}</span>
                      </div>
                      <span className={`font-mono text-right ${theme.mutedText}`}>{cond.detail}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Reasons & Risk Flags */}
              <div className="space-y-2 text-xs">
                <div className={`font-semibold ${theme.headingText}`}>Signal Evidence</div>
                <ul className={`space-y-1 text-[11px] leading-relaxed ${theme.bodyText}`}>
                  {selectedSetup.reasons.map((r, i) => (
                    <li key={i}>• {r}</li>
                  ))}
                </ul>
                {selectedSetup.riskFlags.length > 0 && (
                  <div className={`p-2.5 rounded border text-[11px] space-y-1 ${theme.subSurface}`}>
                    <div className={`inline-flex items-center gap-1 font-semibold ${theme.warningText}`}>
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>Risk &amp; NEPSE Execution Constraints</span>
                    </div>
                    {selectedSetup.riskFlags.map((f, i) => (
                      <div key={i} className={theme.mutedText}>• {f}</div>
                    ))}
                    <div className={theme.subtleText}>
                      ±10% Bounds: Rs {selectedSetup.nepseConstraints.lowerCircuit.toFixed(1)} – Rs{' '}
                      {selectedSetup.nepseConstraints.upperCircuit.toFixed(1)} · Tick Rs 0.10 ·{' '}
                      {selectedSetup.nepseConstraints.shortSellNote}
                    </div>
                  </div>
                )}
              </div>

              {/* Genuine Order-Book Depth & Imbalance Panel */}
              <div className={`p-3 rounded-lg border space-y-2 ${theme.subSurface}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    <BookOpen className={`w-3.5 h-3.5 ${theme.accentText}`} />
                    <span className={theme.headingText}>NEPSE Order-Book Depth &amp; Imbalance</span>
                  </div>
                  {depthLoading && (
                    <span className={`text-[10px] font-mono ${theme.mutedText}`}>Querying NEPSE…</span>
                  )}
                </div>

                {depth && depth.available ? (
                  <div className="space-y-2 text-[11px] font-mono tabular-nums">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Buy Qty: <strong className={theme.positiveText}>{formatInt(depth.totalBuyQty)}</strong> · Sell Qty:{' '}
                        <strong className={theme.negativeText}>{formatInt(depth.totalSellQty)}</strong>
                      </span>
                      <span
                        className={`font-semibold ${
                          depth.pressureLabel === 'Bid-Heavy'
                            ? theme.positiveText
                            : depth.pressureLabel === 'Ask-Heavy'
                              ? theme.negativeText
                              : theme.bodyText
                        }`}
                      >
                        {depth.pressureLabel} ({depth.imbalancePct !== null ? `${depth.imbalancePct >= 0 ? '+' : ''}${depth.imbalancePct.toFixed(1)}%` : '—'})
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <div className={`text-[10px] font-sans mb-1 ${theme.positiveText}`}>Top Bids (Price · Qty)</div>
                        {depth.bids.slice(0, 5).map((b, i) => (
                          <div key={i} className="flex justify-between">
                            <span>Rs {formatNum(b.price, 1)}</span>
                            <span>{formatInt(b.quantity)} ({b.orders})</span>
                          </div>
                        ))}
                      </div>
                      <div>
                        <div className={`text-[10px] font-sans mb-1 ${theme.negativeText}`}>Top Asks (Price · Qty)</div>
                        {depth.asks.slice(0, 5).map((a, i) => (
                          <div key={i} className="flex justify-between">
                            <span>Rs {formatNum(a.price, 1)}</span>
                            <span>{formatInt(a.quantity)} ({a.orders})</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className={`text-[11px] leading-relaxed ${theme.mutedText}`}>
                    {depth?.reason ||
                      'Live Level-2 bid/ask order book depth is currently unavailable from public NEPSE endpoints; imbalance is not synthesized.'}
                  </div>
                )}
              </div>

              {/* Position Sizing & Paper Execution */}
              <div className={`p-3 rounded-lg border space-y-3 ${theme.subSurface}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    <Calculator className={`w-3.5 h-3.5 ${theme.accentText}`} />
                    <span className={theme.headingText}>Risk-Aware Position Sizing &amp; Paper Trade</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void recalculateSize()}
                    disabled={sizingLoading}
                    className={`px-2 py-0.5 text-[11px] rounded border whitespace-nowrap ${theme.sectionCard} ${theme.accentText}`}
                  >
                    {sizingLoading ? 'Sizing…' : 'Recalculate'}
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <label className="space-y-0.5">
                    <span className={`block text-[10px] ${theme.mutedText}`}>Entry (Rs)</span>
                    <input
                      type="number"
                      step="0.1"
                      value={customEntry}
                      onChange={(e) => setCustomEntry(e.target.value)}
                      className={`w-full px-2 py-1 rounded border font-mono text-xs ${theme.inputBg}`}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className={`block text-[10px] ${theme.mutedText}`}>Stop (Rs)</span>
                    <input
                      type="number"
                      step="0.1"
                      value={customStop}
                      onChange={(e) => setCustomStop(e.target.value)}
                      className={`w-full px-2 py-1 rounded border font-mono text-xs ${theme.inputBg}`}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className={`block text-[10px] ${theme.mutedText}`}>Target 1 (Rs)</span>
                    <input
                      type="number"
                      step="0.1"
                      value={customTarget}
                      onChange={(e) => setCustomTarget(e.target.value)}
                      className={`w-full px-2 py-1 rounded border font-mono text-xs ${theme.inputBg}`}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className={`block text-[10px] ${theme.mutedText}`}>Budget Cap (opt)</span>
                    <input
                      type="number"
                      step="5000"
                      placeholder="Auto"
                      value={customBudget}
                      onChange={(e) => setCustomBudget(e.target.value)}
                      className={`w-full px-2 py-1 rounded border font-mono text-xs ${theme.inputBg}`}
                    />
                  </label>
                </div>

                {sizing && (
                  <div className="space-y-2">
                    <div className={`grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t text-[11px] font-mono tabular-nums ${theme.border}`}>
                      <div>
                        <div className={`text-[10px] font-sans ${theme.mutedText}`}>Recommended Qty</div>
                        <div className={`font-bold ${theme.headingText}`}>{formatInt(sizing.recommendedShares)} sh</div>
                      </div>
                      <div>
                        <div className={`text-[10px] font-sans ${theme.mutedText}`}>Buy Cost (incl. fees)</div>
                        <div className={theme.headingText}>Rs {formatInt(Math.round(sizing.totalBuyCostNpr))}</div>
                      </div>
                      <div>
                        <div className={`text-[10px] font-sans ${theme.mutedText}`}>Breakeven Exit</div>
                        <div className={theme.warningText}>Rs {formatNum(sizing.breakevenExitNpr, 1)}</div>
                      </div>
                      <div>
                        <div className={`text-[10px] font-sans ${theme.mutedText}`}>Net Profit / Risk</div>
                        <div className={sizing.netProfitAtTargetNpr >= 0 ? theme.positiveText : theme.negativeText}>
                          +Rs {formatInt(Math.round(sizing.netProfitAtTargetNpr))} / -Rs {formatInt(Math.round(sizing.maxLossAfterFeesNpr))}
                        </div>
                      </div>
                    </div>

                    {sizing.guardrailWarnings.length > 0 && (
                      <div className={`text-[11px] space-y-0.5 ${theme.warningText}`}>
                        {sizing.guardrailWarnings.map((w, i) => (
                          <div key={i} className="flex items-start gap-1">
                            <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                            <span>{w}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <input
                      type="text"
                      value={paperNotes}
                      onChange={(e) => setPaperNotes(e.target.value)}
                      placeholder="Trade thesis note for journal…"
                      className={`w-full px-2.5 py-1.5 text-xs rounded border ${theme.inputBg}`}
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {selectedSetup.direction === 'Exit / Take-Profit Warning' ? (
                        <span className={`text-[11px] ${theme.warningText}`}>
                          Exit Warning only — NEPSE prohibits retail short entries.
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={executingPaper || !sizing.allowed}
                          onClick={() => void handleExecutePaperBuy()}
                          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded disabled:opacity-50 whitespace-nowrap ${theme.accentButton}`}
                        >
                          <TrendingUp className="w-3.5 h-3.5" />
                          <span>
                            {executingPaper
                              ? 'Submitting Paper Order…'
                              : `Paper Long ${sizing.recommendedShares} ${selectedSetup.symbol}`}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onAskAiAboutSetup(selectedSetup)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap ${theme.sectionCard} ${theme.accentText}`}
                      >
                        <Bot className="w-3.5 h-3.5" />
                        <span>Explain Setup via AI</span>
                      </button>
                    </div>

                    {paperFeedback && (
                      <div
                        className={`text-[11px] ${
                          paperFeedback.ok ? theme.positiveText : theme.negativeText
                        }`}
                      >
                        {paperFeedback.text}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </aside>
          ) : (
            <div className={`border rounded-xl p-6 text-xs text-center ${theme.sectionCard} ${theme.mutedText}`}>
              Select any setup card on the left to inspect confirmation criteria, genuine order-book depth, NEPSE cost sizing, and paper execution.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
