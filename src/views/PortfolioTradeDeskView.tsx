import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  BarChart2,
  Briefcase,
  CandlestickChart,
  CheckCircle2,
  Compass,
  Crosshair,
  Download,
  Layers,
  Plus,
  RefreshCw,
  Rocket,
  Scale,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
  Zap,
} from 'lucide-react';
import {
  usePortfolioDesk,
  type HoldingTerm,
  type PortfolioHolding,
  type TradeSetupTag,
} from '../hooks/usePortfolioDesk';
import { useWatchlist } from '../hooks/useWatchlist';
import type { MasterScreenerResponse, MasterScreenerRow } from '../types/fundamental';
import type {
  LiveDailyMarketReport,
  PaperTradingState,
  RiskManagementConfig,
} from '../types/liveMarket';
import {
  TRADE_DESK_METHOD_LABELS,
  type CustomPositionalAlgoConfig,
  type DeployGoalMode,
  type TradeDeskMethodId,
  type TradeDeskRecommendation,
  type TradeDeskResponse,
} from '../types/tradeDesk';
import type {
  CompanyRiskNewsResponse,
  LiveRecommendationItem,
  MultiPortfolioDashboardResponse,
  NDayFloorsheetResponse,
  PaperPortfolioProfileId,
  PortfolioRiskBenchmarkReport,
  RecommendationTabId,
  TradeDeskIntelligenceResponse,
} from '../types/tradeDeskIntel';
import { MethodPerformancePanel } from '../components/portfolio/MethodPerformancePanel';
import { TodayTradeScriptsPanel } from '../components/portfolio/TodayTradeScriptsPanel';
import { LiveRecommendationsTabsPanel } from '../components/portfolio/LiveRecommendationsTabsPanel';
import { FloorsheetIntelNDayPanel } from '../components/portfolio/FloorsheetIntelNDayPanel';
import { MultiPortfolioPaperPanel } from '../components/portfolio/MultiPortfolioPaperPanel';
import { StrategyBacktestAndRadarPanel } from '../components/portfolio/StrategyBacktestAndRadarPanel';
import { PortfolioRiskBenchmarkCard } from '../components/portfolio/PortfolioRiskBenchmarkCard';
import { CompanyRiskAnalysisModal } from '../components/portfolio/CompanyRiskAnalysisModal';
import {
  calcNepseBuyCost,
  calcNepseSellProceeds,
  solvePriceForNetProceeds,
} from '../utils/nepseFees';
import {
  buildTradeDeskCacheKey,
  readInstantCache,
  readSavedPositionalAlgoConfig,
  writeInstantCache,
} from '../utils/clientCache';

interface PortfolioTradeDeskViewProps {
  masterData: MasterScreenerResponse | null;
  loadingMaster: boolean;
  onInspectSymbol: (symbol: string) => void;
  onInspectInAnalyzer: (symbol: string) => void;
  onOpenValuation: (symbol: string) => void;
  onInspectInScreener: (symbol: string) => void;
}

type DeskTab =
  | 'recommendations'
  | 'today'
  | 'floorsheet_nd'
  | 'multi_paper'
  | 'backtest_radar'
  | 'deployer'
  | 'paper'
  | 'holdings'
  | 'journal';
type DeployGoal = DeployGoalMode;

const SETUP_TAGS: TradeSetupTag[] = [
  'Undervalued Compounder',
  'Qtr Blow-Up Catalyst',
  'ICT Order Block',
  '20D Breakout',
  'Swing Pullback',
  'Dividend / Bonus Play',
];

function fmtNpr(val: number | null | undefined, decimals = 0): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return val < 0 ? `-NPR ${abs}` : `NPR ${abs}`;
}

function fmtPct(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}%`;
}

interface EnrichedHolding {
  holding: PortfolioHolding;
  row: MasterScreenerRow | null;
  ltp: number;
  buyCost: ReturnType<typeof calcNepseBuyCost>;
  grossMarketValue: number;
  sellCalc: ReturnType<typeof calcNepseSellProceeds>;
  breakevenPrice: number;
  netPnlPct: number;
  dayChangeNpr: number;
  mosPct: number | null;
  effectiveBuyDate: string;
  daysHeld: number;
  daysToLongTerm: number;
  ltcgUnlockDate: string;
  cgtSavingsNpr: number;
  alerts: Array<{ severity: 'high' | 'warn'; text: string }>;
}

export const PortfolioTradeDeskView: React.FC<PortfolioTradeDeskViewProps> = ({
  masterData,
  loadingMaster,
  onInspectSymbol,
  onInspectInAnalyzer,
  onOpenValuation,
  onInspectInScreener,
}) => {
  const {
    holdings,
    journal,
    liquidCash,
    setLiquidCash,
    addHolding,
    removeHolding,
    updateHolding,
    clearAllHoldings,
    addJournalTrade,
    closeJournalTrade,
    removeJournalTrade,
    importDeskBackup,
  } = usePortfolioDesk();
  const { watchlist, addSymbol: addToWatchlist } = useWatchlist();

  const [activeDeskTab, setActiveDeskTab] = useState<DeskTab>('today');
  const [activeSignalTab, setActiveSignalTab] = useState<RecommendationTabId>('top_picks');
  const [showMoreTools, setShowMoreTools] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Add holding form state
  const [newSymbol, setNewSymbol] = useState<string>('');
  const [newShares, setNewShares] = useState<string>('100');
  const [newBuyPrice, setNewBuyPrice] = useState<string>('');
  const [newBuyDate, setNewBuyDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [newTerm, setNewTerm] = useState<HoldingTerm>('short');
  const [newStop, setNewStop] = useState<string>('');
  const [newTarget, setNewTarget] = useState<string>('');
  const [newNotes, setNewNotes] = useState<string>('');

  // Close-to-journal / edit inline state
  const [closingHoldingId, setClosingHoldingId] = useState<string | null>(null);
  const [closingHoldingPrice, setClosingHoldingPrice] = useState<string>('');
  const [closingTradeId, setClosingTradeId] = useState<string | null>(null);
  const [closingTradePrice, setClosingTradePrice] = useState<string>('');

  // Fused Live + N-Day Smart Capital Deployer & Today's Scripts state
  const [lookbackDays, setLookbackDays] = useState<number>(20);
  const [deployBudget, setDeployBudget] = useState<number>(200_000);
  const [deployGoal, setDeployGoal] = useState<DeployGoal>('balanced');
  const [maxWeightPct, setMaxWeightPct] = useState<number>(25);
  const [minAvgTurnCr, setMinAvgTurnCr] = useState<number>(0.35);
  const [roundLot10, setRoundLot10] = useState<boolean>(true);
  const [positionalAlgoConfig, setPositionalAlgoConfig] = useState<CustomPositionalAlgoConfig>(() =>
    readSavedPositionalAlgoConfig()
  );

  const heldHoldingsPayload = useMemo(
    () =>
      holdings.map((h) => ({
        symbol: h.symbol,
        shares: h.shares,
        buyPrice: h.buyPrice,
        stopLoss: h.stopLoss,
        targetPrice: h.targetPrice,
      })),
    [holdings]
  );

  const tradeDeskCacheKey = useMemo(
    () =>
      buildTradeDeskCacheKey({
        lookbackDays,
        deployBudget,
        deployGoal,
        maxWeightPct,
        minAvgTurnCr,
        roundLot10,
        positionalAlgoConfig,
        holdingsKey: JSON.stringify(heldHoldingsPayload),
      }),
    [lookbackDays, deployBudget, deployGoal, maxWeightPct, minAvgTurnCr, roundLot10, positionalAlgoConfig, heldHoldingsPayload]
  );

  const [tradeDeskData, setTradeDeskData] = useState<TradeDeskResponse | null>(() =>
    readInstantCache<TradeDeskResponse>(tradeDeskCacheKey, 600_000)
  );
  const [loadingTradeDesk, setLoadingTradeDesk] = useState<boolean>(false);
  const [tradeDeskError, setTradeDeskError] = useState<string | null>(null);
  const hasFetchedDeskRef = useRef<boolean>(false);

  // Server-persisted Paper Portfolio & Method Tracker state
  const [paperState, setPaperState] = useState<PaperTradingState | null>(() =>
    readInstantCache<PaperTradingState>('nepse_paper_state_v1', 600_000)
  );
  const [loadingPaper, setLoadingPaper] = useState<boolean>(false);
  const [deployingBasket, setDeployingBasket] = useState<boolean>(false);
  const [deployingConcentrated, setDeployingConcentrated] = useState<boolean>(false);

  // Trade Journal form state
  const [jSymbol, setJSymbol] = useState<string>('');
  const [jRiskNpr, setJRiskNpr] = useState<string>('3000');
  const [jEntry, setJEntry] = useState<string>('');
  const [jStop, setJStop] = useState<string>('');
  const [jTarget, setJTarget] = useState<string>('');
  const [jShares, setJShares] = useState<string>('');
  const [jCgtRate, setJCgtRate] = useState<0.075 | 0.05>(0.075);
  const [jTag, setJTag] = useState<TradeSetupTag>('Undervalued Compounder');
  const [jThesis, setJThesis] = useState<string>('');
  const [jRulesOk, setJRulesOk] = useState<boolean>(true);

  const fetchPaperState = useCallback(async () => {
    const cached = readInstantCache<PaperTradingState>('nepse_paper_state_v1', 600_000);
    if (!cached) setLoadingPaper(true);
    try {
      const resp = await fetch('/api/live/paper');
      const data = (await resp.json()) as PaperTradingState;
      if (resp.ok) {
        setPaperState(data);
        writeInstantCache('nepse_paper_state_v1', data);
      }
    } catch {
      // ignore transient network errors
    } finally {
      setLoadingPaper(false);
    }
  }, []);

  const fetchTradeDesk = useCallback(
    async (refreshLive = false) => {
      const cached = !refreshLive ? readInstantCache<TradeDeskResponse>(tradeDeskCacheKey, 600_000) : null;
      if (cached) {
        setTradeDeskData(cached);
        setLoadingTradeDesk(false);
      } else {
        setLoadingTradeDesk(true);
      }
      setTradeDeskError(null);
      try {
        const resp = await fetch('/api/trade-desk/recommendations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            lookbackDays,
            deployBudgetNpr: deployBudget,
            deployGoal,
            maxSingleStockPct: maxWeightPct,
            minAvgTurnCr,
            roundLot10,
            refreshLive,
            positionalAlgoConfig,
            heldHoldings: heldHoldingsPayload,
          }),
        });
        const json = await resp.json();
        if (!resp.ok) {
          throw new Error(json?.error || 'Failed to compute Trade Desk recommendations');
        }
        const typed = json as TradeDeskResponse;
        setTradeDeskData(typed);
        writeInstantCache(tradeDeskCacheKey, typed);
      } catch (err) {
        setTradeDeskError(err instanceof Error ? err.message : 'Failed to load live + N-day recommendations');
      } finally {
        setLoadingTradeDesk(false);
      }
    },
    [lookbackDays, deployBudget, deployGoal, maxWeightPct, minAvgTurnCr, roundLot10, positionalAlgoConfig, heldHoldingsPayload, tradeDeskCacheKey]
  );

  const handleUpdatePositionalAlgoConfig = useCallback((next: CustomPositionalAlgoConfig) => {
    setPositionalAlgoConfig(next);
    try {
      window.localStorage.setItem('nepse_custom_positional_algo_v1', JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  // Upgraded Intelligence, N-Day Floorsheet, Multi-Portfolio, Risk & AI Brief state
  const [intelWindowDays, setIntelWindowDays] = useState<number>(20);
  const [intelData, setIntelData] = useState<TradeDeskIntelligenceResponse | null>(null);
  const [loadingIntel, setLoadingIntel] = useState<boolean>(false);
  const [intelError, setIntelError] = useState<string | null>(null);

  const [nDayFsData, setNDayFsData] = useState<NDayFloorsheetResponse | null>(null);
  const [loadingNDayFs, setLoadingNDayFs] = useState<boolean>(false);
  const [nDayFsError, setNDayFsError] = useState<string | null>(null);

  const [activePaperProfileId, setActivePaperProfileId] =
    useState<PaperPortfolioProfileId>('manual_approval');
  const [multiPortfolioDash, setMultiPortfolioDash] =
    useState<MultiPortfolioDashboardResponse | null>(null);
  const [activePaperProfileState, setActivePaperProfileState] =
    useState<PaperTradingState | null>(null);
  const [loadingMultiPaper, setLoadingMultiPaper] = useState<boolean>(false);

  const [aiDailyReport, setAiDailyReport] = useState<LiveDailyMarketReport | null>(null);
  const [loadingAiReport, setLoadingAiReport] = useState<boolean>(false);

  const [holdingsRiskReport, setHoldingsRiskReport] =
    useState<PortfolioRiskBenchmarkReport | null>(null);
  const [loadingRiskReport, setLoadingRiskReport] = useState<boolean>(false);

  const [riskModalSymbol, setRiskModalSymbol] = useState<string | null>(null);
  const [riskModalData, setRiskModalData] = useState<CompanyRiskNewsResponse | null>(null);
  const [loadingRiskModal, setLoadingRiskModal] = useState<boolean>(false);
  const [riskModalError, setRiskModalError] = useState<string | null>(null);

  const openRiskModal = useCallback(
    async (symbol: string) => {
      const sym = symbol.trim().toUpperCase();
      if (!sym) return;
      setRiskModalSymbol(sym);
      setRiskModalData(null);
      setRiskModalError(null);
      setLoadingRiskModal(true);
      try {
        const resp = await fetch(
          `/api/trade-desk/company-risk-news/${encodeURIComponent(sym)}?windowDays=${intelWindowDays}`
        );
        const json = await resp.json();
        if (!resp.ok) throw new Error(json?.error || 'Failed to load company risk & news');
        setRiskModalData(json as CompanyRiskNewsResponse);
      } catch (err) {
        setRiskModalError(
          err instanceof Error ? err.message : 'Failed to load company risk & news analysis'
        );
      } finally {
        setLoadingRiskModal(false);
      }
    },
    [intelWindowDays]
  );

  const fetchIntel = useCallback(
    async (refreshLive = false) => {
      setLoadingIntel(true);
      setIntelError(null);
      try {
        const resp = await fetch('/api/trade-desk/intelligence', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            floorsheetWindowDays: intelWindowDays,
            budgetNpr: deployBudget,
            refreshLive,
          }),
        });
        const json = await resp.json();
        if (!resp.ok) throw new Error(json?.error || 'Failed to compute Trade Desk Intelligence');
        setIntelData(json as TradeDeskIntelligenceResponse);
      } catch (err) {
        setIntelError(err instanceof Error ? err.message : 'Failed to load live recommendations');
      } finally {
        setLoadingIntel(false);
      }
    },
    [intelWindowDays, deployBudget]
  );

  const fetchNDayFloorsheet = useCallback(async (days: number) => {
    setLoadingNDayFs(true);
    setNDayFsError(null);
    try {
      const resp = await fetch(`/api/trade-desk/floorsheet-nday?windowDays=${days}`);
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Failed to load N-day floorsheet intelligence');
      setNDayFsData(json as NDayFloorsheetResponse);
    } catch (err) {
      setNDayFsError(err instanceof Error ? err.message : 'Failed to load N-day floorsheet');
    } finally {
      setLoadingNDayFs(false);
    }
  }, []);

  const fetchMultiPortfolios = useCallback(async (acctId: PaperPortfolioProfileId) => {
    setLoadingMultiPaper(true);
    try {
      const [dashResp, acctResp] = await Promise.all([
        fetch(`/api/paper-portfolios?activeAccountId=${encodeURIComponent(acctId)}`),
        fetch(`/api/paper-portfolios/${encodeURIComponent(acctId)}`),
      ]);
      if (dashResp.ok) {
        setMultiPortfolioDash((await dashResp.json()) as MultiPortfolioDashboardResponse);
      }
      if (acctResp.ok) {
        const acctJson = (await acctResp.json()) as { state: PaperTradingState };
        setActivePaperProfileState(acctJson.state);
      }
    } catch {
      // ignore transient network errors
    } finally {
      setLoadingMultiPaper(false);
    }
  }, []);

  const fetchLatestAiBrief = useCallback(async () => {
    try {
      const resp = await fetch('/api/live/ai-daily-report/latest');
      if (resp.ok) {
        const json = (await resp.json()) as { report: LiveDailyMarketReport | null };
        if (json.report) setAiDailyReport(json.report);
      }
    } catch {
      // ignore
    }
  }, []);

  const handleGenerateAiBrief = useCallback(async () => {
    setLoadingAiReport(true);
    try {
      const resp = await fetch('/api/live/ai-daily-report', { method: 'POST' });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Failed to generate AI Daily Brief');
      setAiDailyReport(json as LiveDailyMarketReport);
      setFeedback({ kind: 'ok', text: 'Generated & saved AI Daily Market Summary Brief in SQLite.' });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'AI Daily Brief generation failed',
      });
    } finally {
      setLoadingAiReport(false);
    }
  }, []);

  const fetchHoldingsRiskReport = useCallback(async () => {
    setLoadingRiskReport(true);
    try {
      const resp = await fetch('/api/portfolio/risk-benchmark', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          portfolioType: 'real_holdings',
          liquidCashNpr: liquidCash,
          holdings: heldHoldingsPayload,
        }),
      });
      if (resp.ok) {
        setHoldingsRiskReport((await resp.json()) as PortfolioRiskBenchmarkReport);
      }
    } catch {
      // ignore
    } finally {
      setLoadingRiskReport(false);
    }
  }, [heldHoldingsPayload, liquidCash]);

  useEffect(() => {
    void fetchPaperState();
    void fetchLatestAiBrief();
  }, [fetchPaperState, fetchLatestAiBrief]);

  useEffect(() => {
    if (activeDeskTab === 'recommendations' || activeDeskTab === 'backtest_radar') {
      void fetchIntel(false);
    }
  }, [activeDeskTab, fetchIntel]);

  useEffect(() => {
    if (activeDeskTab === 'floorsheet_nd') {
      void fetchNDayFloorsheet(intelWindowDays);
    }
  }, [activeDeskTab, intelWindowDays, fetchNDayFloorsheet]);

  useEffect(() => {
    if (activeDeskTab === 'multi_paper') {
      void fetchMultiPortfolios(activePaperProfileId);
    }
  }, [activeDeskTab, activePaperProfileId, fetchMultiPortfolios]);

  useEffect(() => {
    if (activeDeskTab === 'holdings' && holdings.length > 0) {
      void fetchHoldingsRiskReport();
    }
  }, [activeDeskTab, holdings.length, fetchHoldingsRiskReport]);

  useEffect(() => {
    if (!hasFetchedDeskRef.current) {
      hasFetchedDeskRef.current = true;
      void fetchTradeDesk(false);
      return;
    }
    const cached = readInstantCache<TradeDeskResponse>(tradeDeskCacheKey, 600_000);
    if (cached) {
      setTradeDeskData(cached);
    }
    const timer = window.setTimeout(() => {
      void fetchTradeDesk(false);
    }, 100);
    return () => window.clearTimeout(timer);
  }, [fetchTradeDesk, tradeDeskCacheKey]);

  const rows = masterData?.rows ?? [];
  const rowMap = useMemo(() => {
    const m = new Map<string, MasterScreenerRow>();
    for (const r of rows) m.set(r.symbol, r);
    return m;
  }, [rows]);

  const sortedSymbols = useMemo(
    () => [...rows].sort((a, b) => a.symbol.localeCompare(b.symbol)),
    [rows]
  );

  // Enrich all holdings with live market, fees, CGT, and fundamental/KB danger flags
  const enrichedHoldings: EnrichedHolding[] = useMemo(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const todayMs = Date.parse(`${todayIso}T00:00:00Z`);

    return holdings.map((h) => {
      const row = rowMap.get(h.symbol) ?? null;
      const ltp = row?.ltp && row.ltp > 0 ? row.ltp : h.buyPrice;
      const effectiveBuyDate =
        h.buyDate && /^\d{4}-\d{2}-\d{2}$/.test(h.buyDate) ? h.buyDate : h.addedAt;
      const buyMs = Date.parse(`${effectiveBuyDate}T00:00:00Z`);
      const daysHeld = Number.isNaN(buyMs)
        ? 0
        : Math.max(0, Math.floor((todayMs - buyMs) / 86_400_000));
      const daysToLongTerm = Math.max(0, 366 - daysHeld);
      const unlockDt = Number.isNaN(buyMs) ? new Date() : new Date(buyMs + 366 * 86_400_000);
      const ltcgUnlockDate = unlockDt.toISOString().slice(0, 10);

      const effectiveTerm: HoldingTerm = daysHeld > 365 ? 'long' : h.holdingTerm;
      const cgtRate = effectiveTerm === 'long' ? 0.05 : 0.075;
      const buyCost = calcNepseBuyCost(h.shares, h.buyPrice);
      const grossMarketValue = h.shares * ltp;
      const sellCalc = calcNepseSellProceeds(h.shares, ltp, buyCost.total, 0, cgtRate);
      const shortSellCalc = calcNepseSellProceeds(h.shares, ltp, buyCost.total, 0, 0.075);
      const longSellCalc = calcNepseSellProceeds(h.shares, ltp, buyCost.total, 0, 0.05);
      const cgtSavingsNpr = Math.max(0, shortSellCalc.cgt - longSellCalc.cgt);

      const breakevenPrice = solvePriceForNetProceeds(h.shares, buyCost.total, cgtRate, buyCost.total);
      const netPnlPct = buyCost.total > 0 ? (sellCalc.netProfit / buyCost.total) * 100 : 0;
      const prevClose =
        row?.changePct !== null && row?.changePct !== undefined && row.ltp
          ? row.ltp / (1 + row.changePct / 100)
          : ltp;
      const dayChangeNpr = (ltp - prevClose) * h.shares;
      const mosPct = row?.valuation.marginOfSafetyPct ?? null;

      const alerts: EnrichedHolding['alerts'] = [];
      if (row?.fundamentals.lockInOverhangFlag) {
        alerts.push({ severity: 'high', text: 'CDSC promoter/share lock-in overhang flagged' });
      }
      if (row?.fundamentals.regulatoryStanding === 'Alert') {
        alerts.push({ severity: 'high', text: 'Regulatory Knowledge Base alert active' });
      }
      if (row?.comingQuarterOutlook.direction === 'Blow Down') {
        alerts.push({
          severity: 'high',
          text: `${row.comingQuarterOutlook.comingQuarterLabel} Blow-Down risk (${row.comingQuarterOutlook.score})`,
        });
      } else if (row?.comingQuarterOutlook.direction === 'Downside Risk') {
        alerts.push({
          severity: 'warn',
          text: `${row.comingQuarterOutlook.comingQuarterLabel} Downside Risk (${row.comingQuarterOutlook.score})`,
        });
      }
      if (h.stopLoss && ltp <= h.stopLoss) {
        alerts.push({ severity: 'high', text: `LTP Rs ${ltp.toFixed(0)} breached SL Rs ${h.stopLoss.toFixed(0)}` });
      } else if (h.targetPrice && ltp >= h.targetPrice) {
        alerts.push({ severity: 'warn', text: `Target Rs ${h.targetPrice.toFixed(0)} reached — review exit` });
      }
      if (mosPct !== null && mosPct <= -25) {
        alerts.push({ severity: 'warn', text: `Overvalued by ${Math.abs(mosPct).toFixed(0)}% vs Fair Value` });
      }

      return {
        holding: h,
        row,
        ltp,
        buyCost,
        grossMarketValue,
        sellCalc,
        breakevenPrice,
        netPnlPct,
        dayChangeNpr,
        mosPct,
        effectiveBuyDate,
        daysHeld,
        daysToLongTerm,
        ltcgUnlockDate,
        cgtSavingsNpr,
        alerts,
      };
    });
  }, [holdings, rowMap]);

  const portfolioStats = useMemo(() => {
    let totalInvested = 0;
    let totalGrossMarket = 0;
    let totalNetLiquidationEquity = 0;
    let totalNetPnl = 0;
    let totalDayChange = 0;
    let totalPotentialCgtSavings = 0;
    let mosWeightedSum = 0;
    let mosWeightDenom = 0;
    let masterWeightedSum = 0;
    let masterWeightDenom = 0;
    const sectorMap = new Map<string, number>();
    const riskList: Array<{ symbol: string; severity: 'high' | 'warn'; text: string }> = [];

    for (const item of enrichedHoldings) {
      totalInvested += item.buyCost.total;
      totalGrossMarket += item.grossMarketValue;
      totalNetLiquidationEquity += item.sellCalc.netReceivable;
      totalNetPnl += item.sellCalc.netProfit;
      totalDayChange += item.dayChangeNpr;
      if (item.daysToLongTerm > 0 && item.cgtSavingsNpr > 0) {
        totalPotentialCgtSavings += item.cgtSavingsNpr;
      }

      const sec = item.row?.sector || 'Unclassified';
      sectorMap.set(sec, (sectorMap.get(sec) ?? 0) + item.grossMarketValue);

      if (item.mosPct !== null) {
        mosWeightedSum += item.mosPct * item.grossMarketValue;
        mosWeightDenom += item.grossMarketValue;
      }
      if (item.row) {
        masterWeightedSum += item.row.masterScore * item.grossMarketValue;
        masterWeightDenom += item.grossMarketValue;
      }
      for (const a of item.alerts) {
        riskList.push({ symbol: item.holding.symbol, severity: a.severity, text: a.text });
      }
    }

    const sectorBreakdown = Array.from(sectorMap.entries())
      .map(([sector, value]) => ({
        sector,
        value,
        weightPct: totalGrossMarket > 0 ? (value / totalGrossMarket) * 100 : 0,
      }))
      .sort((a, b) => b.value - a.value);

    const concentratedSectors = sectorBreakdown.filter((s) => s.weightPct > 35 && enrichedHoldings.length >= 2);
    const totalEquityPlusCash = totalNetLiquidationEquity + liquidCash;
    const totalReturnPct = totalInvested > 0 ? (totalNetPnl / totalInvested) * 100 : 0;

    return {
      totalInvested,
      totalGrossMarket,
      totalNetLiquidationEquity,
      totalEquityPlusCash,
      totalNetPnl,
      totalReturnPct,
      totalDayChange,
      totalPotentialCgtSavings,
      weightedMosPct: mosWeightDenom > 0 ? mosWeightedSum / mosWeightDenom : null,
      weightedMasterScore: masterWeightDenom > 0 ? masterWeightedSum / masterWeightDenom : null,
      sectorBreakdown,
      concentratedSectors,
      riskList,
    };
  }, [enrichedHoldings, liquidCash]);

  // Journal Realized Metrics
  const journalSummary = useMemo(() => {
    const closed = journal.filter((t) => t.status === 'closed' && t.exitPrice && t.exitPrice > 0);
    const open = journal.filter((t) => t.status === 'open');
    let realizedNetNpr = 0;
    let winCount = 0;
    let grossWins = 0;
    let grossLosses = 0;
    let rSum = 0;
    let rCount = 0;
    let rulesKept = 0;

    const byTag = new Map<TradeSetupTag, { count: number; wins: number; netNpr: number }>();

    const enrichedEntries = journal.map((t) => {
      const row = rowMap.get(t.symbol) ?? null;
      const buyCost = calcNepseBuyCost(t.shares, t.entryPrice);
      const refPrice = t.status === 'closed' && t.exitPrice ? t.exitPrice : row?.ltp ?? t.entryPrice;
      const sellCalc = calcNepseSellProceeds(t.shares, refPrice, buyCost.total, 0, t.cgtRate);
      const riskPerShare = t.entryPrice - t.stopLoss;
      const rMultiple =
        riskPerShare > 0.05 ? (refPrice - t.entryPrice) / riskPerShare : null;

      if (t.status === 'closed' && t.exitPrice) {
        realizedNetNpr += sellCalc.netProfit;
        if (t.rulesFollowed) rulesKept++;
        if (sellCalc.netProfit > 0) {
          winCount++;
          grossWins += sellCalc.netProfit;
        } else {
          grossLosses += Math.abs(sellCalc.netProfit);
        }
        if (rMultiple !== null && Number.isFinite(rMultiple)) {
          rSum += rMultiple;
          rCount++;
        }
        const cur = byTag.get(t.setupTag) ?? { count: 0, wins: 0, netNpr: 0 };
        cur.count++;
        if (sellCalc.netProfit > 0) cur.wins++;
        cur.netNpr += sellCalc.netProfit;
        byTag.set(t.setupTag, cur);
      }

      return { entry: t, row, refPrice, buyCost, sellCalc, rMultiple };
    });

    const winRatePct = closed.length > 0 ? (winCount / closed.length) * 100 : null;
    const avgR = rCount > 0 ? rSum / rCount : null;
    const expectancyNpr = closed.length > 0 ? realizedNetNpr / closed.length : null;
    const profitFactor =
      grossLosses > 0 ? grossWins / grossLosses : grossWins > 0 ? 99 : null;
    const disciplinePct = closed.length > 0 ? (rulesKept / closed.length) * 100 : null;

    return {
      enrichedEntries,
      openCount: open.length,
      closedCount: closed.length,
      realizedNetNpr,
      winRatePct,
      avgR,
      expectancyNpr,
      profitFactor,
      disciplinePct,
      tagBreakdown: Array.from(byTag.entries()).sort((a, b) => b[1].netNpr - a[1].netNpr),
    };
  }, [journal, rowMap]);

  // Fallback client-only deployer plan while /api/trade-desk/recommendations loads
  const fallbackDeploymentPlan = useMemo(() => {
    if (rows.length === 0 || deployBudget < 5000) return [];
    const safeMaxWeight = Math.min(50, Math.max(10, maxWeightPct)) / 100;
    const targetCount = Math.min(6, Math.max(3, Math.ceil(1 / safeMaxWeight)));

    const eligible = rows.filter((r) => {
      if (!r.ltp || r.ltp <= 0 || !r.hasFundamentalData) return false;
      if (r.fundamentals.lockInOverhangFlag) return false;
      if (r.fundamentals.regulatoryStanding === 'Alert') return false;
      if (r.fundamentals.verdict === 'AVOID') return false;
      if (r.comingQuarterOutlook.direction === 'Blow Down') return false;
      if (r.liquidity.avgTurnover20Cr < minAvgTurnCr) return false;
      if (deployGoal === 'undervalued' && (r.valuation.marginOfSafetyPct ?? -99) < 8) return false;
      if (
        deployGoal === 'blowup_qtr' &&
        r.comingQuarterOutlook.direction !== 'Blow Up' &&
        r.comingQuarterOutlook.direction !== 'Moderate Upside'
      ) {
        return false;
      }
      if (deployGoal === 'fd_yield' && (r.valuation.fdSpreadPct ?? -99) < 0) return false;
      if (deployGoal === 'breakout_momentum' && !r.technical.breakout20d && (r.liquidity.volumeSpikeMult ?? 0) < 1.2) {
        return false;
      }
      return true;
    });

    const ranked = [...eligible]
      .sort((a, b) => b.masterScore - a.masterScore)
      .slice(0, targetCount);

    if (ranked.length === 0) return [];
    const rawWeights = ranked.map((_, idx) => ranked.length - idx + 1);
    const sumWeights = rawWeights.reduce((s, w) => s + w, 0);

    return ranked
      .map((r, idx) => {
        const price = r.ltp || 100;
        const idealWeight = Math.min(safeMaxWeight, rawWeights[idx] / sumWeights);
        const rawCap = deployBudget * idealWeight;
        const rawShares = Math.floor(rawCap / (price * 1.0045));
        const shares = roundLot10 ? Math.floor(rawShares / 10) * 10 : rawShares;
        const buyCost = calcNepseBuyCost(shares, price);
        const suggestedStop = Number((price * 0.92).toFixed(1));
        const suggestedTarget =
          r.valuation.compositeFairValue && r.valuation.compositeFairValue > price * 1.05
            ? Number(r.valuation.compositeFairValue.toFixed(1))
            : Number((price * 1.18).toFixed(1));
        return {
          row: r,
          shares,
          price,
          weightPct: deployBudget > 0 ? (buyCost.total / deployBudget) * 100 : 0,
          buyCost,
          suggestedStop,
          suggestedTarget,
        };
      })
      .filter((item) => item.shares > 0);
  }, [rows, deployBudget, deployGoal, maxWeightPct, minAvgTurnCr, roundLot10]);

  const handlePaperBuyRecommendation = async (
    rec: TradeDeskRecommendation,
    overrideShares?: number,
    overrideMethod?: { methodId: TradeDeskMethodId; methodLabel: string }
  ) => {
    const shares = overrideShares && overrideShares > 0 ? overrideShares : rec.plan.suggestedShares || 10;
    const methodId = overrideMethod?.methodId ?? rec.methodId;
    const methodLabel = overrideMethod?.methodLabel ?? rec.methodLabel;
    try {
      const resp = await fetch('/api/live/paper/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: rec.symbol,
          companyName: rec.companyName,
          sector: rec.sector,
          shares,
          entryPrice: rec.plan.idealEntry,
          stopLoss: rec.plan.stopLoss,
          targets: [rec.plan.target1, rec.plan.target2],
          methodId,
          methodLabel,
          notes: `${rec.setupLabel} · Confluence ${rec.confluenceScore.toFixed(0)}/100`,
          tags: [methodId, `${rec.historyN.lookbackDays}D`],
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Paper order failed');
      setPaperState(json.state as PaperTradingState);
      setFeedback({
        kind: 'ok',
        text: `Paper bought ${shares} kitta ${rec.symbol} @ Rs ${rec.plan.idealEntry.toFixed(1)} [${methodLabel}] — saved to Paper Portfolio.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to execute paper order',
      });
    }
  };

  const handleDeployBasketToPaper = async () => {
    const basket = tradeDeskData?.smartDeployerBasket ?? [];
    if (basket.length === 0) return;
    setDeployingBasket(true);
    try {
      const resp = await fetch('/api/live/paper/batch-buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orders: basket.map((p) => ({
            symbol: p.symbol,
            companyName: p.companyName,
            sector: p.sector,
            shares: p.plan.suggestedShares,
            entryPrice: p.plan.idealEntry,
            stopLoss: p.plan.stopLoss,
            targets: [p.plan.target1, p.plan.target2],
            methodId: 'smart_deployer',
            methodLabel: TRADE_DESK_METHOD_LABELS.smart_deployer,
            notes: `Smart Capital Deployer (${deployGoal}, ${lookbackDays}D) · Confluence ${p.confluenceScore.toFixed(0)}`,
            tags: ['smart_deployer', deployGoal, `${lookbackDays}D`],
          })),
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Batch paper deployment failed');
      setPaperState(json.state as PaperTradingState);
      const skippedNote =
        Array.isArray(json.skipped) && json.skipped.length > 0
          ? ` (${json.skipped.length} skipped: ${json.skipped.map((s: { symbol: string; reason: string }) => `${s.symbol}: ${s.reason}`).join('; ')})`
          : '';
      setFeedback({
        kind: json.executed?.length > 0 ? 'ok' : 'err',
        text: `Deployed ${json.executed?.length ?? 0} scripts to Paper Portfolio under Smart Capital Deployer${skippedNote}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Batch paper buy failed',
      });
    } finally {
      setDeployingBasket(false);
    }
  };

  const handleDeployConcentratedBasketToPaper = async (overrideBasket?: TradeDeskRecommendation[]) => {
    const basket =
      overrideBasket && overrideBasket.length > 0
        ? overrideBasket
        : tradeDeskData?.concentratedVolumeBuys ?? [];
    if (basket.length === 0) return;
    setDeployingConcentrated(true);
    try {
      const resp = await fetch('/api/live/paper/batch-buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orders: basket.map((p) => ({
            symbol: p.symbol,
            companyName: p.companyName,
            sector: p.sector,
            shares: p.plan.suggestedShares,
            entryPrice: p.plan.idealEntry,
            stopLoss: p.plan.stopLoss,
            targets: [p.plan.target1, p.plan.target2],
            methodId: p.methodId ?? 'concentrated_volume',
            methodLabel: TRADE_DESK_METHOD_LABELS[p.methodId ?? 'concentrated_volume'],
            notes: `Positional Algo Basket (${p.positionalPlaybookTag ?? p.setupLabel}, ${p.plan.weightPct.toFixed(0)}% size, ${p.live.rvolN.toFixed(1)}x RVOL) · Confluence ${p.confluenceScore.toFixed(0)}`,
            tags: ['positional_algo', positionalAlgoConfig.presetId, `${lookbackDays}D`],
          })),
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Concentrated batch paper deployment failed');
      setPaperState(json.state as PaperTradingState);
      const skippedNote =
        Array.isArray(json.skipped) && json.skipped.length > 0
          ? ` (${json.skipped.length} skipped: ${json.skipped.map((s: { symbol: string; reason: string }) => `${s.symbol}: ${s.reason}`).join('; ')})`
          : '';
      setFeedback({
        kind: json.executed?.length > 0 ? 'ok' : 'err',
        text: `Deployed ${json.executed?.length ?? 0} scripts to Paper Portfolio${skippedNote}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Concentrated batch paper buy failed',
      });
    } finally {
      setDeployingConcentrated(false);
    }
  };

  const handleManualPaperBuy = async (payload: {
    symbol: string;
    shares: number;
    entryPrice: number;
    stopLoss: number;
    targets: number[];
    methodId: TradeDeskMethodId;
    notes?: string;
  }) => {
    try {
      const rowMatch = rowMap.get(payload.symbol);
      const resp = await fetch('/api/live/paper/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          companyName: rowMatch?.companyName,
          sector: rowMatch?.sector,
          methodLabel: TRADE_DESK_METHOD_LABELS[payload.methodId],
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Order failed');
      setPaperState(json.state as PaperTradingState);
      setFeedback({
        kind: 'ok',
        text: `Paper bought ${payload.shares} kitta ${payload.symbol} @ Rs ${payload.entryPrice} [${TRADE_DESK_METHOD_LABELS[payload.methodId]}].`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to place paper trade',
      });
    }
  };

  const handleClosePaperPosition = async (id: string, exitPrice?: number, lessonNotes?: string) => {
    try {
      const resp = await fetch(`/api/live/paper/close/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exitPrice, lessonNotes }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Close failed');
      setPaperState(json.state as PaperTradingState);
      setFeedback({
        kind: 'ok',
        text: `Closed ${json.closed.symbol} @ Rs ${json.closed.exitPrice.toFixed(1)} · Net P&L ${fmtNpr(json.closed.netPnlNpr)} [${json.closed.methodLabel}].`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to close paper position',
      });
    }
  };

  const handleUpdatePaperStopLoss = async (id: string, stopLoss: number, symbol: string) => {
    try {
      const resp = await fetch(`/api/live/paper/position/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stopLoss }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Stop-loss update failed');
      setPaperState(json as PaperTradingState);
      setFeedback({
        kind: 'ok',
        text: `Locked trailing profit Stop-Loss for ${symbol} at Rs ${stopLoss.toFixed(1)}.`,
      });
      void fetchTradeDesk(false);
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to update paper stop-loss',
      });
    }
  };

  const handleEvaluateSlTp = async () => {
    setLoadingPaper(true);
    try {
      const resp = await fetch('/api/live/paper/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshLive: true, forceCheck: true }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Evaluation failed');
      setPaperState(json.state as PaperTradingState);
      setFeedback({
        kind: 'ok',
        text:
          json.triggeredCount > 0
            ? `Auto-closed ${json.triggeredCount} position(s) that hit live Stop-Loss or Target 1.`
            : 'Synced live MTM quotes — no open positions currently breached SL or Target 1.',
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to evaluate live SL/TP',
      });
    } finally {
      setLoadingPaper(false);
    }
  };

  const handleUpdatePaperConfig = async (
    patch: Partial<RiskManagementConfig> & { resetAccount?: boolean }
  ) => {
    try {
      const resp = await fetch('/api/live/paper/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Config update failed');
      setPaperState(json as PaperTradingState);
      setFeedback({
        kind: 'ok',
        text: patch.resetAccount ? 'Paper trading ledger reset cleanly.' : 'Saved paper trading account configuration.',
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save paper config',
      });
    }
  };

  const handleAddRecommendationToHoldings = (
    rec: TradeDeskRecommendation,
    overrideShares?: number
  ) => {
    const shares = overrideShares && overrideShares > 0 ? overrideShares : rec.plan.suggestedShares || 10;
    addHolding({
      symbol: rec.symbol,
      shares,
      buyPrice: rec.plan.idealEntry,
      holdingTerm: 'short',
      stopLoss: rec.plan.stopLoss,
      targetPrice: rec.plan.target1,
      notes: `${rec.methodLabel} (${rec.historyN.lookbackDays}D)`,
    });
    setFeedback({
      kind: 'ok',
      text: `Added ${shares} kitta ${rec.symbol} @ Rs ${rec.plan.idealEntry.toFixed(1)} into MeroShare Holdings.`,
    });
  };

  const handleAddIntelRecToHoldings = (rec: LiveRecommendationItem) => {
    const shares = Math.max(10, rec.tradePlan.suggestedShares || 10);
    addHolding({
      symbol: rec.symbol,
      shares,
      buyPrice: rec.tradePlan.idealEntry || rec.ltp,
      holdingTerm: 'short',
      stopLoss: rec.tradePlan.stopLoss,
      targetPrice: rec.tradePlan.target1,
      notes: `${rec.primaryTab} · Score ${rec.scores.consolidatedOpportunityScore}`,
    });
    setFeedback({
      kind: 'ok',
      text: `Added ${shares} kitta ${rec.symbol} @ Rs ${(rec.tradePlan.idealEntry || rec.ltp).toFixed(1)} to Real MeroShare Holdings.`,
    });
  };

  const handleStageToQueue = async (
    rec: LiveRecommendationItem,
    tabId: RecommendationTabId,
    accountId: PaperPortfolioProfileId
  ) => {
    const resp = await fetch('/api/paper-portfolios/queue/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, tabId, recommendation: rec }),
    });
    const json = await resp.json();
    if (!resp.ok) throw new Error(json?.error || 'Failed to stage signal');
    if (activeDeskTab === 'multi_paper') {
      await fetchMultiPortfolios(activePaperProfileId);
    }
  };

  const handleDirectPaperBuyIntel = async (
    rec: LiveRecommendationItem,
    accountId: PaperPortfolioProfileId
  ) => {
    const resp = await fetch(`/api/paper-portfolios/${encodeURIComponent(accountId)}/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: rec.symbol,
        companyName: rec.companyName,
        sector: rec.sector,
        shares: Math.max(10, rec.tradePlan.suggestedShares || 10),
        entryPrice: rec.tradePlan.idealEntry || rec.ltp,
        stopLoss: rec.tradePlan.stopLoss,
        targets: [rec.tradePlan.target1, rec.tradePlan.target2],
        notes: `[${rec.primaryTab}] Score ${rec.scores.consolidatedOpportunityScore} — ${rec.explanation}`,
        tags: [rec.primaryTab, rec.breakoutClassification],
      }),
    });
    const json = await resp.json();
    if (!resp.ok) throw new Error(json?.error || 'Paper buy failed');
    await fetchPaperState();
    await fetchMultiPortfolios(accountId);
  };

  const handleUpdateMultiAccountConfig = async (
    accountId: PaperPortfolioProfileId,
    patch: { autoExecute?: boolean; requireApproval?: boolean; resetAccount?: boolean; accountCapitalNpr?: number }
  ) => {
    const resp = await fetch(`/api/paper-portfolios/${encodeURIComponent(accountId)}/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const json = await resp.json();
    if (!resp.ok) throw new Error(json?.error || 'Config update failed');
    await fetchMultiPortfolios(accountId);
  };

  const handleApproveQueueItem = async (queueId: string, note?: string) => {
    const resp = await fetch(`/api/paper-portfolios/queue/${encodeURIComponent(queueId)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decisionNote: note }),
    });
    const json = await resp.json();
    if (!resp.ok) throw new Error(json?.error || 'Approval failed');
    await fetchMultiPortfolios(activePaperProfileId);
    await fetchPaperState();
  };

  const handleRejectQueueItem = async (queueId: string, note?: string) => {
    const resp = await fetch(`/api/paper-portfolios/queue/${encodeURIComponent(queueId)}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decisionNote: note }),
    });
    const json = await resp.json();
    if (!resp.ok) throw new Error(json?.error || 'Reject failed');
    await fetchMultiPortfolios(activePaperProfileId);
  };

  const handleAutoExecuteTopSignals = async () => {
    const resp = await fetch('/api/paper-portfolios/auto-execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxNewTrades: 3 }),
    });
    const json = await resp.json();
    if (!resp.ok) throw new Error(json?.error || 'Auto-execute sweep failed');
    await fetchMultiPortfolios(activePaperProfileId);
    await fetchPaperState();
  };

  const handleCloseMultiPaperPosition = async (
    accountId: PaperPortfolioProfileId,
    posId: string,
    exitPrice?: number
  ) => {
    const resp = await fetch(
      `/api/paper-portfolios/${encodeURIComponent(accountId)}/close/${encodeURIComponent(posId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exitPrice }),
      }
    );
    const json = await resp.json();
    if (!resp.ok) throw new Error(json?.error || 'Close position failed');
    await fetchMultiPortfolios(accountId);
    await fetchPaperState();
  };

  const handleSelectHoldingSymbol = (sym: string) => {
    const clean = sym.toUpperCase();
    setNewSymbol(clean);
    const match = rowMap.get(clean);
    if (match?.ltp) {
      setNewBuyPrice(String(match.ltp));
      setNewStop(String((match.ltp * 0.92).toFixed(1)));
      setNewTarget(
        match.valuation.compositeFairValue && match.valuation.compositeFairValue > match.ltp
          ? String(match.valuation.compositeFairValue.toFixed(1))
          : String((match.ltp * 1.15).toFixed(1))
      );
    }
  };

  const handleAddHoldingSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const sym = newSymbol.trim().toUpperCase();
    const shares = Number(newShares);
    const buyPrice = Number(newBuyPrice);
    if (!sym || !(shares > 0) || !(buyPrice > 0)) {
      setFeedback({ kind: 'err', text: 'Enter a valid symbol, kitta (>0), and WACC price (>0).' });
      return;
    }
    const buyMs = Date.parse(`${newBuyDate}T00:00:00Z`);
    const daysHeld = Number.isNaN(buyMs) ? 0 : Math.floor((Date.now() - buyMs) / 86_400_000);
    const resolvedTerm: HoldingTerm = daysHeld > 365 ? 'long' : newTerm;
    addHolding({
      symbol: sym,
      shares,
      buyPrice,
      holdingTerm: resolvedTerm,
      buyDate: newBuyDate,
      stopLoss: Number(newStop) > 0 ? Number(newStop) : null,
      targetPrice: Number(newTarget) > 0 ? Number(newTarget) : null,
      notes: newNotes,
    });
    setFeedback({ kind: 'ok', text: `Added ${shares} kitta of ${sym} @ Rs ${buyPrice} to portfolio.` });
    setNewSymbol('');
    setNewBuyPrice('');
    setNewStop('');
    setNewTarget('');
    setNewNotes('');
  };

  const handleLoadTopStarterPicks = () => {
    const picks = rows
      .filter(
        (r) =>
          r.hasFundamentalData &&
          r.ltp &&
          r.ltp > 0 &&
          !r.fundamentals.lockInOverhangFlag &&
          r.fundamentals.regulatoryStanding !== 'Alert'
      )
      .sort((a, b) => b.masterScore - a.masterScore)
      .slice(0, 3);
    if (picks.length === 0) return;
    for (const p of picks) {
      const ltp = p.ltp || 400;
      const kitta = Math.max(10, Math.round(50_000 / ltp / 10) * 10);
      addHolding({
        symbol: p.symbol,
        shares: kitta,
        buyPrice: Number((ltp * 0.96).toFixed(1)),
        holdingTerm: 'short',
        stopLoss: Number((ltp * 0.9).toFixed(1)),
        targetPrice:
          p.valuation.compositeFairValue && p.valuation.compositeFairValue > ltp
            ? Number(p.valuation.compositeFairValue.toFixed(1))
            : Number((ltp * 1.18).toFixed(1)),
        notes: `Seeded starter pick (Master ${p.masterScore.toFixed(0)})`,
      });
    }
    setFeedback({ kind: 'ok', text: `Seeded ${picks.length} sample holdings from top Master Screener picks.` });
  };

  const handleImportWatchlist = () => {
    const newSyms = watchlist.filter((s) => !holdings.some((h) => h.symbol === s));
    if (newSyms.length === 0) {
      setFeedback({ kind: 'err', text: 'Your watchlist is empty or all watchlist symbols are already in holdings.' });
      return;
    }
    let added = 0;
    for (const sym of newSyms) {
      const r = rowMap.get(sym);
      const ltp = r?.ltp && r.ltp > 0 ? r.ltp : null;
      if (!ltp) continue;
      const kitta = Math.max(10, Math.round(40_000 / ltp / 10) * 10);
      addHolding({
        symbol: sym,
        shares: kitta,
        buyPrice: ltp,
        holdingTerm: 'short',
        stopLoss: Number((ltp * 0.92).toFixed(1)),
        targetPrice:
          r?.valuation.compositeFairValue && r.valuation.compositeFairValue > ltp
            ? Number(r.valuation.compositeFairValue.toFixed(1))
            : Number((ltp * 1.16).toFixed(1)),
        notes: 'Imported from Watchlist',
      });
      added++;
    }
    setFeedback({ kind: 'ok', text: `Imported ${added} watchlist ticker${added === 1 ? '' : 's'} into portfolio tracker.` });
  };

  const handleSelectJournalSymbol = (sym: string) => {
    const clean = sym.toUpperCase();
    setJSymbol(clean);
    const match = rowMap.get(clean);
    if (match?.ltp) {
      const entry = match.ltp;
      const sl = Number((entry * 0.93).toFixed(1));
      const tp =
        match.valuation.compositeFairValue && match.valuation.compositeFairValue > entry * 1.05
          ? Number(match.valuation.compositeFairValue.toFixed(1))
          : Number((entry * 1.15).toFixed(1));
      setJEntry(String(entry));
      setJStop(String(sl));
      setJTarget(String(tp));
      const riskBudget = Number(jRiskNpr) || 3000;
      if (entry > sl) {
        const kitta = Math.max(10, Math.floor(riskBudget / (entry - sl) / 10) * 10);
        setJShares(String(kitta));
      }
    }
  };

  const jSizingPreview = useMemo(() => {
    const entry = Number(jEntry);
    const stop = Number(jStop);
    const target = Number(jTarget);
    const riskBudget = Number(jRiskNpr);
    const sharesInput = Number(jShares);
    const riskPerShare = entry > 0 && stop > 0 && entry > stop ? entry - stop : 0;
    const suggestedKitta =
      riskPerShare > 0 && riskBudget > 0 ? Math.max(1, Math.floor(riskBudget / riskPerShare)) : 0;
    const effShares = sharesInput > 0 ? sharesInput : suggestedKitta;
    const buyCost = effShares > 0 && entry > 0 ? calcNepseBuyCost(effShares, entry) : null;
    const targetSell =
      effShares > 0 && target > 0 && buyCost
        ? calcNepseSellProceeds(effShares, target, buyCost.total, 0, jCgtRate)
        : null;
    const rrRatio =
      riskPerShare > 0 && target > entry ? (target - entry) / riskPerShare : null;
    return { suggestedKitta, effShares, buyCost, targetSell, rrRatio };
  }, [jEntry, jStop, jTarget, jRiskNpr, jShares, jCgtRate]);

  const handleAddJournalSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const sym = jSymbol.trim().toUpperCase();
    const entry = Number(jEntry);
    const stop = Number(jStop);
    const target = Number(jTarget);
    const shares = Number(jShares) || jSizingPreview.suggestedKitta;
    if (!sym || !(entry > 0) || !(stop > 0) || !(target > 0) || !(shares > 0)) {
      setFeedback({ kind: 'err', text: 'Complete Symbol, Entry, Stop-Loss, Target, and Kitta before logging.' });
      return;
    }
    addJournalTrade({
      symbol: sym,
      status: 'open',
      shares,
      entryPrice: entry,
      stopLoss: stop,
      targetPrice: target,
      exitPrice: null,
      cgtRate: jCgtRate,
      setupTag: jTag,
      thesis: jThesis,
      rulesFollowed: jRulesOk,
      closedAt: null,
    });
    setFeedback({ kind: 'ok', text: `Logged ${shares} kitta ${sym} plan (${jTag}) into Trade Journal.` });
    setJSymbol('');
    setJEntry('');
    setJStop('');
    setJTarget('');
    setJShares('');
    setJThesis('');
  };

  const handleExportCsv = () => {
    const headers = [
      'Symbol',
      'Sector',
      'Kitta',
      'WACC',
      'Invested_NPR',
      'LTP',
      'Net_Market_Value_NPR',
      'Net_PnL_NPR',
      'Net_PnL_Pct',
      'Breakeven_NPR',
      'Margin_Of_Safety_Pct',
      'Next_Qtr_Outlook',
      'Notes',
    ];
    const lines = [headers.join(',')];
    for (const item of enrichedHoldings) {
      lines.push(
        [
          item.holding.symbol,
          `"${(item.row?.sector || '').replace(/"/g, '""')}"`,
          item.holding.shares,
          item.holding.buyPrice.toFixed(2),
          item.buyCost.total.toFixed(2),
          item.ltp.toFixed(2),
          item.sellCalc.netReceivable.toFixed(2),
          item.sellCalc.netProfit.toFixed(2),
          item.netPnlPct.toFixed(2),
          item.breakevenPrice.toFixed(2),
          item.mosPct !== null ? item.mosPct.toFixed(2) : '',
          `"${item.row?.comingQuarterOutlook.direction || ''}"`,
          `"${(item.holding.notes || '').replace(/"/g, '""')}"`,
        ].join(',')
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nepse-portfolio-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      liquidCash,
      holdings,
      journal,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nepse-trade-desk-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJsonFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        importDeskBackup(parsed);
        setFeedback({ kind: 'ok', text: `Restored backup from ${file.name}.` });
      } catch {
        setFeedback({ kind: 'err', text: 'Invalid JSON backup file.' });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Briefcase className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <h2 className="font-display font-bold text-lg text-slate-900 dark:text-slate-100">
              NEPSE Portfolio &amp; Trade Execution Desk
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <span>{holdings.length} active holdings</span>
            <span aria-hidden="true">·</span>
            <span>Paper Equity {paperState ? fmtNpr(paperState.metrics.totalEquityNpr) : 'NPR 1,000,000'}</span>
            {masterData?.marketDate && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">EOD {masterData.marketDate}</span>
              </>
            )}
            {tradeDeskData?.marketGate && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className={`font-mono font-semibold ${
                    tradeDeskData.marketGate.gateStatus === 'RISK_ON_OPEN'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : tradeDeskData.marketGate.gateStatus === 'DEFENSIVE_HALT'
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {tradeDeskData.marketGate.nepseIndexTrend} · Turn Rs {tradeDeskData.marketGate.dailyMarketTurnoverCr.toFixed(1)} Cr · Cap {tradeDeskData.marketGate.maxAllowedConfidencePct}%
                </span>
              </>
            )}
          </div>
        </div>

        {(activeDeskTab === 'holdings' || activeDeskTab === 'journal') && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-md px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950">
              <span className="whitespace-nowrap">Liquid Cash (NPR)</span>
              <input
                type="number"
                min={0}
                step={5000}
                value={liquidCash}
                onChange={(e) => setLiquidCash(Number(e.target.value) || 0)}
                className="w-28 bg-transparent font-mono font-semibold text-right text-slate-900 dark:text-slate-100 focus:outline-none tabular-nums"
              />
            </label>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={holdings.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Holdings CSV</span>
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Backup JSON</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Restore</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportJsonFile}
              className="hidden"
            />
          </div>
        )}
      </div>

      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-md border text-xs flex items-center justify-between gap-3 ${
            feedback.kind === 'err'
              ? 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300'
              : 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-current opacity-70 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 4 Top Portfolio KPIs (displayed strictly on Portfolio / Paper / Journal tabs so Trade Desk stays completely noise-free) */}
      {(activeDeskTab === 'holdings' ||
        activeDeskTab === 'paper' ||
        activeDeskTab === 'deployer' ||
        activeDeskTab === 'journal') && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Net Liquidation + Cash</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {fmtNpr(portfolioStats.totalEquityPlusCash)}
            </div>
            <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Equities {fmtNpr(portfolioStats.totalNetLiquidationEquity)} · Cash {fmtNpr(liquidCash)}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">After-Tax Unrealized P&amp;L</div>
            <div
              className={`mt-1 text-xl font-bold font-mono tabular-nums ${
                portfolioStats.totalNetPnl >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {fmtNpr(portfolioStats.totalNetPnl)}
            </div>
            <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Return {fmtPct(portfolioStats.totalReturnPct)} · Today{' '}
              <span
                className={
                  portfolioStats.totalDayChange >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }
              >
                {fmtNpr(portfolioStats.totalDayChange)}
              </span>
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Fair Value &amp; CGT Tax Edge</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {portfolioStats.weightedMosPct !== null ? fmtPct(portfolioStats.weightedMosPct) : '—'} MOS
            </div>
            <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Master {portfolioStats.weightedMasterScore !== null ? `${portfolioStats.weightedMasterScore.toFixed(0)}/100` : '—'}
              {' · '}
              {portfolioStats.totalPotentialCgtSavings > 0
                ? `5% LTCG saves ${fmtNpr(portfolioStats.totalPotentialCgtSavings)}`
                : `${portfolioStats.riskList.filter((r) => r.severity === 'high').length} high alerts`}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Paper Portfolio &amp; Top Method</span>
              <button
                type="button"
                onClick={() => setActiveDeskTab('paper')}
                className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline font-medium"
              >
                Leaderboard →
              </button>
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {paperState ? fmtNpr(paperState.metrics.totalEquityNpr) : 'NPR 1,000,000'}
              </span>
              {paperState && (
                <span
                  className={`text-xs font-mono font-semibold tabular-nums ${
                    paperState.metrics.totalReturnPct >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {fmtPct(paperState.metrics.totalReturnPct)}
                </span>
              )}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {paperState?.metrics.bestWorkingMethodId
                ? `Best: ${TRADE_DESK_METHOD_LABELS[paperState.metrics.bestWorkingMethodId]}`
                : `${paperState?.openPositions.length ?? 0} open paper · ${paperState?.closedTrades.length ?? 0} closed`}
            </div>
          </div>
        </div>
      )}

      {/* Clean Primary Navigation (Core workspaces + More Tools drawer) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800 text-xs gap-0.5">
              {(
                [
                  { id: 'today', label: 'Trade Desk (Max 5)', icon: Zap },
                  {
                    id: 'nepse_alpha_shortcut',
                    label: `NEPSE Alpha${intelData ? ` (${intelData.tabs.nepse_alpha_leaders?.length ?? 0})` : ''}`,
                    icon: Sparkles,
                  },
                  { id: 'recommendations', label: 'Signal Tabs (14)', icon: TrendingUp },
                  { id: 'backtest_radar', label: 'Backtest & Radar', icon: Crosshair },
                  { id: 'floorsheet_nd', label: `Broker & Float (${intelWindowDays}D)`, icon: Layers },
                  { id: 'holdings', label: `Holdings (${holdings.length})`, icon: ShieldCheck },
                  {
                    id: 'paper',
                    label: `Paper (${paperState?.openPositions.length ?? 0}/${paperState?.closedTrades.length ?? 0})`,
                    icon: Award,
                  },
                  { id: 'journal', label: `Journal (${journal.length})`, icon: Scale },
                ] as Array<{
                  id: DeskTab | 'nepse_alpha_shortcut';
                  label: string;
                  icon: React.ComponentType<{ className?: string }>;
                }>
              ).map((t) => {
                const Icon = t.icon;
                const active =
                  t.id === 'nepse_alpha_shortcut'
                    ? activeDeskTab === 'recommendations' && activeSignalTab === 'nepse_alpha_leaders'
                    : t.id === 'recommendations'
                      ? activeDeskTab === 'recommendations' && activeSignalTab !== 'nepse_alpha_leaders'
                      : activeDeskTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      if (t.id === 'nepse_alpha_shortcut') {
                        setActiveSignalTab('nepse_alpha_leaders');
                        setActiveDeskTab('recommendations');
                      } else {
                        if (t.id === 'recommendations' && activeSignalTab === 'nepse_alpha_leaders') {
                          setActiveSignalTab('top_picks');
                        }
                        setActiveDeskTab(t.id);
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium whitespace-nowrap shrink-0 transition-colors ${
                      active
                        ? t.id === 'nepse_alpha_shortcut'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                        : t.id === 'nepse_alpha_shortcut'
                          ? 'text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50/80 dark:hover:bg-emerald-950/30'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowMoreTools((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                showMoreTools ||
                activeDeskTab === 'multi_paper' ||
                activeDeskTab === 'deployer'
                  ? 'border-blue-300 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Compass className="w-3.5 h-3.5" />
              <span>{showMoreTools ? 'Hide Extra Tools' : 'More Tools'}</span>
            </button>
          </div>

          {activeDeskTab === 'holdings' && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                onClick={handleImportWatchlist}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5 text-amber-500" />
                <span>Import Watchlist ({watchlist.length})</span>
              </button>
              {holdings.length === 0 && (
                <button
                  type="button"
                  onClick={handleLoadTopStarterPicks}
                  disabled={loadingMaster || rows.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Load Top 3 Value Picks</span>
                </button>
              )}
            </div>
          )}
        </div>

        {(showMoreTools ||
          activeDeskTab === 'multi_paper' ||
          activeDeskTab === 'deployer') && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs">
            {(
              [
                { id: 'multi_paper', label: 'Multi-Paper Lab', icon: Briefcase },
                { id: 'deployer', label: 'Capital Deployer', icon: Rocket },
              ] as Array<{ id: DeskTab; label: string; icon: React.ComponentType<{ className?: string }> }>
            ).map((t) => {
              const Icon = t.icon;
              const active = activeDeskTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveDeskTab(t.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'border-blue-500 bg-blue-600 text-white'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* NEW: LIVE RECOMMENDATIONS 14-TAB CENTER */}
      {activeDeskTab === 'recommendations' && (
        <LiveRecommendationsTabsPanel
          intel={intelData}
          loading={loadingIntel}
          error={intelError}
          windowDays={intelWindowDays}
          onWindowDaysChange={setIntelWindowDays}
          budgetNpr={deployBudget}
          onBudgetChange={setDeployBudget}
          onRefresh={(refreshLive) => void fetchIntel(refreshLive)}
          selectedPaperAccountId={activePaperProfileId}
          onStageToQueue={handleStageToQueue}
          onDirectPaperBuy={handleDirectPaperBuyIntel}
          onAddHolding={handleAddIntelRecToHoldings}
          onInspectSymbol={onInspectSymbol}
          onInspectInAnalyzer={onInspectInAnalyzer}
          onOpenValuation={onOpenValuation}
          onOpenRiskModal={(sym) => void openRiskModal(sym)}
          activeTab={activeSignalTab}
          onTabChange={setActiveSignalTab}
        />
      )}

      {/* NEW: N-DAY FLOORSHEET BROKER INTELLIGENCE */}
      {activeDeskTab === 'floorsheet_nd' && (
        <FloorsheetIntelNDayPanel
          data={nDayFsData}
          loading={loadingNDayFs}
          error={nDayFsError}
          windowDays={intelWindowDays}
          onWindowDaysChange={setIntelWindowDays}
          onRefresh={() => void fetchNDayFloorsheet(intelWindowDays)}
          onInspectSymbol={onInspectSymbol}
          onOpenRiskModal={(sym) => void openRiskModal(sym)}
        />
      )}

      {/* NEW: MULTI-PORTFOLIO VIRTUAL PAPER SANDBOX (8 ACCOUNTS) */}
      {activeDeskTab === 'multi_paper' && (
        <MultiPortfolioPaperPanel
          dashboard={multiPortfolioDash}
          activeState={activePaperProfileState}
          activeAccountId={activePaperProfileId}
          loading={loadingMultiPaper}
          onSelectAccount={(acctId) => setActivePaperProfileId(acctId)}
          onRefresh={() => void fetchMultiPortfolios(activePaperProfileId)}
          onUpdateAccountConfig={handleUpdateMultiAccountConfig}
          onApproveQueue={handleApproveQueueItem}
          onRejectQueue={handleRejectQueueItem}
          onAutoExecuteTopSignals={handleAutoExecuteTopSignals}
          onClosePosition={handleCloseMultiPaperPosition}
          onInspectSymbol={onInspectSymbol}
        />
      )}

      {/* NEW: QUANT SCANNERS, WALK-FORWARD BACKTESTER & SAVED AI DAILY BRIEF */}
      {activeDeskTab === 'backtest_radar' && (
        <StrategyBacktestAndRadarPanel
          intel={intelData}
          aiReport={aiDailyReport}
          loadingAiReport={loadingAiReport}
          onGenerateAiReport={handleGenerateAiBrief}
          onInspectSymbol={onInspectSymbol}
        />
      )}

      {/* TAB 0: TODAY'S WINNING TRADE SCRIPTS */}
      {activeDeskTab === 'today' && (
        <TodayTradeScriptsPanel
          data={tradeDeskData}
          loading={loadingTradeDesk}
          error={tradeDeskError}
          lookbackDays={lookbackDays}
          onLookbackChange={setLookbackDays}
          deployBudget={deployBudget}
          onDeployBudgetChange={setDeployBudget}
          deployingConcentrated={deployingConcentrated}
          onDeployConcentratedBasket={handleDeployConcentratedBasketToPaper}
          positionalAlgoConfig={positionalAlgoConfig}
          onPositionalAlgoConfigChange={handleUpdatePositionalAlgoConfig}
          onRefresh={(refreshLive) => void fetchTradeDesk(refreshLive)}
          onPaperBuy={(rec, shares) => handlePaperBuyRecommendation(rec, shares)}
          onClosePaperPosition={handleClosePaperPosition}
          onUpdatePaperStopLoss={handleUpdatePaperStopLoss}
          onAddHolding={handleAddRecommendationToHoldings}
          onInspectSymbol={onInspectSymbol}
          onInspectInAnalyzer={onInspectInAnalyzer}
          onOpenValuation={onOpenValuation}
          onOpenRiskModal={(sym) => void openRiskModal(sym)}
        />
      )}

      {/* TAB 3: SERVER-PERSISTED PAPER TRADING & METHOD PERFORMANCE TRACKER */}
      {activeDeskTab === 'paper' && (
        <MethodPerformancePanel
          paperState={paperState}
          loading={loadingPaper}
          availableSymbols={sortedSymbols.map((s) => ({
            symbol: s.symbol,
            companyName: s.companyName,
            ltp: s.ltp,
          }))}
          onRefreshState={async () => {
            await fetchTradeDesk(true);
            await fetchPaperState();
          }}
          onEvaluateSlTp={handleEvaluateSlTp}
          onManualBuy={handleManualPaperBuy}
          onClosePosition={handleClosePaperPosition}
          onUpdateConfig={handleUpdatePaperConfig}
          onInspectSymbol={onInspectSymbol}
        />
      )}

      {/* TAB 1: HOLDINGS & RISK AUDIT */}
      {activeDeskTab === 'holdings' && (
        <div className="space-y-5">
          {/* Quick Add Holding Form */}
          <form
            onSubmit={handleAddHoldingSubmit}
            className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Add MeroShare / TMS Holding
              </h3>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                All buy fees (broker slab + 0.015% SEBON + Rs 25 DP) &amp; CGT applied automatically
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-2.5 text-xs">
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Symbol</span>
                <input
                  type="text"
                  value={newSymbol}
                  onChange={(e) => handleSelectHoldingSymbol(e.target.value)}
                  placeholder="NABIL"
                  list="portfolio-symbol-list"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono font-semibold text-slate-900 dark:text-slate-100"
                />
                <datalist id="portfolio-symbol-list">
                  {sortedSymbols.map((r) => (
                    <option key={r.symbol} value={r.symbol}>
                      {r.companyName}
                    </option>
                  ))}
                </datalist>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Kitta (Units)</span>
                <input
                  type="number"
                  min={1}
                  value={newShares}
                  onChange={(e) => setNewShares(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">WACC / Buy (Rs)</span>
                <input
                  type="number"
                  min={1}
                  step="0.1"
                  value={newBuyPrice}
                  onChange={(e) => setNewBuyPrice(e.target.value)}
                  placeholder="510"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Buy Date (365d CGT)</span>
                <input
                  type="date"
                  value={newBuyDate}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewBuyDate(val);
                    const ms = Date.parse(`${val}T00:00:00Z`);
                    if (!Number.isNaN(ms)) {
                      const held = Math.floor((Date.now() - ms) / 86_400_000);
                      setNewTerm(held > 365 ? 'long' : 'short');
                    }
                  }}
                  className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-[11px]"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">CGT Term</span>
                <select
                  value={newTerm}
                  onChange={(e) => setNewTerm(e.target.value as HoldingTerm)}
                  className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                >
                  <option value="short">Short (&le;365d · 7.5%)</option>
                  <option value="long">Long (&gt;365d · 5%)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Stop-Loss (Rs)</span>
                <input
                  type="number"
                  min={0}
                  step="0.1"
                  value={newStop}
                  onChange={(e) => setNewStop(e.target.value)}
                  placeholder="Optional"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Target (Rs)</span>
                <input
                  type="number"
                  min={0}
                  step="0.1"
                  value={newTarget}
                  onChange={(e) => setNewTarget(e.target.value)}
                  placeholder="Optional"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Thesis Note</span>
                <input
                  type="text"
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder="e.g. Q1 accumulation"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </label>

              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Position</span>
                </button>
              </div>
            </div>
          </form>

          {enrichedHoldings.length === 0 ? (
            <div className="border border-dashed border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 p-8 text-center space-y-3">
              <Briefcase className="w-7 h-7 text-slate-400 mx-auto" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                No holdings logged yet
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Add your actual NEPSE kitta &amp; WACC above, import your starred watchlist, or seed top Master Screener picks to test sector exposure, break-even exit prices, and coming-quarter blow-down warnings.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleLoadTopStarterPicks}
                  disabled={loadingMaster || rows.length === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Load Top 3 Value Picks</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveDeskTab('deployer')}
                  className="px-4 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Open Smart Capital Deployer
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Automated Portfolio Health & Sector Audit */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Sector Concentration
                    </h3>
                    <span className="text-[11px] font-mono text-slate-500">
                      {portfolioStats.sectorBreakdown.length} sectors
                    </span>
                  </div>
                  <div className="space-y-2.5">
                    {portfolioStats.sectorBreakdown.map((sec) => {
                      const overConcentrated = sec.weightPct > 35 && enrichedHoldings.length >= 2;
                      return (
                        <div key={sec.sector} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-slate-700 dark:text-slate-300 truncate pr-2">
                              {sec.sector}
                            </span>
                            <span
                              className={`font-mono tabular-nums font-medium ${
                                overConcentrated
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-slate-800 dark:text-slate-200'
                              }`}
                            >
                              {sec.weightPct.toFixed(1)}% · {fmtNpr(sec.value)}
                            </span>
                          </div>
                          <div className="h-2 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded ${
                                overConcentrated ? 'bg-amber-500' : 'bg-blue-600 dark:bg-blue-500'
                              }`}
                              style={{ width: `${Math.min(100, Math.max(2, sec.weightPct))}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {portfolioStats.concentratedSectors.length > 0 && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300 pt-1">
                      Concentration alert: {portfolioStats.concentratedSectors.map((s) => `${s.sector} (${s.weightPct.toFixed(0)}%)`).join(', ')} exceeds the 35% single-sector guardrail.
                    </p>
                  )}
                </div>

                <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Automated Fundamental, Lock-In &amp; Quarter Risk Audit
                    </h3>
                    <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                      {portfolioStats.riskList.length} flags
                    </span>
                  </div>
                  {portfolioStats.riskList.length === 0 ? (
                    <div className="p-4 rounded border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 flex items-center gap-2.5 text-xs text-emerald-700 dark:text-emerald-300">
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      <span>
                        All current holdings pass CDSC lock-in checks, Regulatory KB standing, stop-loss levels, and Coming-Quarter Blow-Down screens.
                      </span>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-52 overflow-y-auto">
                      {portfolioStats.riskList.map((r, idx) => (
                        <div key={`${r.symbol}-${idx}`} className="py-2 flex items-center justify-between gap-3 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <AlertTriangle
                              className={`w-3.5 h-3.5 shrink-0 ${
                                r.severity === 'high' ? 'text-rose-600' : 'text-amber-500'
                              }`}
                            />
                            <button
                              type="button"
                              onClick={() => onInspectInScreener(r.symbol)}
                              className="font-mono font-bold text-blue-600 dark:text-blue-400 hover:underline shrink-0"
                            >
                              {r.symbol}
                            </button>
                            <span className="text-slate-700 dark:text-slate-300 truncate">{r.text}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => onOpenValuation(r.symbol)}
                            className="text-[11px] text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 shrink-0 whitespace-nowrap"
                          >
                            Audit →
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Portfolio Action Evaluator (HOLD / BUY MORE / PARTIAL SELL / EXIT) vs NEPSE Index & Turnover */}
              {tradeDeskData?.portfolioEvaluations && tradeDeskData.portfolioEvaluations.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Index-Aligned Portfolio Action Advisor ({tradeDeskData.portfolioEvaluations.length} Evaluated Positions)
                      </h3>
                    </div>
                    {tradeDeskData.marketGate && (
                      <span className="text-[11px] font-mono text-slate-500">
                        {tradeDeskData.marketGate.gateSummary}
                      </span>
                    )}
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {tradeDeskData.portfolioEvaluations.map((ev) => {
                      const actionTone =
                        ev.action === 'BUY MORE'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : ev.action === 'HOLD'
                            ? 'text-blue-600 dark:text-blue-400'
                            : ev.action === 'PARTIAL SELL'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-rose-600 dark:text-rose-400';
                      return (
                        <div
                          key={`peval-${ev.sourceType}-${ev.symbol}`}
                          className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50/60 dark:hover:bg-slate-800/30"
                        >
                          <div className="space-y-0.5 min-w-[260px] flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => onInspectSymbol(ev.symbol)}
                                className="font-mono font-bold text-blue-600 dark:text-blue-400 hover:underline"
                              >
                                {ev.symbol}
                              </button>
                              <span className={`font-mono font-bold ${actionTone}`}>
                                {ev.action}
                              </span>
                              <span className="text-[11px] font-mono text-slate-500">
                                ({ev.confidencePct.toFixed(0)}% Conf · {ev.sourceType === 'paper' ? 'Paper' : 'MeroShare'} · {ev.shares} kitta)
                              </span>
                              <span className="text-[11px] text-slate-500">
                                · {ev.indexTrendAlignment} · {ev.sectorRotationNote}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-700 dark:text-slate-300">
                              {ev.suggestedActionNote} {ev.reasons[0] ? `— ${ev.reasons[0]}` : ''}
                            </div>
                            {ev.matchedPattern && (
                              <div className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400">
                                {ev.matchedPattern.category === 'accum_explosive'
                                  ? 'Pattern 1: Accum → Explosive'
                                  : 'Pattern 2: Downtrend Reversal'}{' '}
                                · {ev.matchedPattern.stage} · Confirm Rs{' '}
                                {ev.matchedPattern.breakoutConfirmLevel.toFixed(1)} (
                                {ev.matchedPattern.distToConfirmPct >= 0 ? '+' : ''}
                                {ev.matchedPattern.distToConfirmPct.toFixed(1)}%)
                              </div>
                            )}
                          </div>
                          <div className="text-right font-mono tabular-nums text-[11px]">
                            <div
                              className={`font-semibold ${
                                ev.netPnlPct >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              LTP Rs {ev.ltp.toFixed(1)} ({fmtPct(ev.netPnlPct)})
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {ev.technicalVerdict}
                              {ev.suggestedStopLoss ? ` · SL Rs ${ev.suggestedStopLoss.toFixed(1)}` : ''}
                              {ev.suggestedTarget ? ` · T Rs ${ev.suggestedTarget.toFixed(1)}` : ''}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Holdings Ledger Table */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Active Holdings Ledger
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      clearAllHoldings();
                      setFeedback({ kind: 'ok', text: 'Cleared all holdings.' });
                    }}
                    className="text-xs text-slate-500 hover:text-rose-600 transition-colors"
                  >
                    Clear All
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/60">
                        <th className="py-2.5 px-3 font-medium">Ticker</th>
                        <th className="py-2.5 px-3 font-medium text-right">Kitta</th>
                        <th className="py-2.5 px-3 font-medium text-right">WACC / BE</th>
                        <th className="py-2.5 px-3 font-medium text-right">LTP / Today</th>
                        <th className="py-2.5 px-3 font-medium text-right">Net Market</th>
                        <th className="py-2.5 px-3 font-medium text-right">Net P&amp;L (After Tax)</th>
                        <th className="py-2.5 px-3 font-medium text-right">Fair Val / MOS</th>
                        <th className="py-2.5 px-3 font-medium">Index Action &amp; Risk</th>
                        <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {enrichedHoldings.map((item) => {
                        const { holding: h, row, ltp } = item;
                        const isClosing = closingHoldingId === h.id;
                        const heldEval = tradeDeskData?.portfolioEvaluations?.find(
                          (e) => e.sourceType === 'holding' && e.symbol === h.symbol.toUpperCase()
                        );
                        return (
                          <tr key={h.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 align-top">
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => onInspectSymbol(h.symbol)}
                                  className="font-mono font-bold text-blue-600 dark:text-blue-400 hover:underline"
                                >
                                  {h.symbol}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateHolding(h.id, {
                                      holdingTerm: h.holdingTerm === 'short' ? 'long' : 'short',
                                    })
                                  }
                                  title="Click to toggle CGT term (7.5% Short vs 5% Long)"
                                  className="text-[10px] font-mono text-slate-500 hover:text-blue-600"
                                >
                                  ({item.daysHeld > 365 || h.holdingTerm === 'long' ? '5% CGT' : '7.5% CGT'})
                                </button>
                              </div>
                              <div className="text-[11px] text-slate-500 truncate max-w-[175px]">
                                {row?.sector || h.notes || 'NEPSE Equity'}
                              </div>
                              <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5">
                                <input
                                  type="date"
                                  value={item.effectiveBuyDate}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    const ms = Date.parse(`${val}T00:00:00Z`);
                                    const held = Number.isNaN(ms)
                                      ? 0
                                      : Math.floor((Date.now() - ms) / 86_400_000);
                                    updateHolding(h.id, {
                                      buyDate: val,
                                      holdingTerm: held > 365 ? 'long' : 'short',
                                    });
                                  }}
                                  className="bg-transparent text-[10px] font-mono text-slate-500 dark:text-slate-400 focus:outline-none hover:text-slate-800 dark:hover:text-slate-200 w-[95px]"
                                />
                                <span>·</span>
                                {item.daysToLongTerm === 0 ? (
                                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                                    5% LTCG Unlocked ({item.daysHeld}d)
                                  </span>
                                ) : (
                                  <span>
                                    {item.daysToLongTerm}d to 5% CGT
                                    {item.cgtSavingsNpr > 0 ? ` (saves ${fmtNpr(item.cgtSavingsNpr)})` : ''}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium">
                              {h.shares.toLocaleString('en-US')}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                              <div>Rs {h.buyPrice.toFixed(1)}</div>
                              <div className="text-[11px] text-slate-500">BE {item.breakevenPrice.toFixed(1)}</div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                              <div className="font-semibold">Rs {ltp.toFixed(1)}</div>
                              <div
                                className={`text-[11px] ${
                                  (row?.changePct ?? 0) >= 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {row?.changePct !== null && row?.changePct !== undefined
                                  ? fmtPct(row.changePct)
                                  : '—'}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                              <div>{fmtNpr(item.sellCalc.netReceivable)}</div>
                              <div className="text-[11px] text-slate-500">
                                Cost {fmtNpr(item.buyCost.total)}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                              <div
                                className={`font-semibold ${
                                  item.sellCalc.netProfit >= 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {fmtNpr(item.sellCalc.netProfit)}
                              </div>
                              <div className="text-[11px] text-slate-500">{fmtPct(item.netPnlPct)}</div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                              <div>
                                {row?.valuation.compositeFairValue
                                  ? `Rs ${row.valuation.compositeFairValue.toFixed(0)}`
                                  : '—'}
                              </div>
                              <div
                                className={`text-[11px] ${
                                  (item.mosPct ?? 0) >= 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-amber-600 dark:text-amber-400'
                                }`}
                              >
                                {item.mosPct !== null ? `${fmtPct(item.mosPct)} MOS` : 'No FY data'}
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              {heldEval && (
                                <div
                                  className={`font-mono text-[11px] font-bold ${
                                    heldEval.action === 'BUY MORE'
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : heldEval.action === 'HOLD'
                                        ? 'text-blue-600 dark:text-blue-400'
                                        : heldEval.action === 'PARTIAL SELL'
                                          ? 'text-amber-600 dark:text-amber-400'
                                          : 'text-rose-600 dark:text-rose-400'
                                  }`}
                                >
                                  {heldEval.action} · {heldEval.indexTrendAlignment}
                                </div>
                              )}
                              {heldEval?.matchedPattern && (
                                <div className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400">
                                  {heldEval.matchedPattern.category === 'accum_explosive'
                                    ? 'P1 Accum'
                                    : 'P2 Reversal'}{' '}
                                  · {heldEval.matchedPattern.stage} · BO Rs{' '}
                                  {heldEval.matchedPattern.breakoutConfirmLevel.toFixed(0)}
                                </div>
                              )}
                              <div className="text-[11px] text-slate-700 dark:text-slate-300">
                                {row?.comingQuarterOutlook.direction || '—'}
                              </div>
                              {item.alerts[0] && (
                                <div
                                  className={`text-[10px] mt-0.5 ${
                                    item.alerts[0].severity === 'high'
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-amber-600 dark:text-amber-400'
                                  }`}
                                >
                                  {item.alerts[0].text}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {isClosing ? (
                                <div className="inline-flex items-center gap-1 justify-end">
                                  <input
                                    type="number"
                                    value={closingHoldingPrice}
                                    onChange={(e) => setClosingHoldingPrice(e.target.value)}
                                    className="w-20 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-right"
                                    placeholder="Exit Rs"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const ex = Number(closingHoldingPrice);
                                      if (!(ex > 0)) return;
                                      addJournalTrade({
                                        symbol: h.symbol,
                                        status: 'closed',
                                        shares: h.shares,
                                        entryPrice: h.buyPrice,
                                        stopLoss: h.stopLoss ?? Number((h.buyPrice * 0.92).toFixed(1)),
                                        targetPrice: h.targetPrice ?? ex,
                                        exitPrice: ex,
                                        cgtRate: h.holdingTerm === 'long' ? 0.05 : 0.075,
                                        setupTag: 'Undervalued Compounder',
                                        thesis: h.notes || 'Closed from Portfolio Holdings',
                                        rulesFollowed: true,
                                        closedAt: new Date().toISOString().slice(0, 10),
                                      });
                                      removeHolding(h.id);
                                      setClosingHoldingId(null);
                                      setFeedback({
                                        kind: 'ok',
                                        text: `Booked ${h.symbol} exit @ Rs ${ex} into Trade Journal.`,
                                      });
                                    }}
                                    className="px-2 py-1 rounded bg-emerald-600 text-white font-medium"
                                  >
                                    Book
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setClosingHoldingId(null)}
                                    className="px-1.5 py-1 text-slate-500"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1 justify-end">
                                  <button
                                    type="button"
                                    onClick={() => onInspectInAnalyzer(h.symbol)}
                                    title="Open in Auto Analyzer"
                                    className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    <Crosshair className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onInspectSymbol(h.symbol)}
                                    title="Open Stock Explorer Chart"
                                    className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    <CandlestickChart className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setClosingHoldingId(h.id);
                                      setClosingHoldingPrice(String(ltp));
                                    }}
                                    title="Close & record realized P&L in Journal"
                                    className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                                  >
                                    Book Exit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removeHolding(h.id)}
                                    title="Delete holding"
                                    className="p-1.5 rounded text-slate-400 hover:text-rose-600"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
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
              </div>
              <PortfolioRiskBenchmarkCard
                report={holdingsRiskReport}
                loading={loadingRiskReport}
                onRefresh={() => void fetchHoldingsRiskReport()}
                onInspectSymbol={onInspectSymbol}
              />
            </>
          )}
        </div>
      )}

      {/* TAB 2: FUSED LIVE + N-DAY SMART CAPITAL DEPLOYER */}
      {activeDeskTab === 'deployer' && (
        <div className="space-y-5">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Enhanced Smart Capital Deployer &mdash; Live + Previous {lookbackDays}D + Technical + Fundamental
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Combines today&apos;s live quotes &amp; VWAP/RVOL, previous {lookbackDays}-day breakouts &amp; ATR/support levels, Floor Sheet NAS, and Master Fundamentals while auto-excluding +10% circuit locks, CDSC lock-ins, Regulatory alerts, and Coming-Quarter Blow-Down risks.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void fetchTradeDesk(true)}
                disabled={loadingTradeDesk}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingTradeDesk ? 'animate-spin' : ''}`} />
                <span>{loadingTradeDesk ? 'Recalculating…' : 'Refresh Live + N-Day'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Cash to Deploy (NPR)</span>
                <input
                  type="number"
                  min={10000}
                  step={10000}
                  value={deployBudget}
                  onChange={(e) => setDeployBudget(Math.max(10000, Number(e.target.value) || 10000))}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono font-semibold tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Allocation Strategy</span>
                <select
                  value={deployGoal}
                  onChange={(e) => setDeployGoal(e.target.value as DeployGoal)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value="balanced">4-Pillar Balanced (Live + Tech + Fund)</option>
                  <option value="breakout_momentum">Volume Breakout &amp; Upside Momentum</option>
                  <option value="undervalued">Deep Undervalued + Breakout (MOS &ge; 8%)</option>
                  <option value="blowup_qtr">Coming-Quarter Blow-Up + Live Flow</option>
                  <option value="fd_yield">Earnings Yield &gt; Nepal FD Rate</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Price History Window</span>
                <select
                  value={lookbackDays}
                  onChange={(e) => setLookbackDays(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                >
                  <option value={5}>Last 5 Trading Days</option>
                  <option value={10}>Last 10 Trading Days</option>
                  <option value={20}>Last 20 Trading Days</option>
                  <option value={30}>Last 30 Trading Days</option>
                  <option value={60}>Last 60 Trading Days</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Max Single Stock (%)</span>
                <input
                  type="number"
                  min={10}
                  max={50}
                  step={5}
                  value={maxWeightPct}
                  onChange={(e) => setMaxWeightPct(Number(e.target.value) || 25)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Min {lookbackDays}D Turn (Cr)</span>
                <input
                  type="number"
                  min={0}
                  step={0.15}
                  value={minAvgTurnCr}
                  onChange={(e) => setMinAvgTurnCr(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>

              <label className="flex items-center gap-2 pt-5 cursor-pointer text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={roundLot10}
                  onChange={(e) => setRoundLot10(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Round to 10-kitta lots</span>
              </label>
            </div>
          </div>

          {/* Fused Basket Output */}
          {tradeDeskData && tradeDeskData.smartDeployerBasket.length > 0 ? (
            <div className="space-y-4">
              {/* Expected Edge & Risk Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3">
                  <div className="text-[11px] text-slate-500">Allocated Capital</div>
                  <div className="mt-1 font-mono font-bold tabular-nums text-sm">
                    {fmtNpr(tradeDeskData.deployerSummary.totalAllocatedNpr)}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">
                    Reserve {fmtNpr(tradeDeskData.deployerSummary.cashReserveNpr)}
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3">
                  <div className="text-[11px] text-slate-500">Avg Confluence &amp; R:R</div>
                  <div className="mt-1 font-mono font-bold tabular-nums text-sm text-blue-600 dark:text-blue-400">
                    {tradeDeskData.deployerSummary.avgConfluenceScore.toFixed(0)}/100
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">
                    Avg Net {tradeDeskData.deployerSummary.avgNetRr !== null ? `${tradeDeskData.deployerSummary.avgNetRr.toFixed(2)}R` : '—'}
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3">
                  <div className="text-[11px] text-slate-500">Expected Profit @ T1</div>
                  <div className="mt-1 font-mono font-bold tabular-nums text-sm text-emerald-600 dark:text-emerald-400">
                    +{fmtNpr(tradeDeskData.deployerSummary.expectedBasketProfitT1Npr)}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">After fees &amp; 7.5% CGT</div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3">
                  <div className="text-[11px] text-slate-500">Defined Risk @ ATR SL</div>
                  <div className="mt-1 font-mono font-bold tabular-nums text-sm text-rose-600 dark:text-rose-400">
                    -{fmtNpr(tradeDeskData.deployerSummary.maxBasketRiskSlNpr)}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">Hard basket invalidation</div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3">
                  <div className="text-[11px] text-slate-500">Diversification &amp; MOS</div>
                  <div className="mt-1 font-mono font-bold tabular-nums text-sm">
                    {tradeDeskData.deployerSummary.sectorsCount} Sectors
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">
                    Avg MOS {tradeDeskData.deployerSummary.avgMosPct !== null ? fmtPct(tradeDeskData.deployerSummary.avgMosPct) : '—'}
                  </div>
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Recommended Basket ({tradeDeskData.smartDeployerBasket.length} positions ·{' '}
                    {fmtNpr(tradeDeskData.deployerSummary.totalAllocatedNpr)} allocated · {tradeDeskData.dataMode})
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={deployingBasket}
                      onClick={() => void handleDeployBasketToPaper()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-medium whitespace-nowrap"
                    >
                      <Rocket className="w-3.5 h-3.5" />
                      <span>{deployingBasket ? 'Deploying…' : 'Deploy Basket to Paper Portfolio'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        for (const p of tradeDeskData.smartDeployerBasket) {
                          handleAddRecommendationToHoldings(p);
                        }
                        setActiveDeskTab('holdings');
                        setFeedback({
                          kind: 'ok',
                          text: `Staged ${tradeDeskData.smartDeployerBasket.length} allocated positions into Portfolio Holdings.`,
                        });
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Stage All to Holdings</span>
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 bg-slate-50/70 dark:bg-slate-950/60">
                        <th className="py-2.5 px-3 font-medium">Ticker &amp; Setup Signal</th>
                        <th className="py-2.5 px-3 font-medium text-right">Confluence (4-Pillar)</th>
                        <th className="py-2.5 px-3 font-medium text-right">Live LTP / RVOL</th>
                        <th className="py-2.5 px-3 font-medium text-right">{lookbackDays}D High / Tech / MOS</th>
                        <th className="py-2.5 px-3 font-medium text-right">Kitta &amp; Cost</th>
                        <th className="py-2.5 px-3 font-medium text-right">ATR SL / T1 / T2</th>
                        <th className="py-2.5 px-3 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                      {tradeDeskData.smartDeployerBasket.map((p) => (
                        <tr key={p.symbol} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 align-top">
                          <td className="py-2.5 px-3 font-sans">
                            <button
                              type="button"
                              onClick={() => onOpenValuation(p.symbol)}
                              className="font-mono font-bold text-blue-600 dark:text-blue-400 hover:underline"
                            >
                              {p.symbol}
                            </button>
                            <div className="text-[11px] text-slate-700 dark:text-slate-300">
                              {p.setupLabel}
                            </div>
                            <div className="text-[10px] text-slate-500 truncate max-w-[180px]">
                              {p.sector} · {p.fundamental.comingQuarterDirection}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div className="font-bold text-blue-600 dark:text-blue-400">
                              {p.confluenceScore.toFixed(0)}/100
                            </div>
                            <div className="text-[10px] text-slate-500">
                              L{p.pillars.liveMomentumPts.toFixed(0)} · V{p.pillars.breakoutVolumePts.toFixed(0)} · T{p.pillars.technicalPts.toFixed(0)} · F{p.pillars.fundamentalPts.toFixed(0)}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div className="font-semibold">
                              Rs {p.live.ltp.toFixed(1)}{' '}
                              <span className={p.live.changePct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                                {fmtPct(p.live.changePct)}
                              </span>
                            </div>
                            <div className="text-[11px] text-amber-600 dark:text-amber-400">
                              {p.live.rvolN.toFixed(2)}x RVOL · Cls {p.live.closePosPct.toFixed(0)}%
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div>
                              {p.historyN.distToNHighPct !== null
                                ? `${fmtPct(p.historyN.distToNHighPct)} vs ${lookbackDays}DH`
                                : `${lookbackDays}DR ${fmtPct(p.historyN.returnNDaysPct)}`}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              RSI {p.technical.rsi14?.toFixed(0) ?? '—'} ·{' '}
                              {p.fundamental.hasData ? `MOS ${fmtPct(p.fundamental.marginOfSafetyPct, 0)}` : 'Price Edge'}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div className="font-semibold">
                              {p.plan.suggestedShares} kitta ({p.plan.weightPct.toFixed(1)}%)
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {fmtNpr(p.plan.allocatedCapitalNpr)}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div>
                              <span className="text-rose-600 dark:text-rose-400">SL {p.plan.stopLoss}</span>
                              {' · '}
                              <span className="text-emerald-600 dark:text-emerald-400">T1 {p.plan.target1}</span>
                            </div>
                            <div className="text-[10px] text-slate-500">
                              T2 {p.plan.target2} · {p.plan.netRr !== null ? `${p.plan.netRr.toFixed(2)}R` : '—'} Net
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-sans">
                            <div className="inline-flex items-center gap-1 justify-end">
                              <button
                                type="button"
                                onClick={() =>
                                  void handlePaperBuyRecommendation(p, p.plan.suggestedShares, {
                                    methodId: 'smart_deployer',
                                    methodLabel: TRADE_DESK_METHOD_LABELS.smart_deployer,
                                  })
                                }
                                className="px-2 py-1 rounded bg-emerald-600 text-white text-[11px] font-medium hover:bg-emerald-700 whitespace-nowrap"
                              >
                                Paper Buy
                              </button>
                              <button
                                type="button"
                                onClick={() => handleAddRecommendationToHoldings(p)}
                                className="px-2 py-1 rounded bg-blue-600 text-white text-[11px] font-medium hover:bg-blue-700"
                              >
                                Hold
                              </button>
                              <button
                                type="button"
                                onClick={() => addToWatchlist(p.symbol)}
                                className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                Watch
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : loadingTradeDesk ? (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
              Building live + {lookbackDays}-day Smart Capital Deployer basket…
            </div>
          ) : fallbackDeploymentPlan.length === 0 ? (
            <div className="border border-dashed border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500">
              No NEPSE equities currently match all safety, liquidity, and strategy thresholds. Lower the Min {lookbackDays}D Avg Turnover floor or increase Cash to Deploy.
            </div>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 text-xs text-slate-500">
              Showing {fallbackDeploymentPlan.length} fundamental baseline picks while live feed warms up. Click &ldquo;Refresh Live + N-Day&rdquo; above to fuse intraday ticks.
            </div>
          )}
        </div>
      )}

      {/* TAB 3: TRADE JOURNAL & R-ANALYTICS */}
      {activeDeskTab === 'journal' && (
        <div className="space-y-5">
          {/* Log New Trade Plan Form */}
          <form
            onSubmit={handleAddJournalSubmit}
            className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Log Execution Plan &amp; Position Sizer
              </h3>
              {jSizingPreview.effShares > 0 && jSizingPreview.buyCost && (
                <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  Size: <strong>{jSizingPreview.suggestedKitta}</strong> suggested kitta · Cost{' '}
                  <strong>{fmtNpr(jSizingPreview.buyCost.total)}</strong>
                  {jSizingPreview.rrRatio !== null && (
                    <>
                      {' '}
                      · Est. Net R:R{' '}
                      <strong
                        className={
                          jSizingPreview.rrRatio >= 1.8
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600'
                        }
                      >
                        {jSizingPreview.rrRatio.toFixed(2)}R
                      </strong>
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 text-xs">
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Symbol</span>
                <input
                  type="text"
                  value={jSymbol}
                  onChange={(e) => handleSelectJournalSymbol(e.target.value)}
                  placeholder="SHIVM"
                  list="portfolio-symbol-list"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono font-semibold"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Max Risk (NPR)</span>
                <input
                  type="number"
                  min={100}
                  value={jRiskNpr}
                  onChange={(e) => setJRiskNpr(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Entry (Rs)</span>
                <input
                  type="number"
                  min={1}
                  step="0.1"
                  value={jEntry}
                  onChange={(e) => setJEntry(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Stop (Rs)</span>
                <input
                  type="number"
                  min={1}
                  step="0.1"
                  value={jStop}
                  onChange={(e) => setJStop(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Target (Rs)</span>
                <input
                  type="number"
                  min={1}
                  step="0.1"
                  value={jTarget}
                  onChange={(e) => setJTarget(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Kitta</span>
                <input
                  type="number"
                  min={1}
                  value={jShares}
                  onChange={(e) => setJShares(e.target.value)}
                  placeholder={jSizingPreview.suggestedKitta ? String(jSizingPreview.suggestedKitta) : '100'}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">Setup Tag</span>
                <select
                  value={jTag}
                  onChange={(e) => setJTag(e.target.value as TradeSetupTag)}
                  className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  {SETUP_TAGS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400 block">CGT Rate</span>
                <select
                  value={jCgtRate}
                  onChange={(e) => setJCgtRate(Number(e.target.value) as 0.075 | 0.05)}
                  className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value={0.075}>7.5% (&le;365d)</option>
                  <option value={0.05}>5.0% (&gt;365d)</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[240px]">
                <input
                  type="text"
                  value={jThesis}
                  onChange={(e) => setJThesis(e.target.value)}
                  placeholder="Entry catalyst & invalidation thesis…"
                  className="flex-1 min-w-[220px] px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={jRulesOk}
                    onChange={(e) => setJRulesOk(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Checklist &amp; liquidity rules followed</span>
                </label>
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Log Trade Plan</span>
              </button>
            </div>
          </form>

          {/* R-Metrics Summary Strip */}
          {journalSummary.closedCount > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5">
                <div className="text-slate-500">Profit Factor</div>
                <div className="mt-1 text-base font-bold font-mono tabular-nums">
                  {journalSummary.profitFactor !== null
                    ? journalSummary.profitFactor >= 90
                      ? '∞'
                      : journalSummary.profitFactor.toFixed(2)
                    : '—'}
                </div>
              </div>
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5">
                <div className="text-slate-500">Expectancy / Trade</div>
                <div className="mt-1 text-base font-bold font-mono tabular-nums">
                  {journalSummary.expectancyNpr !== null ? fmtNpr(journalSummary.expectancyNpr) : '—'}
                </div>
              </div>
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5">
                <div className="text-slate-500">Rule Discipline</div>
                <div className="mt-1 text-base font-bold font-mono tabular-nums">
                  {journalSummary.disciplinePct !== null
                    ? `${journalSummary.disciplinePct.toFixed(0)}%`
                    : '—'}
                </div>
              </div>
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5">
                <div className="text-slate-500">Top Setup Edge</div>
                <div className="mt-1 text-xs font-semibold truncate text-slate-900 dark:text-slate-100">
                  {journalSummary.tagBreakdown[0]
                    ? `${journalSummary.tagBreakdown[0][0]} (${fmtNpr(journalSummary.tagBreakdown[0][1].netNpr)})`
                    : '—'}
                </div>
              </div>
            </div>
          )}

          {/* Journal Table */}
          {journalSummary.enrichedEntries.length === 0 ? (
            <div className="border border-dashed border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500">
              No trade journal entries yet. Log an execution plan above or close any holding from Tab 1 to build your R-multiple and win-rate track record.
            </div>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 bg-slate-50/70 dark:bg-slate-950/60">
                      <th className="py-2.5 px-3 font-medium">Ticker &amp; Setup</th>
                      <th className="py-2.5 px-3 font-medium">Status</th>
                      <th className="py-2.5 px-3 font-medium text-right">Kitta</th>
                      <th className="py-2.5 px-3 font-medium text-right">Entry / SL / TP</th>
                      <th className="py-2.5 px-3 font-medium text-right">Mark / Exit</th>
                      <th className="py-2.5 px-3 font-medium text-right">Net P&amp;L</th>
                      <th className="py-2.5 px-3 font-medium text-right">R-Mult</th>
                      <th className="py-2.5 px-3 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                    {journalSummary.enrichedEntries.map(({ entry: tr, refPrice, sellCalc, rMultiple }) => {
                      const isClosing = closingTradeId === tr.id;
                      return (
                        <tr key={tr.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 px-3 font-sans">
                            <button
                              type="button"
                              onClick={() => onInspectInAnalyzer(tr.symbol)}
                              className="font-mono font-bold text-blue-600 dark:text-blue-400 hover:underline"
                            >
                              {tr.symbol}
                            </button>
                            <div className="text-[11px] text-slate-600 dark:text-slate-300">
                              {tr.setupTag}
                            </div>
                            {tr.thesis && (
                              <div className="text-[10px] text-slate-500 truncate max-w-[190px]">
                                {tr.thesis}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-sans">
                            <div className="flex items-center gap-1">
                              {tr.status === 'closed' ? (
                                sellCalc.netProfit >= 0 ? (
                                  <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <TrendingDown className="w-3.5 h-3.5 text-rose-600" />
                                )
                              ) : null}
                              <span className="font-medium capitalize">{tr.status}</span>
                            </div>
                            <div className="text-[10px] text-slate-500 font-mono">
                              {tr.closedAt || tr.openedAt}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right">{tr.shares}</td>
                          <td className="py-2.5 px-3 text-right">
                            <div>E {tr.entryPrice.toFixed(1)}</div>
                            <div className="text-[11px] text-slate-500">
                              SL {tr.stopLoss.toFixed(1)} · TP {tr.targetPrice.toFixed(1)}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-semibold">
                            Rs {refPrice.toFixed(1)}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-semibold ${
                              sellCalc.netProfit >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {fmtNpr(sellCalc.netProfit)}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {rMultiple !== null ? `${rMultiple >= 0 ? '+' : ''}${rMultiple.toFixed(2)}R` : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-sans">
                            {isClosing ? (
                              <div className="inline-flex items-center gap-1 justify-end">
                                <input
                                  type="number"
                                  value={closingTradePrice}
                                  onChange={(e) => setClosingTradePrice(e.target.value)}
                                  className="w-20 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-right"
                                  placeholder="Exit Rs"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    const px = Number(closingTradePrice);
                                    if (!(px > 0)) return;
                                    closeJournalTrade(tr.id, px);
                                    setClosingTradeId(null);
                                  }}
                                  className="px-2 py-1 rounded bg-emerald-600 text-white font-medium"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setClosingTradeId(null)}
                                  className="px-1.5 py-1 text-slate-500"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1 justify-end">
                                {tr.status === 'open' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setClosingTradeId(tr.id);
                                      setClosingTradePrice(String(refPrice));
                                    }}
                                    className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    Close Trade
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => removeJournalTrade(tr.id)}
                                  className="p-1.5 text-slate-400 hover:text-rose-600"
                                  title="Delete journal entry"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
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
            </div>
          )}
        </div>
      )}

      <CompanyRiskAnalysisModal
        isOpen={Boolean(riskModalSymbol)}
        symbol={riskModalSymbol}
        data={riskModalData}
        loading={loadingRiskModal}
        error={riskModalError}
        onClose={() => setRiskModalSymbol(null)}
        onRetry={() => {
          if (riskModalSymbol) void openRiskModal(riskModalSymbol);
        }}
        onInspectSymbol={onInspectSymbol}
        onInspectInAnalyzer={onInspectInAnalyzer}
      />
    </div>
  );
};
