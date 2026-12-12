import fs from 'fs';
import { calcNepseBuyCost, calcNepseSellProceeds } from '../../src/utils/nepseFees.ts';
import type {
  LiveStockQuantum,
  PaperTradeClosedEntry,
  PaperTradePosition,
  PaperTradingMetrics,
  PaperTradingState,
  RiskManagementConfig,
  SetupConfirmationTier,
  SetupSignalType,
} from '../../src/types/liveMarket.ts';
import {
  TRADE_DESK_METHOD_LABELS,
  type MethodPerformanceRow,
  type TradeDeskMethodId,
} from '../../src/types/tradeDesk.ts';
import type { IntradayStore } from './intradayStore.ts';
import {
  DEFAULT_RISK_CONFIG,
  computeNepseCircuitLimits,
  round2,
  roundToNepseTick,
} from './nepseCostModel.ts';

function resolveMethodMeta(
  methodId?: TradeDeskMethodId | string,
  setupType?: SetupSignalType | 'Manual',
  methodLabel?: string
): { methodId: TradeDeskMethodId; methodLabel: string } {
  const validIds: TradeDeskMethodId[] = [
    'breakout_momentum',
    'concentrated_volume',
    'smart_deployer',
    'fundamental_breakout',
    'pullback_vwap',
    'qtr_blowup_live',
    'manual',
  ];
  if (methodId && validIds.includes(methodId as TradeDeskMethodId)) {
    const id = methodId as TradeDeskMethodId;
    return {
      methodId: id,
      methodLabel: methodLabel?.trim() || TRADE_DESK_METHOD_LABELS[id],
    };
  }
  if (setupType === 'Early Breakout' || setupType === 'Opening Range Breakout' || setupType === 'Momentum Continuation') {
    return { methodId: 'breakout_momentum', methodLabel: TRADE_DESK_METHOD_LABELS.breakout_momentum };
  }
  if (setupType === 'Pullback Opportunity') {
    return { methodId: 'pullback_vwap', methodLabel: TRADE_DESK_METHOD_LABELS.pullback_vwap };
  }
  return {
    methodId: 'manual',
    methodLabel: methodLabel?.trim() || TRADE_DESK_METHOD_LABELS.manual,
  };
}

interface PersistedPaperData {
  riskConfig: RiskManagementConfig;
  startingCapitalNpr: number;
  cashBalanceNpr: number;
  openPositions: PaperTradePosition[];
  closedTrades: PaperTradeClosedEntry[];
  equityHistory: Array<{ timestamp: string; equityNpr: number }>;
}

export class PaperTradingStore {
  private readonly intradayStore: IntradayStore;
  private data: PersistedPaperData;

  constructor(intradayStore: IntradayStore) {
    this.intradayStore = intradayStore;
    this.data = this.load();
  }

  private load(): PersistedPaperData {
    try {
      const fromDb = this.intradayStore.repo.loadPaperAccount('default');
      if (fromDb) {
        return {
          riskConfig: {
            ...DEFAULT_RISK_CONFIG,
            ...(fromDb.riskConfig || {}),
            accountCapitalNpr: fromDb.startingCapitalNpr || DEFAULT_RISK_CONFIG.accountCapitalNpr,
          },
          startingCapitalNpr: fromDb.startingCapitalNpr,
          cashBalanceNpr: fromDb.cashBalanceNpr,
          openPositions: Array.isArray(fromDb.openPositions) ? fromDb.openPositions : [],
          closedTrades: Array.isArray(fromDb.closedTrades) ? fromDb.closedTrades : [],
          equityHistory:
            Array.isArray(fromDb.equityHistory) && fromDb.equityHistory.length > 0
              ? fromDb.equityHistory
              : [{ timestamp: new Date().toISOString(), equityNpr: fromDb.startingCapitalNpr }],
        };
      }

      const fp = this.intradayStore.safeResolve('paper-trading.json');
      if (fs.existsSync(fp)) {
        const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as Partial<PersistedPaperData>;
        const startCap =
          typeof parsed.startingCapitalNpr === 'number' && parsed.startingCapitalNpr > 0
            ? parsed.startingCapitalNpr
            : DEFAULT_RISK_CONFIG.accountCapitalNpr;
        const normalized: PersistedPaperData = {
          riskConfig: { ...DEFAULT_RISK_CONFIG, ...(parsed.riskConfig || {}), accountCapitalNpr: startCap },
          startingCapitalNpr: startCap,
          cashBalanceNpr:
            typeof parsed.cashBalanceNpr === 'number' ? parsed.cashBalanceNpr : startCap,
          openPositions: Array.isArray(parsed.openPositions) ? parsed.openPositions : [],
          closedTrades: Array.isArray(parsed.closedTrades) ? parsed.closedTrades : [],
          equityHistory: Array.isArray(parsed.equityHistory)
            ? parsed.equityHistory
            : [{ timestamp: new Date().toISOString(), equityNpr: startCap }],
        };
        this.intradayStore.repo.savePaperAccount(normalized, 'default');
        return normalized;
      }
    } catch {
      // fallback to clean initial portfolio
    }
    return {
      riskConfig: { ...DEFAULT_RISK_CONFIG },
      startingCapitalNpr: DEFAULT_RISK_CONFIG.accountCapitalNpr,
      cashBalanceNpr: DEFAULT_RISK_CONFIG.accountCapitalNpr,
      openPositions: [],
      closedTrades: [],
      equityHistory: [
        { timestamp: new Date().toISOString(), equityNpr: DEFAULT_RISK_CONFIG.accountCapitalNpr },
      ],
    };
  }

  private save(): void {
    try {
      this.intradayStore.repo.savePaperAccount(this.data, 'default');
    } catch {
      // ignore SQLite write error
    }
    try {
      const fp = this.intradayStore.safeResolve('paper-trading.json');
      fs.writeFileSync(fp, JSON.stringify(this.data, null, 2), 'utf8');
    } catch {
      // ignore disk backup write issues
    }
  }

  public getRiskConfig(): RiskManagementConfig {
    return { ...this.data.riskConfig };
  }

  public updateConfig(
    patch: Partial<RiskManagementConfig> & { resetAccount?: boolean },
    liveStocks: LiveStockQuantum[] = []
  ): PaperTradingState {
    if (patch.resetAccount) {
      const nextCap =
        typeof patch.accountCapitalNpr === 'number' && patch.accountCapitalNpr >= 10_000
          ? Math.round(patch.accountCapitalNpr)
          : this.data.startingCapitalNpr;
      this.data = {
        riskConfig: {
          ...this.data.riskConfig,
          ...patch,
          accountCapitalNpr: nextCap,
        },
        startingCapitalNpr: nextCap,
        cashBalanceNpr: nextCap,
        openPositions: [],
        closedTrades: [],
        equityHistory: [{ timestamp: new Date().toISOString(), equityNpr: nextCap }],
      };
      this.save();
      return this.getState(liveStocks);
    }

    const nextCfg: RiskManagementConfig = {
      ...this.data.riskConfig,
      accountCapitalNpr:
        typeof patch.accountCapitalNpr === 'number' && patch.accountCapitalNpr >= 10_000
          ? Math.round(patch.accountCapitalNpr)
          : this.data.riskConfig.accountCapitalNpr,
      riskPerTradePct:
        typeof patch.riskPerTradePct === 'number'
          ? Math.max(0.25, Math.min(10, patch.riskPerTradePct))
          : this.data.riskConfig.riskPerTradePct,
      maxDailyLossPct:
        typeof patch.maxDailyLossPct === 'number'
          ? Math.max(0.5, Math.min(20, patch.maxDailyLossPct))
          : this.data.riskConfig.maxDailyLossPct,
      maxSingleStockPct:
        typeof patch.maxSingleStockPct === 'number'
          ? Math.max(5, Math.min(100, patch.maxSingleStockPct))
          : this.data.riskConfig.maxSingleStockPct,
      maxSectorExposurePct:
        typeof patch.maxSectorExposurePct === 'number'
          ? Math.max(10, Math.min(100, patch.maxSectorExposurePct))
          : this.data.riskConfig.maxSectorExposurePct,
      maxTotalExposurePct:
        typeof patch.maxTotalExposurePct === 'number'
          ? Math.max(10, Math.min(100, patch.maxTotalExposurePct))
          : this.data.riskConfig.maxTotalExposurePct,
      minNetRr:
        typeof patch.minNetRr === 'number'
          ? Math.max(0.5, Math.min(5, patch.minNetRr))
          : this.data.riskConfig.minNetRr,
      minTurnoverNpr:
        typeof patch.minTurnoverNpr === 'number'
          ? Math.max(100_000, patch.minTurnoverNpr)
          : this.data.riskConfig.minTurnoverNpr,
      slippagePct:
        typeof patch.slippagePct === 'number'
          ? Math.max(0, Math.min(2, patch.slippagePct))
          : this.data.riskConfig.slippagePct,
      cgtRatePct: patch.cgtRatePct === 5 || patch.cgtRatePct === 7.5 ? patch.cgtRatePct : this.data.riskConfig.cgtRatePct,
      autoCloseOnSlTp:
        typeof patch.autoCloseOnSlTp === 'boolean'
          ? patch.autoCloseOnSlTp
          : this.data.riskConfig.autoCloseOnSlTp,
    };

    // If no open or closed trades yet and capital changed, sync cash & starting capital
    if (
      this.data.openPositions.length === 0 &&
      this.data.closedTrades.length === 0 &&
      nextCfg.accountCapitalNpr !== this.data.startingCapitalNpr
    ) {
      this.data.startingCapitalNpr = nextCfg.accountCapitalNpr;
      this.data.cashBalanceNpr = nextCfg.accountCapitalNpr;
      this.data.equityHistory = [
        { timestamp: new Date().toISOString(), equityNpr: nextCfg.accountCapitalNpr },
      ];
    }

    this.data.riskConfig = nextCfg;
    this.save();
    return this.getState(liveStocks);
  }

  public executeBuy(
    input: {
      symbol: string;
      companyName?: string;
      sector?: string;
      shares: number;
      entryPrice: number;
      prevClose?: number;
      stopLoss: number;
      invalidationLevel?: number;
      targets?: number[];
      setupType?: SetupSignalType | 'Manual';
      confirmationTier?: SetupConfirmationTier | 'Manual';
      methodId?: TradeDeskMethodId;
      methodLabel?: string;
      notes?: string;
      tags?: string[];
      tradingDate?: string;
    },
    liveStocks: LiveStockQuantum[] = []
  ): { position: PaperTradePosition; state: PaperTradingState } {
    const symbol = input.symbol.trim().toUpperCase();
    const shares = Math.floor(Number(input.shares));
    const entryPrice = roundToNepseTick(Number(input.entryPrice));
    const stopLoss = roundToNepseTick(Number(input.stopLoss));
    const targets = (input.targets || []).map((t) => roundToNepseTick(t)).filter((t) => t > 0);
    const live = liveStocks.find((s) => s.symbol === symbol);
    const prevClose = input.prevClose ?? live?.prevClose ?? entryPrice;

    if (!symbol || !/^[A-Z0-9._-]{1,20}$/.test(symbol)) {
      throw new Error('Invalid ticker symbol for paper trade.');
    }
    if (!Number.isFinite(shares) || shares <= 0) {
      throw new Error('Share quantity must be a positive integer.');
    }
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
      throw new Error('Entry price must be positive.');
    }
    if (prevClose > 0) {
      const { upperCircuit } = computeNepseCircuitLimits(prevClose);
      if (upperCircuit > 0 && entryPrice >= upperCircuit * 0.995) {
        throw new Error(
          `${symbol} is at +10% upper circuit lock (Rs ${upperCircuit.toFixed(1)}). Paper order blocked to prevent unrealistic circuit-lock fills.`
        );
      }
    }

    const buyCost = calcNepseBuyCost(shares, entryPrice, this.data.riskConfig.slippagePct);
    if (buyCost.total > this.data.cashBalanceNpr) {
      throw new Error(
        `Insufficient paper cash balance (need Rs ${Math.round(buyCost.total).toLocaleString()}, available Rs ${Math.round(this.data.cashBalanceNpr).toLocaleString()}).`
      );
    }

    const stateBefore = this.getState(liveStocks);
    if (stateBefore.metrics.dailyLossLimitBreached) {
      throw new Error(
        `Daily loss limit breached (${stateBefore.metrics.dailyRealizedLossPct.toFixed(2)}% >= ${this.data.riskConfig.maxDailyLossPct}%). Capital preservation lock active.`
      );
    }

    const methodMeta = resolveMethodMeta(input.methodId, input.setupType, input.methodLabel);
    const resolvedSl = stopLoss > 0 ? stopLoss : roundToNepseTick(entryPrice * 0.96);

    const position: PaperTradePosition = {
      id: `pt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}-${symbol}`,
      symbol,
      companyName: input.companyName || live?.companyName || symbol,
      sector: input.sector || live?.sector || 'Others',
      setupType: input.setupType || 'Manual',
      confirmationTier: input.confirmationTier || 'Manual',
      methodId: methodMeta.methodId,
      methodLabel: methodMeta.methodLabel,
      openedAt: new Date().toISOString(),
      tradingDate: input.tradingDate || new Date().toISOString().slice(0, 10),
      shares,
      entryPrice,
      execEntryPrice: round2(buyCost.execPrice),
      buyFeesNpr: round2(buyCost.fee),
      totalBuyCostNpr: round2(buyCost.total),
      stopLoss: resolvedSl,
      invalidationLevel: roundToNepseTick(input.invalidationLevel ?? resolvedSl ?? entryPrice * 0.95),
      targets: targets.length > 0 ? targets : [roundToNepseTick(entryPrice * 1.06)],
      notes: (input.notes || '').slice(0, 600),
      tags: Array.isArray(input.tags) ? input.tags.slice(0, 8) : [],
      tPlus2SettleNote: 'Paper T+2 settlement note: long-only equity position subject to NEPSE fees & CGT.',
    };

    this.data.cashBalanceNpr = round2(this.data.cashBalanceNpr - buyCost.total);
    this.data.openPositions.unshift(position);
    this.recordEquitySnapshot(liveStocks);
    this.save();

    return { position, state: this.getState(liveStocks) };
  }

  public executeBatchBuy(
    orders: Array<{
      symbol: string;
      companyName?: string;
      sector?: string;
      shares: number;
      entryPrice: number;
      prevClose?: number;
      stopLoss: number;
      invalidationLevel?: number;
      targets?: number[];
      setupType?: SetupSignalType | 'Manual';
      confirmationTier?: SetupConfirmationTier | 'Manual';
      methodId?: TradeDeskMethodId;
      methodLabel?: string;
      notes?: string;
      tags?: string[];
      tradingDate?: string;
    }>,
    liveStocks: LiveStockQuantum[] = []
  ): {
    executed: PaperTradePosition[];
    skipped: Array<{ symbol: string; reason: string }>;
    state: PaperTradingState;
  } {
    const executed: PaperTradePosition[] = [];
    const skipped: Array<{ symbol: string; reason: string }> = [];
    for (const order of orders) {
      try {
        const res = this.executeBuy(order, liveStocks);
        executed.push(res.position);
      } catch (err) {
        skipped.push({
          symbol: String(order.symbol || '').toUpperCase(),
          reason: err instanceof Error ? err.message : 'Order skipped',
        });
      }
    }
    return {
      executed,
      skipped,
      state: this.getState(liveStocks),
    };
  }

  public closePosition(
    id: string,
    opts: {
      exitPrice?: number;
      exitReason?: PaperTradeClosedEntry['exitReason'];
      lessonNotes?: string;
      tags?: string[];
    },
    liveStocks: LiveStockQuantum[] = []
  ): { closed: PaperTradeClosedEntry; state: PaperTradingState } {
    const idx = this.data.openPositions.findIndex((p) => p.id === id);
    if (idx === -1) {
      throw new Error('Open paper position not found.');
    }
    const pos = this.data.openPositions[idx];
    const live = liveStocks.find((s) => s.symbol === pos.symbol);
    const exitPrice = roundToNepseTick(opts.exitPrice && opts.exitPrice > 0 ? opts.exitPrice : live?.ltp ?? pos.entryPrice);
    const cgtRate = this.data.riskConfig.cgtRatePct / 100;
    const sell = calcNepseSellProceeds(
      pos.shares,
      exitPrice,
      pos.totalBuyCostNpr,
      this.data.riskConfig.slippagePct,
      cgtRate
    );

    const methodMeta = resolveMethodMeta(pos.methodId, pos.setupType, pos.methodLabel);
    const riskPerShare = pos.entryPrice - pos.stopLoss;
    const rMultiple =
      riskPerShare > 0.05 ? round2((exitPrice - pos.entryPrice) / riskPerShare) : null;

    const closed: PaperTradeClosedEntry = {
      id: pos.id,
      symbol: pos.symbol,
      companyName: pos.companyName,
      sector: pos.sector,
      setupType: pos.setupType,
      confirmationTier: pos.confirmationTier,
      methodId: methodMeta.methodId,
      methodLabel: methodMeta.methodLabel,
      openedAt: pos.openedAt,
      closedAt: new Date().toISOString(),
      tradingDate: pos.tradingDate,
      shares: pos.shares,
      entryPrice: pos.entryPrice,
      execEntryPrice: pos.execEntryPrice,
      buyFeesNpr: pos.buyFeesNpr,
      totalBuyCostNpr: pos.totalBuyCostNpr,
      exitPrice,
      execExitPrice: round2(sell.execPrice),
      sellFeesNpr: round2(sell.fee),
      cgtNpr: round2(sell.cgt),
      netReceivableNpr: round2(sell.netReceivable),
      netPnlNpr: round2(sell.netProfit),
      netPnlPct:
        pos.totalBuyCostNpr > 0 ? round2((sell.netProfit / pos.totalBuyCostNpr) * 100) : 0,
      rMultiple,
      exitReason: opts.exitReason || 'Manual Exit',
      notes: pos.notes,
      lessonNotes: (opts.lessonNotes || '').slice(0, 800),
      tags: Array.isArray(opts.tags) ? opts.tags.slice(0, 8) : pos.tags,
    };

    this.data.openPositions.splice(idx, 1);
    this.data.cashBalanceNpr = round2(this.data.cashBalanceNpr + sell.netReceivable);
    this.data.closedTrades.unshift(closed);
    if (this.data.closedTrades.length > 300) this.data.closedTrades.length = 300;
    this.recordEquitySnapshot(liveStocks);
    this.save();

    return { closed, state: this.getState(liveStocks) };
  }

  public updateJournal(
    id: string,
    patch: { notes?: string; lessonNotes?: string; tags?: string[] },
    liveStocks: LiveStockQuantum[] = []
  ): PaperTradingState {
    const openPos = this.data.openPositions.find((p) => p.id === id);
    if (openPos) {
      if (typeof patch.notes === 'string') openPos.notes = patch.notes.slice(0, 600);
      if (Array.isArray(patch.tags)) openPos.tags = patch.tags.slice(0, 8);
      this.save();
      return this.getState(liveStocks);
    }
    const closed = this.data.closedTrades.find((c) => c.id === id);
    if (!closed) {
      throw new Error('Paper trade entry not found.');
    }
    if (typeof patch.notes === 'string') closed.notes = patch.notes.slice(0, 600);
    if (typeof patch.lessonNotes === 'string') closed.lessonNotes = patch.lessonNotes.slice(0, 800);
    if (Array.isArray(patch.tags)) closed.tags = patch.tags.slice(0, 8);
    this.save();
    return this.getState(liveStocks);
  }

  public updatePositionRisk(
    id: string,
    patch: { stopLoss?: number; targets?: number[]; notes?: string },
    liveStocks: LiveStockQuantum[] = []
  ): PaperTradingState {
    const pos = this.data.openPositions.find((p) => p.id === id);
    if (!pos) {
      throw new Error('Open paper position not found.');
    }
    if (typeof patch.stopLoss === 'number' && Number.isFinite(patch.stopLoss) && patch.stopLoss > 0) {
      pos.stopLoss = roundToNepseTick(patch.stopLoss);
    }
    if (Array.isArray(patch.targets) && patch.targets.length > 0) {
      const cleaned = patch.targets.map((t) => roundToNepseTick(Number(t))).filter((t) => t > 0);
      if (cleaned.length > 0) pos.targets = cleaned;
    }
    if (typeof patch.notes === 'string') {
      pos.notes = patch.notes.slice(0, 600);
    }
    this.save();
    return this.getState(liveStocks);
  }

  public evaluateAgainstLive(
    liveStocks: LiveStockQuantum[],
    forceCheck = false
  ): PaperTradeClosedEntry[] {
    if (this.data.openPositions.length === 0 || liveStocks.length === 0) return [];
    if (!forceCheck && !this.data.riskConfig.autoCloseOnSlTp) return [];
    const liveMap = new Map(liveStocks.map((s) => [s.symbol, s]));
    const toClose: Array<{ id: string; price: number; reason: PaperTradeClosedEntry['exitReason'] }> = [];
    for (const pos of this.data.openPositions) {
      const live = liveMap.get(pos.symbol);
      if (!live || live.ltp <= 0) continue;
      if (live.ltp <= pos.stopLoss) {
        toClose.push({ id: pos.id, price: live.ltp, reason: 'Stop-Loss Hit' });
      } else if (pos.targets[0] && live.ltp >= pos.targets[0]) {
        toClose.push({ id: pos.id, price: live.ltp, reason: 'Target Hit' });
      }
    }
    const closed: PaperTradeClosedEntry[] = [];
    for (const item of toClose) {
      const res = this.closePosition(item.id, { exitPrice: item.price, exitReason: item.reason }, liveStocks);
      closed.push(res.closed);
    }
    return closed;
  }

  private recordEquitySnapshot(liveStocks: LiveStockQuantum[]): void {
    const st = this.computeMetrics(liveStocks);
    this.data.equityHistory.push({
      timestamp: new Date().toISOString(),
      equityNpr: st.metrics.totalEquityNpr,
    });
    if (this.data.equityHistory.length > 300) {
      this.data.equityHistory = this.data.equityHistory.slice(-300);
    }
  }

  private computeMetrics(liveStocks: LiveStockQuantum[]): {
    openPositions: PaperTradePosition[];
    metrics: PaperTradingMetrics;
  } {
    const liveMap = new Map(liveStocks.map((s) => [s.symbol, s]));
    const cgtRate = this.data.riskConfig.cgtRatePct / 100;

    let openMarketValue = 0;
    let unrealizedPnl = 0;
    const sectorNpr = new Map<string, number>();
    const stockNpr = new Map<string, number>();

    const enrichedOpen: PaperTradePosition[] = this.data.openPositions.map((pos) => {
      const live = liveMap.get(pos.symbol);
      const ltp = live && live.ltp > 0 ? live.ltp : pos.entryPrice;
      const sellEst = calcNepseSellProceeds(
        pos.shares,
        ltp,
        pos.totalBuyCostNpr,
        this.data.riskConfig.slippagePct,
        cgtRate
      );
      openMarketValue += sellEst.netReceivable;
      unrealizedPnl += sellEst.netProfit;

      sectorNpr.set(pos.sector, (sectorNpr.get(pos.sector) ?? 0) + sellEst.netReceivable);
      stockNpr.set(pos.symbol, (stockNpr.get(pos.symbol) ?? 0) + sellEst.netReceivable);

      let flag: PaperTradePosition['liveAlertFlag'] = null;
      if (ltp <= pos.stopLoss) flag = 'Stop Triggered';
      else if (pos.targets[0] && ltp >= pos.targets[0]) flag = 'Target 1 Reached';
      else if (live?.divergenceType === 'Bearish Distribution Divergence') {
        flag = 'Exit Warning Active';
      }

      const methodMeta = resolveMethodMeta(pos.methodId, pos.setupType, pos.methodLabel);
      const riskPerShare = pos.entryPrice - pos.stopLoss;
      const rMultiple =
        riskPerShare > 0.05 ? round2((ltp - pos.entryPrice) / riskPerShare) : null;

      return {
        ...pos,
        methodId: methodMeta.methodId,
        methodLabel: methodMeta.methodLabel,
        liveLtp: ltp,
        unrealizedNetPnlNpr: round2(sellEst.netProfit),
        unrealizedNetPnlPct:
          pos.totalBuyCostNpr > 0 ? round2((sellEst.netProfit / pos.totalBuyCostNpr) * 100) : 0,
        rMultiple,
        liveAlertFlag: flag,
      };
    });

    const realizedPnl = this.data.closedTrades.reduce((a, b) => a + b.netPnlNpr, 0);
    const totalEquity = round2(this.data.cashBalanceNpr + openMarketValue);
    const startCap = Math.max(1, this.data.startingCapitalNpr);
    const totalReturnPct = round2(((totalEquity - startCap) / startCap) * 100);
    const totalExposurePct = round2((openMarketValue / Math.max(1, totalEquity)) * 100);

    const sectorExposurePct: Record<string, number> = {};
    for (const [sec, val] of sectorNpr.entries()) {
      sectorExposurePct[sec] = round2((val / Math.max(1, totalEquity)) * 100);
    }
    const stockExposurePct: Record<string, number> = {};
    for (const [sym, val] of stockNpr.entries()) {
      stockExposurePct[sym] = round2((val / Math.max(1, totalEquity)) * 100);
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    const todayRealizedPnl = this.data.closedTrades
      .filter((t) => t.closedAt.slice(0, 10) === todayStr)
      .reduce((a, b) => a + b.netPnlNpr, 0);
    const dailyRealizedLossPct =
      todayRealizedPnl < 0 ? round2((Math.abs(todayRealizedPnl) / startCap) * 100) : 0;

    const closed = this.data.closedTrades;
    const wins = closed.filter((c) => c.netPnlNpr > 0);
    const losses = closed.filter((c) => c.netPnlNpr <= 0);
    const winRatePct = closed.length > 0 ? round2((wins.length / closed.length) * 100) : 0;
    const avgWinNpr =
      wins.length > 0 ? round2(wins.reduce((a, b) => a + b.netPnlNpr, 0) / wins.length) : 0;
    const avgLossNpr =
      losses.length > 0
        ? round2(Math.abs(losses.reduce((a, b) => a + b.netPnlNpr, 0) / losses.length))
        : 0;
    const avgWinPct =
      wins.length > 0 ? round2(wins.reduce((a, b) => a + b.netPnlPct, 0) / wins.length) : 0;
    const avgLossPct =
      losses.length > 0
        ? round2(Math.abs(losses.reduce((a, b) => a + b.netPnlPct, 0) / losses.length))
        : 0;
    const grossWins = wins.reduce((a, b) => a + b.netPnlNpr, 0);
    const grossLosses = Math.abs(losses.reduce((a, b) => a + b.netPnlNpr, 0));
    const profitFactor =
      grossLosses > 0 ? round2(grossWins / grossLosses) : grossWins > 0 ? null : 0;
    const expectancyNpr =
      closed.length > 0 ? round2(realizedPnl / closed.length) : 0;

    // Max drawdown across recorded equity history + current equity
    let peak = startCap;
    let maxDd = 0;
    for (const pt of [...this.data.equityHistory, { timestamp: '', equityNpr: totalEquity }]) {
      if (pt.equityNpr > peak) peak = pt.equityNpr;
      const dd = peak > 0 ? ((peak - pt.equityNpr) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
    }

    // Method-by-method leaderboard aggregating Open MTM + Closed Realized Paper Trades
    const methodAccMap = new Map<
      TradeDeskMethodId,
      {
        methodLabel: string;
        openCount: number;
        closedCount: number;
        wins: number;
        losses: number;
        realizedPnlNpr: number;
        unrealizedPnlNpr: number;
        grossWins: number;
        grossLosses: number;
        returnPcts: number[];
        rMultiples: number[];
        bestSymbol: string | null;
        bestPnlNpr: number | null;
        worstSymbol: string | null;
        worstPnlNpr: number | null;
      }
    >();

    const allTrackedMethodIds: TradeDeskMethodId[] = [
      'breakout_momentum',
      'concentrated_volume',
      'smart_deployer',
      'fundamental_breakout',
      'pullback_vwap',
      'qtr_blowup_live',
      'manual',
    ];
    for (const mId of allTrackedMethodIds) {
      methodAccMap.set(mId, {
        methodLabel: TRADE_DESK_METHOD_LABELS[mId],
        openCount: 0,
        closedCount: 0,
        wins: 0,
        losses: 0,
        realizedPnlNpr: 0,
        unrealizedPnlNpr: 0,
        grossWins: 0,
        grossLosses: 0,
        returnPcts: [],
        rMultiples: [],
        bestSymbol: null,
        bestPnlNpr: null,
        worstSymbol: null,
        worstPnlNpr: null,
      });
    }

    for (const pos of enrichedOpen) {
      const mId = pos.methodId ?? 'manual';
      const bucket = methodAccMap.get(mId)!;
      bucket.openCount += 1;
      const pnl = pos.unrealizedNetPnlNpr ?? 0;
      bucket.unrealizedPnlNpr += pnl;
      if (typeof pos.unrealizedNetPnlPct === 'number') bucket.returnPcts.push(pos.unrealizedNetPnlPct);
      if (typeof pos.rMultiple === 'number') bucket.rMultiples.push(pos.rMultiple);
      if (bucket.bestPnlNpr === null || pnl > bucket.bestPnlNpr) {
        bucket.bestPnlNpr = round2(pnl);
        bucket.bestSymbol = pos.symbol;
      }
      if (bucket.worstPnlNpr === null || pnl < bucket.worstPnlNpr) {
        bucket.worstPnlNpr = round2(pnl);
        bucket.worstSymbol = pos.symbol;
      }
    }

    for (const tr of closed) {
      const meta = resolveMethodMeta(tr.methodId, tr.setupType, tr.methodLabel);
      const bucket = methodAccMap.get(meta.methodId)!;
      bucket.closedCount += 1;
      bucket.realizedPnlNpr += tr.netPnlNpr;
      bucket.returnPcts.push(tr.netPnlPct);
      if (typeof tr.rMultiple === 'number') bucket.rMultiples.push(tr.rMultiple);
      if (tr.netPnlNpr > 0) {
        bucket.wins += 1;
        bucket.grossWins += tr.netPnlNpr;
      } else {
        bucket.losses += 1;
        bucket.grossLosses += Math.abs(tr.netPnlNpr);
      }
      if (bucket.bestPnlNpr === null || tr.netPnlNpr > bucket.bestPnlNpr) {
        bucket.bestPnlNpr = round2(tr.netPnlNpr);
        bucket.bestSymbol = tr.symbol;
      }
      if (bucket.worstPnlNpr === null || tr.netPnlNpr < bucket.worstPnlNpr) {
        bucket.worstPnlNpr = round2(tr.netPnlNpr);
        bucket.worstSymbol = tr.symbol;
      }
    }

    const methodPerformance: MethodPerformanceRow[] = Array.from(methodAccMap.entries())
      .map(([methodId, b]) => {
        const totalTrades = b.openCount + b.closedCount;
        const netTotalPnlNpr = round2(b.realizedPnlNpr + b.unrealizedPnlNpr);
        return {
          methodId,
          methodLabel: b.methodLabel,
          totalTrades,
          openCount: b.openCount,
          closedCount: b.closedCount,
          wins: b.wins,
          losses: b.losses,
          winRatePct: b.closedCount > 0 ? round2((b.wins / b.closedCount) * 100) : null,
          realizedPnlNpr: round2(b.realizedPnlNpr),
          unrealizedPnlNpr: round2(b.unrealizedPnlNpr),
          netTotalPnlNpr,
          avgNetReturnPct:
            b.returnPcts.length > 0
              ? round2(b.returnPcts.reduce((s, x) => s + x, 0) / b.returnPcts.length)
              : null,
          profitFactor:
            b.grossLosses > 0
              ? round2(b.grossWins / b.grossLosses)
              : b.grossWins > 0
                ? 99
                : null,
          avgRMultiple:
            b.rMultiples.length > 0
              ? round2(b.rMultiples.reduce((s, x) => s + x, 0) / b.rMultiples.length)
              : null,
          expectancyNpr:
            totalTrades > 0 ? round2(netTotalPnlNpr / totalTrades) : null,
          bestSymbol: b.bestSymbol,
          bestPnlNpr: b.bestPnlNpr,
          worstSymbol: b.worstSymbol,
          worstPnlNpr: b.worstPnlNpr,
        };
      })
      .sort((a, b) => {
        if (b.netTotalPnlNpr !== a.netTotalPnlNpr) return b.netTotalPnlNpr - a.netTotalPnlNpr;
        return b.totalTrades - a.totalTrades;
      });

    const bestWorking = methodPerformance.find((m) => m.totalTrades > 0 && m.netTotalPnlNpr > 0);

    return {
      openPositions: enrichedOpen,
      metrics: {
        startingCapitalNpr: startCap,
        cashBalanceNpr: round2(this.data.cashBalanceNpr),
        openMarketValueNpr: round2(openMarketValue),
        totalEquityNpr: totalEquity,
        realizedPnlNpr: round2(realizedPnl),
        unrealizedPnlNpr: round2(unrealizedPnl),
        totalReturnPct,
        totalExposurePct,
        sectorExposurePct,
        stockExposurePct,
        dailyRealizedLossPct,
        dailyLossLimitBreached: dailyRealizedLossPct >= this.data.riskConfig.maxDailyLossPct,
        totalClosedTrades: closed.length,
        winRatePct,
        avgWinNpr,
        avgLossNpr,
        avgWinPct,
        avgLossPct,
        profitFactor,
        maxDrawdownPct: round2(maxDd),
        expectancyNpr,
        methodPerformance,
        bestWorkingMethodId: bestWorking?.methodId ?? null,
      },
    };
  }

  public getState(liveStocks: LiveStockQuantum[] = []): PaperTradingState {
    const computed = this.computeMetrics(liveStocks);
    return {
      riskConfig: { ...this.data.riskConfig },
      startingCapitalNpr: this.data.startingCapitalNpr,
      cashBalanceNpr: round2(this.data.cashBalanceNpr),
      openPositions: computed.openPositions,
      closedTrades: this.data.closedTrades,
      equityHistory: this.data.equityHistory,
      metrics: computed.metrics,
    };
  }
}
