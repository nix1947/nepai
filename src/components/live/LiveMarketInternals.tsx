import React, { useMemo } from 'react';
import { Download, Gauge, TrendingDown, TrendingUp, Zap } from 'lucide-react';
import type { LiveStockQuantum } from '../../types/liveMarket';
import { formatCrore, formatNum, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LiveMarketInternalsProps {
  stocks: LiveStockQuantum[];
  totalTurnover: number;
  tradingDate: string;
  theme: LiveThemeTokens;
  onOpenDeepDive: (symbol: string) => void;
  onApplyPresetFilter?: (presetId: string) => void;
}

export const LiveMarketInternals: React.FC<LiveMarketInternalsProps> = ({
  stocks,
  totalTurnover,
  tradingDate,
  theme,
  onOpenDeepDive,
}) => {
  const analytics = useMemo(() => {
    const active = stocks.filter((s) => s.ltp > 0 && s.turnover > 0);
    const byTurn = [...active].sort((a, b) => b.turnover - a.turnover);
    const top10Turn = byTurn.slice(0, 10).reduce((acc, s) => acc + s.turnover, 0);
    const concentrationPct = totalTurnover > 0 ? (top10Turn / totalTurnover) * 100 : 0;

    // NEPSE daily price band is +-10% from previous close
    const positiveCircuitWatch = active
      .filter((s) => s.changePct >= 7.5)
      .sort((a, b) => b.changePct - a.changePct)
      .slice(0, 6);

    const negativeCircuitWatch = active
      .filter((s) => s.changePct <= -7.5)
      .sort((a, b) => a.changePct - b.changePct)
      .slice(0, 6);

    // Intraday range strength (trading at >= 88% of high-low range with meaningful liquidity)
    const closingNearHigh = active
      .filter((s) => s.high > s.low && s.turnover >= 2_500_000 && s.closePosPct >= 88 && s.changePct > 0.5)
      .sort((a, b) => b.rvol - a.rvol || b.turnover - a.turnover)
      .slice(0, 6);

    const closingNearLow = active
      .filter((s) => s.high > s.low && s.turnover >= 2_500_000 && s.closePosPct <= 14 && s.changePct < -0.5)
      .sort((a, b) => b.rvol - a.rvol || b.turnover - a.turnover)
      .slice(0, 6);

    // Turnover-weighted vs Equal-weight market change skew
    const eqAvgPct =
      active.length > 0 ? active.reduce((acc, s) => acc + s.changePct, 0) / active.length : 0;
    const turnWeightedPct =
      totalTurnover > 0
        ? active.reduce((acc, s) => acc + s.changePct * (s.turnover / totalTurnover), 0)
        : 0;

    // Volume-price confirmed leaders (RVOL >= 1.8x and positive price)
    const highConvictionUpside = active
      .filter((s) => s.rvol >= 1.8 && s.changePct >= 2.0 && s.turnover >= 2_000_000)
      .sort((a, b) => b.anomalyScore - a.anomalyScore)
      .slice(0, 6);

    return {
      concentrationPct,
      positiveCircuitWatch,
      negativeCircuitWatch,
      closingNearHigh,
      closingNearLow,
      eqAvgPct,
      turnWeightedPct,
      highConvictionUpside,
    };
  }, [stocks, totalTurnover]);

  const exportLiveCsv = () => {
    const headers = [
      'Symbol',
      'Sector',
      'LTP',
      'ChangePct',
      'Open',
      'High',
      'Low',
      'PrevClose',
      'VWAP',
      'Volume',
      'Turnover',
      'Transactions',
      'RVOL',
      'RTO',
      'AnomalyScore',
      'MomentumScore',
      'DirectionalPressure',
      'PrimarySignal',
    ];
    const esc = (v: string | number | null) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = [...stocks]
      .sort((a, b) => b.turnover - a.turnover)
      .map((s) =>
        [
          s.symbol,
          s.sector,
          s.ltp,
          s.changePct.toFixed(2),
          s.open,
          s.high,
          s.low,
          s.prevClose,
          s.vwap ?? '',
          s.volume,
          s.turnover.toFixed(2),
          s.transactions,
          s.rvol.toFixed(2),
          s.rto.toFixed(2),
          s.anomalyScore.toFixed(0),
          s.priceMomentumScore.toFixed(0),
          s.directionalPressure,
          s.primarySignal ?? '',
        ]
          .map(esc)
          .join(',')
      );
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nepse-quantum-${tradingDate}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
      <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
        <div className="flex items-center gap-2">
          <Gauge className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
          <div>
            <h3 className={`font-display text-sm sm:text-base font-bold ${theme.headingText}`}>
              Market Structure, Circuit Watch &amp; Capital Concentration
            </h3>
            <p className={`text-xs ${theme.mutedText}`}>
              Real-time crowding skew, ±10% circuit proximity, and intraday range extremes across all traded equities.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={exportLiveCsv}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
        >
          <Download className="w-3.5 h-3.5" />
          <span>Export Quantum CSV</span>
        </button>
      </div>

      {/* Equal-Weight vs Capital-Weighted & Concentration Metrics Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div className={`px-3.5 py-2.5 rounded-lg border ${theme.subSurface}`}>
          <div className={theme.mutedText}>Top-10 Turnover Crowding</div>
          <div className={`font-mono text-base font-bold tabular-nums mt-0.5 ${theme.headingText}`}>
            {analytics.concentrationPct.toFixed(1)}% of NEPSE volume value
          </div>
          <div className={`text-[11px] mt-0.5 ${theme.mutedText}`}>
            {analytics.concentrationPct >= 38
              ? 'Concentrated leadership in top 10 scrips'
              : 'Broadly distributed capital participation'}
          </div>
        </div>

        <div className={`px-3.5 py-2.5 rounded-lg border ${theme.subSurface}`}>
          <div className={theme.mutedText}>Equal-Weight vs Turnover-Weighted Δ</div>
          <div className="font-mono text-base font-bold tabular-nums mt-0.5 flex items-center gap-2">
            <span className={analytics.eqAvgPct >= 0 ? theme.positiveText : theme.negativeText}>
              Eq {formatPct(analytics.eqAvgPct)}
            </span>
            <span className={theme.subtleText}>/</span>
            <span className={analytics.turnWeightedPct >= 0 ? theme.positiveText : theme.negativeText}>
              Cap {formatPct(analytics.turnWeightedPct)}
            </span>
          </div>
          <div className={`text-[11px] mt-0.5 ${theme.mutedText}`}>
            {analytics.turnWeightedPct > analytics.eqAvgPct + 0.3
              ? 'Heavyweight turnover leaders outperforming average stock'
              : analytics.eqAvgPct > analytics.turnWeightedPct + 0.3
                ? 'Broader market outperforming high-turnover leaders'
                : 'Aligned broad & heavy-turnover performance'}
          </div>
        </div>

        <div className={`px-3.5 py-2.5 rounded-lg border ${theme.subSurface}`}>
          <div className={theme.mutedText}>Circuit &amp; High-Conviction Count</div>
          <div className="font-mono text-base font-bold tabular-nums mt-0.5 flex items-center gap-3">
            <span className={theme.positiveText}>
              +{analytics.positiveCircuitWatch.length} near +10%
            </span>
            <span className={theme.negativeText}>
              {analytics.negativeCircuitWatch.length} near -10%
            </span>
          </div>
          <div className={`text-[11px] mt-0.5 ${theme.mutedText}`}>
            {analytics.highConvictionUpside.length} stocks with RVOL &ge; 1.8x &amp; &ge; +2%
          </div>
        </div>
      </div>

      {/* 4 Compact Institutional Micro-Scanners separated cleanly */}
      <div className={`grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 pt-1`}>
        {/* Positive Circuit Watch */}
        <div className="space-y-2">
          <div className={`flex items-center gap-1.5 text-xs font-semibold ${theme.positiveText}`}>
            <Zap className="w-3.5 h-3.5 shrink-0" />
            <span>Upper Circuit Proximity (&ge; +7.5%)</span>
          </div>
          {analytics.positiveCircuitWatch.length === 0 ? (
            <div className={`text-[11px] py-2 ${theme.subtleText}`}>
              No active scrips above +7.5% today.
            </div>
          ) : (
            <div className={`divide-y ${theme.divider} border-t ${theme.border}`}>
              {analytics.positiveCircuitWatch.map((s) => (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => onOpenDeepDive(s.symbol)}
                  className={`w-full py-1.5 px-1 flex items-center justify-between text-xs text-left rounded transition-colors ${theme.tableRowHover}`}
                >
                  <span className={`font-mono font-bold ${theme.accentText}`}>{s.symbol}</span>
                  <span className={`font-mono tabular-nums ${theme.mutedText}`}>
                    Rs {formatNum(s.ltp, 1)}
                  </span>
                  <span className={`font-mono font-semibold tabular-nums ${theme.positiveText}`}>
                    {formatPct(s.changePct)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Lower Circuit Watch */}
        <div className="space-y-2">
          <div className={`flex items-center gap-1.5 text-xs font-semibold ${theme.negativeText}`}>
            <TrendingDown className="w-3.5 h-3.5 shrink-0" />
            <span>Lower Circuit Proximity (&le; -7.5%)</span>
          </div>
          {analytics.negativeCircuitWatch.length === 0 ? (
            <div className={`text-[11px] py-2 ${theme.subtleText}`}>
              No active scrips below -7.5% today.
            </div>
          ) : (
            <div className={`divide-y ${theme.divider} border-t ${theme.border}`}>
              {analytics.negativeCircuitWatch.map((s) => (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => onOpenDeepDive(s.symbol)}
                  className={`w-full py-1.5 px-1 flex items-center justify-between text-xs text-left rounded transition-colors ${theme.tableRowHover}`}
                >
                  <span className={`font-mono font-bold ${theme.accentText}`}>{s.symbol}</span>
                  <span className={`font-mono tabular-nums ${theme.mutedText}`}>
                    Rs {formatNum(s.ltp, 1)}
                  </span>
                  <span className={`font-mono font-semibold tabular-nums ${theme.negativeText}`}>
                    {formatPct(s.changePct)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Closing Near Intraday High */}
        <div className="space-y-2">
          <div className={`flex items-center gap-1.5 text-xs font-semibold ${theme.headingText}`}>
            <TrendingUp className={`w-3.5 h-3.5 shrink-0 ${theme.positiveText}`} />
            <span>Strong Close (&ge; 88% Intraday Range)</span>
          </div>
          {analytics.closingNearHigh.length === 0 ? (
            <div className={`text-[11px] py-2 ${theme.subtleText}`}>
              No liquid scrips holding top of range.
            </div>
          ) : (
            <div className={`divide-y ${theme.divider} border-t ${theme.border}`}>
              {analytics.closingNearHigh.map((s) => (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => onOpenDeepDive(s.symbol)}
                  className={`w-full py-1.5 px-1 flex items-center justify-between text-xs text-left rounded transition-colors ${theme.tableRowHover}`}
                >
                  <span className={`font-mono font-bold ${theme.accentText}`}>{s.symbol}</span>
                  <span className={`font-mono tabular-nums ${theme.warningText}`}>
                    {s.rvol.toFixed(1)}x RVOL
                  </span>
                  <span className={`font-mono tabular-nums ${theme.positiveText}`}>
                    {formatPct(s.changePct)} · {formatCrore(s.turnover, 1)}Cr
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Heavy Volume Distribution / Near Lows */}
        <div className="space-y-2">
          <div className={`flex items-center gap-1.5 text-xs font-semibold ${theme.headingText}`}>
            <TrendingDown className={`w-3.5 h-3.5 shrink-0 ${theme.negativeText}`} />
            <span>Weak Close (&le; 14% Intraday Range)</span>
          </div>
          {analytics.closingNearLow.length === 0 ? (
            <div className={`text-[11px] py-2 ${theme.subtleText}`}>
              No liquid scrips pinned near intraday lows.
            </div>
          ) : (
            <div className={`divide-y ${theme.divider} border-t ${theme.border}`}>
              {analytics.closingNearLow.map((s) => (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => onOpenDeepDive(s.symbol)}
                  className={`w-full py-1.5 px-1 flex items-center justify-between text-xs text-left rounded transition-colors ${theme.tableRowHover}`}
                >
                  <span className={`font-mono font-bold ${theme.accentText}`}>{s.symbol}</span>
                  <span className={`font-mono tabular-nums ${theme.warningText}`}>
                    {s.rvol.toFixed(1)}x RVOL
                  </span>
                  <span className={`font-mono tabular-nums ${theme.negativeText}`}>
                    {formatPct(s.changePct)} · {formatCrore(s.turnover, 1)}Cr
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
