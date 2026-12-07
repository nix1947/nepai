import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  Compass,
  Droplets,
  Flame,
  TrendingUp,
} from 'lucide-react';
import type { LiveStockQuantum, VolumeDivergenceType } from '../../types/liveMarket';
import { formatCrore, formatInt, formatNum, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LiveAdvancedScannersProps {
  stocks: LiveStockQuantum[];
  selectedSector: string;
  theme: LiveThemeTokens;
  onOpenDeepDive: (symbol: string) => void;
}

type ScannerSubTab = 'breakouts' | 'divergences' | 'patterns' | 'volatility_liquidity';

export const LiveAdvancedScanners: React.FC<LiveAdvancedScannersProps> = ({
  stocks,
  selectedSector,
  theme,
  onOpenDeepDive,
}) => {
  const [subTab, setSubTab] = useState<ScannerSubTab>('breakouts');
  const [divFilter, setDivFilter] = useState<Exclude<VolumeDivergenceType, 'None'> | 'ALL'>('ALL');
  const [patternBiasFilter, setPatternBiasFilter] = useState<'ALL' | 'Bullish' | 'Bearish' | 'Neutral'>('ALL');

  const scoped = useMemo(
    () =>
      stocks.filter((s) => (selectedSector === 'ALL' ? true : s.sector === selectedSector)),
    [stocks, selectedSector]
  );

  const breakouts = useMemo(
    () =>
      scoped
        .filter((s) => s.breakoutWatch.stage !== 'None')
        .sort((a, b) => {
          const rank = (st: LiveStockQuantum['breakoutWatch']['stage']) =>
            st === 'Breaking Out' ? 3 : st === 'Approaching High' ? 2 : 1;
          return (
            rank(b.breakoutWatch.stage) - rank(a.breakoutWatch.stage) ||
            b.compositeOpportunityScore - a.compositeOpportunityScore
          );
        })
        .slice(0, 60),
    [scoped]
  );

  const divergences = useMemo(
    () =>
      scoped
        .filter(
          (s) =>
            s.divergenceType !== 'None' &&
            (divFilter === 'ALL' || s.divergenceType === divFilter)
        )
        .sort((a, b) => b.rvol - a.rvol || b.turnover - a.turnover)
        .slice(0, 60),
    [scoped, divFilter]
  );

  const patternMatches = useMemo(() => {
    const out: Array<{
      stock: LiveStockQuantum;
      pattern: LiveStockQuantum['intradayPatterns'][number];
    }> = [];
    for (const s of scoped) {
      for (const p of s.intradayPatterns) {
        if (patternBiasFilter !== 'ALL' && p.bias !== patternBiasFilter) continue;
        out.push({ stock: s, pattern: p });
      }
    }
    return out
      .sort((a, b) => b.stock.compositeOpportunityScore - a.stock.compositeOpportunityScore)
      .slice(0, 60);
  }, [scoped, patternBiasFilter]);

  const riskAndLiquidity = useMemo(
    () =>
      scoped
        .filter(
          (s) =>
            s.turnover > 0 &&
            (s.riskFlags.length > 0 ||
              s.liquidityFlags.length > 0 ||
              s.volatilityScore >= 45 ||
              s.liquidityTier === 'Institutional Deep')
        )
        .sort(
          (a, b) =>
            b.volatilityScore - a.volatilityScore ||
            b.amihudIlliquidity - a.amihudIlliquidity
        )
        .slice(0, 60),
    [scoped]
  );

  const tabs: Array<{
    id: ScannerSubTab;
    label: string;
    count: number;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'breakouts', label: 'Breakout Early Warning', count: breakouts.length, icon: TrendingUp },
    { id: 'divergences', label: 'Volume Divergences', count: scoped.filter((s) => s.divergenceType !== 'None').length, icon: Activity },
    { id: 'patterns', label: 'Intraday Patterns', count: scoped.reduce((a, s) => a + s.intradayPatterns.length, 0), icon: Compass },
    { id: 'volatility_liquidity', label: 'Volatility, Risk & Liquidity', count: riskAndLiquidity.length, icon: AlertOctagon },
  ];

  return (
    <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
      <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
        <div>
          <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
            Structural Market Surveillance
          </h3>
          <p className={`text-xs ${theme.mutedText}`}>
            20D/intraday resistance breakouts, volume-price divergences, recurring intraday patterns, and Amihud liquidity risk.
          </p>
        </div>

        <div className={`flex flex-wrap items-center gap-1 p-1 rounded-lg border ${theme.segmentedBg}`}>
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active ? theme.activeTab : theme.inactiveTab
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
                <span className="font-mono text-[10px] opacity-80 tabular-nums">({t.count})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 1. Breakout Early Warning */}
      {subTab === 'breakouts' && (
        <div className="space-y-3">
          <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                  <th className="py-2.5 px-3 font-medium">Ticker</th>
                  <th className="py-2.5 px-3 font-medium">Breakout Stage</th>
                  <th className="py-2.5 px-3 font-medium text-right">LTP / %</th>
                  <th className="py-2.5 px-3 font-medium text-right">20D High · Gap</th>
                  <th className="py-2.5 px-3 font-medium text-right">Intraday High · Gap</th>
                  <th className="py-2.5 px-3 font-medium text-right">RVOL · VWAP</th>
                  <th className="py-2.5 px-3 font-medium">Evidence</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${theme.divider}`}>
                {breakouts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className={`py-8 text-center ${theme.mutedText}`}>
                      No active stocks currently coiling within 2.2% of 20D or session resistance highs.
                    </td>
                  </tr>
                ) : (
                  breakouts.map((s) => (
                    <tr key={s.symbol} className={`transition-colors ${theme.tableRowHover}`}>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onOpenDeepDive(s.symbol)}
                          className={`font-mono font-bold hover:underline ${theme.accentText}`}
                        >
                          {s.symbol}
                        </button>
                        <div className={`text-[11px] ${theme.mutedText}`}>{s.sector}</div>
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            s.breakoutWatch.stage === 'Breaking Out'
                              ? theme.positiveText
                              : s.breakoutWatch.stage === 'Approaching High'
                                ? theme.warningText
                                : theme.accentText
                          }`}
                        >
                          {s.breakoutWatch.stage}
                        </span>
                        <div className={`text-[11px] font-mono ${theme.mutedText}`}>
                          {s.breakoutWatch.volumeConfirmed ? 'Vol Confirmed' : 'Await Vol Confirm'}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className={theme.headingText}>Rs {formatNum(s.ltp, 1)}</div>
                        <div className={s.changePct >= 0 ? theme.positiveText : theme.negativeText}>
                          {formatPct(s.changePct)}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className={theme.bodyText}>
                          {s.breakoutWatch.high20d ? `Rs ${formatNum(s.breakoutWatch.high20d, 1)}` : '—'}
                        </div>
                        <div className={`text-[11px] ${theme.mutedText}`}>
                          {s.breakoutWatch.distTo20dHighPct !== null
                            ? `${s.breakoutWatch.distTo20dHighPct >= 0 ? '+' : ''}${s.breakoutWatch.distTo20dHighPct.toFixed(2)}%`
                            : 'No 20D ref'}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className={theme.bodyText}>Rs {formatNum(s.high, 1)}</div>
                        <div className={`text-[11px] ${theme.mutedText}`}>
                          {s.breakoutWatch.distToIntradayHighPct.toFixed(2)}%
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className={s.rvol >= 1.5 ? theme.warningText : theme.bodyText}>
                          {s.rvol.toFixed(2)}x RVOL
                        </div>
                        <div className={`text-[11px] ${theme.mutedText}`}>
                          VWAP {s.vwapSpreadPct !== null ? `${s.vwapSpreadPct >= 0 ? '+' : ''}${s.vwapSpreadPct.toFixed(1)}%` : '—'}
                        </div>
                      </td>
                      <td className={`py-2 px-3 text-[11px] max-w-[280px] ${theme.mutedText}`}>
                        {s.breakoutWatch.note}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 2. Volume Divergence Detector */}
      {subTab === 'divergences' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(
              [
                ['ALL', 'All Divergences'],
                ['Bearish Distribution Divergence', 'Vol Rising / Price Falling'],
                ['Unconfirmed Low-Vol Rally', 'Price Rising / Weak Vol'],
                ['Stealth Accumulation / Churn', 'High Turnover / Flat Price'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => setDivFilter(val)}
                className={`px-2.5 py-1 rounded border text-[11px] font-medium whitespace-nowrap ${
                  divFilter === val ? theme.activeChip : theme.inactiveChip
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                  <th className="py-2.5 px-3 font-medium">Ticker</th>
                  <th className="py-2.5 px-3 font-medium">Divergence Regime</th>
                  <th className="py-2.5 px-3 font-medium text-right">Price Δ%</th>
                  <th className="py-2.5 px-3 font-medium text-right">RVOL · RTO</th>
                  <th className="py-2.5 px-3 font-medium text-right">Turnover · ClosePos</th>
                  <th className="py-2.5 px-3 font-medium">Diagnostic Detail</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${theme.divider}`}>
                {divergences.length === 0 ? (
                  <tr>
                    <td colSpan={6} className={`py-8 text-center ${theme.mutedText}`}>
                      No significant price-volume divergences detected under this filter.
                    </td>
                  </tr>
                ) : (
                  divergences.map((s) => (
                    <tr key={s.symbol} className={`transition-colors ${theme.tableRowHover}`}>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onOpenDeepDive(s.symbol)}
                          className={`font-mono font-bold hover:underline ${theme.accentText}`}
                        >
                          {s.symbol}
                        </button>
                        <div className={`text-[11px] ${theme.mutedText}`}>{s.sector}</div>
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap font-semibold">
                        <span
                          className={
                            s.divergenceType === 'Bearish Distribution Divergence'
                              ? theme.negativeText
                              : s.divergenceType === 'Unconfirmed Low-Vol Rally'
                                ? theme.warningText
                                : theme.accentText
                          }
                        >
                          {s.divergenceType}
                        </span>
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap ${
                          s.changePct >= 0 ? theme.positiveText : theme.negativeText
                        }`}
                      >
                        Rs {formatNum(s.ltp, 1)} ({formatPct(s.changePct)})
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className={theme.headingText}>{s.rvol.toFixed(2)}x RVOL</div>
                        <div className={`text-[11px] ${theme.mutedText}`}>{s.rto.toFixed(2)}x RTO</div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className={theme.bodyText}>{formatCrore(s.turnover)} Cr</div>
                        <div className={`text-[11px] ${theme.mutedText}`}>
                          ClosePos {s.closePosPct.toFixed(0)}%
                        </div>
                      </td>
                      <td className={`py-2 px-3 text-[11px] ${theme.mutedText}`}>
                        {s.divergenceDetail}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. Intraday Pattern Recognition */}
      {subTab === 'patterns' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(['ALL', 'Bullish', 'Bearish', 'Neutral'] as const).map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => setPatternBiasFilter(b)}
                className={`px-2.5 py-1 rounded border text-[11px] font-medium whitespace-nowrap ${
                  patternBiasFilter === b ? theme.activeChip : theme.inactiveChip
                }`}
              >
                {b === 'ALL' ? 'All Pattern Biases' : `${b} Setups`}
              </button>
            ))}
          </div>

          {patternMatches.length === 0 ? (
            <div className={`py-8 text-center text-xs ${theme.mutedText}`}>
              No qualifying intraday price-volume patterns matched in the current snapshot.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {patternMatches.map(({ stock: s, pattern: p }) => (
                <button
                  key={`${s.symbol}-${p.id}`}
                  type="button"
                  onClick={() => onOpenDeepDive(s.symbol)}
                  className={`text-left p-3.5 rounded-lg border transition-colors space-y-1.5 ${theme.subSurface} ${theme.subSurfaceHover}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`font-mono font-bold text-xs ${theme.accentText}`}>
                      {s.symbol}{' '}
                      <span className={`font-normal ${theme.mutedText}`}>
                        · Rs {formatNum(s.ltp, 1)} ({formatPct(s.changePct)})
                      </span>
                    </span>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        p.bias === 'Bullish'
                          ? theme.positiveText
                          : p.bias === 'Bearish'
                            ? theme.negativeText
                            : theme.warningText
                      }`}
                    >
                      {p.bias} · {p.confidenceLabel}
                    </span>
                  </div>
                  <div className={`text-xs font-semibold ${theme.headingText}`}>{p.name}</div>
                  <p className={`text-[11px] leading-relaxed ${theme.mutedText}`}>{p.evidence}</p>
                  <div className={`text-[10px] font-mono ${theme.subtleText}`}>
                    Historical Context: {p.histOccurrenceNote}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4. Volatility, Risk & Liquidity Intelligence */}
      {subTab === 'volatility_liquidity' && (
        <div className="space-y-3">
          <div className={`flex flex-wrap items-center justify-between gap-2 text-xs ${theme.mutedText}`}>
            <span className="inline-flex items-center gap-1.5">
              <Droplets className={`w-3.5 h-3.5 ${theme.accentText}`} />
              <span>
                Amihud Illiquidity = |% Δ| per NPR 1 Cr traded. Note: Official NEPSE public feeds do not expose Level-2 bid/ask order-book depth.
              </span>
            </span>
          </div>

          <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
                  <th className="py-2.5 px-3 font-medium">Ticker</th>
                  <th className="py-2.5 px-3 font-medium">Risk Level &amp; Vol Score</th>
                  <th className="py-2.5 px-3 font-medium text-right">Range% · 20D Vol</th>
                  <th className="py-2.5 px-3 font-medium">Liquidity Tier</th>
                  <th className="py-2.5 px-3 font-medium text-right">Turn · Avg Trade · Amihud</th>
                  <th className="py-2.5 px-3 font-medium">Risk &amp; Microstructure Flags</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${theme.divider}`}>
                {riskAndLiquidity.map((s) => (
                  <tr key={s.symbol} className={`transition-colors ${theme.tableRowHover}`}>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onOpenDeepDive(s.symbol)}
                        className={`font-mono font-bold hover:underline ${theme.accentText}`}
                      >
                        {s.symbol}
                      </button>
                      <div className={`text-[11px] font-mono ${theme.mutedText}`}>
                        Rs {formatNum(s.ltp, 1)} ({formatPct(s.changePct)})
                      </div>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <div
                        className={`font-semibold ${
                          s.riskLevel === 'Elevated Risk'
                            ? theme.negativeText
                            : s.riskLevel === 'Moderate'
                              ? theme.warningText
                              : theme.positiveText
                        }`}
                      >
                        {s.riskLevel}
                      </div>
                      <div className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
                        Vol Score {s.volatilityScore.toFixed(0)}/100 · {s.volatilityRatio.toFixed(2)}x norm
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className={theme.headingText}>{s.intradayRangePct.toFixed(2)}% range</div>
                      <div className={`text-[11px] ${theme.mutedText}`}>
                        20D σ {s.hist20dVolatilityPct !== null ? `${s.hist20dVolatilityPct.toFixed(2)}%` : '—'}
                      </div>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span
                        className={`font-medium ${
                          s.liquidityTier === 'Institutional Deep'
                            ? theme.positiveText
                            : s.liquidityTier === 'Thin / Impact Risk'
                              ? theme.negativeText
                              : theme.bodyText
                        }`}
                      >
                        {s.liquidityTier}
                      </span>
                      <div className={`font-mono text-[11px] ${theme.mutedText}`}>
                        {s.transactions > 0 ? `${formatInt(s.transactions)} tx` : 'Tx unavail'}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className={theme.headingText}>{formatCrore(s.turnover)} Cr</div>
                      <div className={`text-[11px] ${theme.mutedText}`}>
                        {s.avgTradeSize > 0 ? `Rs ${(s.avgTradeSize / 1e5).toFixed(1)}L/tx · ` : ''}
                        {s.amihudIlliquidity.toFixed(2)}%/Cr
                      </div>
                    </td>
                    <td className={`py-2 px-3 text-[11px] max-w-[300px] ${theme.mutedText}`}>
                      {s.riskFlags.length === 0 && s.liquidityFlags.length === 0 ? (
                        <span className={theme.subtleText}>Balanced intraday liquidity &amp; dispersion</span>
                      ) : (
                        <div className="space-y-0.5">
                          {[...s.riskFlags, ...s.liquidityFlags].map((f, idx) => (
                            <div key={idx} className="flex items-start gap-1">
                              <Flame className={`w-3 h-3 shrink-0 mt-0.5 ${theme.warningText}`} />
                              <span>{f}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};
