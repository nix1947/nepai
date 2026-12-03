import type {
  EarlyAccumulationRadarResponse,
  EarlyRadarPatternType,
  EarlyRadarSignalItem,
} from '../../src/types/floorSheet.ts';
import type { MarketStore } from '../marketStore.ts';
import {
  buildFloorSheetSessionContext,
  type ComputedFloorSheetContext,
} from './floorSheetAnalytics.ts';
import type { FloorSheetStore } from './floorSheetStore.ts';

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clip(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

const PROBABILISTIC_NOTICE =
  'Probabilistic footprint alert derived from broker concentration and order-flow asymmetry; not a deterministic prediction or investment guarantee.';

export function buildEarlyAccumulationRadarFromContext(
  ctx: ComputedFloorSheetContext,
  _marketStore?: MarketStore
): EarlyAccumulationRadarResponse {
  const alerts: EarlyRadarSignalItem[] = [];

  for (const s of ctx.stocks) {
    if (s.totalValue < 300_000 && s.txCount < 12) continue;

    const avgRate = s.totalQty > 0 ? round2(s.totalValue / s.totalQty) : 0;
    const resolvedLtp = s.ltp !== null && s.ltp > 0 ? s.ltp : avgRate;
    if (resolvedLtp <= 0) continue;

    const { nas, bsi, bci, aps, drs, uas, pvbc } = s.metrics;
    const chg = s.changePct;
    const turnCr = (s.totalValue / 1e7).toFixed(2);
    const netTop5Cr = (s.netTop5FlowValue / 1e7).toFixed(2);

    // 1. Early Accumulation Alert
    if (
      nas >= 64 &&
      bsi >= 18 &&
      (aps === null || aps >= 55) &&
      (chg === null || (chg >= -1.8 && chg <= 4.5))
    ) {
      const score = round1(
        clip(0.45 * nas + 0.3 * (bsi + 50) * 0.5 + 0.25 * (aps ?? nas), 55, 96)
      );
      alerts.push({
        id: `early-${s.symbol}-${ctx.tradingDate}`,
        symbol: s.symbol,
        companyName: s.companyName,
        sector: s.sector,
        tradingDate: ctx.tradingDate,
        patternType: 'Early Accumulation Alert',
        strengthScore: score,
        severity: score >= 76 ? 'High' : 'Moderate',
        ltp: resolvedLtp,
        changePct: chg,
        totalValue: s.totalValue,
        evidenceMetrics: [
          { label: 'NAS', value: `${nas.toFixed(0)}/100` },
          { label: 'BSI', value: `+${bsi.toFixed(0)}` },
          {
            label: 'Top 5 Buy',
            value: `${s.concentration.top5BuyerPct.toFixed(1)}%`,
          },
          {
            label: 'APS',
            value: aps !== null ? `${aps.toFixed(0)}/100` : '1d only',
          },
        ],
        explanation:
          `Concentrated buyers (${s.activeBuyBrokers} buy vs ${s.activeSellBrokers} sell brokers) absorbed supply ` +
          `with Net Top-5 flow +Rs ${netTop5Cr} Cr on Rs ${turnCr} Cr turnover while price stayed orderly (${chg !== null ? `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%` : 'N/A'}).`,
        invalidationConditions: [
          'NAS falls below 50 or BSI turns negative (< -10) over next 1–2 sessions.',
          `Break below session support ~Rs ${(resolvedLtp * 0.97).toFixed(1)} on expanding seller concentration.`,
        ],
        probabilisticNotice: PROBABILISTIC_NOTICE,
      });
    }

    // 2. Sudden Broker Rotation
    const deltaTop5 = s.concentration.deltaTop5BuyerPctVsPrev;
    const deltaHhi = s.concentration.deltaBuyerHhiVsPrev;
    if (
      deltaTop5 !== null &&
      deltaHhi !== null &&
      ((deltaTop5 >= 14 && bsi >= 10) || (deltaHhi >= 450 && nas >= 58))
    ) {
      const score = round1(
        clip(
          55 + Math.max(0, deltaTop5) * 1.1 + Math.max(0, deltaHhi) / 60,
          55,
          94
        )
      );
      alerts.push({
        id: `rotation-${s.symbol}-${ctx.tradingDate}`,
        symbol: s.symbol,
        companyName: s.companyName,
        sector: s.sector,
        tradingDate: ctx.tradingDate,
        patternType: 'Sudden Broker Rotation',
        strengthScore: score,
        severity: score >= 75 ? 'High' : 'Moderate',
        ltp: resolvedLtp,
        changePct: chg,
        totalValue: s.totalValue,
        evidenceMetrics: [
          {
            label: 'Top5 Buy Δ',
            value: `+${deltaTop5.toFixed(1)}pp`,
          },
          {
            label: 'Buyer HHI Δ',
            value: `+${deltaHhi.toFixed(0)}`,
          },
          { label: 'BSI', value: `${bsi >= 0 ? '+' : ''}${bsi.toFixed(0)}` },
          { label: 'Turnover', value: `Rs ${turnCr} Cr` },
        ],
        explanation:
          `Buyer concentration jumped ${deltaTop5.toFixed(1)} percentage points vs previous floor sheet ` +
          `session, signaling a sharp shift in broker sponsorship toward top buyers (${s.topBuyBrokers
            .slice(0, 2)
            .map((b) => `#${b.brokerId}`)
            .join(', ')}).`,
        invalidationConditions: [
          'Concentration spike normalizes back below 45% Top-5 buyer share next session without follow-through.',
        ],
        probabilisticNotice: PROBABILISTIC_NOTICE,
      });
    }

    // 3. Hidden Distribution Pattern
    if (
      drs >= 64 &&
      (bsi <= -16 || s.concentration.top5SellerPct >= 54) &&
      (chg === null || chg >= -1.0)
    ) {
      const score = round1(
        clip(0.55 * drs + 0.3 * Math.abs(bsi) + 12, 56, 95)
      );
      alerts.push({
        id: `hiddendist-${s.symbol}-${ctx.tradingDate}`,
        symbol: s.symbol,
        companyName: s.companyName,
        sector: s.sector,
        tradingDate: ctx.tradingDate,
        patternType: 'Hidden Distribution Pattern',
        strengthScore: score,
        severity: drs >= 75 ? 'High' : 'Moderate',
        ltp: resolvedLtp,
        changePct: chg,
        totalValue: s.totalValue,
        evidenceMetrics: [
          { label: 'DRS', value: `${drs.toFixed(0)}/100` },
          {
            label: 'Top 5 Sell',
            value: `${s.concentration.top5SellerPct.toFixed(1)}%`,
          },
          { label: 'BSI', value: `${bsi.toFixed(0)}` },
          {
            label: 'Price Chg',
            value: chg !== null ? `${chg.toFixed(2)}%` : 'N/A',
          },
        ],
        explanation:
          `Top-5 sellers control ${s.concentration.top5SellerPct.toFixed(1)}% of sell flow across ${s.activeBuyBrokers} dispersed buyers ` +
          `even while headline price held steady/firm — classic stealth supply handover.`,
        invalidationConditions: [
          'Price reclaims session high on positive BSI (> +12) and buyer concentration overtaking sellers.',
        ],
        probabilisticNotice: PROBABILISTIC_NOTICE,
      });
    }

    // 4. Unusual Concentration
    if (
      bci >= 66 ||
      s.concentration.buyerHHI >= 2200 ||
      s.concentration.sellerHHI >= 2200 ||
      uas >= 68
    ) {
      const dominantSide =
        s.concentration.buyerHHI >= s.concentration.sellerHHI
          ? 'Buyer'
          : 'Seller';
      const maxHhi = Math.max(
        s.concentration.buyerHHI,
        s.concentration.sellerHHI
      );
      const score = round1(
        clip(0.45 * bci + 0.35 * uas + 0.2 * (maxHhi / 50), 54, 96)
      );
      alerts.push({
        id: `conc-${s.symbol}-${ctx.tradingDate}`,
        symbol: s.symbol,
        companyName: s.companyName,
        sector: s.sector,
        tradingDate: ctx.tradingDate,
        patternType: 'Unusual Concentration',
        strengthScore: score,
        severity: maxHhi >= 3000 || uas >= 76 ? 'High' : 'Moderate',
        ltp: resolvedLtp,
        changePct: chg,
        totalValue: s.totalValue,
        evidenceMetrics: [
          { label: 'BCI', value: `${bci.toFixed(0)}/100` },
          { label: `${dominantSide} HHI`, value: `${maxHhi.toFixed(0)}` },
          { label: 'UAS', value: `${uas.toFixed(0)}/100` },
          { label: 'SMAP (proxy)', value: `${s.metrics.smap.toFixed(0)}/100` },
        ],
        explanation:
          `${s.concentration.concentrationFlag}: ${dominantSide} HHI reached ${maxHhi.toFixed(0)}/10000 with Top-3 ${dominantSide.toLowerCase()}s ` +
          `capturing ${(dominantSide === 'Buyer' ? s.concentration.top3BuyerPct : s.concentration.top3SellerPct).toFixed(1)}% of volume.`,
        invalidationConditions: [
          'Single-broker dominance unwinds immediately or turns into elevated same-broker cross churn.',
        ],
        probabilisticNotice: PROBABILISTIC_NOTICE,
      });
    }

    // 5. Strong Buying / Weak Price (Absorption)
    if (nas >= 58 && bsi >= 14 && chg !== null && chg <= -0.35) {
      const score = round1(
        clip(0.45 * nas + 0.3 * bsi + 0.25 * Math.max(0, pvbc), 52, 92)
      );
      alerts.push({
        id: `absorb-${s.symbol}-${ctx.tradingDate}`,
        symbol: s.symbol,
        companyName: s.companyName,
        sector: s.sector,
        tradingDate: ctx.tradingDate,
        patternType: 'Strong Buying / Weak Price',
        strengthScore: score,
        severity: bsi >= 28 && nas >= 66 ? 'High' : 'Moderate',
        ltp: resolvedLtp,
        changePct: chg,
        totalValue: s.totalValue,
        evidenceMetrics: [
          { label: 'NAS', value: `${nas.toFixed(0)}/100` },
          { label: 'BSI', value: `+${bsi.toFixed(0)}` },
          { label: 'PVBC', value: `${pvbc >= 0 ? '+' : ''}${pvbc.toFixed(0)}` },
          { label: 'Price Chg', value: `${chg.toFixed(2)}%` },
        ],
        explanation:
          `Price slipped ${chg.toFixed(2)}% while concentrated buyers stepped in passively (${s.concentration.top5BuyerPct.toFixed(1)}% Top-5 buy share), ` +
          `suggesting limit absorption into retail selling.`,
        invalidationConditions: [
          'Continued downside close below intraday low while buyer concentration fades.',
        ],
        probabilisticNotice: PROBABILISTIC_NOTICE,
      });
    }

    // 6. Unconfirmed Price Rally
    if (chg !== null && chg >= 2.5 && (bsi <= -10 || drs >= 58 || nas < 46)) {
      const score = round1(
        clip(50 + chg * 3 + Math.max(0, drs - 45) * 0.6, 52, 92)
      );
      alerts.push({
        id: `unconf-${s.symbol}-${ctx.tradingDate}`,
        symbol: s.symbol,
        companyName: s.companyName,
        sector: s.sector,
        tradingDate: ctx.tradingDate,
        patternType: 'Unconfirmed Price Rally',
        strengthScore: score,
        severity: drs >= 68 || bsi <= -24 ? 'High' : 'Watch',
        ltp: resolvedLtp,
        changePct: chg,
        totalValue: s.totalValue,
        evidenceMetrics: [
          { label: 'Price Chg', value: `+${chg.toFixed(2)}%` },
          { label: 'BSI', value: `${bsi.toFixed(0)}` },
          { label: 'DRS', value: `${drs.toFixed(0)}/100` },
          {
            label: 'Top 5 Sell',
            value: `${s.concentration.top5SellerPct.toFixed(1)}%`,
          },
        ],
        explanation:
          `Stock rallied +${chg.toFixed(2)}% yet floor sheet flow shows broad dispersed buying absorbed by concentrated top sellers ` +
          `(BSI ${bsi.toFixed(0)}, Top-5 Sellers ${s.concentration.top5SellerPct.toFixed(1)}%).`,
        invalidationConditions: [
          'Next-session Top-5 buyers flip net positive (BSI > +10) on expanding turnover.',
        ],
        probabilisticNotice: PROBABILISTIC_NOTICE,
      });
    }
  }

  alerts.sort((a, b) => b.strengthScore - a.strengthScore);

  const byPattern: Record<EarlyRadarPatternType, number> = {
    'Early Accumulation Alert': 0,
    'Sudden Broker Rotation': 0,
    'Hidden Distribution Pattern': 0,
    'Unusual Concentration': 0,
    'Strong Buying / Weak Price': 0,
    'Unconfirmed Price Rally': 0,
  };
  for (const a of alerts) byPattern[a.patternType]++;

  return {
    generatedAt: new Date().toISOString(),
    tradingDate: ctx.tradingDate,
    availableDates: ctx.availableDates,
    sessionsAnalyzed: Math.min(ctx.availableDates.length, 6),
    byPattern,
    alerts,
    dataAvailabilityNote:
      ctx.availableDates.length < 2
        ? 'Sudden Broker Rotation & multi-day APS require >= 2 floor-sheet sessions; single-session patterns are active.'
        : null,
  };
}

export function buildEarlyAccumulationRadar(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  date?: string;
}): EarlyAccumulationRadarResponse {
  const availableDates = params.floorSheetStore.getAvailableDates();
  const ctx = buildFloorSheetSessionContext(params);

  if (!ctx) {
    return {
      generatedAt: new Date().toISOString(),
      tradingDate: null,
      availableDates,
      sessionsAnalyzed: 0,
      byPattern: {
        'Early Accumulation Alert': 0,
        'Sudden Broker Rotation': 0,
        'Hidden Distribution Pattern': 0,
        'Unusual Concentration': 0,
        'Strong Buying / Weak Price': 0,
        'Unconfirmed Price Rally': 0,
      },
      alerts: [],
      dataAvailabilityNote:
        'No archived floor sheet sessions available yet. Sync or import floor sheet data to activate the Broker Footprint Radar.',
    };
  }

  return buildEarlyAccumulationRadarFromContext(ctx, params.marketStore);
}
