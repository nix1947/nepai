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
import type {
  ApprovalQueueItem,
  LiveRecommendationItem,
  MultiPortfolioDashboardResponse,
  PaperPortfolioOverview,
  PaperPortfolioProfile,
  PaperPortfolioProfileId,
  RecommendationTabId,
  StockAttributionRow,
} from '../../src/types/tradeDeskIntel.ts';
import {
  LiveTradingRepository,
  type StoredPaperData,
} from '../db/repositories/liveTradingRepository.ts';
import { TradeDeskIntelRepository } from '../db/repositories/tradeDeskIntelRepository.ts';
import type { SqliteDatabase } from '../db/sqliteAdapter.ts';
import type { LiveMarketEngine } from './liveMarketEngine.ts';
import {
  DEFAULT_RISK_CONFIG,
  computeNepseCircuitLimits,
  round2,
  roundToNepseTick,
} from './nepseCostModel.ts';

function defaultStartingCapitalForProfile(id: PaperPortfolioProfileId): number {
  if (id === 'experimental') return 250_000;
  if (id === 'default') return DEFAULT_RISK_CONFIG.accountCapitalNpr;
  return 500_000;
}

function mapTabToMethodId(tabId?: RecommendationTabId): {
  methodId: TradeDeskMethodId;
  methodLabel: string;
} {
  if (
    tabId === 'confirmed_breakouts' ||
    tabId === 'breakout_candidates' ||
    tabId === 'consolidation_breakouts' ||
    tabId === 'accum_explosive' ||
    tabId === 'downtrend_reversal'
  ) {
    return { methodId: 'breakout_momentum', methodLabel: TRADE_DESK_METHOD_LABELS.breakout_momentum };
  }
  if (tabId === 'volume_surge' || tabId === 'floorsheet_intelligence' || tabId === 'early_accumulation') {
    return { methodId: 'concentrated_volume', methodLabel: TRADE_DESK_METHOD_LABELS.concentrated_volume };
  }
  if (tabId === 'fundamentally_strong') {
    return { methodId: 'fundamental_breakout', methodLabel: TRADE_DESK_METHOD_LABELS.fundamental_breakout };
  }
  if (tabId === 'pullback_opportunities') {
    return { methodId: 'pullback_vwap', methodLabel: TRADE_DESK_METHOD_LABELS.pullback_vwap };
  }
  if (tabId === 'top_picks' || tabId === 'momentum_leaders' || tabId === 'nepse_alpha_leaders') {
    return { methodId: 'smart_deployer', methodLabel: TRADE_DESK_METHOD_LABELS.smart_deployer };
  }
  return { methodId: 'manual', methodLabel: TRADE_DESK_METHOD_LABELS.manual };
}

function daysBetweenIso(startIso: string, endIso?: string): number {
  const s = Date.parse(startIso);
  const e = endIso ? Date.parse(endIso) : Date.now();
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return 0;
  return Math.max(0, Math.round(((e - s) / 86_400_000) * 10) / 10);
}

export class MultiPortfolioPaperManager {
  private readonly liveRepo: LiveTradingRepository;
  private readonly intelRepo: TradeDeskIntelRepository;
  private readonly liveEngine: LiveMarketEngine;

  constructor(db: SqliteDatabase, liveEngine: LiveMarketEngine) {
    this.liveRepo = new LiveTradingRepository(db);
    this.intelRepo = new TradeDeskIntelRepository(db);
    this.liveEngine = liveEngine;
    this.ensureAllAccountsSeeded();
  }

  private ensureAllAccountsSeeded(): void {
    if (this.liveRepo.isReadOnly()) return;
    const profiles = this.intelRepo.listPortfolioProfiles();
    for (const p of profiles) {
      if (p.accountId === 'default') continue;
      if (!this.liveRepo.hasPaperAccount(p.accountId)) {
        const cap = defaultStartingCapitalForProfile(p.accountId);
        this.liveRepo.savePaperAccount(
          {
            riskConfig: { ...DEFAULT_RISK_CONFIG, accountCapitalNpr: cap },
            startingCapitalNpr: cap,
            cashBalanceNpr: cap,
            openPositions: [],
            closedTrades: [],
            equityHistory: [{ timestamp: new Date().toISOString(), equityNpr: cap }],
          },
          p.accountId
        );
      }
    }
  }

  private loadRawData(accountId: PaperPortfolioProfileId): StoredPaperData {
    this.ensureAllAccountsSeeded();
    const existing = this.liveRepo.loadPaperAccount(accountId);
    if (existing) return existing;
    const cap = defaultStartingCapitalForProfile(accountId);
    const fresh: StoredPaperData = {
      riskConfig: { ...DEFAULT_RISK_CONFIG, accountCapitalNpr: cap },
      startingCapitalNpr: cap,
      cashBalanceNpr: cap,
      openPositions: [],
      closedTrades: [],
      equityHistory: [{ timestamp: new Date().toISOString(), equityNpr: cap }],
    };
    this.liveRepo.savePaperAccount(fresh, accountId);
    return fresh;
  }

  private computeStateFromRaw(
    data: StoredPaperData,
    liveStocks: LiveStockQuantum[]
  ): PaperTradingState {
    const liveMap = new Map(liveStocks.map((s) => [s.symbol, s]));
    const cgtRate = (data.riskConfig.cgtRatePct || 7.5) / 100;

    let openMarketValue = 0;
    let unrealizedPnl = 0;
    const sectorNpr = new Map<string, number>();
    const stockNpr = new Map<string, number>();

    const enrichedOpen: PaperTradePosition[] = data.openPositions.map((pos) => {
      const live = liveMap.get(pos.symbol);
      const ltp = live && live.ltp > 0 ? live.ltp : pos.entryPrice;
      const sellEst = calcNepseSellProceeds(
        pos.shares,
        ltp,
        pos.totalBuyCostNpr,
        data.riskConfig.slippagePct,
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

      const riskPerShare = pos.entryPrice - pos.stopLoss;
      const rMultiple =
        riskPerShare > 0.05 ? round2((ltp - pos.entryPrice) / riskPerShare) : null;

      return {
        ...pos,
        liveLtp: ltp,
        unrealizedNetPnlNpr: round2(sellEst.netProfit),
        unrealizedNetPnlPct:
          pos.totalBuyCostNpr > 0 ? round2((sellEst.netProfit / pos.totalBuyCostNpr) * 100) : 0,
        rMultiple,
        liveAlertFlag: flag,
      };
    });

    const realizedPnl = data.closedTrades.reduce((a, b) => a + b.netPnlNpr, 0);
    const totalEquity = round2(data.cashBalanceNpr + openMarketValue);
    const startCap = Math.max(1, data.startingCapitalNpr);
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
    const todayRealizedPnl = data.closedTrades
      .filter((t) => t.closedAt.slice(0, 10) === todayStr)
      .reduce((a, b) => a + b.netPnlNpr, 0);
    const dailyRealizedLossPct =
      todayRealizedPnl < 0 ? round2((Math.abs(todayRealizedPnl) / startCap) * 100) : 0;

    const closed = data.closedTrades;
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

    let peak = startCap;
    let maxDd = 0;
    for (const pt of [...data.equityHistory, { timestamp: '', equityNpr: totalEquity }]) {
      if (pt.equityNpr > peak) peak = pt.equityNpr;
      const dd = peak > 0 ? ((peak - pt.equityNpr) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
    }

    const methodIds: TradeDeskMethodId[] = [
      'breakout_momentum',
      'concentrated_volume',
      'smart_deployer',
      'fundamental_breakout',
      'pullback_vwap',
      'qtr_blowup_live',
      'manual',
    ];
    const methodMap = new Map<TradeDeskMethodId, MethodPerformanceRow>();
    for (const mId of methodIds) {
      methodMap.set(mId, {
        methodId: mId,
        methodLabel: TRADE_DESK_METHOD_LABELS[mId],
        totalTrades: 0,
        openCount: 0,
        closedCount: 0,
        wins: 0,
        losses: 0,
        winRatePct: null,
        realizedPnlNpr: 0,
        unrealizedPnlNpr: 0,
        netTotalPnlNpr: 0,
        avgNetReturnPct: null,
        profitFactor: null,
        avgRMultiple: null,
        expectancyNpr: null,
        bestSymbol: null,
        bestPnlNpr: null,
        worstSymbol: null,
        worstPnlNpr: null,
      });
    }

    for (const p of enrichedOpen) {
      const resolvedId = p.methodId ?? 'manual';
      const mId = methodMap.has(resolvedId) ? resolvedId : 'manual';
      const b = methodMap.get(mId)!;
      b.openCount += 1;
      b.totalTrades += 1;
      b.unrealizedPnlNpr = round2(b.unrealizedPnlNpr + (p.unrealizedNetPnlNpr ?? 0));
      b.netTotalPnlNpr = round2(b.realizedPnlNpr + b.unrealizedPnlNpr);
    }
    for (const t of closed) {
      const resolvedId = t.methodId ?? 'manual';
      const mId = methodMap.has(resolvedId) ? resolvedId : 'manual';
      const b = methodMap.get(mId)!;
      b.closedCount += 1;
      b.totalTrades += 1;
      if (t.netPnlNpr > 0) b.wins += 1;
      else b.losses += 1;
      b.realizedPnlNpr = round2(b.realizedPnlNpr + t.netPnlNpr);
      b.netTotalPnlNpr = round2(b.realizedPnlNpr + b.unrealizedPnlNpr);
      b.winRatePct = b.closedCount > 0 ? round2((b.wins / b.closedCount) * 100) : null;
    }

    const methodPerformance = Array.from(methodMap.values()).sort(
      (a, b) => b.netTotalPnlNpr - a.netTotalPnlNpr || b.totalTrades - a.totalTrades
    );
    const bestWorking = methodPerformance.find((m) => m.totalTrades > 0 && m.netTotalPnlNpr > 0);

    const metrics: PaperTradingMetrics = {
      startingCapitalNpr: startCap,
      cashBalanceNpr: round2(data.cashBalanceNpr),
      openMarketValueNpr: round2(openMarketValue),
      totalEquityNpr: totalEquity,
      realizedPnlNpr: round2(realizedPnl),
      unrealizedPnlNpr: round2(unrealizedPnl),
      totalReturnPct,
      totalExposurePct,
      sectorExposurePct,
      stockExposurePct,
      dailyRealizedLossPct,
      dailyLossLimitBreached: dailyRealizedLossPct >= data.riskConfig.maxDailyLossPct,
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
    };

    return {
      riskConfig: { ...data.riskConfig },
      startingCapitalNpr: data.startingCapitalNpr,
      cashBalanceNpr: round2(data.cashBalanceNpr),
      openPositions: enrichedOpen,
      closedTrades: data.closedTrades,
      equityHistory: data.equityHistory,
      metrics,
    };
  }

  public getAccountState(
    accountId: PaperPortfolioProfileId,
    liveStocks: LiveStockQuantum[]
  ): PaperTradingState {
    if (accountId === 'default') {
      return this.liveEngine.paperStore.getState(liveStocks);
    }
    const raw = this.loadRawData(accountId);
    return this.computeStateFromRaw(raw, liveStocks);
  }

  public updateAccountConfig(
    accountId: PaperPortfolioProfileId,
    patch: Partial<RiskManagementConfig> & {
      resetAccount?: boolean;
      autoExecute?: boolean;
      requireApproval?: boolean;
    },
    liveStocks: LiveStockQuantum[]
  ): { profile: PaperPortfolioProfile | null; state: PaperTradingState } {
    const updatedProfile =
      patch.autoExecute !== undefined || patch.requireApproval !== undefined
        ? this.intelRepo.updatePortfolioProfileSettings(accountId, {
            autoExecute: patch.autoExecute,
            requireApproval: patch.requireApproval,
          })
        : this.intelRepo.listPortfolioProfiles().find((p) => p.accountId === accountId) ?? null;

    if (accountId === 'default') {
      const state = this.liveEngine.paperStore.updateConfig(patch, liveStocks);
      this.intelRepo.appendAuditLog({
        accountId,
        eventType: patch.resetAccount ? 'ACCOUNT_RESET' : 'CONFIG_UPDATED',
        summary: patch.resetAccount
          ? `Reset paper account capital to NPR ${state.startingCapitalNpr.toLocaleString()}`
          : `Updated account settings (${updatedProfile?.autoExecute ? 'Auto-Execute ON' : 'Auto-Execute OFF'}).`,
      });
      return { profile: updatedProfile, state };
    }

    const raw = this.loadRawData(accountId);
    if (patch.resetAccount) {
      const nextCap =
        typeof patch.accountCapitalNpr === 'number' && patch.accountCapitalNpr >= 10_000
          ? Math.round(patch.accountCapitalNpr)
          : raw.startingCapitalNpr;
      const resetData: StoredPaperData = {
        riskConfig: { ...raw.riskConfig, ...patch, accountCapitalNpr: nextCap },
        startingCapitalNpr: nextCap,
        cashBalanceNpr: nextCap,
        openPositions: [],
        closedTrades: [],
        equityHistory: [{ timestamp: new Date().toISOString(), equityNpr: nextCap }],
      };
      this.liveRepo.savePaperAccount(resetData, accountId);
      this.intelRepo.appendAuditLog({
        accountId,
        eventType: 'ACCOUNT_RESET',
        summary: `Reset ${accountId} virtual ledger to NPR ${nextCap.toLocaleString()}.`,
      });
      return { profile: updatedProfile, state: this.computeStateFromRaw(resetData, liveStocks) };
    }

    const nextCfg: RiskManagementConfig = {
      ...raw.riskConfig,
      accountCapitalNpr:
        typeof patch.accountCapitalNpr === 'number' && patch.accountCapitalNpr >= 10_000
          ? Math.round(patch.accountCapitalNpr)
          : raw.riskConfig.accountCapitalNpr,
      riskPerTradePct:
        typeof patch.riskPerTradePct === 'number'
          ? Math.max(0.25, Math.min(10, patch.riskPerTradePct))
          : raw.riskConfig.riskPerTradePct,
      maxDailyLossPct:
        typeof patch.maxDailyLossPct === 'number'
          ? Math.max(0.5, Math.min(20, patch.maxDailyLossPct))
          : raw.riskConfig.maxDailyLossPct,
      maxSingleStockPct:
        typeof patch.maxSingleStockPct === 'number'
          ? Math.max(5, Math.min(100, patch.maxSingleStockPct))
          : raw.riskConfig.maxSingleStockPct,
      maxSectorExposurePct:
        typeof patch.maxSectorExposurePct === 'number'
          ? Math.max(10, Math.min(100, patch.maxSectorExposurePct))
          : raw.riskConfig.maxSectorExposurePct,
      maxTotalExposurePct:
        typeof patch.maxTotalExposurePct === 'number'
          ? Math.max(10, Math.min(100, patch.maxTotalExposurePct))
          : raw.riskConfig.maxTotalExposurePct,
      minNetRr:
        typeof patch.minNetRr === 'number'
          ? Math.max(0.5, Math.min(5, patch.minNetRr))
          : raw.riskConfig.minNetRr,
      minTurnoverNpr:
        typeof patch.minTurnoverNpr === 'number'
          ? Math.max(100_000, patch.minTurnoverNpr)
          : raw.riskConfig.minTurnoverNpr,
      slippagePct:
        typeof patch.slippagePct === 'number'
          ? Math.max(0, Math.min(2, patch.slippagePct))
          : raw.riskConfig.slippagePct,
      cgtRatePct: patch.cgtRatePct === 5 || patch.cgtRatePct === 7.5 ? patch.cgtRatePct : raw.riskConfig.cgtRatePct,
      autoCloseOnSlTp:
        typeof patch.autoCloseOnSlTp === 'boolean'
          ? patch.autoCloseOnSlTp
          : raw.riskConfig.autoCloseOnSlTp,
    };

    if (
      raw.openPositions.length === 0 &&
      raw.closedTrades.length === 0 &&
      nextCfg.accountCapitalNpr !== raw.startingCapitalNpr
    ) {
      raw.startingCapitalNpr = nextCfg.accountCapitalNpr;
      raw.cashBalanceNpr = nextCfg.accountCapitalNpr;
      raw.equityHistory = [{ timestamp: new Date().toISOString(), equityNpr: nextCfg.accountCapitalNpr }];
    }
    raw.riskConfig = nextCfg;
    this.liveRepo.savePaperAccount(raw, accountId);

    this.intelRepo.appendAuditLog({
      accountId,
      eventType: 'CONFIG_UPDATED',
      summary: `Updated ${accountId} risk/automation parameters (Auto=${updatedProfile?.autoExecute ?? false}, Approval=${updatedProfile?.requireApproval ?? true}).`,
    });

    return { profile: updatedProfile, state: this.computeStateFromRaw(raw, liveStocks) };
  }

  public executeBuy(
    accountId: PaperPortfolioProfileId,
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
    liveStocks: LiveStockQuantum[],
    opts?: { auditEvent?: string }
  ): { position: PaperTradePosition; state: PaperTradingState } {
    if (accountId === 'default') {
      const res = this.liveEngine.paperStore.executeBuy(input, liveStocks);
      this.intelRepo.appendAuditLog({
        accountId,
        eventType: opts?.auditEvent ?? 'PAPER_BUY',
        symbol: res.position.symbol,
        summary: `Bought ${res.position.shares} ${res.position.symbol} @ NPR ${res.position.entryPrice.toFixed(1)} (SL ${res.position.stopLoss.toFixed(1)}).`,
      });
      return res;
    }

    const raw = this.loadRawData(accountId);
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
      throw new Error('Share quantity must be positive.');
    }
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
      throw new Error('Entry price must be positive.');
    }
    if (prevClose > 0) {
      const { upperCircuit } = computeNepseCircuitLimits(prevClose);
      if (upperCircuit > 0 && entryPrice >= upperCircuit * 0.995) {
        throw new Error(`${symbol} is at +10% upper circuit lock. Paper order blocked.`);
      }
    }

    const buyCost = calcNepseBuyCost(shares, entryPrice, raw.riskConfig.slippagePct);
    if (buyCost.total > raw.cashBalanceNpr) {
      throw new Error(
        `Insufficient cash in ${accountId} (need NPR ${Math.round(buyCost.total).toLocaleString()}, available NPR ${Math.round(raw.cashBalanceNpr).toLocaleString()}).`
      );
    }

    const stateBefore = this.computeStateFromRaw(raw, liveStocks);
    if (stateBefore.metrics.dailyLossLimitBreached) {
      throw new Error(`Daily loss limit breached in ${accountId}.`);
    }

    const methodId = input.methodId ?? 'smart_deployer';
    const methodLabel = input.methodLabel || TRADE_DESK_METHOD_LABELS[methodId] || 'Manual';
    const resolvedSl = stopLoss > 0 ? stopLoss : roundToNepseTick(entryPrice * 0.96);

    const position: PaperTradePosition = {
      id: `pt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}-${symbol}`,
      symbol,
      companyName: input.companyName || live?.companyName || symbol,
      sector: input.sector || live?.sector || 'Others',
      setupType: input.setupType || 'Manual',
      confirmationTier: input.confirmationTier || 'Manual',
      methodId,
      methodLabel,
      openedAt: new Date().toISOString(),
      tradingDate: input.tradingDate || new Date().toISOString().slice(0, 10),
      shares,
      entryPrice,
      execEntryPrice: round2(buyCost.execPrice),
      buyFeesNpr: round2(buyCost.fee),
      totalBuyCostNpr: round2(buyCost.total),
      stopLoss: resolvedSl,
      invalidationLevel: roundToNepseTick(input.invalidationLevel ?? resolvedSl),
      targets: targets.length > 0 ? targets : [roundToNepseTick(entryPrice * 1.06)],
      notes: (input.notes || '').slice(0, 600),
      tags: Array.isArray(input.tags) ? input.tags.slice(0, 8) : [],
      tPlus2SettleNote: 'Virtual T+2 paper position with full NEPSE brokerage, SEBON, DP & CGT.',
    };

    raw.cashBalanceNpr = round2(raw.cashBalanceNpr - buyCost.total);
    raw.openPositions.unshift(position);
    const updatedState = this.computeStateFromRaw(raw, liveStocks);
    raw.equityHistory.push({
      timestamp: new Date().toISOString(),
      equityNpr: updatedState.metrics.totalEquityNpr,
    });
    if (raw.equityHistory.length > 300) raw.equityHistory = raw.equityHistory.slice(-300);

    this.liveRepo.savePaperAccount(raw, accountId);
    this.intelRepo.appendAuditLog({
      accountId,
      eventType: opts?.auditEvent ?? 'PAPER_BUY',
      symbol,
      summary: `Bought ${shares} ${symbol} @ NPR ${entryPrice.toFixed(1)} (cost NPR ${Math.round(buyCost.total).toLocaleString()}, SL ${resolvedSl.toFixed(1)}).`,
    });

    return { position, state: this.computeStateFromRaw(raw, liveStocks) };
  }

  public closePosition(
    accountId: PaperPortfolioProfileId,
    posId: string,
    opts: {
      exitPrice?: number;
      exitReason?: PaperTradeClosedEntry['exitReason'];
      lessonNotes?: string;
    },
    liveStocks: LiveStockQuantum[]
  ): { closed: PaperTradeClosedEntry; state: PaperTradingState } {
    if (accountId === 'default') {
      const res = this.liveEngine.paperStore.closePosition(posId, opts, liveStocks);
      this.intelRepo.appendAuditLog({
        accountId,
        eventType: 'PAPER_SELL',
        symbol: res.closed.symbol,
        summary: `Closed ${res.closed.shares} ${res.closed.symbol} @ NPR ${res.closed.exitPrice.toFixed(1)} (Net ${res.closed.netPnlNpr >= 0 ? '+' : ''}NPR ${Math.round(res.closed.netPnlNpr).toLocaleString()}).`,
      });
      return res;
    }

    const raw = this.loadRawData(accountId);
    const idx = raw.openPositions.findIndex((p) => p.id === posId);
    if (idx === -1) {
      throw new Error(`Open paper position ${posId} not found in ${accountId}.`);
    }
    const pos = raw.openPositions[idx];
    const live = liveStocks.find((s) => s.symbol === pos.symbol);
    const exitPrice = roundToNepseTick(
      opts.exitPrice && opts.exitPrice > 0 ? opts.exitPrice : live?.ltp ?? pos.entryPrice
    );
    const cgtRate = (raw.riskConfig.cgtRatePct || 7.5) / 100;
    const sell = calcNepseSellProceeds(
      pos.shares,
      exitPrice,
      pos.totalBuyCostNpr,
      raw.riskConfig.slippagePct,
      cgtRate
    );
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
      methodId: pos.methodId,
      methodLabel: pos.methodLabel,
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
      tags: pos.tags,
    };

    raw.openPositions.splice(idx, 1);
    raw.cashBalanceNpr = round2(raw.cashBalanceNpr + sell.netReceivable);
    raw.closedTrades.unshift(closed);
    if (raw.closedTrades.length > 300) raw.closedTrades.length = 300;
    const nextState = this.computeStateFromRaw(raw, liveStocks);
    raw.equityHistory.push({
      timestamp: new Date().toISOString(),
      equityNpr: nextState.metrics.totalEquityNpr,
    });
    if (raw.equityHistory.length > 300) raw.equityHistory = raw.equityHistory.slice(-300);

    this.liveRepo.savePaperAccount(raw, accountId);
    this.intelRepo.appendAuditLog({
      accountId,
      eventType: 'PAPER_SELL',
      symbol: closed.symbol,
      summary: `Closed ${closed.shares} ${closed.symbol} @ NPR ${exitPrice.toFixed(1)} (${closed.exitReason}, Net ${closed.netPnlNpr >= 0 ? '+' : ''}NPR ${Math.round(closed.netPnlNpr).toLocaleString()}).`,
    });
    return { closed, state: this.computeStateFromRaw(raw, liveStocks) };
  }

  public stageRecommendation(params: {
    accountId: PaperPortfolioProfileId;
    rec: LiveRecommendationItem;
    tabId?: RecommendationTabId;
  }): ApprovalQueueItem {
    const tabId = params.tabId ?? params.rec.primaryTab;
    const shares = Math.max(10, Math.round((params.rec.tradePlan.suggestedShares || 10) / 10) * 10);
    const queued = this.intelRepo.enqueueApprovalItem({
      accountId: params.accountId,
      symbol: params.rec.symbol,
      companyName: params.rec.companyName,
      sector: params.rec.sector,
      tabId,
      signalSnapshotId: `sig_${params.rec.latestDataTimestamp.slice(0, 10)}_${tabId}_${params.rec.symbol}`,
      shares,
      entryPrice: params.rec.tradePlan.idealEntry || params.rec.ltp,
      stopLoss: params.rec.tradePlan.stopLoss,
      target1: params.rec.tradePlan.target1,
      target2: params.rec.tradePlan.target2,
      consolidatedScore: params.rec.scores.consolidatedOpportunityScore,
      rationale: params.rec.explanation,
    });
    this.intelRepo.appendAuditLog({
      accountId: params.accountId,
      eventType: 'SIGNAL_STAGED',
      symbol: params.rec.symbol,
      summary: `Staged ${shares} ${params.rec.symbol} (${tabId}, Score ${params.rec.scores.consolidatedOpportunityScore}) to manual approval queue.`,
    });
    return queued;
  }

  public approveQueueItem(
    queueId: string,
    decisionNote: string | undefined,
    liveStocks: LiveStockQuantum[]
  ): { item: ApprovalQueueItem; position: PaperTradePosition } {
    const item = this.intelRepo.getApprovalItem(queueId);
    if (!item) throw new Error('Approval queue entry not found.');
    if (item.status !== 'PENDING') {
      throw new Error(`Queue item already ${item.status}.`);
    }
    const methodMeta = mapTabToMethodId(item.tabId);
    const execRes = this.executeBuy(
      item.accountId,
      {
        symbol: item.symbol,
        companyName: item.companyName,
        sector: item.sector,
        shares: item.shares,
        entryPrice: item.entryPrice,
        stopLoss: item.stopLoss,
        targets: [item.target1, item.target2],
        methodId: methodMeta.methodId,
        methodLabel: methodMeta.methodLabel,
        notes: `[Approved Queue ${item.tabId}] ${item.rationale}`,
        tags: [item.tabId, 'Manual Approval'],
      },
      liveStocks,
      { auditEvent: 'QUEUE_APPROVED_BUY' }
    );
    this.intelRepo.markApprovalDecision(queueId, 'APPROVED', decisionNote || 'Approved by trader');
    const tradingDate = new Date().toISOString().slice(0, 10);
    this.intelRepo.markSignalsActionBySymbol(item.symbol, tradingDate, 'APPROVED', item.accountId);
    return {
      item: { ...item, status: 'APPROVED', decidedAt: new Date().toISOString(), decisionNote: decisionNote || 'Approved' },
      position: execRes.position,
    };
  }

  public rejectQueueItem(queueId: string, decisionNote?: string): ApprovalQueueItem {
    const item = this.intelRepo.getApprovalItem(queueId);
    if (!item) throw new Error('Approval queue entry not found.');
    if (item.status !== 'PENDING') {
      throw new Error(`Queue item already ${item.status}.`);
    }
    this.intelRepo.markApprovalDecision(queueId, 'REJECTED', decisionNote || 'Rejected by trader');
    this.intelRepo.markSignalsActionBySymbol(
      item.symbol,
      new Date().toISOString().slice(0, 10),
      'REJECTED',
      item.accountId
    );
    this.intelRepo.appendAuditLog({
      accountId: item.accountId,
      eventType: 'QUEUE_REJECTED',
      symbol: item.symbol,
      summary: `Rejected ${item.symbol} setup (${item.tabId})${decisionNote ? `: ${decisionNote}` : ''}.`,
    });
    return {
      ...item,
      status: 'REJECTED',
      decidedAt: new Date().toISOString(),
      decisionNote: decisionNote || 'Rejected by trader',
    };
  }

  public autoExecuteTopSignals(params: {
    recommendations: LiveRecommendationItem[];
    liveStocks: LiveStockQuantum[];
    maxNewTrades?: number;
    tradingDate?: string;
  }): {
    executed: Array<{ accountId: PaperPortfolioProfileId; symbol: string; shares: number; entryPrice: number }>;
    skipped: Array<{ accountId: PaperPortfolioProfileId; symbol: string; reason: string }>;
  } {
    const maxTrades = Math.max(1, Math.min(5, Math.round(params.maxNewTrades ?? 3)));
    const profiles = this.intelRepo.listPortfolioProfiles().filter((p) => p.autoExecute);
    const executed: Array<{ accountId: PaperPortfolioProfileId; symbol: string; shares: number; entryPrice: number }> = [];
    const skipped: Array<{ accountId: PaperPortfolioProfileId; symbol: string; reason: string }> = [];

    for (const profile of profiles) {
      const state = this.getAccountState(profile.accountId, params.liveStocks);
      const openSymbols = new Set(state.openPositions.map((p) => p.symbol.toUpperCase()));
      const candidates = params.recommendations
        .filter((r) => {
          if (r.scores.consolidatedOpportunityScore < 70) return false;
          if ((r.tradePlan.netAfterCostRr ?? 0) < state.riskConfig.minNetRr) return false;
          if (openSymbols.has(r.symbol.toUpperCase())) return false;
          if (r.breakoutClassification === 'Failed Breakout' || r.breakoutClassification === 'Distribution Warning') {
            return false;
          }
          if (profile.targetTabs.length === 0) return true;
          return r.matchingTabs.some((t) => profile.targetTabs.includes(t));
        })
        .slice(0, maxTrades);

      for (const rec of candidates) {
        const shares = Math.max(10, Math.floor((rec.tradePlan.suggestedShares || 10) / 10) * 10);
        const methodMeta = mapTabToMethodId(rec.primaryTab);
        try {
          const res = this.executeBuy(
            profile.accountId,
            {
              symbol: rec.symbol,
              companyName: rec.companyName,
              sector: rec.sector,
              shares,
              entryPrice: rec.tradePlan.idealEntry || rec.ltp,
              prevClose: rec.prevClose,
              stopLoss: rec.tradePlan.stopLoss,
              targets: [rec.tradePlan.target1, rec.tradePlan.target2],
              methodId: methodMeta.methodId,
              methodLabel: methodMeta.methodLabel,
              notes: `[Auto-Signal Score ${rec.scores.consolidatedOpportunityScore}] ${rec.explanation}`,
              tags: ['Auto-Executed', rec.primaryTab],
              tradingDate: params.tradingDate,
            },
            params.liveStocks,
            { auditEvent: 'AUTO_SIGNAL_EXECUTE' }
          );
          openSymbols.add(rec.symbol.toUpperCase());
          this.intelRepo.markSignalsActionBySymbol(
            rec.symbol,
            params.tradingDate || new Date().toISOString().slice(0, 10),
            'AUTO_TRADED',
            profile.accountId
          );
          executed.push({
            accountId: profile.accountId,
            symbol: res.position.symbol,
            shares: res.position.shares,
            entryPrice: res.position.entryPrice,
          });
        } catch (err) {
          skipped.push({
            accountId: profile.accountId,
            symbol: rec.symbol,
            reason: err instanceof Error ? err.message : 'Auto-execution guardrail blocked',
          });
        }
      }
    }

    return { executed, skipped };
  }

  private buildStockAttribution(state: PaperTradingState): {
    stockAttribution: StockAttributionRow[];
    avgHoldingDays: number | null;
  } {
    const bySym = new Map<
      string,
      {
        tradesCount: number;
        openShares: number;
        realizedPnlNpr: number;
        unrealizedPnlNpr: number;
        wins: number;
        losses: number;
        holdingDays: number[];
      }
    >();

    const holdingSamples: number[] = [];

    for (const p of state.openPositions) {
      const b = bySym.get(p.symbol) ?? {
        tradesCount: 0,
        openShares: 0,
        realizedPnlNpr: 0,
        unrealizedPnlNpr: 0,
        wins: 0,
        losses: 0,
        holdingDays: [],
      };
      b.tradesCount += 1;
      b.openShares += p.shares;
      b.unrealizedPnlNpr += p.unrealizedNetPnlNpr ?? 0;
      const hd = daysBetweenIso(p.openedAt);
      b.holdingDays.push(hd);
      holdingSamples.push(hd);
      bySym.set(p.symbol, b);
    }

    for (const c of state.closedTrades) {
      const b = bySym.get(c.symbol) ?? {
        tradesCount: 0,
        openShares: 0,
        realizedPnlNpr: 0,
        unrealizedPnlNpr: 0,
        wins: 0,
        losses: 0,
        holdingDays: [],
      };
      b.tradesCount += 1;
      b.realizedPnlNpr += c.netPnlNpr;
      if (c.netPnlNpr > 0) b.wins += 1;
      else b.losses += 1;
      const hd = daysBetweenIso(c.openedAt, c.closedAt);
      b.holdingDays.push(hd);
      holdingSamples.push(hd);
      bySym.set(c.symbol, b);
    }

    const stockAttribution: StockAttributionRow[] = Array.from(bySym.entries())
      .map(([symbol, b]) => ({
        symbol,
        tradesCount: b.tradesCount,
        openShares: b.openShares,
        realizedPnlNpr: round2(b.realizedPnlNpr),
        unrealizedPnlNpr: round2(b.unrealizedPnlNpr),
        netTotalPnlNpr: round2(b.realizedPnlNpr + b.unrealizedPnlNpr),
        wins: b.wins,
        losses: b.losses,
        avgHoldingDays:
          b.holdingDays.length > 0
            ? round2(b.holdingDays.reduce((x, y) => x + y, 0) / b.holdingDays.length)
            : null,
      }))
      .sort((a, b) => b.netTotalPnlNpr - a.netTotalPnlNpr);

    const avgHoldingDays =
      holdingSamples.length > 0
        ? round2(holdingSamples.reduce((a, b) => a + b, 0) / holdingSamples.length)
        : null;

    return { stockAttribution, avgHoldingDays };
  }

  public getDashboard(
    activeAccountId: PaperPortfolioProfileId,
    liveStocks: LiveStockQuantum[]
  ): MultiPortfolioDashboardResponse {
    const profiles = this.intelRepo.listPortfolioProfiles();
    const pendingAll = this.intelRepo.listApprovalQueue('ALL', 'ALL');

    const portfolios: PaperPortfolioOverview[] = profiles.map((profile) => {
      const state = this.getAccountState(profile.accountId, liveStocks);
      const { stockAttribution, avgHoldingDays } = this.buildStockAttribution(state);
      const pendingApprovalCount = pendingAll.filter(
        (q) => q.accountId === profile.accountId && q.status === 'PENDING'
      ).length;

      return {
        profile,
        startingCapitalNpr: state.startingCapitalNpr,
        cashBalanceNpr: state.cashBalanceNpr,
        openMarketValueNpr: state.metrics.openMarketValueNpr,
        totalEquityNpr: state.metrics.totalEquityNpr,
        realizedPnlNpr: state.metrics.realizedPnlNpr,
        unrealizedPnlNpr: state.metrics.unrealizedPnlNpr,
        totalReturnPct: state.metrics.totalReturnPct,
        maxDrawdownPct: state.metrics.maxDrawdownPct,
        winRatePct: state.metrics.winRatePct,
        closedCount: state.closedTrades.length,
        openCount: state.openPositions.length,
        profitFactor: state.metrics.profitFactor,
        expectancyNpr: state.metrics.expectancyNpr,
        avgHoldingDays,
        pendingApprovalCount,
        stockAttribution,
      };
    });

    return {
      generatedAt: new Date().toISOString(),
      activeAccountId,
      portfolios,
      approvalQueue: pendingAll,
      auditLogs: this.intelRepo.listAuditLogs('ALL', 80),
    };
  }
}
