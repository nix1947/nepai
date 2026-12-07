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
