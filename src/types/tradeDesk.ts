export type TradeDeskMethodId =
  | 'breakout_momentum'
  | 'smart_deployer'
  | 'fundamental_breakout'
  | 'pullback_vwap'
  | 'qtr_blowup_live'
  | 'manual';

export const TRADE_DESK_METHOD_LABELS: Record<TradeDeskMethodId, string> = {
  breakout_momentum: 'Volume Breakout & Momentum',
  smart_deployer: 'Smart Capital Deployer',
  fundamental_breakout: 'Undervalued + Breakout Gem',
  pullback_vwap: 'Uptrend VWAP / EMA Pullback',
  qtr_blowup_live: 'Qtr Blow-Up + Live Flow',
  manual: 'Manual / Custom Plan',
};

export type DeployGoalMode =
  | 'balanced'
  | 'breakout_momentum'
  | 'undervalued'
  | 'blowup_qtr'
  | 'fd_yield';

export interface TradeDeskPillarBreakdown {
  liveMomentumPts: number; // 0..25
  breakoutVolumePts: number; // 0..25
  technicalPts: number; // 0..25
  fundamentalPts: number; // 0..25
}

export interface TradeDeskRecommendation {
  symbol: string;
  companyName: string;
  sector: string;
  methodId: TradeDeskMethodId;
  methodLabel: string;
  setupLabel: string;
  confluenceScore: number; // 0..100
  pillars: TradeDeskPillarBreakdown;
  live: {
    ltp: number;
    prevClose: number;
    changePct: number;
    open: number;
    high: number;
    low: number;
    volume: number;
    turnoverCr: number;
    transactions: number;
    vwap: number | null;
    vwapSpreadPct: number | null;
    closePosPct: number;
    rvolN: number;
    rtoN: number;
    rvol1d: number;
    compositeOpportunityScore: number;
    directionalPressureScore: number;
    breakoutStage: string;
    nearCircuitLock: boolean;
    distToUpperCircuitPct: number;
    divergenceType: string;
  };
  historyN: {
    lookbackDays: number;
    samples: number;
    prevNDayHigh: number | null;
    prevNDayLow: number | null;
    avgNDayTurnoverCr: number;
    returnNDaysPct: number | null;
    upDaysCount: number;
    winDayPct: number | null;
    breakoutCleared: boolean;
    distToNHighPct: number | null;
    vcpTightnessNote: string | null;
  };
  technical: {
    rsi14: number | null;
    macdHist: number | null;
    ema20: number | null;
    ema50: number | null;
    atr14: number | null;
    atrPct: number | null;
    aboveEma20: boolean;
    emaAligned: boolean;
    nearestSupport: number | null;
    nearestResistance: number | null;
    trendState: string;
  };
  fundamental: {
    hasData: boolean;
    masterScore: number;
    overallScore: number;
    verdict: string;
    marginOfSafetyPct: number | null;
    compositeFairValue: number | null;
    pe: number | null;
    roePct: number | null;
    epsYoyPct: number | null;
    epsVsQ4Avg3yPct: number | null;
    fdSpreadPct: number | null;
    comingQuarterDirection: string;
    comingQuarterScore: number | null;
    creditRatingLabel: string | null;
    lockInOverhangFlag: boolean;
    regulatoryStanding: string;
  };
  floorSheetEdge: {
    nas: number | null;
    bsi: number | null;
    netTop5FlowCr: number | null;
    tradingDate: string | null;
  };
  plan: {
    entryZoneLow: number;
    entryZoneHigh: number;
    idealEntry: number;
    stopLoss: number;
    target1: number;
    target2: number;
    netRr: number | null;
    suggestedShares: number;
    allocatedCapitalNpr: number;
    buyFeeNpr: number;
    weightPct: number;
    expectedProfitAtT1Npr: number;
    maxRiskAtSlNpr: number;
  };
  reasons: string[];
  riskNotes: string[];
}

export interface MethodPerformanceRow {
  methodId: TradeDeskMethodId;
  methodLabel: string;
  totalTrades: number;
  openCount: number;
  closedCount: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  realizedPnlNpr: number;
  unrealizedPnlNpr: number;
  netTotalPnlNpr: number;
  avgNetReturnPct: number | null;
  profitFactor: number | null;
  avgRMultiple: number | null;
  expectancyNpr: number | null;
  bestSymbol: string | null;
  bestPnlNpr: number | null;
  worstSymbol: string | null;
  worstPnlNpr: number | null;
}

export interface TradeDeskResponse {
  generatedAt: string;
  tradingDate: string;
  dataMode: string;
  lookbackDays: number;
  deployBudgetNpr: number;
  deployGoal: DeployGoalMode;
  marketRegime: {
    label: 'Risk-On / Breakout Favorable' | 'Selective Rotation' | 'Defensive / Capital Preservation';
    nepseIndexValue: number | null;
    nepseChangePct: number | null;
    advancers: number;
    decliners: number;
    unchanged: number;
    totalTurnoverCr: number;
    topSectors: Array<{
      sector: string;
      avgChangePct: number;
      turnoverSharePct: number;
      rotationPhase: string;
    }>;
  };
  todaysTradingScripts: TradeDeskRecommendation[];
  smartDeployerBasket: TradeDeskRecommendation[];
  deployerSummary: {
    totalAllocatedNpr: number;
    cashReserveNpr: number;
    avgConfluenceScore: number;
    avgNetRr: number | null;
    avgMosPct: number | null;
    expectedBasketProfitT1Npr: number;
    maxBasketRiskSlNpr: number;
    sectorsCount: number;
  };
  methodBreakdowns: Record<Exclude<TradeDeskMethodId, 'manual'>, TradeDeskRecommendation[]>;
  limitations: string[];
}
