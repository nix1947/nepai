import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  GitCompare,
  Info,
  Layers,
  Plus,
  Star,
  X,
} from 'lucide-react';
import { LiveAdvancedScanners } from '../components/live/LiveAdvancedScanners';
import { LiveAiAnalystPanel } from '../components/live/LiveAiAnalystPanel';
import { LiveAlertsPanel } from '../components/live/LiveAlertsPanel';
import { LiveChartsSuite } from '../components/live/LiveChartsSuite';
import { LiveCommandCenter } from '../components/live/LiveCommandCenter';
import { LiveComparisonPanel } from '../components/live/LiveComparisonPanel';
import { LiveIntradayReplayBar } from '../components/live/LiveIntradayReplayBar';
import { LiveMarketInternals } from '../components/live/LiveMarketInternals';
import { LivePaperTradingDesk } from '../components/live/LivePaperTradingDesk';
import { LiveRotationAndRanks } from '../components/live/LiveRotationAndRanks';
import { LiveStockDeepDiveModal } from '../components/live/LiveStockDeepDiveModal';
import {
  LiveAccuracyAndQualityPanel,
  LiveStrategyBuilder,
} from '../components/live/LiveStrategyAndAccuracy';
import { LiveStrategyBacktesterPanel } from '../components/live/LiveStrategyBacktesterPanel';
import { LiveTradeOpportunityDeck } from '../components/live/LiveTradeOpportunityDeck';
import { QuantumStockRadar } from '../components/live/QuantumStockRadar';
import { LIVE_THEMES, type LiveThemeMode } from '../components/live/liveTheme';
import { useCompareList, useWatchlist } from '../hooks/useWatchlist';
import type {
  AlertMetricType,
  AlertSeverity,
  BaselineHorizon,
  LiveAlertEvent,
  LiveSetupsResponse,
  LiveTerminalSnapshot,
  LiveTradeSetupCard,
  LiveWatchlistGroup,
  PaperTradingState,
} from '../types/liveMarket';
import { formatCrore, formatNum, formatPct } from '../utils/format';

interface LiveMarketViewProps {
  onInspectSymbol: (symbol: string) => void;
  onOpenValuation: (symbol: string) => void;
  onInspectInScreener: (symbol: string) => void;
  onInspectInAnalyzer: (symbol: string) => void;
  onOpenCompareDrawer: () => void;
}

const LIVE_WATCHLISTS_KEY = 'nepse_live_watchlists_v1';
const LIVE_THEME_KEY = 'nepse_live_theme_v1';

const DEFAULT_WATCHLIST_GROUPS: LiveWatchlistGroup[] = [
  { id: 'core', name: 'Core Watchlist', symbols: [] },
  { id: 'momentum', name: 'Momentum Radar', symbols: [] },
  { id: 'breakout', name: 'Breakout Candidates', symbols: [] },
];

function readSavedTheme(): LiveThemeMode {
  try {
    const raw = localStorage.getItem(LIVE_THEME_KEY);
    return raw === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function readWatchlistGroups(globalWatchlist: string[]): LiveWatchlistGroup[] {
  try {
    const raw = localStorage.getItem(LIVE_WATCHLISTS_KEY);
    if (!raw) {
      return DEFAULT_WATCHLIST_GROUPS.map((g) =>
        g.id === 'core' ? { ...g, symbols: [...globalWatchlist] } : g
      );
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return DEFAULT_WATCHLIST_GROUPS;
    }
    return parsed;
  } catch {
    return DEFAULT_WATCHLIST_GROUPS;
  }
}

function playAlertChime(severity: AlertSeverity): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = severity === 'Critical' ? 880 : severity === 'High' ? 660 : 520;
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.19);
    setTimeout(() => {
      void ctx.close().catch(() => null);
    }, 300);
  } catch {
    // Ignore audio context restrictions before user interaction
  }
}

export const LiveMarketView: React.FC<LiveMarketViewProps> = ({
  onInspectSymbol,
  onOpenValuation,
  onInspectInScreener,
  onInspectInAnalyzer,
  onOpenCompareDrawer,
}) => {
  const [themeMode, setThemeMode] = useState<LiveThemeMode>(() => readSavedTheme());
  const theme = LIVE_THEMES[themeMode];

  const [snapshot, setSnapshot] = useState<LiveTerminalSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [streamConnected, setStreamConnected] = useState(false);
  const [pollingNow, setPollingNow] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [selectedSector, setSelectedSector] = useState('ALL');
  const [selectedSymbol, setSelectedSymbol] = useState('NABIL');
  const [deepDiveSymbol, setDeepDiveSymbol] = useState<string | null>(null);
  const [showLimitations, setShowLimitations] = useState(false);
  const [workspaceTab, setWorkspaceTab] = useState<
    | 'overview'
    | 'setups'
    | 'paper'
    | 'backtest'
    | 'scanners'
    | 'rotation'
    | 'compare'
    | 'intelligence'
  >('overview');

  const [setupsData, setSetupsData] = useState<LiveSetupsResponse | null>(null);
  const [setupsLoading, setSetupsLoading] = useState(false);
  const [paperState, setPaperState] = useState<PaperTradingState | null>(null);
  const [paperLoading, setPaperLoading] = useState(false);
  const [aiExternalPrompt, setAiExternalPrompt] = useState<{
    question: string;
    focusSymbol?: string;
    nonce: number;
  } | null>(null);

  const { watchlist, addSymbol } = useWatchlist();
  const { compareSymbols, toggleCompare } = useCompareList();

  const [groups, setGroups] = useState<LiveWatchlistGroup[]>(() => readWatchlistGroups(watchlist));
  const [activeGroupId, setActiveGroupId] = useState<string>('core');
  const [newListName, setNewListName] = useState('');
  const [pinSymbolInput, setPinSymbolInput] = useState('');

  const soundRef = useRef(soundEnabled);
  soundRef.current = soundEnabled;

  useEffect(() => {
    try {
      localStorage.setItem(LIVE_THEME_KEY, themeMode);
    } catch {
      // ignore storage errors
    }
  }, [themeMode]);

  useEffect(() => {
    try {
      localStorage.setItem(LIVE_WATCHLISTS_KEY, JSON.stringify(groups));
    } catch {
      // ignore storage errors
    }
  }, [groups]);

  // Initial snapshot load + SSE stream with reconnect
  useEffect(() => {
    let active = true;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const loadInitial = async () => {
      try {
        const res = await fetch('/api/live/snapshot');
        if (res.ok) {
          const data = (await res.json()) as LiveTerminalSnapshot;
          if (active) {
            setSnapshot(data);
            setLoadError(null);
            if (data.stocks.length > 0) {
              setSelectedSymbol((prev) =>
                data.stocks.some((s) => s.symbol === prev) ? prev : data.stocks[0].symbol
              );
            }
          }
        } else {
          const body = await res.json().catch(() => ({}));
          if (active) setLoadError(body?.error || 'Live snapshot unavailable');
        }
      } catch (err) {
        if (active) {
          setLoadError(err instanceof Error ? err.message : 'Unable to reach live engine');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    const connectStream = () => {
      if (!active) return;
      es = new EventSource('/api/live/stream');
      es.onopen = () => {
        if (active) setStreamConnected(true);
      };
      es.addEventListener('snapshot', (ev) => {
        if (!active) return;
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as {
            snapshot: LiveTerminalSnapshot;
            newAlerts?: LiveAlertEvent[];
          };
          if (payload?.snapshot) {
            setSnapshot(payload.snapshot);
            setLoadError(null);
            setLoading(false);
          }
          if (
            soundRef.current &&
            Array.isArray(payload?.newAlerts) &&
            payload.newAlerts.length > 0
          ) {
            playAlertChime(payload.newAlerts[0].severity);
          }
        } catch {
          // ignore malformed SSE chunk
        }
      });
      es.onerror = () => {
        if (!active) return;
        setStreamConnected(false);
        es?.close();
        es = null;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(connectStream, 3000);
      };
    };

    void loadInitial();
    connectStream();

    return () => {
      active = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, []);

  const refreshSetups = useCallback(async () => {
    setSetupsLoading(true);
    try {
      const res = await fetch('/api/live/setups');
      if (res.ok) {
        setSetupsData((await res.json()) as LiveSetupsResponse);
      }
    } finally {
      setSetupsLoading(false);
    }
  }, []);

  const refreshPaper = useCallback(async () => {
    setPaperLoading(true);
    try {
      const res = await fetch('/api/live/paper');
      if (res.ok) {
        setPaperState((await res.json()) as PaperTradingState);
      }
    } finally {
      setPaperLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!snapshot) return;
    void refreshSetups();
    void refreshPaper();
  }, [snapshot?.summary.observedAt, refreshSetups, refreshPaper]);

  const handleAskAiAboutSetup = useCallback((setup: LiveTradeSetupCard) => {
    setAiExternalPrompt({
      question: `Analyze ${setup.symbol} (${setup.confirmationTier} ${setup.signalType}, LTP Rs ${setup.ltp.toFixed(1)}, Stop Rs ${setup.stopLoss.toFixed(1)}, T1 Rs ${(setup.targets[0] ?? setup.ltp).toFixed(1)}, Net R:R ${setup.netAfterCostRr !== null ? `1:${setup.netAfterCostRr.toFixed(2)}` : 'N/A'}). Explain why it qualifies, what confirmation is still required, and what invalidates the setup under NEPSE rules.`,
      focusSymbol: setup.symbol,
      nonce: Date.now(),
    });
    setWorkspaceTab('intelligence');
  }, []);

  const handleForcePoll = useCallback(async () => {
    setPollingNow(true);
    try {
      const res = await fetch('/api/live/poll', { method: 'POST' });
      if (res.ok) {
        const data = (await res.json()) as LiveTerminalSnapshot;
        setSnapshot(data);
        setLoadError(null);
      }
    } finally {
      setPollingNow(false);
    }
  }, []);

  const handleChangeBaseline = useCallback(async (horizon: BaselineHorizon) => {
    const res = await fetch('/api/live/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baselineHorizon: horizon }),
    });
    if (res.ok) {
      const body = await res.json();
      if (body?.snapshot) setSnapshot(body.snapshot as LiveTerminalSnapshot);
    }
  }, []);

  const handleChangePollInterval = useCallback(async (ms: number) => {
    const res = await fetch('/api/live/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pollIntervalMs: ms }),
    });
    if (res.ok) {
      const body = await res.json();
      if (body?.snapshot) setSnapshot(body.snapshot as LiveTerminalSnapshot);
    }
  }, []);

  const handleAcknowledgeAll = useCallback(async () => {
    const res = await fetch('/api/live/alerts/ack', { method: 'POST' });
    if (res.ok) {
      const body = await res.json();
      setSnapshot((prev) => (prev ? { ...prev, alerts: body.alerts } : prev));
    }
  }, []);

  const handleCreateRule = useCallback(
    async (input: {
      name?: string;
      symbol: string;
      metric: AlertMetricType;
      threshold: number;
      severity: AlertSeverity;
      cooldownMinutes: number;
    }) => {
      const res = await fetch('/api/live/alerts/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Failed to create alert rule');
      setSnapshot((prev) => (prev ? { ...prev, rules: body.rules } : prev));
    },
    []
  );

  const handleToggleRule = useCallback(async (id: string, enabled: boolean) => {
    const res = await fetch(`/api/live/alerts/rules/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    if (res.ok) {
      const body = await res.json();
      setSnapshot((prev) => (prev ? { ...prev, rules: body.rules } : prev));
    }
  }, []);

  const handleDeleteRule = useCallback(async (id: string) => {
    const res = await fetch(`/api/live/alerts/rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      const body = await res.json();
      setSnapshot((prev) => (prev ? { ...prev, rules: body.rules } : prev));
    }
  }, []);

  const stockMap = useMemo(() => {
    const m = new Map<string, LiveTerminalSnapshot['stocks'][number]>();
    for (const s of snapshot?.stocks ?? []) m.set(s.symbol, s);
    return m;
  }, [snapshot?.stocks]);

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === activeGroupId) || groups[0],
    [groups, activeGroupId]
  );

  const effectiveGroupSymbols = useMemo(() => {
    if (!activeGroup) return watchlist;
    if (activeGroup.id === 'core') {
      return Array.from(new Set([...watchlist, ...activeGroup.symbols]));
    }
    return activeGroup.symbols;
  }, [activeGroup, watchlist]);

  const handlePinTicker = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = pinSymbolInput.trim().toUpperCase();
    if (!/^[A-Z0-9._-]{1,20}$/.test(clean) || !activeGroup) return;
    if (activeGroup.id === 'core') addSymbol(clean);
    setGroups((prev) =>
      prev.map((g) =>
        g.id === activeGroup.id
          ? { ...g, symbols: Array.from(new Set([...g.symbols, clean])) }
          : g
      )
    );
    setPinSymbolInput('');
  };

  const handleRemoveFromGroup = (sym: string) => {
    if (!activeGroup) return;
    setGroups((prev) =>
      prev.map((g) =>
        g.id === activeGroup.id
          ? { ...g, symbols: g.symbols.filter((s) => s !== sym) }
          : g
      )
    );
  };

  const handleAddGroup = (e: React.FormEvent) => {
    e.preventDefault();
    const label = newListName.trim();
    if (!label) return;
    const id = `wl-${Date.now()}`;
    setGroups((prev) => [...prev, { id, name: label.slice(0, 32), symbols: [] }]);
    setActiveGroupId(id);
    setNewListName('');
  };

  if (loading && !snapshot) {
    return (
      <div className={`rounded-xl p-6 border space-y-4 ${theme.pageBg}`}>
        <div className={`h-24 animate-pulse rounded-lg ${theme.sectionCard}`} />
        <div className={`h-80 animate-pulse rounded-lg ${theme.sectionCard}`} />
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className={`rounded-xl p-8 border space-y-3 ${theme.pageBg}`}>
        <h2 className={`text-lg font-bold ${theme.headingText}`}>Live Market Engine Unavailable</h2>
        <p className={`text-xs ${theme.mutedText}`}>
          {loadError || 'No live snapshot or historical session has been loaded yet.'}
        </p>
        <button
          type="button"
          onClick={() => void handleForcePoll()}
          className={`px-4 py-2 text-xs font-semibold rounded ${theme.accentButton}`}
        >
          Retry Live NEPSE Poll
        </button>
      </div>
    );
  }

  return (
    <div className={`rounded-2xl p-3 sm:p-5 border space-y-5 transition-colors ${theme.pageBg}`}>
      {/* 1. Real-Time Market Command Center (includes Dark/Light theme switch) */}
      <LiveCommandCenter
        summary={snapshot.summary}
        streamConnected={streamConnected}
        pollingNow={pollingNow}
        soundEnabled={soundEnabled}
        themeMode={themeMode}
        theme={theme}
        onChangeTheme={setThemeMode}
        onToggleSound={() => setSoundEnabled((v) => !v)}
        onForcePoll={() => void handleForcePoll()}
        onChangeBaseline={(h) => void handleChangeBaseline(h)}
        onChangePollInterval={(ms) => void handleChangePollInterval(ms)}
        onFilterSector={(sec) => setSelectedSector(sec)}
        selectedSector={selectedSector}
      />

      {/* Workspace Mode Switcher (Organizes surveillance, decision setups, paper desk, backtest & AI copilot inside Live Market) */}
      <nav
        aria-label="Live Terminal Workspace"
        className={`flex items-center gap-1.5 p-1.5 rounded-xl border overflow-x-auto ${theme.segmentedBg}`}
      >
        {(
          [
            ['overview', 'Overview & Radar'],
            ['setups', `Trade Setups (${setupsData?.counts.confirmed ?? 0} Confirmed)`],
            ['paper', `Paper Desk (${paperState?.openPositions.length ?? 0})`],
            ['backtest', 'Backtest & Edge'],
            ['scanners', 'Scanners & Patterns'],
            ['rotation', 'Rotation & Replay'],
            ['compare', 'Compare & Rules'],
            ['intelligence', 'AI Copilot & Alerts'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setWorkspaceTab(id)}
            className={`px-3 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              workspaceTab === id ? theme.activeTab : theme.inactiveTab
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {workspaceTab === 'overview' && (
        <>
          {/* Decision Intelligence Quick Banner */}
          {setupsData && (
            <section className={`border rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 ${theme.sectionCard}`}>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className={`font-display font-bold ${theme.headingText}`}>
                  Intraday Decision Pulse
                </span>
                <span className={`font-mono tabular-nums ${theme.positiveText}`}>
                  {setupsData.counts.confirmed} Confirmed Setups
                </span>
                <span className={`font-mono tabular-nums ${theme.accentText}`}>
                  {setupsData.counts.earlyWarning} Early Warnings
                </span>
                <span className={`font-mono tabular-nums ${theme.warningText}`}>
                  {setupsData.counts.exitWarnings} Exit / TP Warnings
                </span>
                {setupsData.setups.slice(0, 3).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setWorkspaceTab('setups')}
                    className={`px-2 py-0.5 text-[11px] font-mono rounded border whitespace-nowrap ${theme.subSurface} ${theme.accentText}`}
                  >
                    {c.symbol} · {c.signalType} ({c.confidenceScore}/100)
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setWorkspaceTab('setups')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded whitespace-nowrap ${theme.accentButton}`}
                >
                  Open Trade Setups
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspaceTab('backtest')}
                  className={`px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText}`}
                >
                  Strategy Backtest
                </button>
              </div>
            </section>
          )}

          {/* 2. Session Replay Timeline & Real Triggered Signal Tape */}
          <LiveIntradayReplayBar
            pulses={snapshot.pulses}
            alerts={snapshot.alerts}
            stocks={snapshot.stocks}
            tradingDate={snapshot.summary.tradingDate}
            theme={theme}
            onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
          />

          {/* 3. Multi-Watchlist & Live Pinned Monitor Strip */}
          <section className={`border rounded-xl p-4 space-y-3 ${theme.sectionCard}`}>
            <div className={`flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b ${theme.border}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Layers className={`w-4 h-4 shrink-0 ${theme.warningText}`} />
                <span className={`font-display text-sm font-bold ${theme.headingText}`}>
                  Multi-Watchlist Live Strip
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  {groups.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => setActiveGroupId(g.id)}
                      className={`px-2.5 py-1 text-xs rounded border whitespace-nowrap ${
                        activeGroup?.id === g.id ? theme.activeChip : theme.inactiveChip
                      }`}
                    >
                      {g.name} ({g.id === 'core' ? effectiveGroupSymbols.length : g.symbols.length})
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <form onSubmit={handlePinTicker} className="flex items-center gap-1">
                  <input
                    type="text"
                    value={pinSymbolInput}
                    onChange={(e) => setPinSymbolInput(e.target.value.toUpperCase())}
                    placeholder="Pin ticker…"
                    aria-label="Pin ticker to active watchlist"
                    className={`w-24 px-2 py-1 text-xs font-mono rounded border focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
                  />
                  <button
                    type="submit"
                    aria-label="Pin ticker"
                    className={`px-2 py-1 text-xs rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </form>

                <form onSubmit={handleAddGroup} className="flex items-center gap-1">
                  <input
                    type="text"
                    value={newListName}
                    onChange={(e) => setNewListName(e.target.value)}
                    placeholder="New watchlist…"
                    aria-label="Create custom watchlist group"
                    className={`w-28 px-2 py-1 text-xs rounded border focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
                  />
                  <button
                    type="submit"
                    className={`px-2 py-1 text-xs rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
                  >
                    Create
                  </button>
                </form>

                <button
                  type="button"
                  onClick={onOpenCompareDrawer}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border whitespace-nowrap ${theme.activeChip}`}
                >
                  <GitCompare className="w-3.5 h-3.5" />
                  <span>Compare ({compareSymbols.length}/4)</span>
                </button>
              </div>
            </div>

            {effectiveGroupSymbols.length === 0 ? (
              <div className={`text-xs ${theme.mutedText}`}>
                No pinned stocks in <span className={theme.headingText}>{activeGroup?.name}</span> yet.
                Star any ticker from the Quantum Radar below or pin a ticker above.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
                {effectiveGroupSymbols.map((sym) => {
                  const row = stockMap.get(sym);
                  return (
                    <div
                      key={sym}
                      className={`p-2.5 rounded-md border flex flex-col justify-between gap-1.5 ${theme.subSurface}`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <button
                          type="button"
                          onClick={() => setDeepDiveSymbol(sym)}
                          className={`inline-flex items-center gap-1 font-mono text-xs font-bold hover:underline ${theme.accentText}`}
                        >
                          <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                          <span>{sym}</span>
                        </button>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => toggleCompare(sym)}
                            title="Toggle in side-by-side Compare"
                            className={`text-[10px] font-mono ${theme.mutedText} hover:underline`}
                          >
                            CMP
                          </button>
                          {activeGroup?.symbols.includes(sym) && (
                            <button
                              type="button"
                              onClick={() => handleRemoveFromGroup(sym)}
                              title="Unpin from this list"
                              className={`${theme.subtleText} hover:text-rose-500`}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      {row ? (
                        <div className="font-mono text-[11px] tabular-nums space-y-0.5">
                          <div className="flex items-center justify-between">
                            <span className={`font-semibold ${theme.headingText}`}>
                              Rs {formatNum(row.ltp)}
                            </span>
                            <span
                              className={row.changePct >= 0 ? theme.positiveText : theme.negativeText}
                            >
                              {formatPct(row.changePct)}
                            </span>
                          </div>
                          <div className={`flex items-center justify-between ${theme.mutedText}`}>
                            <span>RVOL {row.rvol.toFixed(1)}x</span>
                            <span>{formatCrore(row.turnover)} Cr</span>
                          </div>
                        </div>
                      ) : (
                        <div className={`text-[11px] font-mono ${theme.subtleText}`}>No trades today</div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 4. Market Internals, Circuit Proximity & Capital Crowding + CSV Export */}
          <LiveMarketInternals
            stocks={snapshot.stocks}
            totalTurnover={snapshot.summary.totalTurnover}
            tradingDate={snapshot.summary.tradingDate}
            theme={theme}
            onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
          />

          {/* 5. Interactive Visual Market Intelligence (6 Charts) */}
          <LiveChartsSuite
            stocks={snapshot.stocks}
            pulses={snapshot.pulses}
            selectedSymbol={selectedSymbol}
            theme={theme}
            onSelectSymbol={(sym) => setSelectedSymbol(sym)}
            onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
          />

          {/* 6. Quantum Stock Radar & 12 Dynamic Opportunity Categories + Smart Money Flow */}
          <QuantumStockRadar
            stocks={snapshot.stocks}
            categoryCounts={snapshot.categoryCounts}
            selectedSector={selectedSector}
            theme={theme}
            onSelectSymbol={(sym) => setSelectedSymbol(sym)}
            onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
            onOpenCompareDrawer={onOpenCompareDrawer}
          />
        </>
      )}

      {workspaceTab === 'setups' && (
        <LiveTradeOpportunityDeck
          setupsData={setupsData}
          loading={setupsLoading}
          theme={theme}
          onRefresh={() => void refreshSetups()}
          onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
          onPaperTradeExecuted={() => void refreshPaper()}
          onAskAiAboutSetup={handleAskAiAboutSetup}
        />
      )}

      {workspaceTab === 'paper' && (
        <LivePaperTradingDesk
          paperState={paperState}
          loading={paperLoading}
          theme={theme}
          onRefresh={() => void refreshPaper()}
          onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
        />
      )}

      {workspaceTab === 'backtest' && (
        <LiveStrategyBacktesterPanel
          setupAccuracy={setupsData?.setupAccuracy ?? null}
          theme={theme}
          onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
        />
      )}

      {workspaceTab === 'scanners' && (
        <LiveAdvancedScanners
          stocks={snapshot.stocks}
          selectedSector={selectedSector}
          theme={theme}
          onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
        />
      )}

      {workspaceTab === 'rotation' && (
        <>
          <LiveIntradayReplayBar
            pulses={snapshot.pulses}
            alerts={snapshot.alerts}
            stocks={snapshot.stocks}
            tradingDate={snapshot.summary.tradingDate}
            theme={theme}
            onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
          />
          <LiveRotationAndRanks
            sectorRotations={snapshot.sectorRotations}
            stocks={snapshot.stocks}
            theme={theme}
            onFilterSector={(sec) => {
              setSelectedSector(sec);
              setWorkspaceTab('overview');
            }}
            onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
          />
        </>
      )}

      {workspaceTab === 'compare' && (
        <>
          <LiveComparisonPanel
            stocks={snapshot.stocks}
            globalCompareSymbols={compareSymbols}
            theme={theme}
            onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
          />
          <LiveStrategyBuilder
            stocks={snapshot.stocks}
            theme={theme}
            onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
            onCreateRule={handleCreateRule}
          />
        </>
      )}

      {workspaceTab === 'intelligence' && (
        <>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            <LiveAlertsPanel
              alerts={snapshot.alerts}
              rules={snapshot.rules}
              theme={theme}
              onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
              onAcknowledgeAll={handleAcknowledgeAll}
              onCreateRule={handleCreateRule}
              onToggleRule={handleToggleRule}
              onDeleteRule={handleDeleteRule}
            />

            <LiveAiAnalystPanel
              dataMode={snapshot.summary.dataMode}
              observedAt={snapshot.summary.observedAt}
              theme={theme}
              onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
              externalPrompt={aiExternalPrompt}
            />
          </div>

          <LiveAccuracyAndQualityPanel
            dataQuality={snapshot.dataQuality}
            theme={theme}
            onOpenDeepDive={(sym) => setDeepDiveSymbol(sym)}
          />
        </>
      )}

      {/* 8. Honest Source Capabilities & Data Transparency Footer */}
      <section className={`border rounded-xl px-4 py-3 text-xs ${theme.sectionCard}`}>
        <button
          type="button"
          onClick={() => setShowLimitations((v) => !v)}
          className={`w-full flex items-center justify-between gap-2 text-left ${theme.bodyText}`}
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <Info className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
            <span>
              NEPSE Live Engine Data Policy &amp; Endpoint Boundaries ({snapshot.summary.sourceName})
            </span>
          </span>
          {showLimitations ? (
            <ChevronDown className="w-4 h-4 shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 shrink-0" />
          )}
        </button>

        {showLimitations && (
          <div className={`mt-3 pt-3 border-t space-y-1.5 text-[11px] leading-relaxed ${theme.border} ${theme.mutedText}`}>
            <div>
              • Official NEPSE endpoints supply real LTP, OHLC, percentage change, cumulative
              volume, turnover, transaction counts, VWAP, NEPSE/Sensitive/Float indices, and sector
              sub-indices.
            </div>
            <div>
              • Partial-session RVOL and RTO are normalized by elapsed trading minutes (
              {snapshot.summary.sessionProgressPct.toFixed(0)}% of the 4h session) against{' '}
              {snapshot.summary.baselineWindowLabel} historical sessions.
            </div>
            {snapshot.summary.unavailableLimitations.map((item, i) => (
              <div key={i}>• {item}</div>
            ))}
          </div>
        )}
      </section>

      {/* 9. Live Stock Deep Dive Modal (with NEPSE Break-Even & Position Sizing Calculator) */}
      <LiveStockDeepDiveModal
        symbol={deepDiveSymbol}
        theme={theme}
        onClose={() => setDeepDiveSymbol(null)}
        onInspectInExplorer={(sym) => onInspectSymbol(sym)}
        onOpenValuation={(sym) => onOpenValuation(sym)}
        onInspectInScreener={(sym) => onInspectInScreener(sym)}
        onInspectInAnalyzer={(sym) => onInspectInAnalyzer(sym)}
      />
    </div>
  );
};
