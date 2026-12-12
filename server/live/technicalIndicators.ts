import type { AnalyzerBar } from '../../src/types/analyzer.ts';
import type {
  FloorPivotLevels,
  MacdPoint,
  TechnicalIndicatorBundle,
  TechnicalIndicatorPoint,
} from '../../src/types/liveMarket.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function calcEmaSeries(
  bars: AnalyzerBar[],
  period: number
): TechnicalIndicatorPoint[] {
  if (bars.length < period || period <= 0) return [];
  const k = 2 / (period + 1);
  let seedSum = 0;
  for (let i = 0; i < period; i++) {
    seedSum += bars[i].close;
  }
  let ema = seedSum / period;
  const out: TechnicalIndicatorPoint[] = [
    { time: bars[period - 1].date, value: round2(ema) },
  ];
  for (let i = period; i < bars.length; i++) {
    ema = bars[i].close * k + ema * (1 - k);
    out.push({ time: bars[i].date, value: round2(ema) });
  }
  return out;
}

export function calcBollingerSeries(
  bars: AnalyzerBar[],
  period = 20,
  mult = 2
): {
  upper: TechnicalIndicatorPoint[];
  middle: TechnicalIndicatorPoint[];
  lower: TechnicalIndicatorPoint[];
} {
  if (bars.length < period) {
    return { upper: [], middle: [], lower: [] };
  }
  const upper: TechnicalIndicatorPoint[] = [];
  const middle: TechnicalIndicatorPoint[] = [];
  const lower: TechnicalIndicatorPoint[] = [];

  for (let i = period - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += bars[j].close;
    }
    const mean = sum / period;
    let sqDiff = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = bars[j].close - mean;
      sqDiff += d * d;
    }
    const sd = Math.sqrt(sqDiff / period);
    const t = bars[i].date;
    upper.push({ time: t, value: round2(mean + mult * sd) });
    middle.push({ time: t, value: round2(mean) });
    lower.push({ time: t, value: round2(mean - mult * sd) });
  }

  return { upper, middle, lower };
}

export function calcWilderRsiSeries(
  bars: AnalyzerBar[],
  period = 14
): TechnicalIndicatorPoint[] {
  if (bars.length <= period) return [];

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const chg = bars[i].close - bars[i - 1].close;
    if (chg >= 0) gainSum += chg;
    else lossSum += Math.abs(chg);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  const rsiVal = (ag: number, al: number): number => {
    if (al === 0 && ag === 0) return 50;
    if (al === 0) return 100;
    const rs = ag / al;
    return round2(100 - 100 / (1 + rs));
  };

  const out: TechnicalIndicatorPoint[] = [
    { time: bars[period].date, value: rsiVal(avgGain, avgLoss) },
  ];

  for (let i = period + 1; i < bars.length; i++) {
    const chg = bars[i].close - bars[i - 1].close;
    const g = chg > 0 ? chg : 0;
    const l = chg < 0 ? Math.abs(chg) : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out.push({ time: bars[i].date, value: rsiVal(avgGain, avgLoss) });
  }

  return out;
}

export function calcMacdSeries(
  bars: AnalyzerBar[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): MacdPoint[] {
  const emaFast = calcEmaSeries(bars, fastPeriod);
  const emaSlow = calcEmaSeries(bars, slowPeriod);
  if (emaFast.length === 0 || emaSlow.length === 0) return [];

  const fastMap = new Map(emaFast.map((p) => [p.time, p.value]));
  const macdLine: Array<{ time: string; value: number }> = [];
  for (const s of emaSlow) {
    const f = fastMap.get(s.time);
    if (f !== undefined) {
      macdLine.push({ time: s.time, value: round2(f - s.value) });
    }
  }
  if (macdLine.length < signalPeriod) return [];

  const k = 2 / (signalPeriod + 1);
  let sigSum = 0;
  for (let i = 0; i < signalPeriod; i++) {
    sigSum += macdLine[i].value;
  }
  let sig = sigSum / signalPeriod;
  const out: MacdPoint[] = [
    {
      time: macdLine[signalPeriod - 1].time,
      macd: round2(macdLine[signalPeriod - 1].value),
      signal: round2(sig),
      histogram: round2(macdLine[signalPeriod - 1].value - sig),
    },
  ];
  for (let i = signalPeriod; i < macdLine.length; i++) {
    const m = macdLine[i].value;
    sig = m * k + sig * (1 - k);
    out.push({
      time: macdLine[i].time,
      macd: round2(m),
      signal: round2(sig),
      histogram: round2(m - sig),
    });
  }
  return out;
}

export function calcFloorPivots(bars: AnalyzerBar[]): FloorPivotLevels | null {
  if (bars.length === 0) return null;
  const ref = bars.length >= 2 ? bars[bars.length - 2] : bars[bars.length - 1];
  const p = (ref.high + ref.low + ref.close) / 3;
  const r1 = 2 * p - ref.low;
  const s1 = 2 * p - ref.high;
  const r2 = p + (ref.high - ref.low);
  const s2 = p - (ref.high - ref.low);
  return {
    p: round2(p),
    r1: round2(r1),
    r2: round2(r2),
    s1: round2(s1),
    s2: round2(s2),
    basisDate: ref.date,
  };
}

export function computeTechnicalIndicators(bars: AnalyzerBar[]): TechnicalIndicatorBundle {
  const ema20 = calcEmaSeries(bars, 20);
  const ema50 = calcEmaSeries(bars, 50);
  const ema200 = calcEmaSeries(bars, 200);
  const bb = calcBollingerSeries(bars, 20, 2);
  const rsi14 = calcWilderRsiSeries(bars, 14);
  const macd = calcMacdSeries(bars, 12, 26, 9);
  const pivots = calcFloorPivots(bars);

  const latestEma20 = ema20.length > 0 ? ema20[ema20.length - 1].value : null;
  const latestEma50 = ema50.length > 0 ? ema50[ema50.length - 1].value : null;
  const latestEma200 = ema200.length > 0 ? ema200[ema200.length - 1].value : null;

  let emaStackLabel: TechnicalIndicatorBundle['summary']['emaStackLabel'] = 'Mixed / Transitional';
  if (
    latestEma20 !== null &&
    latestEma50 !== null &&
    latestEma200 !== null &&
    latestEma20 > latestEma50 &&
    latestEma50 > latestEma200
  ) {
    emaStackLabel = 'Bullish Stack (20 > 50 > 200)';
  } else if (
    latestEma20 !== null &&
    latestEma50 !== null &&
    latestEma200 !== null &&
    latestEma20 < latestEma50 &&
    latestEma50 < latestEma200
  ) {
    emaStackLabel = 'Bearish Stack (20 < 50 < 200)';
  } else if (latestEma20 !== null && latestEma50 !== null && latestEma20 > latestEma50) {
    emaStackLabel = 'Golden Alignment (20 > 50)';
  }

  const latestRsi14 = rsi14.length > 0 ? rsi14[rsi14.length - 1].value : null;
  let rsiRegime: TechnicalIndicatorBundle['summary']['rsiRegime'] = 'Unavailable';
  if (latestRsi14 !== null) {
    if (latestRsi14 >= 70) rsiRegime = 'Overbought';
    else if (latestRsi14 >= 55) rsiRegime = 'Bullish Momentum';
    else if (latestRsi14 > 35) rsiRegime = 'Neutral';
    else rsiRegime = 'Weak / Oversold';
  }

  const lastMacd = macd.length > 0 ? macd[macd.length - 1] : null;
  const prevMacd = macd.length > 1 ? macd[macd.length - 2] : null;
  let macdRegime: TechnicalIndicatorBundle['summary']['macdRegime'] = 'Unavailable';
  if (lastMacd) {
    if (
      prevMacd &&
      prevMacd.macd <= prevMacd.signal &&
      lastMacd.macd > lastMacd.signal
    ) {
      macdRegime = 'Bullish Cross / Expanding';
    } else if (
      prevMacd &&
      prevMacd.macd >= prevMacd.signal &&
      lastMacd.macd < lastMacd.signal
    ) {
      macdRegime = 'Bearish Cross / Weakening';
    } else if (lastMacd.histogram > 0) {
      macdRegime =
        prevMacd && lastMacd.histogram > prevMacd.histogram
          ? 'Bullish Cross / Expanding'
          : 'Positive Momentum';
    } else {
      macdRegime = 'Negative Momentum';
    }
  }

  const lastBar = bars[bars.length - 1] ?? null;
  const lastUpper = bb.upper.length > 0 ? bb.upper[bb.upper.length - 1].value : null;
  const lastMiddle = bb.middle.length > 0 ? bb.middle[bb.middle.length - 1].value : null;
  const lastLower = bb.lower.length > 0 ? bb.lower[bb.lower.length - 1].value : null;
  let bbWidthPct: number | null = null;
  let bbPositionLabel = 'Unavailable';
  if (lastBar && lastUpper !== null && lastMiddle !== null && lastLower !== null && lastMiddle > 0) {
    bbWidthPct = round2(((lastUpper - lastLower) / lastMiddle) * 100);
    if (lastBar.close >= lastUpper) bbPositionLabel = 'Upper Band Breakout';
    else if (lastBar.close <= lastLower) bbPositionLabel = 'Lower Band Stretch';
    else if (lastBar.close >= lastMiddle) bbPositionLabel = 'Upper Half (Bullish)';
    else bbPositionLabel = 'Lower Half (Pullback)';
  }

  return {
    ema20,
    ema50,
    ema200,
    bbUpper: bb.upper,
    bbMiddle: bb.middle,
    bbLower: bb.lower,
    rsi14,
    macd,
    pivots,
    summary: {
      latestEma20,
      latestEma50,
      latestEma200,
      emaStackLabel,
      latestRsi14,
      rsiRegime,
      latestMacd: lastMacd?.macd ?? null,
      latestMacdSignal: lastMacd?.signal ?? null,
      latestMacdHist: lastMacd?.histogram ?? null,
      macdRegime,
      bbWidthPct,
      bbPositionLabel,
    },
  };
}

export interface WilderAdxResult {
  adx14: number | null;
  plusDi14: number | null;
  minusDi14: number | null;
  trendStrengthLabel: 'Strong Trend' | 'Emerging Trend' | 'Range / Weak Trend' | 'Unavailable';
}

export function calcWilderAdx(bars: AnalyzerBar[], period = 14): WilderAdxResult {
  if (bars.length < period * 2 + 1) {
    return {
      adx14: null,
      plusDi14: null,
      minusDi14: null,
      trendStrengthLabel: 'Unavailable',
    };
  }

  const trList: number[] = [];
  const plusDmList: number[] = [];
  const minusDmList: number[] = [];

  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i];
    const prev = bars[i - 1];
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    trList.push(tr);
    plusDmList.push(plusDm);
    minusDmList.push(minusDm);
  }

  if (trList.length < period * 2) {
    return {
      adx14: null,
      plusDi14: null,
      minusDi14: null,
      trendStrengthLabel: 'Unavailable',
    };
  }

  let smoothTr = 0;
  let smoothPlusDm = 0;
  let smoothMinusDm = 0;
  for (let i = 0; i < period; i++) {
    smoothTr += trList[i];
    smoothPlusDm += plusDmList[i];
    smoothMinusDm += minusDmList[i];
  }

  const dxValues: number[] = [];
  let latestPlusDi = 0;
  let latestMinusDi = 0;

  for (let i = period; i < trList.length; i++) {
    smoothTr = smoothTr - smoothTr / period + trList[i];
    smoothPlusDm = smoothPlusDm - smoothPlusDm / period + plusDmList[i];
    smoothMinusDm = smoothMinusDm - smoothMinusDm / period + minusDmList[i];

    const plusDi = smoothTr > 0 ? (smoothPlusDm / smoothTr) * 100 : 0;
    const minusDi = smoothTr > 0 ? (smoothMinusDm / smoothTr) * 100 : 0;
    const diSum = plusDi + minusDi;
    const dx = diSum > 0 ? (Math.abs(plusDi - minusDi) / diSum) * 100 : 0;
    dxValues.push(dx);
    latestPlusDi = plusDi;
    latestMinusDi = minusDi;
  }

  if (dxValues.length < period) {
    return {
      adx14: null,
      plusDi14: round2(latestPlusDi),
      minusDi14: round2(latestMinusDi),
      trendStrengthLabel: 'Unavailable',
    };
  }

  let adx = dxValues.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxValues.length; i++) {
    adx = (adx * (period - 1) + dxValues[i]) / period;
  }

  const adxRounded = round2(adx);
  const label: WilderAdxResult['trendStrengthLabel'] =
    adxRounded >= 28 ? 'Strong Trend' : adxRounded >= 20 ? 'Emerging Trend' : 'Range / Weak Trend';

  return {
    adx14: adxRounded,
    plusDi14: round2(latestPlusDi),
    minusDi14: round2(latestMinusDi),
    trendStrengthLabel: label,
  };
}

export interface VolatilityAndDryUpResult {
  atr14: number | null;
  atrPct: number | null;
  volatilityContractionRatio: number | null; // ATR5 / ATR20 (< 0.85 means tight coil)
  priorDryUpRatio: number | null; // avg(vol[-4..-2]) / avg(vol[-20..-1])
  volumeDryUpThenExpand: boolean;
}

export function calcVolatilityAndDryUp(bars: AnalyzerBar[]): VolatilityAndDryUpResult {
  if (bars.length < 10) {
    return {
      atr14: null,
      atrPct: null,
      volatilityContractionRatio: null,
      priorDryUpRatio: null,
      volumeDryUpThenExpand: false,
    };
  }

  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i];
    const prevC = bars[i - 1].close;
    trs.push(
      Math.max(cur.high - cur.low, Math.abs(cur.high - prevC), Math.abs(cur.low - prevC))
    );
  }

  const tail14 = trs.slice(-14);
  const atr14 = tail14.length > 0 ? round2(tail14.reduce((a, b) => a + b, 0) / tail14.length) : null;
  const lastClose = bars[bars.length - 1]?.close ?? 0;
  const atrPct = atr14 !== null && lastClose > 0 ? round2((atr14 / lastClose) * 100) : null;

  let volatilityContractionRatio: number | null = null;
  if (trs.length >= 20) {
    const atr5 = trs.slice(-5).reduce((a, b) => a + b, 0) / 5;
    const atr20 = trs.slice(-20).reduce((a, b) => a + b, 0) / 20;
    if (atr20 > 0) {
      volatilityContractionRatio = round2(atr5 / atr20);
    }
  }

  let priorDryUpRatio: number | null = null;
  let volumeDryUpThenExpand = false;
  if (bars.length >= 16) {
    const priorWindow = bars.slice(-21, -1);
    const avgBaseVol =
      priorWindow.length > 0
        ? priorWindow.reduce((s, b) => s + b.volume, 0) / priorWindow.length
        : 0;
    const quietSlice = bars.slice(-4, -1);
    const avgQuietVol =
      quietSlice.length > 0
        ? quietSlice.reduce((s, b) => s + b.volume, 0) / quietSlice.length
        : 0;
    const latestVol = bars[bars.length - 1]?.volume ?? 0;
    if (avgBaseVol > 0) {
      priorDryUpRatio = round2(avgQuietVol / avgBaseVol);
      const expansionMult = latestVol / avgBaseVol;
      volumeDryUpThenExpand =
        priorDryUpRatio <= 0.78 &&
        expansionMult >= 1.35 &&
        bars[bars.length - 1].close >= bars[bars.length - 1].open;
    }
  }

  return {
    atr14,
    atrPct,
    volatilityContractionRatio,
    priorDryUpRatio,
    volumeDryUpThenExpand,
  };
}
