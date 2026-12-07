import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  createChart,
  type CandlestickData,
  type HistogramData,
  type Time,
} from 'lightweight-charts';
import {
  Award,
  Calculator,
  CandlestickChart,
  Crosshair,
  GitCompare,
  Scale,
  Star,
  X,
} from 'lucide-react';
import { useCompareList, useWatchlist } from '../../hooks/useWatchlist';
import type { LiveStockDeepDive, OrderBookDepthSnapshot } from '../../types/liveMarket';
import { formatCrore, formatInt, formatNum, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LiveStockDeepDiveModalProps {
  symbol: string | null;
  theme: LiveThemeTokens;
  onClose: () => void;
  onInspectInExplorer: (symbol: string) => void;
  onOpenValuation: (symbol: string) => void;
  onInspectInScreener: (symbol: string) => void;
  onInspectInAnalyzer: (symbol: string) => void;
}

/** NEPSE tiered equity brokerage commission schedule (standard SEBON rate) */
function nepseBrokerFeeRate(amountNpr: number): number {
  if (amountNpr <= 50_000) return 0.0036;
  if (amountNpr <= 500_000) return 0.0033;
  if (amountNpr <= 2_000_000) return 0.0031;
  if (amountNpr <= 10_000_000) return 0.0027;
  return 0.0024;
}

export const LiveStockDeepDiveModal: React.FC<LiveStockDeepDiveModalProps> = ({
  symbol,
  theme,
  onClose,
  onInspectInExplorer,
  onOpenValuation,
  onInspectInScreener,
  onInspectInAnalyzer,
}) => {
  const [data, setData] = useState<LiveStockDeepDive | null>(null);
  const [depth, setDepth] = useState<OrderBookDepthSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [budgetNpr, setBudgetNpr] = useState('100000');
  const [targetPrice, setTargetPrice] = useState('');
  const [stopPrice, setStopPrice] = useState('');
  const [cgtRatePct, setCgtRatePct] = useState<7.5 | 5>(7.5);
  const chartRef = useRef<HTMLDivElement | null>(null);

  const { hasSymbol, toggleSymbol } = useWatchlist();
  const { hasCompare, toggleCompare } = useCompareList();

  useEffect(() => {
    if (!symbol) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDepth(null);
    fetch(`/api/live/stock/${encodeURIComponent(symbol)}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body?.error || 'Failed to load stock deep dive');
        return body as LiveStockDeepDive;
      })
      .then((body) => {
        if (!cancelled) {
          setData(body);
          if (body.stock && body.stock.ltp > 0) {
            setTargetPrice(String(Math.round(body.stock.ltp * 1.08 * 10) / 10));
            setStopPrice(String(Math.round((body.stock.low > 0 ? body.stock.low * 0.985 : body.stock.ltp * 0.96) * 10) / 10));
          }
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load stock');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    fetch(`/api/live/depth/${encodeURIComponent(symbol)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setDepth(d as OrderBookDepthSnapshot | null);
      })
      .catch(() => null);

    return () => {
      cancelled = true;
    };
  }, [symbol]);

  useEffect(() => {
    if (!symbol) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [symbol, onClose]);

  useEffect(() => {
    if (!symbol || !chartRef.current || !data) return;
    const container = chartRef.current;
    const bars = data.dailyBars || [];
    const live = data.stock;
    if (bars.length === 0 && !live) return;

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: theme.chartBg },
        textColor: theme.chartText,
        fontFamily: 'JetBrains Mono, monospace',
      },
      grid: {
        vertLines: { color: theme.chartGrid },
        horzLines: { color: theme.chartGrid },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: theme.chartBorder },
      timeScale: { borderColor: theme.chartBorder },
      width: container.clientWidth || 720,
      height: 280,
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10b981',
      downColor: '#f43f5e',
      borderVisible: false,
      wickUpColor: '#10b981',
      wickDownColor: '#f43f5e',
    });

    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    const candleData: CandlestickData<Time>[] = bars.map((b) => ({
      time: b.date as Time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
    }));
    const volData: HistogramData<Time>[] = bars.map((b) => ({
      time: b.date as Time,
      value: b.volume,
      color: b.close >= b.open ? 'rgba(16, 185, 129, 0.45)' : 'rgba(244, 63, 94, 0.45)',
    }));

    const sessionDate = data.observedAt.slice(0, 10);
    if (live && live.ltp > 0 && !bars.some((b) => b.date === sessionDate)) {
      candleData.push({
        time: sessionDate as Time,
        open: live.open > 0 ? live.open : live.prevClose,
        high: live.high > 0 ? live.high : live.ltp,
        low: live.low > 0 ? live.low : live.ltp,
        close: live.ltp,
      });
      volData.push({
        time: sessionDate as Time,
        value: live.volume,
        color: live.changePct >= 0 ? 'rgba(16, 185, 129, 0.7)' : 'rgba(244, 63, 94, 0.7)',
      });
    }

    candleSeries.setData(candleData);
    volSeries.setData(volData);

    if (live && live.prevClose > 0) {
      candleSeries.createPriceLine({
        price: live.prevClose,
        color: '#64748b',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'Prev Close',
      });
    }
    if (live && live.vwap && live.vwap > 0) {
      candleSeries.createPriceLine({
        price: live.vwap,
        color: theme.isDark ? '#38bdf8' : '#0284c7',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'VWAP',
      });
    }

    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      if (chartRef.current) {
        chart.applyOptions({ width: chartRef.current.clientWidth || 720 });
      }
    });
    ro.observe(container);
    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [symbol, data, theme]);

  const calc = useMemo(() => {
    const ltp = data?.stock?.ltp ?? 0;
    const budget = Math.max(0, Number(budgetNpr) || 0);
    const tgt = Math.max(0, Number(targetPrice) || 0);
    const stp = Math.max(0, Number(stopPrice) || 0);
    if (ltp <= 0 || budget <= 0) return null;

    const shares = Math.max(10, Math.floor(budget / ltp / 10) * 10 || Math.floor(budget / ltp));
    const buyGross = shares * ltp;
    const buyBroker = Math.max(10, buyGross * nepseBrokerFeeRate(buyGross));
    const buySebon = buyGross * 0.00015;
    const dpFee = 25;
    const totalBuyCost = buyGross + buyBroker + buySebon + dpFee;
    const waccPerShare = totalBuyCost / shares;

    // Approx round-trip break-even sell price (including sell commission + SEBON + DP)
    const breakEvenSell = (totalBuyCost + dpFee) / (shares * (1 - nepseBrokerFeeRate(buyGross) - 0.00015));

    const sellGrossTarget = shares * tgt;
    const sellFeeTarget = Math.max(10, sellGrossTarget * nepseBrokerFeeRate(sellGrossTarget)) + sellGrossTarget * 0.00015 + dpFee;
    const preTaxProfit = sellGrossTarget - sellFeeTarget - totalBuyCost;
    const cgt = preTaxProfit > 0 ? preTaxProfit * (cgtRatePct / 100) : 0;
    const netProfit = preTaxProfit - cgt;

    const riskPerShare = stp > 0 && stp < ltp ? ltp - stp : 0;
    const rewardPerShare = tgt > ltp ? tgt - ltp : 0;
    const rrRatio = riskPerShare > 0 ? rewardPerShare / riskPerShare : null;

    return {
      shares,
      totalBuyCost,
      waccPerShare,
      breakEvenSell,
      netProfit,
      rrRatio,
      riskAmount: riskPerShare * shares,
    };
  }, [data?.stock?.ltp, budgetNpr, targetPrice, stopPrice, cgtRatePct]);

  if (!symbol) return null;

  const stock = data?.stock ?? null;
  const starred = hasSymbol(symbol);
  const compared = hasCompare(symbol);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6">
      <div className={`fixed inset-0 backdrop-blur-sm ${theme.modalOverlay}`} onClick={onClose} />
      <div className={`relative z-10 w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-xl border shadow-2xl p-4 sm:p-6 space-y-5 ${theme.modalBg}`}>
        {/* Header */}
        <div className={`flex flex-wrap items-start justify-between gap-3 pb-3 border-b ${theme.border}`}>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className={`font-mono text-xl font-bold ${theme.accentText}`}>{symbol}</span>
              {stock && (
                <span className={`text-sm font-medium ${theme.bodyText}`}>{stock.companyName}</span>
              )}
              {data && (
                <span className={`px-2 py-0.5 text-[11px] font-mono border rounded ${theme.badgeClosed}`}>
                  {data.dataMode}
                </span>
              )}
            </div>
            {stock && (
              <div className={`text-xs mt-1 ${theme.mutedText}`}>
                Sector: {stock.sector} · Activity:{' '}
                <span className={`font-medium ${theme.headingText}`}>{stock.activityState}</span> ·
                Directional Pressure:{' '}
                <span className={`font-medium ${theme.headingText}`}>{stock.directionalPressure}</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => toggleSymbol(symbol)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
            >
              <Star className={`w-3.5 h-3.5 ${starred ? 'fill-amber-400 text-amber-400' : ''}`} />
              <span>{starred ? 'Watchlisted' : 'Watchlist'}</span>
            </button>
            <button
              type="button"
              onClick={() => toggleCompare(symbol)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border whitespace-nowrap ${
                compared ? theme.activeChip : `${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`
              }`}
            >
              <GitCompare className="w-3.5 h-3.5" />
              <span>{compared ? 'In Compare' : 'Compare'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close stock deep dive"
              className={`p-1.5 rounded border ${theme.subSurface} ${theme.mutedText} ${theme.subSurfaceHover}`}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {loading && (
          <div className={`h-64 animate-pulse rounded-lg border ${theme.subSurface}`} />
        )}

        {error && (
          <div
            className={`p-3 rounded-md border text-xs ${
              theme.isDark
                ? 'border-rose-800 bg-rose-950/50 text-rose-200'
                : 'border-rose-300 bg-rose-50 text-rose-900'
            }`}
          >
            {error}
          </div>
        )}

        {data && stock && !loading && (
          <>
            {/* Key Live Metrics Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
              <div className={`p-2.5 rounded-md border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>LTP / Change</div>
                <div className={`font-mono text-sm font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
                  Rs {formatNum(stock.ltp)}
                </div>
                <div
                  className={`font-mono text-[11px] tabular-nums ${
                    stock.changePct >= 0 ? theme.positiveText : theme.negativeText
                  }`}
                >
                  {formatPct(stock.changePct)} ({stock.absChange >= 0 ? '+' : ''}
                  {formatNum(stock.absChange)})
                </div>
              </div>

              <div className={`p-2.5 rounded-md border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Turnover / Trades</div>
                <div className={`font-mono text-sm font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
                  {formatCrore(stock.turnover)} Cr
                </div>
                <div className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
                  {formatInt(stock.transactions)} tx · Vol {formatInt(stock.volume)}
                </div>
              </div>

              <div className={`p-2.5 rounded-md border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Intraday Range</div>
                <div className={`font-mono text-sm font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
                  {formatNum(stock.low)} – {formatNum(stock.high)}
                </div>
                <div className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
                  Open {formatNum(stock.open)} · VWAP {stock.vwap ? formatNum(stock.vwap) : '—'}
                </div>
              </div>

              <div className={`p-2.5 rounded-md border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>RVOL / RTO</div>
                <div className={`font-mono text-sm font-bold tabular-nums mt-0.5 ${theme.warningText}`}>
                  {stock.rvol.toFixed(2)}x / {stock.rto.toFixed(2)}x
                </div>
                <div className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
                  1D Spike {stock.volumeSpikeRatio1d.toFixed(2)}x
                </div>
              </div>

              <div className={`p-2.5 rounded-md border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Anomaly / Mom</div>
                <div className={`font-mono text-sm font-bold tabular-nums mt-0.5 ${theme.accentText}`}>
                  {stock.anomalyScore} / {stock.priceMomentumScore}
                </div>
                <div className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
                  Opp {stock.compositeOpportunityScore}/100
                </div>
              </div>

              <div className={`p-2.5 rounded-md border ${theme.subSurface}`}>
                <div className={`text-[11px] ${theme.mutedText}`}>Baseline Class</div>
                <div className={`text-xs font-bold mt-0.5 ${theme.positiveText}`}>
                  {data.historicalComparison.activityClassification}
                </div>
                <div className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
                  {stock.historicalSamples} prior days
                </div>
              </div>
            </div>

            {/* 5-Factor Opportunity Score, Breakout, Divergence, Pattern & Liquidity Profile */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
              <div className={`p-3 rounded-lg border space-y-2 ${theme.subSurface}`}>
                <div className="flex items-center justify-between">
                  <span className={`font-semibold ${theme.headingText}`}>
                    Market Opportunity Score Breakdown
                  </span>
                  <span className={`font-mono font-bold ${theme.accentText}`}>
                    {stock.compositeOpportunityScore}/100 (Rank #{stock.ranks.opportunityRank})
                  </span>
                </div>
                <div className="space-y-1.5 font-mono text-[11px]">
                  {[
                    { label: 'RVOL Intensity', val: stock.opportunityBreakdown.rvolPts, max: 25 },
                    { label: 'Turnover Acceleration', val: stock.opportunityBreakdown.turnoverAccelPts, max: 25 },
                    { label: 'Price Momentum', val: stock.opportunityBreakdown.momentumPts, max: 20 },
                    { label: 'Volatility Expansion', val: stock.opportunityBreakdown.volatilityPts, max: 15 },
                    { label: 'Historical Activity', val: stock.opportunityBreakdown.historicalActivityPts, max: 15 },
                  ].map((item) => (
                    <div key={item.label} className="space-y-0.5">
                      <div className="flex justify-between">
                        <span className={`font-sans ${theme.mutedText}`}>{item.label}</span>
                        <span className={theme.bodyText}>{item.val.toFixed(1)}/{item.max}</span>
                      </div>
                      <div className={`h-1.5 rounded overflow-hidden ${theme.barTrack}`}>
                        <div
                          style={{ width: `${Math.min(100, (item.val / item.max) * 100)}%` }}
                          className="h-full bg-blue-500"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className={`p-3 rounded-lg border space-y-2 ${theme.subSurface}`}>
                <div className={`font-semibold ${theme.headingText}`}>
                  Structure, Divergence, Risk &amp; Liquidity
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <div className={theme.mutedText}>Breakout Watch</div>
                    <div className={`font-semibold ${theme.headingText}`}>
                      {stock.breakoutWatch.stage}
                    </div>
                    <div className={`font-mono ${theme.mutedText}`}>
                      20D H: {stock.breakoutWatch.high20d ? formatNum(stock.breakoutWatch.high20d, 1) : '—'} · 60D H: {stock.breakoutWatch.high60d ? formatNum(stock.breakoutWatch.high60d, 1) : '—'}
                    </div>
                  </div>
                  <div>
                    <div className={theme.mutedText}>Volume Divergence</div>
                    <div className={`font-semibold ${stock.divergenceType !== 'None' ? theme.warningText : theme.bodyText}`}>
                      {stock.divergenceType}
                    </div>
                    {stock.divergenceDetail && (
                      <div className={`line-clamp-2 ${theme.mutedText}`}>{stock.divergenceDetail}</div>
                    )}
                  </div>
                  <div>
                    <div className={theme.mutedText}>Volatility &amp; Risk</div>
                    <div className={`font-semibold ${theme.headingText}`}>
                      {stock.riskLevel} ({stock.volatilityScore.toFixed(0)}/100)
                    </div>
                    <div className={`font-mono ${theme.mutedText}`}>
                      20D σ {stock.hist20dVolatilityPct !== null ? `${stock.hist20dVolatilityPct.toFixed(2)}%` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className={theme.mutedText}>Liquidity Profile</div>
                    <div className={`font-semibold ${theme.headingText}`}>{stock.liquidityTier}</div>
                    <div className={`font-mono ${theme.mutedText}`}>
                      Amihud {stock.amihudIlliquidity.toFixed(2)}%/Cr
                    </div>
                  </div>
                </div>
                {stock.intradayPatterns.length > 0 && (
                  <div className={`pt-2 border-t text-[11px] ${theme.border}`}>
                    <span className={`font-semibold ${theme.accentText}`}>Patterns: </span>
                    <span className={theme.bodyText}>
                      {stock.intradayPatterns.map((p) => `${p.name} (${p.bias})`).join(' · ')}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Interactive Candlestick + Intraday Baseline Chart */}
            <div className={`rounded-lg border p-3 space-y-2 ${theme.subSurface}`}>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className={`font-semibold ${theme.bodyText}`}>
                  Daily Bars + Live Session Candle (Prev Close &amp; VWAP Overlays)
                </span>
                <span className={`text-[11px] font-mono ${theme.mutedText}`}>
                  {data.intradaySeries.length} intraday observations captured today
                </span>
              </div>
              <div ref={chartRef} className="w-full h-[280px]" />
            </div>

            {/* NEPSE Position Sizing & Brokerage Break-Even Calculator */}
            <div className={`rounded-lg border p-3.5 space-y-3 ${theme.subSurface}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Calculator className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
                  <span className={theme.headingText}>
                    NEPSE Position Sizing &amp; Break-Even Calculator
                  </span>
                </div>
                <div className="inline-flex items-center gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setCgtRatePct(7.5)}
                    className={`px-2 py-0.5 rounded border ${
                      cgtRatePct === 7.5 ? theme.activeChip : theme.inactiveChip
                    }`}
                  >
                    7.5% Short-Term CGT
                  </button>
                  <button
                    type="button"
                    onClick={() => setCgtRatePct(5)}
                    className={`px-2 py-0.5 rounded border ${
                      cgtRatePct === 5 ? theme.activeChip : theme.inactiveChip
                    }`}
                  >
                    5.0% Long-Term CGT
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <label className="space-y-1">
                  <span className={`block text-[11px] ${theme.mutedText}`}>Capital Budget (NPR)</span>
                  <input
                    type="number"
                    min={1000}
                    step={5000}
                    value={budgetNpr}
                    onChange={(e) => setBudgetNpr(e.target.value)}
                    className={`w-full px-2.5 py-1.5 font-mono rounded border ${theme.inputBg}`}
                  />
                </label>
                <label className="space-y-1">
                  <span className={`block text-[11px] ${theme.mutedText}`}>Target Exit (NPR)</span>
                  <input
                    type="number"
                    min={1}
                    step="0.5"
                    value={targetPrice}
                    onChange={(e) => setTargetPrice(e.target.value)}
                    className={`w-full px-2.5 py-1.5 font-mono rounded border ${theme.inputBg}`}
                  />
                </label>
                <label className="space-y-1">
                  <span className={`block text-[11px] ${theme.mutedText}`}>Stop Reference (NPR)</span>
                  <input
                    type="number"
                    min={1}
                    step="0.5"
                    value={stopPrice}
                    onChange={(e) => setStopPrice(e.target.value)}
                    className={`w-full px-2.5 py-1.5 font-mono rounded border ${theme.inputBg}`}
                  />
                </label>
              </div>

              {calc && (
                <div className={`grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 border-t text-xs font-mono tabular-nums ${theme.border}`}>
                  <div>
                    <div className={`text-[10px] font-sans ${theme.mutedText}`}>Est. Qty (10-lot)</div>
                    <div className={`font-bold ${theme.headingText}`}>{formatInt(calc.shares)} sh</div>
                  </div>
                  <div>
                    <div className={`text-[10px] font-sans ${theme.mutedText}`}>Total Buy Cost (incl. fees)</div>
                    <div className={`font-bold ${theme.headingText}`}>Rs {formatInt(Math.round(calc.totalBuyCost))}</div>
                  </div>
                  <div>
                    <div className={`text-[10px] font-sans ${theme.mutedText}`}>Round-Trip Break-Even</div>
                    <div className={`font-bold ${theme.warningText}`}>Rs {formatNum(calc.breakEvenSell, 2)}</div>
                  </div>
                  <div>
                    <div className={`text-[10px] font-sans ${theme.mutedText}`}>Net Profit at Target</div>
                    <div className={`font-bold ${calc.netProfit >= 0 ? theme.positiveText : theme.negativeText}`}>
                      {calc.netProfit >= 0 ? '+' : ''}Rs {formatInt(Math.round(calc.netProfit))}
                    </div>
                  </div>
                  <div>
                    <div className={`text-[10px] font-sans ${theme.mutedText}`}>Risk / Reward Ratio</div>
                    <div className={`font-bold ${theme.accentText}`}>
                      {calc.rrRatio !== null ? `1 : ${calc.rrRatio.toFixed(2)}` : '—'}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Genuine Order-Book Depth & Imbalance (shown honestly when NEPSE depth exists) */}
            {depth && (
              <div className={`rounded-lg border p-3 space-y-2 text-xs ${theme.subSurface}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={`font-semibold ${theme.headingText}`}>
                    Order-Book Imbalance &amp; Market Depth
                  </span>
                  {depth.available ? (
                    <span className={`font-mono font-semibold ${depth.pressureLabel === 'Bid-Heavy' ? theme.positiveText : depth.pressureLabel === 'Ask-Heavy' ? theme.negativeText : theme.bodyText}`}>
                      {depth.pressureLabel} ({depth.imbalancePct !== null ? `${depth.imbalancePct >= 0 ? '+' : ''}${depth.imbalancePct.toFixed(1)}%` : '—'}) · Buy {formatInt(depth.totalBuyQty)} / Sell {formatInt(depth.totalSellQty)}
                    </span>
                  ) : (
                    <span className={`text-[11px] ${theme.mutedText}`}>{depth.reason}</span>
                  )}
                </div>
                {depth.available && (
                  <div className="grid grid-cols-2 gap-3 font-mono text-[11px] tabular-nums">
                    <div>
                      <div className={`text-[10px] font-sans mb-1 ${theme.positiveText}`}>Top Bids</div>
                      {depth.bids.slice(0, 5).map((b, i) => (
                        <div key={i} className="flex justify-between">
                          <span>Rs {formatNum(b.price, 1)}</span>
                          <span>{formatInt(b.quantity)} ({b.orders})</span>
                        </div>
                      ))}
                    </div>
                    <div>
                      <div className={`text-[10px] font-sans mb-1 ${theme.negativeText}`}>Top Asks</div>
                      {depth.asks.slice(0, 5).map((a, i) => (
                        <div key={i} className="flex justify-between">
                          <span>Rs {formatNum(a.price, 1)}</span>
                          <span>{formatInt(a.quantity)} ({a.orders})</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Historical Baseline Comparison 1D vs 5D vs 20D */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className={`text-xs font-semibold uppercase tracking-wider ${theme.mutedText}`}>
                  Historical Baseline Comparison (1D / 5D / 20D)
                </h4>
                <span className={`text-[11px] ${theme.mutedText}`}>
                  {data.historicalComparison.baselineExplanation}
                </span>
              </div>
              <div className={`overflow-x-auto border rounded-md ${theme.border}`}>
                <table className="w-full text-xs text-left">
                  <thead className={`border-b ${theme.tableHeader}`}>
                    <tr>
                      <th className="px-3 py-2 font-medium">Window</th>
                      <th className="px-3 py-2 font-medium text-right">Ref Close</th>
                      <th className="px-3 py-2 font-medium text-right">Avg / Prev Volume</th>
                      <th className="px-3 py-2 font-medium text-right">Avg / Prev Turnover</th>
                      <th className="px-3 py-2 font-medium text-right">Ref Return %</th>
                    </tr>
                  </thead>
                  <tbody className={`divide-y font-mono tabular-nums ${theme.divider}`}>
                    <tr>
                      <td className={`px-3 py-2 font-sans font-medium ${theme.accentText}`}>
                        Current Session
                      </td>
                      <td className="px-3 py-2 text-right">{formatNum(stock.ltp)}</td>
                      <td className="px-3 py-2 text-right">{formatInt(stock.volume)}</td>
                      <td className="px-3 py-2 text-right">{formatCrore(stock.turnover)} Cr</td>
                      <td className="px-3 py-2 text-right">{formatPct(stock.changePct)}</td>
                    </tr>
                    <tr>
                      <td className={`px-3 py-2 font-sans ${theme.bodyText}`}>
                        Previous Day ({data.historicalComparison.prevDay.date ?? 'N/A'})
                      </td>
                      <td className="px-3 py-2 text-right">
                        {data.historicalComparison.prevDay.close !== null
                          ? formatNum(data.historicalComparison.prevDay.close)
                          : '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {data.historicalComparison.prevDay.volume !== null
                          ? formatInt(data.historicalComparison.prevDay.volume)
                          : '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {data.historicalComparison.prevDay.turnover !== null
                          ? `${formatCrore(data.historicalComparison.prevDay.turnover)} Cr`
                          : '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {data.historicalComparison.prevDay.changePct !== null
                          ? formatPct(data.historicalComparison.prevDay.changePct)
                          : '—'}
                      </td>
                    </tr>
                    <tr>
                      <td className={`px-3 py-2 font-sans ${theme.bodyText}`}>
                        5-Day Avg ({data.historicalComparison.avg5d.sessions} sessions)
                      </td>
                      <td className="px-3 py-2 text-right">—</td>
                      <td className="px-3 py-2 text-right">
                        {data.historicalComparison.avg5d.avgVolume !== null
                          ? formatInt(Math.round(data.historicalComparison.avg5d.avgVolume))
                          : '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {data.historicalComparison.avg5d.avgTurnover !== null
                          ? `${formatCrore(data.historicalComparison.avg5d.avgTurnover)} Cr`
                          : '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {data.historicalComparison.avg5d.avgChangePct !== null
                          ? formatPct(data.historicalComparison.avg5d.avgChangePct)
                          : '—'}
                      </td>
                    </tr>
                    <tr>
                      <td className={`px-3 py-2 font-sans ${theme.bodyText}`}>
                        20-Day Avg ({data.historicalComparison.avg20d.sessions} sessions)
                      </td>
                      <td className="px-3 py-2 text-right">—</td>
                      <td className="px-3 py-2 text-right">
                        {data.historicalComparison.avg20d.avgVolume !== null
                          ? formatInt(Math.round(data.historicalComparison.avg20d.avgVolume))
                          : '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {data.historicalComparison.avg20d.avgTurnover !== null
                          ? `${formatCrore(data.historicalComparison.avg20d.avgTurnover)} Cr`
                          : '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {data.historicalComparison.avg20d.avgChangePct !== null
                          ? formatPct(data.historicalComparison.avg20d.avgChangePct)
                          : '—'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {/* Explainable Quantitative Signals */}
            <div className="space-y-2">
              <h4 className={`text-xs font-semibold uppercase tracking-wider ${theme.mutedText}`}>
                Triggered Quantitative Signals ({stock.signals.length})
              </h4>
              {stock.signals.length === 0 ? (
                <div className={`text-xs ${theme.mutedText}`}>
                  No unusual anomaly or breakout threshold triggered for {symbol} on the current
                  baseline.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {stock.signals.map((sig) => (
                    <div
                      key={sig.category}
                      className={`p-2.5 rounded-md border text-xs space-y-1 ${theme.subSurface}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`font-semibold ${theme.headingText}`}>{sig.label}</span>
                        <span className={`font-mono tabular-nums ${theme.accentText}`}>
                          Score {sig.score}/100 · {sig.strength}
                        </span>
                      </div>
                      <div className={`text-[11px] ${theme.bodyText}`}>{sig.reason}</div>
                      <div className={`flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono ${theme.mutedText}`}>
                        <span>{sig.triggeredMetric}</span>
                        <span>
                          {sig.trend} · {sig.priceConfirmed ? 'Price Confirmed' : 'Divergent'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Deep Links to Rest of NEPSE Workbench */}
            <div className={`pt-3 border-t flex flex-wrap items-center justify-between gap-2 ${theme.border}`}>
              <span className={`text-[11px] ${theme.mutedText}`}>
                Analytical signal only — not financial advice. Open full research workspace:
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onInspectInExplorer(symbol);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
                >
                  <CandlestickChart className={`w-3.5 h-3.5 ${theme.accentText}`} />
                  <span>Stock Explorer</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenValuation(symbol);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
                >
                  <Scale className={`w-3.5 h-3.5 ${theme.positiveText}`} />
                  <span>Pricing &amp; Valuation</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onInspectInScreener(symbol);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
                >
                  <Award className={`w-3.5 h-3.5 ${theme.warningText}`} />
                  <span>9-Investor Dossier</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onInspectInAnalyzer(symbol);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
                >
                  <Crosshair className={`w-3.5 h-3.5 ${theme.accentText}`} />
                  <span>ICT / SMC Analyzer</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
