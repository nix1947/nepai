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
import type { IntradayStore } from './intradayStore.ts';
import {
  DEFAULT_RISK_CONFIG,
  computeNepseCircuitLimits,
  round2,
  roundToNepseTick,
} from './nepseCostModel.ts';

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
      const fp = this.intradayStore.safeResolve('paper-trading.json');
      if (fs.existsSync(fp)) {
        const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as Partial<PersistedPaperData>;
        const startCap =
          typeof parsed.startingCapitalNpr === 'number' && parsed.startingCapitalNpr > 0
            ? parsed.startingCapitalNpr
            : DEFAULT_RISK_CONFIG.accountCapitalNpr;
        return {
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
      const fp = this.intradayStore.safeResolve('paper-trading.json');
      fs.writeFileSync(fp, JSON.stringify(this.data, null, 2), 'utf8');
    } catch {
      // ignore disk write issues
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

    const position: PaperTradePosition = {
      id: `pt-${Date.now()}-${symbol}`,
      symbol,
      companyName: input.companyName || live?.companyName || symbol,
      sector: input.sector || live?.sector || 'Others',
      setupType: input.setupType || 'Manual',
      confirmationTier: input.confirmationTier || 'Manual',
      openedAt: new Date().toISOString(),
      tradingDate: input.tradingDate || new Date().toISOString().slice(0, 10),
      shares,
      entryPrice,
      execEntryPrice: round2(buyCost.execPrice),
      buyFeesNpr: round2(buyCost.fee),
      totalBuyCostNpr: round2(buyCost.total),
      stopLoss: stopLoss > 0 ? stopLoss : roundToNepseTick(entryPrice * 0.96),
      invalidationLevel: roundToNepseTick(input.invalidationLevel ?? stopLoss ?? entryPrice * 0.95),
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

    const closed: PaperTradeClosedEntry = {
      id: pos.id,
      symbol: pos.symbol,
      companyName: pos.companyName,
      sector: pos.sector,
      setupType: pos.setupType,
      confirmationTier: pos.confirmationTier,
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

  public evaluateAgainstLive(liveStocks: LiveStockQuantum[]): void {
    if (this.data.openPositions.length === 0 || liveStocks.length === 0) return;
    if (!this.data.riskConfig.autoCloseOnSlTp) return;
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
    for (const item of toClose) {
      this.closePosition(item.id, { exitPrice: item.price, exitReason: item.reason }, liveStocks);
    }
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

      return {
        ...pos,
        liveLtp: ltp,
        unrealizedNetPnlNpr: round2(sellEst.netProfit),
        unrealizedNetPnlPct:
          pos.totalBuyCostNpr > 0 ? round2((sellEst.netProfit / pos.totalBuyCostNpr) * 100) : 0,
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
