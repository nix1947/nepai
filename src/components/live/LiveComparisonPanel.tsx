import React, { useEffect, useMemo, useState } from 'react';
import { GitCompare, Plus, Sparkles, X } from 'lucide-react';
import type {
  LiveCompareSeriesResponse,
  LiveStockQuantum,
} from '../../types/liveMarket';
import { formatCrore, formatInt, formatNum, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LiveComparisonPanelProps {
  stocks: LiveStockQuantum[];
  globalCompareSymbols: string[];
  theme: LiveThemeTokens;
  onOpenDeepDive: (symbol: string) => void;
}

const LINE_COLORS = ['#38bdf8', '#10b981', '#f59e0b', '#f43f5e', '#a78bfa'];

export const LiveComparisonPanel: React.FC<LiveComparisonPanelProps> = ({
  stocks,
  globalCompareSymbols,
  theme,
  onOpenDeepDive,
}) => {
  const defaultSeeds = useMemo(() => {
    const topOpp = [...stocks]
      .filter((s) => s.turnover > 0)
      .sort((a, b) => b.compositeOpportunityScore - a.compositeOpportunityScore)
      .slice(0, 5)
      .map((s) => s.symbol);
    return topOpp;
  }, [stocks]);

  const [selectedSymbols, setSelectedSymbols] = useState<string[]>(() =>
    globalCompareSymbols.length >= 2 ? globalCompareSymbols.slice(0, 5) : []
  );
  const [tickerInput, setTickerInput] = useState('');
  const [seriesMode, setSeriesMode] = useState<'auto' | 'daily20' | 'intraday'>('auto');
  const [compareData, setCompareData] = useState<LiveCompareSeriesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (selectedSymbols.length === 0 && defaultSeeds.length > 0) {
      setSelectedSymbols(defaultSeeds);
    }
  }, [selectedSymbols.length, defaultSeeds]);

  useEffect(() => {
    if (selectedSymbols.length === 0) {
      setCompareData(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetch(`/api/live/compare?symbols=${encodeURIComponent(selectedSymbols.join(','))}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body?.error || 'Failed to load comparison series');
        return body as LiveCompareSeriesResponse;
      })
      .then((body) => {
        setCompareData(body);
      })
      .catch((err) => {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : 'Comparison fetch failed');
        }
      })
      .finally(() => {
        setLoading(false);
      });

    return () => controller.abort();
  }, [selectedSymbols]);

  const stockMap = useMemo(() => {
    const m = new Map<string, LiveStockQuantum>();
    for (const s of stocks) m.set(s.symbol, s);
    return m;
  }, [stocks]);

  const selectedStocks = useMemo(
    () =>
      selectedSymbols
        .map((sym) => stockMap.get(sym))
        .filter((s): s is LiveStockQuantum => Boolean(s)),
    [selectedSymbols, stockMap]
  );

  const handleAddSymbol = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tickerInput.trim().toUpperCase();
    if (!clean || selectedSymbols.includes(clean) || selectedSymbols.length >= 5) return;
    if (!stockMap.has(clean)) {
      setError(`Ticker "${clean}" is not in the active live universe.`);
      return;
    }
    setError(null);
    setSelectedSymbols((prev) => [...prev, clean].slice(0, 5));
    setTickerInput('');
  };

  const applyPreset = (preset: 'opp' | 'turn' | 'breakout' | 'global') => {
    setError(null);
    if (preset === 'global' && globalCompareSymbols.length > 0) {
      setSelectedSymbols(globalCompareSymbols.slice(0, 5));
      return;
    }
    const active = stocks.filter((s) => s.turnover > 0);
    if (preset === 'turn') {
      setSelectedSymbols(
        [...active]
          .sort((a, b) => b.turnover - a.turnover)
          .slice(0, 5)
          .map((s) => s.symbol)
      );
      return;
    }
    if (preset === 'breakout') {
      const bo = active
        .filter((s) => s.breakoutWatch.stage !== 'None')
        .sort((a, b) => b.compositeOpportunityScore - a.compositeOpportunityScore)
        .slice(0, 5)
        .map((s) => s.symbol);
      setSelectedSymbols(bo.length > 0 ? bo : defaultSeeds);
      return;
    }
    setSelectedSymbols(defaultSeeds);
  };

  const hasIntradayCurve = useMemo(() => {
    if (!compareData) return false;
    return compareData.series.filter((s) => s.intraday.length >= 2).length >= 2;
  }, [compareData]);

  const activeCurveMode =
    seriesMode === 'intraday'
      ? 'intraday'
      : seriesMode === 'daily20'
        ? 'daily20'
        : hasIntradayCurve
          ? 'intraday'
          : 'daily20';

  // Build SVG multi-line series coordinates
  const svgChart = useMemo(() => {
    if (!compareData || compareData.series.length === 0) return null;

    const lines: Array<{
      symbol: string;
      color: string;
      points: Array<{ label: string; pct: number }>;
    }> = [];

    compareData.series.forEach((item, idx) => {
      const color = LINE_COLORS[idx % LINE_COLORS.length];
      if (activeCurveMode === 'intraday' && item.intraday.length >= 2) {
        const base = item.intraday[0].ltp || 1;
        lines.push({
          symbol: item.symbol,
          color,
          points: item.intraday.map((pt) => ({
            label: pt.timeLabel,
            pct: ((pt.ltp - base) / base) * 100,
          })),
        });
      } else if (item.daily20.length >= 2) {
        lines.push({
          symbol: item.symbol,
          color,
          points: item.daily20.map((pt) => ({
            label: pt.date.slice(5),
            pct: pt.relPerfPct,
          })),
        });
      }
    });

    if (lines.length === 0) return null;

    const allPcts = lines.flatMap((l) => l.points.map((p) => p.pct));
    const minY = Math.min(-1, ...allPcts);
    const maxY = Math.max(1, ...allPcts);
    const spanY = Math.max(0.5, maxY - minY);
    const maxLen = Math.max(2, ...lines.map((l) => l.points.length));

    const W = 760;
    const H = 220;
    const padL = 44;
    const padR = 16;
    const padT = 14;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const toY = (pct: number) => padT + ((maxY - pct) / spanY) * plotH;
    const zeroY = toY(0);

    const renderedLines = lines.map((l) => {
      const coords = l.points.map((pt, i) => {
        const x = padL + (i / Math.max(1, l.points.length - 1)) * plotW;
        const y = toY(pt.pct);
        return { x, y, ...pt };
      });
      const pathD = coords
        .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
        .join(' ');
      const last = coords[coords.length - 1];
      return { symbol: l.symbol, color: l.color, pathD, last };
    });

    const firstLabels = lines[0]?.points ?? [];
    const xTicks =
      firstLabels.length >= 2
        ? [
            { x: padL, label: firstLabels[0].label },
            {
              x: padL + plotW / 2,
              label: firstLabels[Math.floor(firstLabels.length / 2)].label,
            },
            { x: padL + plotW, label: firstLabels[firstLabels.length - 1].label },
          ]
        : [];

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      zeroY,
      minY,
      maxY,
      maxLen,
      renderedLines,
      xTicks,
    };
  }, [compareData, activeCurveMode]);

  const maxTurn = Math.max(1, ...selectedStocks.map((s) => s.turnover));
  const maxRvol = Math.max(1, ...selectedStocks.map((s) => s.rvol));

  return (
    <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
      <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
        <div className="flex items-center gap-2">
          <GitCompare className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
          <div>
            <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
              Live 5-Stock Comparison Terminal
            </h3>
            <p className={`text-xs ${theme.mutedText}`}>
              Compare up to 5 NEPSE equities side-by-side on relative return curve, turnover/RVOL intensity, opportunity score, and liquidity risk.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => applyPreset('opp')}
            className={`px-2.5 py-1 text-[11px] font-medium rounded border whitespace-nowrap ${theme.inactiveChip}`}
          >
            Top 5 Opportunity
          </button>
          <button
            type="button"
            onClick={() => applyPreset('turn')}
            className={`px-2.5 py-1 text-[11px] font-medium rounded border whitespace-nowrap ${theme.inactiveChip}`}
          >
            Top 5 Turnover
          </button>
          <button
            type="button"
            onClick={() => applyPreset('breakout')}
            className={`px-2.5 py-1 text-[11px] font-medium rounded border whitespace-nowrap ${theme.inactiveChip}`}
          >
            Top 5 Breakouts
          </button>
          {globalCompareSymbols.length > 0 && (
            <button
              type="button"
              onClick={() => applyPreset('global')}
              className={`px-2.5 py-1 text-[11px] font-medium rounded border whitespace-nowrap ${theme.activeChip}`}
            >
              Seed Global ({globalCompareSymbols.length})
            </button>
          )}
        </div>
      </div>

      {/* Ticker Picker + Active Slots (up to 5) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {selectedSymbols.map((sym, idx) => (
            <div
              key={sym}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono font-bold rounded border ${theme.subSurface}`}
            >
              <span
                className="w-2 h-2 rounded-xs shrink-0"
                style={{ backgroundColor: LINE_COLORS[idx % LINE_COLORS.length] }}
              />
              <button
                type="button"
                onClick={() => onOpenDeepDive(sym)}
                className={`hover:underline ${theme.headingText}`}
              >
                {sym}
              </button>
              <button
                type="button"
                onClick={() => setSelectedSymbols((prev) => prev.filter((x) => x !== sym))}
                aria-label={`Remove ${sym} from live comparison`}
                className={`${theme.subtleText} hover:text-rose-500`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          <span className={`text-[11px] font-mono ${theme.mutedText}`}>
            {selectedSymbols.length}/5 selected
          </span>
        </div>

        <form onSubmit={handleAddSymbol} className="flex items-center gap-1.5">
          <input
            type="text"
            list="live-compare-tickers"
            value={tickerInput}
            onChange={(e) => setTickerInput(e.target.value.toUpperCase())}
            placeholder={selectedSymbols.length >= 5 ? 'Max 5 tickers' : 'Add ticker (e.g. NABIL)'}
            disabled={selectedSymbols.length >= 5}
            className={`w-44 px-2.5 py-1.5 text-xs font-mono rounded border focus:outline-none focus:border-blue-500 disabled:opacity-50 ${theme.inputBg}`}
          />
          <datalist id="live-compare-tickers">
            {stocks.slice(0, 260).map((s) => (
              <option key={s.symbol} value={s.symbol}>
                {s.symbol} — {s.companyName}
              </option>
            ))}
          </datalist>
          <button
            type="submit"
            disabled={selectedSymbols.length >= 5 || !tickerInput.trim()}
            className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded disabled:opacity-50 whitespace-nowrap ${theme.accentButton}`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add</span>
          </button>
        </form>
      </div>

      {error && <div className={`text-xs ${theme.negativeText}`}>{error}</div>}

      {/* Relative Performance Curve + Activity Bars */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className={`xl:col-span-8 border rounded-lg p-3.5 space-y-2 ${theme.subSurface}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <Sparkles className={`w-3.5 h-3.5 ${theme.accentText}`} />
              <span className={theme.headingText}>
                {activeCurveMode === 'intraday'
                  ? 'Intraday Relative Performance (% from session start)'
                  : '20-Day Cumulative Relative Performance (%)'}
              </span>
            </div>
            <div className={`inline-flex p-0.5 rounded border text-[11px] ${theme.segmentedBg}`}>
              <button
                type="button"
                onClick={() => setSeriesMode('daily20')}
                className={`px-2 py-0.5 rounded whitespace-nowrap ${
                  activeCurveMode === 'daily20' ? theme.activeTab : theme.inactiveTab
                }`}
              >
                20D Relative
              </button>
              <button
                type="button"
                disabled={!hasIntradayCurve}
                onClick={() => setSeriesMode('intraday')}
                className={`px-2 py-0.5 rounded whitespace-nowrap disabled:opacity-40 ${
                  activeCurveMode === 'intraday' ? theme.activeTab : theme.inactiveTab
                }`}
              >
                Intraday Curve
              </button>
            </div>
          </div>

          {loading ? (
            <div className={`h-[220px] animate-pulse rounded ${theme.sectionCard}`} />
          ) : svgChart ? (
            <svg
              viewBox={`0 0 ${svgChart.W} ${svgChart.H}`}
              className="w-full h-[220px] overflow-visible"
              role="img"
              aria-label="Multi-stock relative performance chart"
            >
              {/* Zero line */}
              <line
                x1={svgChart.padL}
                y1={svgChart.zeroY}
                x2={svgChart.W - svgChart.padR}
                y2={svgChart.zeroY}
                stroke={theme.chartBorder}
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              {/* Y-axis min/0/max labels */}
              <text
                x={svgChart.padL - 6}
                y={svgChart.padT + 4}
                textAnchor="end"
                fontSize="10"
                fill={theme.chartText}
                fontFamily="JetBrains Mono, monospace"
              >
                {svgChart.maxY >= 0 ? `+${svgChart.maxY.toFixed(1)}%` : `${svgChart.maxY.toFixed(1)}%`}
              </text>
              <text
                x={svgChart.padL - 6}
                y={svgChart.zeroY + 3}
                textAnchor="end"
                fontSize="10"
                fill={theme.chartText}
                fontFamily="JetBrains Mono, monospace"
              >
                0.0%
              </text>
              <text
                x={svgChart.padL - 6}
                y={svgChart.H - svgChart.padB}
                textAnchor="end"
                fontSize="10"
                fill={theme.chartText}
                fontFamily="JetBrains Mono, monospace"
              >
                {svgChart.minY.toFixed(1)}%
              </text>

              {/* Lines */}
              {svgChart.renderedLines.map((l) => (
                <g key={l.symbol}>
                  <path
                    d={l.pathD}
                    fill="none"
                    stroke={l.color}
                    strokeWidth="2"
                    strokeLinejoin="round"
                  />
                  {l.last && (
                    <circle cx={l.last.x} cy={l.last.y} r="3.5" fill={l.color} />
                  )}
                </g>
              ))}

              {/* X-axis ticks */}
              {svgChart.xTicks.map((t, idx) => (
                <text
                  key={idx}
                  x={t.x}
                  y={svgChart.H - 6}
                  textAnchor={idx === 0 ? 'start' : idx === 2 ? 'end' : 'middle'}
                  fontSize="10"
                  fill={theme.chartText}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {t.label}
                </text>
              ))}
            </svg>
          ) : (
            <div className={`h-[220px] flex items-center justify-center text-xs ${theme.mutedText}`}>
              Select at least one stock with historical or intraday bars to render relative curves.
            </div>
          )}
        </div>

        {/* Turnover & RVOL Comparison Bars */}
        <div className={`xl:col-span-4 border rounded-lg p-3.5 space-y-3 ${theme.subSurface}`}>
          <div className={`text-xs font-semibold ${theme.headingText}`}>
            Turnover &amp; RVOL Intensity Comparison
          </div>
          {selectedStocks.length === 0 ? (
            <div className={`text-xs ${theme.mutedText}`}>Add up to 5 stocks to compare.</div>
          ) : (
            <div className="space-y-3">
              {selectedStocks.map((s, idx) => {
                const color = LINE_COLORS[idx % LINE_COLORS.length];
                const turnW = Math.max(4, (s.turnover / maxTurn) * 100);
                const rvolW = Math.max(4, (s.rvol / maxRvol) * 100);
                return (
                  <div key={s.symbol} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between font-mono tabular-nums">
                      <button
                        type="button"
                        onClick={() => onOpenDeepDive(s.symbol)}
                        className="font-bold hover:underline"
                        style={{ color }}
                      >
                        {s.symbol}
                      </button>
                      <span className={theme.mutedText}>
                        {formatCrore(s.turnover)} Cr · {s.rvol.toFixed(2)}x
                      </span>
                    </div>
                    <div className={`h-1.5 rounded overflow-hidden ${theme.barTrack}`}>
                      <div style={{ width: `${turnW}%`, backgroundColor: color }} className="h-full" />
                    </div>
                    <div className={`h-1 rounded overflow-hidden ${theme.barTrack}`}>
                      <div style={{ width: `${rvolW}%`, backgroundColor: color, opacity: 0.65 }} className="h-full" />
                    </div>
                  </div>
                );
              })}
              <div className={`text-[10px] font-mono pt-1 ${theme.subtleText}`}>
                Top bar: Session Turnover · Thin bar: Time-normalized RVOL
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Full 5-Stock Comparison Table */}
      <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
              <th className="py-2.5 px-3 font-medium">Ticker</th>
              <th className="py-2.5 px-3 font-medium text-right">LTP / Δ%</th>
              <th className="py-2.5 px-3 font-medium text-right">Opp Score</th>
              <th className="py-2.5 px-3 font-medium text-right">Momentum</th>
              <th className="py-2.5 px-3 font-medium text-right">RVOL / RTO</th>
              <th className="py-2.5 px-3 font-medium text-right">Turnover / Vol</th>
              <th className="py-2.5 px-3 font-medium">Volatility &amp; Liquidity</th>
              <th className="py-2.5 px-3 font-medium">Breakout / Divergence</th>
            </tr>
          </thead>
          <tbody className={`divide-y ${theme.divider}`}>
            {selectedStocks.length === 0 ? (
              <tr>
                <td colSpan={8} className={`py-6 text-center ${theme.mutedText}`}>
                  No stocks selected. Use the ticker box or quick presets above.
                </td>
              </tr>
            ) : (
              selectedStocks.map((s, idx) => (
                <tr key={s.symbol} className={`transition-colors ${theme.tableRowHover}`}>
                  <td className="py-2 px-3 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onOpenDeepDive(s.symbol)}
                      className="inline-flex items-center gap-1.5 font-mono font-bold hover:underline"
                      style={{ color: LINE_COLORS[idx % LINE_COLORS.length] }}
                    >
                      <span>{s.symbol}</span>
                    </button>
                    <div className={`text-[11px] ${theme.mutedText}`}>{s.sector}</div>
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    <div className={theme.headingText}>Rs {formatNum(s.ltp, 1)}</div>
                    <div className={s.changePct >= 0 ? theme.positiveText : theme.negativeText}>
                      {formatPct(s.changePct)}
                    </div>
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    <div className={`font-bold ${theme.accentText}`}>
                      {s.compositeOpportunityScore}/100
                    </div>
                    <div className={`text-[11px] ${theme.mutedText}`}>
                      Rank #{s.ranks.opportunityRank}
                    </div>
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    <div className={theme.headingText}>{s.priceMomentumScore}/100</div>
                    <div className={`text-[11px] ${theme.mutedText}`}>Anom {s.anomalyScore}</div>
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    <div className={s.rvol >= 1.8 ? theme.warningText : theme.bodyText}>
                      {s.rvol.toFixed(2)}x RVOL
                    </div>
                    <div className={`text-[11px] ${theme.mutedText}`}>{s.rto.toFixed(2)}x RTO</div>
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    <div className={theme.headingText}>{formatCrore(s.turnover)} Cr</div>
                    <div className={`text-[11px] ${theme.mutedText}`}>{formatInt(s.volume)} sh</div>
                  </td>
                  <td className="py-2 px-3 whitespace-nowrap">
                    <div className={`font-medium ${theme.bodyText}`}>
                      {s.liquidityTier} ({s.riskLevel})
                    </div>
                    <div className={`text-[11px] font-mono ${theme.mutedText}`}>
                      Vol {s.volatilityScore.toFixed(0)} · {s.amihudIlliquidity.toFixed(2)}%/Cr
                    </div>
                  </td>
                  <td className="py-2 px-3 whitespace-nowrap text-[11px]">
                    <div className={theme.headingText}>{s.breakoutWatch.stage}</div>
                    <div className={theme.mutedText}>{s.divergenceType}</div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};
