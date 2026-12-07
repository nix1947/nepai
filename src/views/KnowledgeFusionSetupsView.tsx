import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Crosshair,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import type {
  KnowledgeFusionRadarResponse,
  KnowledgeFusionSetupArchetype,
  KnowledgeFusionSetupCard,
} from '../types/phase5';
import { calcNepseBuyCost, calcNepseSellProceeds, solvePriceForNetProceeds } from '../utils/nepseFees';

interface KnowledgeFusionSetupsViewProps {
  equityOnly: boolean;
  onInspectSymbol: (symbol: string) => void;
  onInspectInScreener: (symbol: string) => void;
  onInspectFloorSheet: (symbol: string) => void;
}

const ARCHETYPES: Array<{ id: 'All' | KnowledgeFusionSetupArchetype; label: string }> = [
  { id: 'All', label: 'All Alpha Setups' },
  { id: 'Multi-Day Institutional Campaign', label: 'Multi-Day Campaign' },
  { id: 'Stealth Whale Absorption', label: 'Stealth Whale' },
  { id: 'Broker Flip & Volatility Squeeze', label: 'Broker Squeeze' },
  { id: 'BFI Credit Turnaround', label: 'BFI Credit' },
  { id: 'Causal Event Drift', label: 'Event Drift' },
  { id: 'Core Inflection & Discount Re-Rating', label: 'Core & Value' },
];

interface PositionTicket {
  shares: number;
  totalBuyCost: number;
  breakevenPrice: number;
  maxLossNpr: number;
  netProfitT1Npr: number;
  netProfitT2Npr: number;
  capitalExposurePct: number;
}

function computeBoardLotTicket(
  card: KnowledgeFusionSetupCard,
  capitalNpr: number,
  riskPct: number
): PositionTicket | null {
  const plan = card.tradePlan;
  if (plan.direction !== 'long' || plan.entryMid <= 0 || plan.stopLoss <= 0) return null;

  const riskBudget = Math.max(1000, capitalNpr * (riskPct / 100));
  const riskPerShare = Math.max(1, plan.entryMid - plan.stopLoss);
  const riskShares = Math.floor(riskBudget / riskPerShare);
  const maxSinglePositionNpr = capitalNpr * 0.25;
  const capShares = Math.floor(maxSinglePositionNpr / (plan.entryMid * 1.006));

  const rawShares = Math.max(10, Math.min(riskShares, capShares));
  const shares = Math.max(10, Math.floor(rawShares / 10) * 10);

  const buy = calcNepseBuyCost(shares, plan.entryMid, 0.15);
  const stopSell = calcNepseSellProceeds(shares, plan.stopLoss, buy.total, 0.15, 0.075);
  const t1Sell = calcNepseSellProceeds(shares, plan.target1, buy.total, 0.15, 0.075);
  const t2Sell = calcNepseSellProceeds(shares, plan.target2, buy.total, 0.15, 0.075);
  const breakeven = Math.round(solvePriceForNetProceeds(shares, buy.total, 0.075, buy.total) * 10) / 10;

  return {
    shares,
    totalBuyCost: Math.round(buy.total),
    breakevenPrice: breakeven,
    maxLossNpr: Math.round(Math.max(0, -stopSell.netProfit)),
    netProfitT1Npr: Math.round(t1Sell.netProfit),
    netProfitT2Npr: Math.round(t2Sell.netProfit),
    capitalExposurePct: Math.round((buy.total / Math.max(1, capitalNpr)) * 1000) / 10,
  };
}

export const KnowledgeFusionSetupsView: React.FC<KnowledgeFusionSetupsViewProps> = ({
  equityOnly,
  onInspectSymbol,
  onInspectInScreener,
  onInspectFloorSheet,
}) => {
  const [data, setData] = useState<KnowledgeFusionRadarResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedArchetype, setSelectedArchetype] = useState<'All' | KnowledgeFusionSetupArchetype>('All');
  const [search, setSearch] = useState<string>('');
  const [minRr, setMinRr] = useState<number>(1.5);
  const [showTrapsOnly, setShowTrapsOnly] = useState<boolean>(false);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [capitalNpr, setCapitalNpr] = useState<number>(500_000);
  const [riskPerTradePct, setRiskPerTradePct] = useState<number>(1.5);
  const [paperOrderState, setPaperOrderState] = useState<
    Record<string, { status: 'submitting' | 'deployed' | 'error'; message?: string }>
  >({});

  const deployToPaperDesk = useCallback(
    async (card: KnowledgeFusionSetupCard, ticket: PositionTicket) => {
      setPaperOrderState((prev) => ({
        ...prev,
        [card.setupId]: { status: 'submitting' },
      }));

      const setupType =
        card.archetype === 'Multi-Day Institutional Campaign' ||
        card.archetype === 'Broker Flip & Volatility Squeeze'
          ? 'Early Breakout'
          : 'Pullback Opportunity';
      const confirmationTier = card.actionBias === 'High-Conviction Setup' ? 'Confirmed' : 'Early Warning';

      try {
        const res = await fetch('/api/live/paper/buy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: card.symbol,
            companyName: card.companyName,
            sector: card.sector,
            shares: ticket.shares,
            entryPrice: card.tradePlan.entryMid,
            stopLoss: card.tradePlan.stopLoss,
            invalidationLevel: card.tradePlan.stopLoss,
            targets: [card.tradePlan.target1, card.tradePlan.target2],
            setupType,
            confirmationTier,
            notes: `[Knowledge-Fusion · ${card.archetype}] ${card.tradePlan.executionTrigger}`,
            tags: ['Knowledge-Fusion', card.archetype],
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(body.error || `HTTP ${res.status}`);
        }
        setPaperOrderState((prev) => ({
          ...prev,
          [card.setupId]: {
            status: 'deployed',
            message: `Paper order deployed (${ticket.shares} sh @ Rs ${card.tradePlan.entryMid.toFixed(1)})`,
          },
        }));
      } catch (err) {
        setPaperOrderState((prev) => ({
          ...prev,
          [card.setupId]: {
            status: 'error',
            message: err instanceof Error ? err.message : 'Paper trade failed',
          },
        }));
      }
    },
    []
  );

  const loadSetups = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/phase5/alpha-setups?equityOnly=${equityOnly ? 'true' : 'false'}&limit=60`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const json: KnowledgeFusionRadarResponse = await res.json();
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Knowledge Alpha Setups');
    } finally {
      setLoading(false);
    }
  }, [equityOnly]);

  useEffect(() => {
    void loadSetups();
  }, [loadSetups]);

  const toggleExpand = (setupId: string) => {
    setExpandedCards((prev) => ({ ...prev, [setupId]: !prev[setupId] }));
  };

  const filteredSetups = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.setups.filter((s) => {
      if (selectedArchetype !== 'All' && s.archetype !== selectedArchetype) return false;
      if (s.tradePlan.afterCostRrT2 < minRr) return false;
      if (
        q &&
        !s.symbol.toLowerCase().includes(q) &&
        !s.companyName.toLowerCase().includes(q) &&
        !s.sector.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [data, selectedArchetype, minRr, search]);

  const filteredTraps = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.trapGuards.filter(
      (s) =>
        !q ||
        s.symbol.toLowerCase().includes(q) ||
        s.companyName.toLowerCase().includes(q) ||
        s.sector.toLowerCase().includes(q)
    );
  }, [data, search]);

  const renderPriceLadder = (card: KnowledgeFusionSetupCard) => {
    const plan = card.tradePlan;
    const minP = Math.min(plan.stopLoss, plan.target2, card.priceStructureContext.support60) * 0.99;
    const maxP = Math.max(plan.target2, plan.stopLoss, card.priceStructureContext.resistance60) * 1.01;
    const span = Math.max(1, maxP - minP);
    const toPct = (v: number) => Math.max(2, Math.min(98, ((v - minP) / span) * 100));

    const entryLeft = toPct(plan.entryLow);
    const entryRight = toPct(plan.entryHigh);
    const ltpPos = toPct(card.ltp);
    const stopPos = toPct(plan.stopLoss);
    const t1Pos = toPct(plan.target1);
    const t2Pos = toPct(plan.target2);

    return (
      <div className="pt-2 space-y-1.5">
        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          <span>
            60D Range Rs {card.priceStructureContext.support60.toFixed(1)} –{' '}
            {card.priceStructureContext.resistance60.toFixed(1)}
          </span>
          <span>
            Daily Circuit Bounds: Rs {card.priceStructureContext.lowerCircuit.toFixed(1)} / Rs{' '}
            {card.priceStructureContext.upperCircuit.toFixed(1)}
          </span>
        </div>
        <div className="relative h-5 rounded bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
          {plan.direction === 'long' && (
            <div
              className="absolute top-1 bottom-1 rounded-sm bg-blue-500/20 border border-blue-500/40"
              style={{
                left: `${Math.min(entryLeft, entryRight)}%`,
                width: `${Math.max(2, Math.abs(entryRight - entryLeft))}%`,
              }}
              title={`Entry Zone Rs ${plan.entryLow.toFixed(1)}-${plan.entryHigh.toFixed(1)}`}
            />
          )}
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-rose-600 dark:bg-rose-400"
            style={{ left: `${stopPos}%` }}
            title={`Stop / Cap Rs ${plan.stopLoss.toFixed(1)}`}
          />
          <div
            className="absolute top-0 bottom-0 w-1 bg-slate-900 dark:bg-white rounded-full"
            style={{ left: `${ltpPos}%` }}
            title={`LTP Rs ${card.ltp.toFixed(1)}`}
          />
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-emerald-600 dark:bg-emerald-400"
            style={{ left: `${t1Pos}%` }}
            title={`Target 1 Rs ${plan.target1.toFixed(1)}`}
          />
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-emerald-500 dark:bg-emerald-300"
            style={{ left: `${t2Pos}%` }}
            title={`Target 2 Rs ${plan.target2.toFixed(1)}`}
          />
        </div>
      </div>
    );
  };

  const renderSetupCard = (card: KnowledgeFusionSetupCard, isTrap = false) => {
    const plan = card.tradePlan;
    const isExpanded = Boolean(expandedCards[card.setupId]);
    const ticket = isTrap ? null : computeBoardLotTicket(card, capitalNpr, riskPerTradePct);

    return (
      <article
        key={card.setupId}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-medium text-slate-800 dark:text-slate-200">{card.archetype}</span>
              <span aria-hidden="true">·</span>
              <span>{card.sector}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                20D Avg Turnover Rs {card.priceStructureContext.avgTurnover20Cr.toFixed(2)} Cr
              </span>
              {card.floorSheetSupport && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    Top-5 Buy {card.floorSheetSupport.top5BuyerPct.toFixed(1)}%
                  </span>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-baseline gap-3">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100 tracking-tight">
                {card.symbol}
              </h3>
              <span className="text-sm text-slate-600 dark:text-slate-300 truncate max-w-md">
                {card.companyName}
              </span>
              <span
                className={`text-xs font-semibold ${
                  isTrap
                    ? 'text-rose-700 dark:text-rose-400'
                    : card.actionBias === 'High-Conviction Setup'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-blue-700 dark:text-blue-400'
                }`}
              >
                {card.actionBias}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-5 shrink-0">
            <div className="text-right">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">LTP ({card.date || 'EOD'})</div>
              <div className="font-mono tabular-nums text-base font-semibold text-slate-900 dark:text-slate-100">
                Rs {card.ltp.toFixed(1)}
                {card.changePct !== null && (
                  <span
                    className={`ml-2 text-xs ${
                      card.changePct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {card.changePct >= 0 ? '+' : ''}
                    {card.changePct.toFixed(2)}%
                  </span>
                )}
              </div>
            </div>
            {!isTrap && (
              <div className="text-right pl-4 border-l border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">After-Cost EV</div>
                <div
                  className={`font-mono tabular-nums text-base font-semibold ${
                    card.profitEdge.expectedValuePct >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {card.profitEdge.expectedValuePct >= 0 ? '+' : ''}
                  {card.profitEdge.expectedValuePct.toFixed(2)}%
                </div>
                <div className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                  Win ~{card.profitEdge.estWinProbPct.toFixed(0)}% · LT-CGT +{card.profitEdge.cgtLongTermAlphaPct.toFixed(2)}%
                </div>
              </div>
            )}
            <div className="text-right pl-4 border-l border-slate-200 dark:border-slate-800">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Fusion Score</div>
              <div className="font-mono tabular-nums text-base font-semibold text-slate-900 dark:text-slate-100">
                {card.fusionScore.toFixed(1)} <span className="text-xs font-normal text-slate-500">/100</span>
              </div>
            </div>
          </div>
        </div>

        <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">{card.headlineThesis}</p>

        {card.operatingProfitSafetyNote && (
          <div
            className={`px-3.5 py-2.5 rounded-md border text-xs leading-relaxed ${
              isTrap
                ? 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200'
                : 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
            }`}
          >
            {card.operatingProfitSafetyNote}
          </div>
        )}

        {/* 4-Domain Multi-Evidence Stack */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          {card.proofRails.map((rail) => (
            <div
              key={rail.domain}
              className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-1"
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-slate-700 dark:text-slate-200">{rail.domain}</span>
                <span
                  className={`font-medium ${
                    rail.status === 'Warning'
                      ? 'text-rose-600 dark:text-rose-400'
                      : rail.status === 'Confirmed'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {rail.status}
                </span>
              </div>
              <div className="font-mono tabular-nums text-xs font-semibold text-slate-900 dark:text-slate-100">
                {rail.metricDisplay}
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">{rail.summary}</p>
            </div>
          ))}
        </div>

        {/* Trade Plan & Price Structure Ladder */}
        <div className="border-t border-slate-200 dark:border-slate-800 pt-3.5 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div>
              <div className="text-slate-500 dark:text-slate-400">{isTrap ? 'Watch Zone' : 'Entry Zone'}</div>
              <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                Rs {plan.entryLow.toFixed(1)} – {plan.entryHigh.toFixed(1)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">{isTrap ? 'Resistance Cap' : 'Stop Loss'}</div>
              <div className="font-mono tabular-nums font-semibold text-rose-600 dark:text-rose-400">
                Rs {plan.stopLoss.toFixed(1)} ({plan.riskPct.toFixed(1)}%)
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">{isTrap ? 'Pullback Zone 1' : 'Target 1 (Net)'}</div>
              <div className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                Rs {plan.target1.toFixed(1)} (+{plan.netTarget1Pct.toFixed(1)}%)
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">{isTrap ? 'Pullback Zone 2' : 'Target 2 (Net)'}</div>
              <div className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                Rs {plan.target2.toFixed(1)} (+{plan.netTarget2Pct.toFixed(1)}%)
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">After-Cost R:R</div>
              <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                1:{plan.afterCostRrT1.toFixed(1)} / 1:{plan.afterCostRrT2.toFixed(1)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Horizon</div>
              <div className="font-medium text-slate-800 dark:text-slate-200 truncate">{plan.holdingHorizon}</div>
            </div>
          </div>

          {renderPriceLadder(card)}

          {/* Live NEPSE Board-Lot Sizing Bar (for long setups) */}
          {ticket && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 px-3.5 py-2.5 rounded-md bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 text-xs">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Board-Lot Qty</div>
                <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                  {ticket.shares} sh ({ticket.capitalExposurePct}% cap)
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Buy Total (incl. Fees)</div>
                <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                  Rs {ticket.totalBuyCost.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Breakeven Exit</div>
                <div className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                  Rs {ticket.breakevenPrice.toFixed(1)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Stop Risk (After Fees)</div>
                <div className="font-mono tabular-nums font-semibold text-rose-600 dark:text-rose-400">
                  -Rs {ticket.maxLossNpr.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Net Gain @ T2 (After CGT)</div>
                <div className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                  +Rs {ticket.netProfitT2Npr.toLocaleString()}
                </div>
              </div>
            </div>
          )}

          {/* Staged Scaling Plan (T1/T2 Tranches + Scale-Out Breakeven Stop) */}
          {!isTrap && plan.stagedPlan && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 px-3.5 py-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 text-xs">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Tranche 1 ({plan.stagedPlan.tranche1Pct}% Limit)
                </div>
                <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                  {plan.stagedPlan.tranche1Zone}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Tranche 2 ({plan.stagedPlan.tranche2Pct}% Breakout)
                </div>
                <div className="font-medium text-slate-800 dark:text-slate-200">
                  {plan.stagedPlan.tranche2Trigger}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Profit Protection Rule</div>
                <div className="font-mono tabular-nums font-medium text-emerald-700 dark:text-emerald-400">
                  Scale {plan.stagedPlan.scaleOutT1Pct}% @ T1 · Trail SL → Rs{' '}
                  {plan.stagedPlan.trailingStopAfterT1.toFixed(1)}
                </div>
              </div>
            </div>
          )}

          {/* Action Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
            <div className="text-slate-600 dark:text-slate-400 max-w-2xl space-y-1">
              <div>
                <span className="font-medium text-slate-800 dark:text-slate-200">Trigger:</span> {plan.executionTrigger}
              </div>
              {paperOrderState[card.setupId]?.message && (
                <div
                  className={`font-medium ${
                    paperOrderState[card.setupId].status === 'deployed'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {paperOrderState[card.setupId].message}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {ticket && (
                <button
                  type="button"
                  disabled={
                    paperOrderState[card.setupId]?.status === 'submitting' ||
                    paperOrderState[card.setupId]?.status === 'deployed'
                  }
                  onClick={() => void deployToPaperDesk(card, ticket)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                    paperOrderState[card.setupId]?.status === 'deployed'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white'
                  }`}
                >
                  {paperOrderState[card.setupId]?.status === 'deployed' ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Deployed</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      <span>
                        {paperOrderState[card.setupId]?.status === 'submitting'
                          ? 'Placing...'
                          : `Deploy Paper (${ticket.shares} sh)`}
                      </span>
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => toggleExpand(card.setupId)}
                className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1"
              >
                <span>{isExpanded ? 'Hide Evidence' : 'Inspect Evidence'}</span>
                {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => onInspectSymbol(card.symbol)}
                className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1"
              >
                <span>Stock Explorer</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onInspectInScreener(card.symbol)}
                className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                20-Metric Dossier
              </button>
              <button
                type="button"
                onClick={() => onInspectFloorSheet(card.symbol)}
                className="px-3 py-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
              >
                Floor Sheet
              </button>
            </div>
          </div>

          {/* Expandable Archived Evidence, Top Brokers & Invalidation Checklist */}
          {isExpanded && (
            <div className="border-t border-slate-200 dark:border-slate-800 pt-3 grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
              <div className="space-y-1.5">
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  Floor Sheet Broker Breakdown
                </div>
                {card.floorSheetSupport ? (
                  <div className="space-y-1 text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                    <div>
                      SMAP {card.floorSheetSupport.smap} · NAS {card.floorSheetSupport.nas} · DRS{' '}
                      {card.floorSheetSupport.drs} · BSI {card.floorSheetSupport.bsi >= 0 ? '+' : ''}
                      {card.floorSheetSupport.bsi}
                    </div>
                    <div>
                      Top-5 Buy {card.floorSheetSupport.top5BuyerPct}% vs Top-5 Sell{' '}
                      {card.floorSheetSupport.top5SellerPct}%
                      {card.floorSheetSupport.deltaTop5BuyerPctVsPrev !== null &&
                        ` (Δ ${card.floorSheetSupport.deltaTop5BuyerPctVsPrev >= 0 ? '+' : ''}${card.floorSheetSupport.deltaTop5BuyerPctVsPrev}pp)`}
                    </div>
                    {card.floorSheetSupport.topBuyBrokers.length > 0 && (
                      <div className="text-slate-800 dark:text-slate-200">
                        Top Buyers:{' '}
                        {card.floorSheetSupport.topBuyBrokers
                          .map((b) => `#${b.brokerId} (${b.sharePct}% / +Rs ${b.netValueCr}Cr)`)
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-slate-500">No floor sheet tape archived for this session.</div>
                )}

                {card.valuationAnchor && (
                  <div className="pt-1 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    P/E {card.valuationAnchor.peCurrent ?? '—'}x (3-5Y Avg {card.valuationAnchor.peAvg3to5Yr ?? '—'}x) · P/B{' '}
                    {card.valuationAnchor.pbCurrent ?? '—'}x (Avg {card.valuationAnchor.pbAvg3to5Yr ?? '—'}x)
                    {card.valuationAnchor.lockedPct !== null && ` · Locked ${card.valuationAnchor.lockedPct}%`}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  Archived Provenance ({card.archivedEvidenceCount} Docs)
                </div>
                {card.archiveSnippets.length > 0 ? (
                  <ul className="space-y-1 text-slate-600 dark:text-slate-400">
                    {card.archiveSnippets.map((sn, i) => (
                      <li key={i} className="leading-snug">
                        <span className="font-medium text-slate-700 dark:text-slate-300">{sn.sourcePortal}</span>
                        {sn.date ? ` (${sn.date})` : ''}: {sn.title}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="text-slate-500">Backed by FinancialVault ledger &amp; historical OHLCV archive.</div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  Setup Invalidation Rules
                </div>
                <ul className="space-y-1 text-slate-600 dark:text-slate-400 list-disc pl-4">
                  {card.invalidationRules.map((rule, i) => (
                    <li key={i} className="leading-snug">
                      {rule}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-3xl">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Cross-Domain Research Workbench · EOD {data?.marketDate || 'Latest'} · Floor Sheet{' '}
            {data?.floorSheetDate || 'Archived'}
          </div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100 tracking-tight">
            Knowledge-Fusion Alpha Setups
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Fuses ShareSansar, MeroLagani &amp; NEPSE Alpha archives with Core Operating Profit ledgers, 3–5Y multiples,
            causal post-event studies, ATR volatility squeezes, and Floor Sheet smart-money footprints.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadSetups()}
          disabled={loading}
          className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-2"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? 'Synthesizing...' : 'Recompute Setups'}</span>
        </button>
      </div>

      {/* KPI Summary Strip */}
      {data && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Qualified Long Setups</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-slate-100 mt-1">
              {data.setups.length}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Screened {data.universeScanned} liquid tickers
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Trap &amp; Distribution Guards</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-rose-600 dark:text-rose-400 mt-1">
              {data.trapGuards.length}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Non-operating, MOS or DRS traps
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Archived Knowledge Corpus</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-slate-100 mt-1">
              {data.archiveTotals.totalSourceDocuments.toLocaleString()}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
              {data.archiveTotals.totalNewsItems.toLocaleString()} news · {data.archiveTotals.totalEventStudies.toLocaleString()} studies
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Board-Lot Sizer Baseline</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-slate-100 mt-1">
              Rs {(capitalNpr / 100000).toFixed(1)}L
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
              {riskPerTradePct}% max stop risk · incl. SEBON/CGT
            </div>
          </div>
        </div>
      )}

      {/* Top 3 Highest Expected-Value Spotlight Strip */}
      {data && data.topExpectancySymbols.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              Top 3 Highest After-Cost Expected-Value Setups
            </span>
            <span>Sorted by calibrated post-fee EV% × Fusion Score (incl. broker, SEBON &amp; 7.5% CGT)</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {data.topExpectancySymbols.map((sym, idx) => {
              const card = data.setups.find((s) => s.symbol === sym);
              if (!card) return null;
              return (
                <div
                  key={sym}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2.5 flex flex-col justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        Rank #{idx + 1} · {card.archetype}
                      </span>
                      <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-semibold">
                        EV {card.profitEdge.expectedValuePct >= 0 ? '+' : ''}
                        {card.profitEdge.expectedValuePct.toFixed(2)}%
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="font-semibold text-base text-slate-900 dark:text-slate-100">
                        {card.symbol}{' '}
                        <span className="text-xs font-normal text-slate-500 dark:text-slate-400 truncate">
                          {card.companyName}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Rs {card.ltp.toFixed(1)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800 text-xs">
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      Win ~{card.profitEdge.estWinProbPct.toFixed(0)}% · R:R 1:{card.tradePlan.afterCostRrT2.toFixed(1)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowTrapsOnly(false);
                        setSelectedArchetype('All');
                        setSearch(card.symbol);
                      }}
                      className="text-blue-600 dark:text-blue-400 font-medium hover:underline whitespace-nowrap shrink-0"
                    >
                      Focus Plan →
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Filter + Sizing Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {ARCHETYPES.map((a) => {
              const active = !showTrapsOnly && selectedArchetype === a.id;
              const count =
                a.id === 'All' ? data?.setups.length ?? 0 : data?.archetypeCounts[a.id] ?? 0;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    setShowTrapsOnly(false);
                    setSelectedArchetype(a.id);
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {a.label} {data ? `(${count})` : ''}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setShowTrapsOnly((prev) => !prev)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                showTrapsOnly
                  ? 'bg-rose-600 text-white'
                  : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>Trap Guards ({filteredTraps.length})</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter ticker or sector..."
                className="pl-8 pr-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 w-44 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            {!showTrapsOnly && (
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                <span>Min R:R</span>
                <select
                  value={minRr}
                  onChange={(e) => setMinRr(Number(e.target.value))}
                  className="px-2 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-xs"
                >
                  <option value={1.5}>1:1.5+</option>
                  <option value={1.8}>1:1.8+</option>
                  <option value={2.0}>1:2.0+</option>
                  <option value={2.5}>1:2.5+</option>
                </select>
              </label>
            )}
          </div>
        </div>

        {/* Portfolio Sizer Controls */}
        <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5 flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
          <span className="font-medium text-slate-800 dark:text-slate-200">NEPSE Board-Lot Position Sizer:</span>
          <label className="flex items-center gap-2 whitespace-nowrap">
            <span>Capital (NPR)</span>
            <select
              value={capitalNpr}
              onChange={(e) => setCapitalNpr(Number(e.target.value))}
              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-xs"
            >
              <option value={200_000}>Rs 2,00,000</option>
              <option value={500_000}>Rs 5,00,000</option>
              <option value={1_000_000}>Rs 10,00,000</option>
              <option value={2_500_000}>Rs 25,00,000</option>
            </select>
          </label>
          <label className="flex items-center gap-2 whitespace-nowrap">
            <span>Risk / Trade</span>
            <select
              value={riskPerTradePct}
              onChange={(e) => setRiskPerTradePct(Number(e.target.value))}
              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-xs"
            >
              <option value={1.0}>1.0%</option>
              <option value={1.5}>1.5%</option>
              <option value={2.0}>2.0%</option>
              <option value={3.0}>3.0%</option>
            </select>
          </label>
        </div>
      </div>

      {/* Loading / Error / Content States */}
      {loading && (
        <div className="space-y-4">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-44 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse p-5"
            />
          ))}
        </div>
      )}

      {!loading && error && (
        <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 rounded-lg p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-sm text-rose-800 dark:text-rose-200">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadSetups()}
            className="px-3.5 py-1.5 rounded-md bg-rose-600 text-white text-xs font-medium whitespace-nowrap shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !error && data && !showTrapsOnly && (
        <div className="space-y-4">
          {filteredSetups.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-8 text-center space-y-3">
              <Compass className="w-8 h-8 text-slate-400 mx-auto" />
              <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                No setups matched your current R:R or archetype filter
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Lower the Minimum R:R threshold or switch to All Alpha Setups to inspect qualified names.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSelectedArchetype('All');
                  setMinRr(1.5);
                  setSearch('');
                }}
                className="px-4 py-2 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            filteredSetups.map((card) => renderSetupCard(card, false))
          )}
        </div>
      )}

      {!loading && !error && data && (showTrapsOnly || filteredTraps.length > 0) && (
        <section className="space-y-3 pt-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <Crosshair className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            <span>One-Off Earnings, Overvaluation &amp; Hidden Distribution Trap Guards</span>
          </div>
          {filteredTraps.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-xs text-slate-500 dark:text-slate-400">
              No active non-operating distortion, hidden distribution, or lock-in trap warnings triggered on current filters.
            </div>
          ) : (
            <div className="space-y-4">{filteredTraps.map((card) => renderSetupCard(card, true))}</div>
          )}
        </section>
      )}

      {data && (
        <div className="text-xs text-slate-500 dark:text-slate-400 border-t border-slate-200 dark:border-slate-800 pt-4 flex items-center gap-2">
          <TrendingUp className="w-3.5 h-3.5 shrink-0" />
          <span>{data.disclaimer}</span>
        </div>
      )}
    </div>
  );
};
