import React, { useMemo, useState } from 'react';
import { Activity, ShieldAlert, Target, TrendingUp } from 'lucide-react';
import type { BullishPatternCandidateRead } from '../../types/tradeDesk';

interface PatternSetupCardVisualProps {
  symbol: string;
  pattern: BullishPatternCandidateRead;
  compact?: boolean;
}

const STAGE_TAG_STYLES: Record<BullishPatternCandidateRead['stage'], string> = {
  'Pre-Surge Coil':
    'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800/70',
  'Early Ignition':
    'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/70',
  'Breakout Confirmation':
    'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/70',
  Extended:
    'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
};

function fmtPrice(v: number): string {
  return v >= 100 ? v.toFixed(1) : v.toFixed(2);
}

export const PatternSetupCardVisual: React.FC<PatternSetupCardVisualProps> = ({
  symbol,
  pattern,
  compact = false,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const { miniChart } = pattern;
  const bars = miniChart.bars;

  const chartCalc = useMemo(() => {
    const W = 640;
    const H = compact ? 185 : 215;
    const padL = 8;
    const padR = 54;
    const padTop = 14;
    const padBot = 14;
    const plotW = W - padL - padR;
    const priceTop = padTop;
    const priceBot = H - padBot - 44;
    const volTop = priceBot + 8;
    const volBot = H - padBot;

    const priceValues: number[] = [
      miniChart.confirmLevel,
      miniChart.entryLow,
      miniChart.entryHigh,
      miniChart.stopLoss,
      miniChart.supportStartPrice,
      miniChart.supportEndPrice,
    ];
    for (const b of bars) {
      priceValues.push(b.high, b.low);
    }
    const rawMin = Math.min(...priceValues.filter((v) => Number.isFinite(v) && v > 0));
    const rawMax = Math.max(...priceValues.filter((v) => Number.isFinite(v) && v > 0));
    const span = Math.max(1, rawMax - rawMin);
    const minP = rawMin - span * 0.06;
    const maxP = rawMax + span * 0.08;
    const pSpan = Math.max(0.5, maxP - minP);

    const maxVol = Math.max(1, ...bars.map((b) => b.volume));
    const avgVol =
      bars.length > 0 ? bars.reduce((acc, b) => acc + b.volume, 0) / bars.length : 1;

    const xAt = (i: number) =>
      bars.length <= 1 ? padL + plotW / 2 : padL + ((i + 0.5) / bars.length) * plotW;
    const yAt = (p: number) =>
      priceBot - ((p - minP) / pSpan) * Math.max(10, priceBot - priceTop);
    const volY = (v: number) =>
      volBot - (Math.min(1, v / maxVol)) * Math.max(6, volBot - volTop);

    return {
      W,
      H,
      padL,
      padR,
      plotW,
      priceTop,
      priceBot,
      volTop,
      volBot,
      avgVol,
      xAt,
      yAt,
      volY,
      candleW: Math.max(2.2, Math.min(16, (plotW / Math.max(1, bars.length)) * 0.56)),
    };
  }, [bars, compact, miniChart]);

  const activeBar =
    hoveredIdx !== null && bars[hoveredIdx]
      ? bars[hoveredIdx]
      : bars.length > 0
        ? bars[bars.length - 1]
        : null;

  const supportStartIdx =
    pattern.category === 'downtrend_reversal' && miniChart.troughIdx !== null
      ? miniChart.troughIdx
      : Math.max(0, Math.floor(bars.length * 0.08));
  const supportEndIdx = Math.max(supportStartIdx + 1, bars.length - 1);

  const factorMeters = [
    { label: 'Accumulation', value: pattern.scores.accumulationQuality },
    { label: 'Volume', value: pattern.scores.volumeStrength },
    { label: 'Structure', value: pattern.scores.priceStructure },
    { label: 'Breakout Pot.', value: pattern.scores.breakoutPotential },
    { label: 'R:R Quality', value: pattern.scores.riskRewardScore },
  ];

  const distLabel =
    pattern.distToConfirmPct >= 0
      ? `+${pattern.distToConfirmPct.toFixed(1)}% above BO`
      : `${pattern.distToConfirmPct.toFixed(1)}% to BO`;

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-3 space-y-2.5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-mono font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200">
            <TrendingUp className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
            {pattern.category === 'accum_explosive' ? 'Pattern 1' : 'Pattern 2'}
          </span>
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
            {pattern.patternTitle}
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 text-[10px] font-mono font-semibold ${STAGE_TAG_STYLES[pattern.stage]}`}
          >
            {pattern.stage}
          </span>
          {pattern.isPreSurge && (
            <span className="rounded border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 px-1.5 py-0.5 text-[10px] font-mono font-semibold uppercase text-emerald-700 dark:text-emerald-300">
              Pre-Surge Priority
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
          <span className="text-slate-500 dark:text-slate-400">Rank Score</span>
          <span className="font-bold text-slate-900 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded px-1.5 py-0.5">
            {pattern.scores.compositeScore.toFixed(0)}/100
          </span>
        </div>
      </div>

      {/* Interactive OHLC Inspection Telemetry */}
      {activeBar && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 rounded px-2 py-1">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              {symbol} · {activeBar.date}
            </span>
            <span>O {fmtPrice(activeBar.open)}</span>
            <span>H {fmtPrice(activeBar.high)}</span>
            <span>L {fmtPrice(activeBar.low)}</span>
            <span
              className={
                activeBar.close >= activeBar.open
                  ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                  : 'text-rose-600 dark:text-rose-400 font-semibold'
              }
            >
              C {fmtPrice(activeBar.close)}
            </span>
            <span>Vol {activeBar.volume.toLocaleString('en-US')}</span>
          </div>
          <span className="text-slate-500 dark:text-slate-400">
            {distLabel} · Green {pattern.greenCandleRatioPct.toFixed(0)}% · U/D {pattern.upDownVolRatio.toFixed(2)}x
          </span>
        </div>
      )}

      {/* Interactive Candlestick + Structural Lines SVG */}
      {bars.length >= 5 && (
        <div className="w-full overflow-hidden rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/70">
          <svg
            viewBox={`0 0 ${chartCalc.W} ${chartCalc.H}`}
            className="w-full h-auto block select-none"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {/* Entry Zone shaded band */}
            <rect
              x={chartCalc.padL}
              y={Math.min(chartCalc.yAt(miniChart.entryHigh), chartCalc.yAt(miniChart.entryLow))}
              width={chartCalc.plotW}
              height={Math.max(
                2,
                Math.abs(chartCalc.yAt(miniChart.entryLow) - chartCalc.yAt(miniChart.entryHigh))
              )}
              className="fill-emerald-500/12"
            />

            {/* Divider between price and volume */}
            <line
              x1={chartCalc.padL}
              y1={chartCalc.priceBot + 4}
              x2={chartCalc.W - chartCalc.padR}
              y2={chartCalc.priceBot + 4}
              className="stroke-slate-200 dark:stroke-slate-800"
              strokeWidth={1}
            />

            {/* Stop-loss horizontal dashed line */}
            <line
              x1={chartCalc.padL}
              y1={chartCalc.yAt(miniChart.stopLoss)}
              x2={chartCalc.W - chartCalc.padR}
              y2={chartCalc.yAt(miniChart.stopLoss)}
              stroke="#f43f5e"
              strokeWidth={1.2}
              strokeDasharray="4 3"
            />
            <text
              x={chartCalc.W - chartCalc.padR + 4}
              y={chartCalc.yAt(miniChart.stopLoss) + 3}
              className="fill-rose-600 dark:fill-rose-400 text-[9px] font-mono font-semibold"
            >
              SL {fmtPrice(miniChart.stopLoss)}
            </text>

            {/* Breakout Confirmation level dashed line */}
            <line
              x1={chartCalc.padL}
              y1={chartCalc.yAt(miniChart.confirmLevel)}
              x2={chartCalc.W - chartCalc.padR}
              y2={chartCalc.yAt(miniChart.confirmLevel)}
              stroke="#10b981"
              strokeWidth={1.35}
              strokeDasharray="5 3"
            />
            <text
              x={chartCalc.W - chartCalc.padR + 4}
              y={chartCalc.yAt(miniChart.confirmLevel) + 3}
              className="fill-emerald-700 dark:fill-emerald-400 text-[9px] font-mono font-semibold"
            >
              BO {fmtPrice(miniChart.confirmLevel)}
            </text>

            {/* Rising Support / Higher-Low Trendline */}
            {bars.length >= 4 && (
              <line
                x1={chartCalc.xAt(supportStartIdx)}
                y1={chartCalc.yAt(miniChart.supportStartPrice)}
                x2={chartCalc.xAt(supportEndIdx)}
                y2={chartCalc.yAt(miniChart.supportEndPrice)}
                stroke="#3b82f6"
                strokeWidth={1.75}
                strokeLinecap="round"
              />
            )}

            {/* Candlesticks & Volume Bars */}
            {bars.map((b, i) => {
              const cx = chartCalc.xAt(i);
              const isBull = b.close >= b.open;
              const yOpen = chartCalc.yAt(b.open);
              const yClose = chartCalc.yAt(b.close);
              const yHigh = chartCalc.yAt(b.high);
              const yLow = chartCalc.yAt(b.low);
              const bodyTop = Math.min(yOpen, yClose);
              const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
              const vy = chartCalc.volY(b.volume);
              const vH = Math.max(1.5, chartCalc.volBot - vy);
              const isVolSpike = b.volume >= chartCalc.avgVol * 1.45;
              const isHovered = hoveredIdx === i;

              return (
                <g key={`${b.date}-${i}`}>
                  {isHovered && (
                    <line
                      x1={cx}
                      y1={chartCalc.priceTop}
                      x2={cx}
                      y2={chartCalc.volBot}
                      className="stroke-slate-400/60 dark:stroke-slate-500/60"
                      strokeWidth={1}
                      strokeDasharray="2 2"
                    />
                  )}
                  <line
                    x1={cx}
                    y1={yHigh}
                    x2={cx}
                    y2={yLow}
                    stroke={isBull ? '#10b981' : '#f43f5e'}
                    strokeWidth={1}
                  />
                  <rect
                    x={cx - chartCalc.candleW / 2}
                    y={bodyTop}
                    width={chartCalc.candleW}
                    height={bodyH}
                    fill={isBull ? '#10b981' : '#f43f5e'}
                    opacity={hoveredIdx === null || isHovered ? 0.95 : 0.72}
                    rx={0.5}
                  />
                  <rect
                    x={cx - chartCalc.candleW / 2}
                    y={vy}
                    width={chartCalc.candleW}
                    height={vH}
                    fill={
                      isBull
                        ? isVolSpike
                          ? '#059669'
                          : '#34d399'
                        : '#94a3b8'
                    }
                    opacity={isVolSpike ? 0.95 : 0.55}
                    rx={0.5}
                  />
                  {/* Hover hit area */}
                  <rect
                    x={cx - chartCalc.plotW / Math.max(1, bars.length) / 2}
                    y={chartCalc.priceTop}
                    width={chartCalc.plotW / Math.max(1, bars.length)}
                    height={chartCalc.volBot - chartCalc.priceTop}
                    fill="transparent"
                    onMouseEnter={() => setHoveredIdx(i)}
                  />
                </g>
              );
            })}

            {/* Peak & Trough markers */}
            {miniChart.peakIdx !== null && bars[miniChart.peakIdx] && (
              <g>
                <circle
                  cx={chartCalc.xAt(miniChart.peakIdx)}
                  cy={chartCalc.yAt(bars[miniChart.peakIdx].high)}
                  r={3}
                  fill="#f59e0b"
                />
                <text
                  x={chartCalc.xAt(miniChart.peakIdx) + 4}
                  y={Math.max(11, chartCalc.yAt(bars[miniChart.peakIdx].high) - 2)}
                  className="fill-amber-600 dark:fill-amber-400 text-[9px] font-mono font-bold"
                >
                  Peak {fmtPrice(bars[miniChart.peakIdx].high)}
                </text>
              </g>
            )}
            {miniChart.troughIdx !== null && bars[miniChart.troughIdx] && (
              <g>
                <circle
                  cx={chartCalc.xAt(miniChart.troughIdx)}
                  cy={chartCalc.yAt(bars[miniChart.troughIdx].low)}
                  r={3}
                  fill="#3b82f6"
                />
                <text
                  x={chartCalc.xAt(miniChart.troughIdx) + 4}
                  y={Math.min(chartCalc.priceBot - 2, chartCalc.yAt(bars[miniChart.troughIdx].low) + 10)}
                  className="fill-blue-600 dark:fill-blue-400 text-[9px] font-mono font-bold"
                >
                  Bottom {fmtPrice(bars[miniChart.troughIdx].low)}
                </text>
              </g>
            )}
          </svg>
        </div>
      )}

      {/* Key Trade Levels Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums">
        <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-2 py-1.5">
          <div className="text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Entry Zone
          </div>
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            Rs {fmtPrice(pattern.entryZoneLow)}–{fmtPrice(pattern.entryZoneHigh)}
          </div>
        </div>
        <div className="rounded border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/30 px-2 py-1.5">
          <div className="text-[10px] uppercase tracking-wide text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
            <Target className="w-3 h-3" /> BO Confirm
          </div>
          <div className="font-semibold text-emerald-800 dark:text-emerald-300">
            Rs {fmtPrice(pattern.breakoutConfirmLevel)} ({distLabel})
          </div>
        </div>
        <div className="rounded border border-rose-200/80 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/30 px-2 py-1.5">
          <div className="text-[10px] uppercase tracking-wide text-rose-700 dark:text-rose-400 flex items-center gap-1">
            <ShieldAlert className="w-3 h-3" /> Stop Loss
          </div>
          <div className="font-semibold text-rose-800 dark:text-rose-300">
            Rs {fmtPrice(pattern.stopLoss)}
          </div>
        </div>
        <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-2 py-1.5">
          <div className="text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400 flex items-center gap-1">
            <Activity className="w-3 h-3" /> T1 / T2 · Net R:R
          </div>
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            {fmtPrice(pattern.target1)} / {fmtPrice(pattern.target2)} · {pattern.netRr.toFixed(1)}R
          </div>
        </div>
      </div>

      {/* 5-Factor Ranking Breakdown */}
      <div className="grid grid-cols-5 gap-2">
        {factorMeters.map((m) => (
          <div key={m.label} className="space-y-1">
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
              <span className="truncate">{m.label}</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {m.value.toFixed(0)}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-sm bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-sm ${
                  m.value >= 75
                    ? 'bg-emerald-500'
                    : m.value >= 55
                      ? 'bg-blue-500'
                      : 'bg-amber-500'
                }`}
                style={{ width: `${Math.max(4, Math.min(100, m.value))}%` }}
              />
            </div>
          </div>
        ))}
      </div>

      {/* Structural Highlights */}
      {pattern.highlights.length > 0 && (
        <ul className="space-y-0.5 text-[11px] text-slate-600 dark:text-slate-300 pt-0.5">
          {pattern.highlights.slice(0, compact ? 2 : 3).map((h, idx) => (
            <li key={idx} className="flex items-start gap-1.5">
              <span className="text-emerald-600 dark:text-emerald-400 font-mono font-bold mt-0.5">
                •
              </span>
              <span>{h}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
