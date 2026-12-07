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
import { BarChart3, CandlestickChart, Flame, Gauge, Grid3X3, ScatterChart } from 'lucide-react';
import type {
  LivePulsePoint,
  LiveStockDeepDive,
  LiveStockQuantum,
} from '../../types/liveMarket';
import { formatCrore, formatInt, formatNum, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LiveChartsSuiteProps {
  stocks: LiveStockQuantum[];
  pulses: LivePulsePoint[];
  selectedSymbol: string;
  theme: LiveThemeTokens;
  onSelectSymbol: (sym: string) => void;
  onOpenDeepDive: (sym: string) => void;
}

type ChartTab =
  | 'price_action'
  | 'heatmap'
  | 'turnover_pulse'
  | 'volume_explosion'
  | 'breadth_pulse'
  | 'scatter';

type HeatmapMetric =
  | 'changePct'
  | 'volume'
  | 'turnover'
  | 'rvol'
  | 'rto'
  | 'priceMomentumScore'
  | 'anomalyScore';

export const LiveChartsSuite: React.FC<LiveChartsSuiteProps> = ({
  stocks,
  pulses,
  selectedSymbol,
  theme,
  onSelectSymbol,
  onOpenDeepDive,
}) => {
  const [activeChart, setActiveChart] = useState<ChartTab>('heatmap');
  const [heatmapMetric, setHeatmapMetric] = useState<HeatmapMetric>('changePct');
  const [deepDive, setDeepDive] = useState<LiveStockDeepDive | null>(null);
  const [hoverScatter, setHoverScatter] = useState<LiveStockQuantum | null>(null);

  const chartContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!selectedSymbol || activeChart !== 'price_action') return;
    let cancelled = false;
    fetch(`/api/live/stock/${encodeURIComponent(selectedSymbol)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: LiveStockDeepDive | null) => {
        if (!cancelled && data) setDeepDive(data);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [selectedSymbol, activeChart, stocks.length]);

  useEffect(() => {
    if (activeChart !== 'price_action' || !chartContainerRef.current) return;
    const container = chartContainerRef.current;
    const bars = deepDive?.dailyBars || [];
    const liveStock = stocks.find((s) => s.symbol === selectedSymbol) || deepDive?.stock;
    if (bars.length === 0 && !liveStock) return;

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
      timeScale: { borderColor: theme.chartBorder, timeVisible: true },
      width: container.clientWidth || 720,
      height: 360,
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
    chart.priceScale('').applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 },
    });

    const candles: CandlestickData<Time>[] = bars.map((b) => ({
      time: b.date as Time,
      open: b.open || b.close,
      high: b.high || b.close,
      low: b.low || b.close,
      close: b.close,
    }));
    const vols: HistogramData<Time>[] = bars.map((b) => ({
      time: b.date as Time,
      value: b.volume,
      color: (b.diff_pct ?? 0) >= 0 ? 'rgba(16, 185, 129, 0.35)' : 'rgba(244, 63, 94, 0.35)',
    }));

    if (liveStock && liveStock.ltp > 0) {
      const liveDateStr = (liveStock.lastUpdatedTime || new Date().toISOString()).slice(0, 10);
      const lastBarDate = candles.length > 0 ? String(candles[candles.length - 1].time) : '';
      const liveCandle: CandlestickData<Time> = {
        time: liveDateStr as Time,
        open: liveStock.open || liveStock.prevClose || liveStock.ltp,
        high: Math.max(liveStock.high || liveStock.ltp, liveStock.ltp),
        low: Math.min(liveStock.low || liveStock.ltp, liveStock.ltp),
        close: liveStock.ltp,
      };
      const liveVol: HistogramData<Time> = {
        time: liveDateStr as Time,
        value: liveStock.volume,
        color: liveStock.changePct >= 0 ? 'rgba(16, 185, 129, 0.65)' : 'rgba(244, 63, 94, 0.65)',
      };
      if (lastBarDate === liveDateStr) {
        candles[candles.length - 1] = liveCandle;
        vols[vols.length - 1] = liveVol;
      } else if (liveDateStr > lastBarDate) {
        candles.push(liveCandle);
        vols.push(liveVol);
      }

      if (liveStock.vwap && liveStock.vwap > 0) {
        candleSeries.createPriceLine({
          price: liveStock.vwap,
          color: theme.isDark ? '#38bdf8' : '#0284c7',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'VWAP',
        });
      }
      candleSeries.createPriceLine({
        price: liveStock.prevClose,
        color: '#64748b',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'Prev Close',
      });
    }

    candleSeries.setData(candles);
    volSeries.setData(vols);
    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      if (chartContainerRef.current) {
        chart.applyOptions({ width: chartContainerRef.current.clientWidth });
      }
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [activeChart, deepDive, selectedSymbol, stocks, theme]);

  const heatmapTiles = useMemo(() => {
    const active = stocks.filter((s) => s.turnover > 0 || s.volume > 0);
    const sorted = [...active].sort((a, b) => {
      if (heatmapMetric === 'volume') return b.volume - a.volume;
      if (heatmapMetric === 'rvol') return b.rvol - a.rvol;
      if (heatmapMetric === 'rto') return b.rto - a.rto;
      if (heatmapMetric === 'priceMomentumScore') return b.priceMomentumScore - a.priceMomentumScore;
      if (heatmapMetric === 'anomalyScore') return b.anomalyScore - a.anomalyScore;
      return b.turnover - a.turnover;
    });
    return sorted.slice(0, 72);
  }, [stocks, heatmapMetric]);

  const topTurnoverContributors = useMemo(
    () => [...stocks].sort((a, b) => b.turnover - a.turnover).slice(0, 12),
    [stocks]
  );

  const topVolumeExplosions = useMemo(
    () =>
      [...stocks]
        .filter((s) => s.turnover >= 400_000)
        .sort((a, b) => b.rvol - a.rvol)
        .slice(0, 12),
    [stocks]
  );

  const scatterStocks = useMemo(
    () =>
      [...stocks]
        .filter((s) => s.turnover >= 500_000 && s.rvol > 0)
        .sort((a, b) => b.turnover - a.turnover)
        .slice(0, 80),
    [stocks]
  );

  const activeLiveStock = stocks.find((s) => s.symbol === selectedSymbol) || stocks[0] || null;

  const chartTabs: Array<{ id: ChartTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'heatmap', label: 'D · Stock Activity Heatmap', icon: Grid3X3 },
    { id: 'price_action', label: 'C · Live Price Action', icon: CandlestickChart },
    { id: 'turnover_pulse', label: 'A · Market Turnover Pulse', icon: BarChart3 },
    { id: 'volume_explosion', label: 'B · Volume Explosion', icon: Flame },
    { id: 'breadth_pulse', label: 'E · Breadth Pulse', icon: Gauge },
    { id: 'scatter', label: 'F · Volume × Turnover Scatter', icon: ScatterChart },
  ];

  const getTileColor = (s: LiveStockQuantum): string => {
    if (theme.isDark) {
      if (heatmapMetric === 'changePct') {
        if (s.changePct >= 5) return 'bg-emerald-600/80 border-emerald-400/50 text-white';
        if (s.changePct >= 2) return 'bg-emerald-700/65 border-emerald-500/40 text-emerald-50';
        if (s.changePct > 0.05) return 'bg-emerald-900/55 border-emerald-700/50 text-emerald-200';
        if (s.changePct <= -5) return 'bg-rose-600/80 border-rose-400/50 text-white';
        if (s.changePct <= -2) return 'bg-rose-700/65 border-rose-500/40 text-rose-50';
        if (s.changePct < -0.05) return 'bg-rose-900/55 border-rose-700/50 text-rose-200';
        return 'bg-slate-800/80 border-slate-700 text-slate-200';
      }
      const val =
        heatmapMetric === 'rvol'
          ? s.rvol
          : heatmapMetric === 'rto'
            ? s.rto
            : heatmapMetric === 'anomalyScore'
              ? s.anomalyScore / 30
              : heatmapMetric === 'priceMomentumScore'
                ? s.priceMomentumScore / 30
                : s.turnover / 3e7;
      if (val >= 2.5) return 'bg-sky-600/80 border-sky-400/50 text-white';
      if (val >= 1.6) return 'bg-blue-700/65 border-blue-500/40 text-blue-50';
      if (val >= 1.0) return 'bg-slate-800/90 border-slate-600 text-slate-100';
      return 'bg-slate-900 border-slate-800 text-slate-300';
    }

    // Light institutional palette
    if (heatmapMetric === 'changePct') {
      if (s.changePct >= 5) return 'bg-emerald-600 border-emerald-700 text-white';
      if (s.changePct >= 2) return 'bg-emerald-500 border-emerald-600 text-white';
      if (s.changePct > 0.05) return 'bg-emerald-50 border-emerald-300 text-emerald-900';
      if (s.changePct <= -5) return 'bg-rose-600 border-rose-700 text-white';
      if (s.changePct <= -2) return 'bg-rose-500 border-rose-600 text-white';
      if (s.changePct < -0.05) return 'bg-rose-50 border-rose-300 text-rose-900';
      return 'bg-slate-100 border-slate-300 text-slate-800';
    }
    const val =
      heatmapMetric === 'rvol'
        ? s.rvol
        : heatmapMetric === 'rto'
          ? s.rto
          : heatmapMetric === 'anomalyScore'
            ? s.anomalyScore / 30
            : heatmapMetric === 'priceMomentumScore'
              ? s.priceMomentumScore / 30
              : s.turnover / 3e7;
    if (val >= 2.5) return 'bg-blue-600 border-blue-700 text-white';
    if (val >= 1.6) return 'bg-sky-100 border-sky-300 text-sky-900';
    if (val >= 1.0) return 'bg-slate-100 border-slate-300 text-slate-900';
    return 'bg-white border-slate-200 text-slate-700';
  };

  return (
    <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className={`flex flex-wrap items-center gap-1 p-1 rounded-lg border ${theme.segmentedBg}`}>
          {chartTabs.map((t) => {
            const Icon = t.icon;
            const active = activeChart === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveChart(t.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active ? theme.activeTab : theme.inactiveTab
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {activeChart === 'heatmap' && (
          <div className="flex flex-wrap items-center gap-1 text-xs">
            {(
              [
                ['changePct', '% Change'],
                ['turnover', 'Turnover'],
                ['volume', 'Volume'],
                ['rvol', 'RVOL'],
                ['rto', 'RTO'],
                ['priceMomentumScore', 'Momentum'],
                ['anomalyScore', 'Anomaly'],
              ] as Array<[HeatmapMetric, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setHeatmapMetric(k)}
                className={`px-2 py-1 rounded border text-[11px] font-medium transition-colors whitespace-nowrap ${
                  heatmapMetric === k ? theme.activeChip : theme.inactiveChip
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* CHART D: Stock Activity Heatmap */}
      {activeChart === 'heatmap' && (
        <div className="space-y-2">
          <div className={`text-xs flex items-center justify-between ${theme.mutedText}`}>
            <span>
              Top 72 active NEPSE equities ranked &amp; colored by{' '}
              <strong className={theme.headingText}>{heatmapMetric}</strong> (click any tile to open
              Live Deep Dive)
            </span>
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-12 gap-1.5">
            {heatmapTiles.map((s) => {
              const metricDisplay =
                heatmapMetric === 'changePct'
                  ? `${s.changePct >= 0 ? '+' : ''}${s.changePct.toFixed(2)}%`
                  : heatmapMetric === 'turnover'
                    ? `${formatCrore(s.turnover, 1)}Cr`
                    : heatmapMetric === 'volume'
                      ? formatInt(s.volume)
                      : heatmapMetric === 'rvol'
                        ? `${s.rvol.toFixed(2)}x`
                        : heatmapMetric === 'rto'
                          ? `${s.rto.toFixed(2)}x`
                          : heatmapMetric === 'priceMomentumScore'
                            ? `${s.priceMomentumScore.toFixed(0)}pts`
                            : `${s.anomalyScore.toFixed(0)}pts`;

              return (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => {
                    onSelectSymbol(s.symbol);
                    onOpenDeepDive(s.symbol);
                  }}
                  title={`${s.symbol} (${s.companyName}) · LTP Rs ${s.ltp.toFixed(1)} · Turn ${formatCrore(
                    s.turnover
                  )} Cr · RVOL ${s.rvol.toFixed(2)}x · Anomaly ${s.anomalyScore.toFixed(0)}`}
                  className={`p-2 rounded border text-left transition-transform hover:scale-[1.03] ${getTileColor(
                    s
                  )}`}
                >
                  <div className="font-mono font-bold text-xs truncate">{s.symbol}</div>
                  <div className="font-mono text-[11px] tabular-nums">{metricDisplay}</div>
                  <div className="font-mono text-[10px] opacity-85 tabular-nums">
                    Rs {s.ltp.toFixed(0)}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* CHART C: Live Price Action (Lightweight Charts) */}
      {activeChart === 'price_action' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <select
                aria-label="Select ticker for live chart"
                value={selectedSymbol}
                onChange={(e) => onSelectSymbol(e.target.value)}
                className={`px-3 py-1.5 text-xs font-mono font-semibold rounded-md border ${theme.inputBg}`}
              >
                {stocks.slice(0, 120).map((s) => (
                  <option key={s.symbol} value={s.symbol}>
                    {s.symbol} · Rs {s.ltp.toFixed(1)} ({formatPct(s.changePct)})
                  </option>
                ))}
              </select>
              {activeLiveStock && (
                <div className={`flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums ${theme.bodyText}`}>
                  <span>LTP Rs {formatNum(activeLiveStock.ltp, 1)}</span>
                  <span
                    className={
                      activeLiveStock.changePct >= 0 ? theme.positiveText : theme.negativeText
                    }
                  >
                    {formatPct(activeLiveStock.changePct)}
                  </span>
                  <span>H {formatNum(activeLiveStock.high, 1)}</span>
                  <span>L {formatNum(activeLiveStock.low, 1)}</span>
                  <span>VWAP {activeLiveStock.vwap ? formatNum(activeLiveStock.vwap, 1) : '—'}</span>
                  <span>Mom {activeLiveStock.priceMomentumScore.toFixed(0)}/100</span>
                </div>
              )}
            </div>
            {activeLiveStock && (
              <button
                type="button"
                onClick={() => onOpenDeepDive(activeLiveStock.symbol)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap ${theme.subSurface} ${theme.accentText} ${theme.subSurfaceHover}`}
              >
                Open {activeLiveStock.symbol} Deep Dive
              </button>
            )}
          </div>
          <div
            ref={chartContainerRef}
            className={`w-full h-[360px] rounded-lg border overflow-hidden ${theme.border}`}
            style={{ backgroundColor: theme.chartBg }}
          />
          {deepDive && deepDive.intradaySeries.length > 1 && (
            <div className={`text-[11px] font-mono ${theme.mutedText}`}>
              Intraday tick observations recorded today: {deepDive.intradaySeries.length} points (
              {deepDive.intradaySeries[0].timeLabel} →{' '}
              {deepDive.intradaySeries[deepDive.intradaySeries.length - 1].timeLabel} NPT).
            </div>
          )}
        </div>
      )}

      {/* CHART A: Market Turnover Pulse */}
      {activeChart === 'turnover_pulse' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className={`lg:col-span-7 border rounded-lg p-3.5 space-y-2 ${theme.subSurface}`}>
            <div className="flex items-center justify-between text-xs">
              <span className={`font-semibold ${theme.bodyText}`}>
                Cumulative Session Turnover Progression
              </span>
              <span className={`font-mono tabular-nums ${theme.mutedText}`}>
                {pulses.length} recorded intervals
              </span>
            </div>
            {pulses.length === 0 ? (
              <div className={`h-56 flex items-center justify-center text-xs ${theme.mutedText}`}>
                Collecting intraday turnover pulses… Keep terminal open during active trading.
              </div>
            ) : (
              <div className="h-56 w-full">
                {(() => {
                  const maxT = Math.max(...pulses.map((p) => p.totalTurnover), 1);
                  const minT = Math.min(...pulses.map((p) => p.totalTurnover));
                  const span = Math.max(1, maxT - minT);
                  const pts = pulses
                    .map((p, i) => {
                      const x = pulses.length === 1 ? 300 : (i / (pulses.length - 1)) * 580 + 10;
                      const y = 190 - ((p.totalTurnover - minT) / span) * 160;
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(' ');
                  const strokeCol = theme.isDark ? '#38bdf8' : '#2563eb';
                  return (
                    <svg viewBox="0 0 600 210" className="w-full h-full">
                      <polyline
                        fill="none"
                        stroke={strokeCol}
                        strokeWidth="2.5"
                        points={pts}
                      />
                      {pulses.map((p, i) => {
                        const x = pulses.length === 1 ? 300 : (i / (pulses.length - 1)) * 580 + 10;
                        const y = 190 - ((p.totalTurnover - minT) / span) * 160;
                        return (
                          <circle key={p.timestamp} cx={x} cy={y} r="3" fill={strokeCol}>
                            <title>
                              {p.timeLabel} · Total Rs {formatCrore(p.totalTurnover)} Cr (+
                              {formatCrore(p.turnoverDelta)} Cr)
                            </title>
                          </circle>
                        );
                      })}
                    </svg>
                  );
                })()}
              </div>
            )}
          </div>

          <div className={`lg:col-span-5 border rounded-lg p-3.5 space-y-2 ${theme.subSurface}`}>
            <div className={`text-xs font-semibold ${theme.bodyText}`}>
              Top Stock Turnover Contributions
            </div>
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {topTurnoverContributors.map((s) => {
                const maxTurn = topTurnoverContributors[0]?.turnover || 1;
                const w = (s.turnover / maxTurn) * 100;
                return (
                  <button
                    key={s.symbol}
                    type="button"
                    onClick={() => onOpenDeepDive(s.symbol)}
                    className={`w-full text-left space-y-1 p-1 rounded transition-colors ${theme.tableRowHover}`}
                  >
                    <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                      <span className={`font-semibold ${theme.headingText}`}>
                        {s.symbol}{' '}
                        <span className={`font-normal ${theme.mutedText}`}>({s.rto.toFixed(2)}x RTO)</span>
                      </span>
                      <span className={s.changePct >= 0 ? theme.positiveText : theme.negativeText}>
                        Rs {formatCrore(s.turnover)} Cr ({formatPct(s.changePct)})
                      </span>
                    </div>
                    <div className={`h-1.5 rounded overflow-hidden ${theme.barTrack}`}>
                      <div
                        style={{ width: `${w}%` }}
                        className={s.changePct >= 0 ? 'h-full bg-emerald-500' : 'h-full bg-rose-500'}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* CHART B: Volume Explosion Monitor */}
      {activeChart === 'volume_explosion' && (
        <div className={`border rounded-lg p-4 space-y-3 ${theme.subSurface}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className={`font-semibold ${theme.bodyText}`}>
              Time-Normalized Relative Volume (RVOL) Explosion Leaders
            </span>
            <span className={theme.mutedText}>
              Comparing live volume vs normalized historical baseline (bars scaled to leader RVOL)
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {topVolumeExplosions.map((s) => {
              const maxRvol = Math.max(topVolumeExplosions[0]?.rvol || 3, 3);
              const barPct = Math.min(100, (s.rvol / maxRvol) * 100);
              return (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => onOpenDeepDive(s.symbol)}
                  className={`text-left p-2.5 rounded-lg border transition-colors space-y-1.5 ${theme.sectionCard} ${theme.subSurfaceHover}`}
                >
                  <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                    <span className={`font-bold ${theme.headingText}`}>
                      {s.symbol}{' '}
                      <span className={`font-normal ${theme.mutedText}`}>· {s.sector}</span>
                    </span>
                    <span className={`font-semibold ${theme.warningText}`}>{s.rvol.toFixed(2)}x RVOL</span>
                  </div>
                  <div className={`h-2 rounded overflow-hidden ${theme.barTrack}`}>
                    <div
                      style={{ width: `${barPct}%` }}
                      className={s.changePct >= 0 ? 'h-full bg-emerald-500' : 'h-full bg-amber-500'}
                    />
                  </div>
                  <div className={`flex items-center justify-between text-[11px] font-mono tabular-nums ${theme.mutedText}`}>
                    <span>
                      Vol {formatInt(s.volume)} (20D avg{' '}
                      {s.avg20dVolume ? formatInt(s.avg20dVolume) : '—'})
                    </span>
                    <span className={s.changePct >= 0 ? theme.positiveText : theme.negativeText}>
                      Rs {s.ltp.toFixed(1)} ({formatPct(s.changePct)})
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* CHART E: Market Breadth Pulse */}
      {activeChart === 'breadth_pulse' && (
        <div className={`border rounded-lg p-4 space-y-3 ${theme.subSurface}`}>
          <div className="flex items-center justify-between text-xs">
            <span className={`font-semibold ${theme.bodyText}`}>
              Advancers vs Decliners Trajectory Across Recorded Intervals
            </span>
            <span className={`font-mono tabular-nums ${theme.mutedText}`}>
              {pulses.length} interval(s)
            </span>
          </div>
          {pulses.length === 0 ? (
            <div className={`h-52 flex items-center justify-center text-xs ${theme.mutedText}`}>
              Breadth trajectory will populate as session snapshots accumulate.
            </div>
          ) : (
            <div className="space-y-2">
              <div className="h-52 w-full">
                {(() => {
                  const maxBreadth = Math.max(
                    ...pulses.flatMap((p) => [p.advancers, p.decliners]),
                    10
                  );
                  const advPts = pulses
                    .map((p, i) => {
                      const x = pulses.length === 1 ? 300 : (i / (pulses.length - 1)) * 580 + 10;
                      const y = 190 - (p.advancers / maxBreadth) * 165;
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(' ');
                  const decPts = pulses
                    .map((p, i) => {
                      const x = pulses.length === 1 ? 300 : (i / (pulses.length - 1)) * 580 + 10;
                      const y = 190 - (p.decliners / maxBreadth) * 165;
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(' ');
                  return (
                    <svg viewBox="0 0 600 205" className="w-full h-full">
                      <polyline fill="none" stroke="#10b981" strokeWidth="2.5" points={advPts} />
                      <polyline fill="none" stroke="#f43f5e" strokeWidth="2.5" points={decPts} />
                    </svg>
                  );
                })()}
              </div>
              <div className={`flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums ${theme.bodyText}`}>
                <span className={theme.positiveText}>
                  Latest Advancers: {pulses[pulses.length - 1].advancers}
                </span>
                <span className={theme.negativeText}>
                  Latest Decliners: {pulses[pulses.length - 1].decliners}
                </span>
                <span className={theme.mutedText}>
                  Unchanged: {pulses[pulses.length - 1].unchanged}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* CHART F: Volume vs Turnover & Price Scatterplot */}
      {activeChart === 'scatter' && (
        <div className={`border rounded-lg p-4 space-y-3 ${theme.subSurface}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className={`font-semibold ${theme.bodyText}`}>
              Relative Volume (RVOL) vs % Price Change (bubble size = Turnover)
            </span>
            {hoverScatter ? (
              <span className={`font-mono tabular-nums ${theme.accentText}`}>
                {hoverScatter.symbol}: {formatPct(hoverScatter.changePct)} · RVOL{' '}
                {hoverScatter.rvol.toFixed(2)}x · RTO {hoverScatter.rto.toFixed(2)}x · Rs{' '}
                {formatCrore(hoverScatter.turnover)} Cr
              </span>
            ) : (
              <span className={theme.mutedText}>Hover or click any bubble to inspect</span>
            )}
          </div>
          <div className="h-72 w-full">
            {(() => {
              const maxRvol = Math.min(8, Math.max(3, ...scatterStocks.map((s) => s.rvol)));
              const maxTurn = Math.max(...scatterStocks.map((s) => s.turnover), 1);
              const axisStroke = theme.isDark ? '#334155' : '#cbd5e1';
              const axisText = theme.isDark ? '#64748b' : '#475569';
              const bubbleStroke = theme.isDark ? '#0f172a' : '#ffffff';
              const labelFill = theme.isDark ? '#f8fafc' : '#0f172a';
              return (
                <svg viewBox="0 0 720 280" className="w-full h-full">
                  <line x1="40" y1="140" x2="700" y2="140" stroke={axisStroke} strokeDasharray="4 4" />
                  <line x1="150" y1="20" x2="150" y2="255" stroke={axisStroke} strokeDasharray="4 4" />
                  <text x="615" y="134" fill={axisText} fontSize="10">
                    0% Price Δ
                  </text>
                  <text x="155" y="30" fill={axisText} fontSize="10">
                    1.0x RVOL
                  </text>
                  {scatterStocks.map((s) => {
                    const cx = 40 + (Math.min(maxRvol, s.rvol) / maxRvol) * 650;
                    const clampedPct = Math.max(-10, Math.min(10, s.changePct));
                    const cy = 140 - (clampedPct / 10) * 115;
                    const r = 4 + Math.sqrt(s.turnover / maxTurn) * 16;
                    const fill =
                      s.changePct > 0.5
                        ? 'rgba(16, 185, 129, 0.72)'
                        : s.changePct < -0.5
                          ? 'rgba(244, 63, 94, 0.72)'
                          : 'rgba(14, 165, 233, 0.7)';
                    return (
                      <g
                        key={s.symbol}
                        className="cursor-pointer"
                        onMouseEnter={() => setHoverScatter(s)}
                        onClick={() => onOpenDeepDive(s.symbol)}
                      >
                        <circle cx={cx} cy={cy} r={r} fill={fill} stroke={bubbleStroke} strokeWidth="1" />
                        {r >= 9 && (
                          <text
                            x={cx}
                            y={cy + 3}
                            textAnchor="middle"
                            fill={labelFill}
                            fontSize="9"
                            fontWeight="600"
                            fontFamily="JetBrains Mono, monospace"
                          >
                            {s.symbol}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              );
            })()}
          </div>
        </div>
      )}
    </section>
  );
};
