import React, { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpDown, ArrowUpRight, Compass } from 'lucide-react';
import type { LiveSectorRotation, LiveStockQuantum } from '../../types/liveMarket';
import { formatCrore, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LiveRotationAndRanksProps {
  sectorRotations: LiveSectorRotation[];
  stocks: LiveStockQuantum[];
  theme: LiveThemeTokens;
  onFilterSector: (sector: string) => void;
  onOpenDeepDive: (symbol: string) => void;
}

type RankDimension = 'opportunity' | 'turnover' | 'volume' | 'momentum';

export const LiveRotationAndRanks: React.FC<LiveRotationAndRanksProps> = ({
  sectorRotations,
  stocks,
  theme,
  onFilterSector,
  onOpenDeepDive,
}) => {
  const [rankDim, setRankDim] = useState<RankDimension>('opportunity');

  const rankMovers = useMemo(() => {
    const active = stocks.filter((s) => s.turnover >= 400_000);
    const getDelta = (s: LiveStockQuantum): number => {
      if (rankDim === 'turnover') return s.ranks.turnoverDelta;
      if (rankDim === 'volume') return s.ranks.volumeDelta;
      if (rankDim === 'momentum') return s.ranks.momentumDelta;
      return s.ranks.opportunityDelta;
    };
    const getRank = (s: LiveStockQuantum): number => {
      if (rankDim === 'turnover') return s.ranks.turnoverRank;
      if (rankDim === 'volume') return s.ranks.volumeRank;
      if (rankDim === 'momentum') return s.ranks.momentumRank;
      return s.ranks.opportunityRank;
    };

    const climbers = [...active]
      .sort((a, b) => getDelta(b) - getDelta(a) || getRank(a) - getRank(b))
      .slice(0, 10);

    const fallers = [...active]
      .sort((a, b) => getDelta(a) - getDelta(b) || getRank(b) - getRank(a))
      .slice(0, 10);

    const hasNonZeroShifts = active.some((s) => getDelta(s) !== 0);
    return { climbers, fallers, hasNonZeroShifts, getDelta, getRank };
  }, [stocks, rankDim]);

  return (
    <div className="space-y-5">
      {/* Market Rotation Intelligence */}
      <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
          <div className="flex items-center gap-2">
            <Compass className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
            <div>
              <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
                Market Rotation Intelligence
              </h3>
              <p className={`text-xs ${theme.mutedText}`}>
                Live sector turnover share vs 5-day and 20-day historical participation baselines. Click a sector to filter the Radar.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {sectorRotations.map((sec) => {
            const phaseColor =
              sec.rotationPhase === 'Rotating In (Leading)'
                ? theme.positiveText
                : sec.rotationPhase === 'Emerging Accumulation'
                  ? theme.accentText
                  : sec.rotationPhase === 'Rotating Out (Weakening)'
                    ? theme.negativeText
                    : theme.mutedText;
            const shareWidth = Math.min(100, sec.currentSharePct * 2.2);

            return (
              <div
                key={sec.sector}
                className={`p-3.5 rounded-lg border space-y-2.5 ${theme.subSurface}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onFilterSector(sec.sector)}
                    className={`text-left font-semibold text-sm hover:underline ${theme.headingText}`}
                  >
                    {sec.sector}
                  </button>
                  <span className={`font-mono text-[11px] font-semibold whitespace-nowrap ${phaseColor}`}>
                    {sec.rotationPhase}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums">
                  <div>
                    <div className={`text-[10px] ${theme.mutedText}`}>Share Now</div>
                    <div className={`font-bold ${theme.headingText}`}>{sec.currentSharePct.toFixed(1)}%</div>
                  </div>
                  <div>
                    <div className={`text-[10px] ${theme.mutedText}`}>vs 5D Avg</div>
                    <div
                      className={`font-semibold ${
                        sec.shareDelta5dPct >= 0 ? theme.positiveText : theme.negativeText
                      }`}
                    >
                      {sec.shareDelta5dPct >= 0 ? '+' : ''}
                      {sec.shareDelta5dPct.toFixed(1)}pp
                    </div>
                  </div>
                  <div>
                    <div className={`text-[10px] ${theme.mutedText}`}>vs 20D Avg</div>
                    <div
                      className={`font-semibold ${
                        sec.shareDelta20dPct >= 0 ? theme.positiveText : theme.negativeText
                      }`}
                    >
                      {sec.shareDelta20dPct >= 0 ? '+' : ''}
                      {sec.shareDelta20dPct.toFixed(1)}pp
                    </div>
                  </div>
                </div>

                <div className={`h-1.5 rounded overflow-hidden ${theme.barTrack}`}>
                  <div
                    style={{ width: `${shareWidth}%` }}
                    className={
                      sec.shareDelta5dPct >= 0 ? 'h-full bg-emerald-500' : 'h-full bg-rose-500'
                    }
                  />
                </div>

                <div className={`flex items-center justify-between text-[11px] font-mono tabular-nums ${theme.mutedText}`}>
                  <span>Turn Rs {formatCrore(sec.turnover)} Cr</span>
                  <span>
                    Avg{' '}
                    <span className={sec.avgChangePct >= 0 ? theme.positiveText : theme.negativeText}>
                      {formatPct(sec.avgChangePct)}
                    </span>
                  </span>
                </div>

                {sec.topLeaders.length > 0 && (
                  <div className={`pt-2 border-t flex flex-wrap items-center gap-2 text-[11px] font-mono ${theme.border}`}>
                    <span className={theme.subtleText}>Leaders:</span>
                    {sec.topLeaders.map((ldr) => (
                      <button
                        key={ldr.symbol}
                        type="button"
                        onClick={() => onOpenDeepDive(ldr.symbol)}
                        className={`hover:underline ${theme.accentText}`}
                      >
                        {ldr.symbol}{' '}
                        <span className={ldr.changePct >= 0 ? theme.positiveText : theme.negativeText}>
                          {formatPct(ldr.changePct)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Real-Time Stock Ranking Changes */}
      <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${theme.border}`}>
          <div className="flex items-center gap-2">
            <ArrowUpDown className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
            <div>
              <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
                Real-Time Stock Ranking Changes
              </h3>
              <p className={`text-xs ${theme.mutedText}`}>
                Tracks stocks rapidly climbing or dropping in Opportunity, Turnover, Volume, and Momentum rankings across session intervals.
              </p>
            </div>
          </div>

          <div className={`flex flex-wrap items-center gap-1 p-1 rounded-lg border ${theme.segmentedBg}`}>
            {(
              [
                ['opportunity', 'Opportunity Rank'],
                ['turnover', 'Turnover Rank'],
                ['volume', 'Volume Rank'],
                ['momentum', 'Momentum Rank'],
              ] as Array<[RankDimension, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setRankDim(k)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  rankDim === k ? theme.activeTab : theme.inactiveTab
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {!rankMovers.hasNonZeroShifts && (
          <div className={`text-xs ${theme.mutedText}`}>
            Baseline ranks initialized from the current session snapshot. Rank shifts update automatically as intraday intervals and polls progress.
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Fastest Climbers */}
          <div className={`border rounded-lg overflow-hidden ${theme.subSurface}`}>
            <div className={`px-3.5 py-2.5 border-b flex items-center gap-2 text-xs font-semibold ${theme.border} ${theme.positiveText}`}>
              <ArrowUpRight className="w-4 h-4" />
              <span>Top Rank Climbers ({rankDim})</span>
            </div>
            <div className={`divide-y ${theme.divider}`}>
              {rankMovers.climbers.map((s) => {
                const rank = rankMovers.getRank(s);
                const delta = rankMovers.getDelta(s);
                const prevRank = rank + delta;
                return (
                  <button
                    key={s.symbol}
                    type="button"
                    onClick={() => onOpenDeepDive(s.symbol)}
                    className={`w-full px-3.5 py-2 flex items-center justify-between text-xs text-left transition-colors ${theme.tableRowHover}`}
                  >
                    <div>
                      <span className={`font-mono font-bold ${theme.accentText}`}>{s.symbol}</span>
                      <span className={`ml-2 font-mono text-[11px] ${theme.mutedText}`}>
                        Rs {s.ltp.toFixed(1)} · RVOL {s.rvol.toFixed(2)}x
                      </span>
                    </div>
                    <div className="font-mono tabular-nums flex items-center gap-3">
                      <span className={s.changePct >= 0 ? theme.positiveText : theme.negativeText}>
                        {formatPct(s.changePct)}
                      </span>
                      <span className={`font-semibold ${theme.headingText}`}>
                        #{rank}
                      </span>
                      <span
                        className={`text-[11px] ${
                          delta > 0 ? theme.positiveText : theme.mutedText
                        }`}
                      >
                        {delta > 0 ? `↑ +${delta} (from #${prevRank})` : 'Steady'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Fastest Fallers */}
          <div className={`border rounded-lg overflow-hidden ${theme.subSurface}`}>
            <div className={`px-3.5 py-2.5 border-b flex items-center gap-2 text-xs font-semibold ${theme.border} ${theme.negativeText}`}>
              <ArrowDownRight className="w-4 h-4" />
              <span>Rank Losers / Cooling ({rankDim})</span>
            </div>
            <div className={`divide-y ${theme.divider}`}>
              {rankMovers.fallers.map((s) => {
                const rank = rankMovers.getRank(s);
                const delta = rankMovers.getDelta(s);
                const prevRank = rank + delta;
                return (
                  <button
                    key={s.symbol}
                    type="button"
                    onClick={() => onOpenDeepDive(s.symbol)}
                    className={`w-full px-3.5 py-2 flex items-center justify-between text-xs text-left transition-colors ${theme.tableRowHover}`}
                  >
                    <div>
                      <span className={`font-mono font-bold ${theme.accentText}`}>{s.symbol}</span>
                      <span className={`ml-2 font-mono text-[11px] ${theme.mutedText}`}>
                        Rs {s.ltp.toFixed(1)} · RVOL {s.rvol.toFixed(2)}x
                      </span>
                    </div>
                    <div className="font-mono tabular-nums flex items-center gap-3">
                      <span className={s.changePct >= 0 ? theme.positiveText : theme.negativeText}>
                        {formatPct(s.changePct)}
                      </span>
                      <span className={`font-semibold ${theme.headingText}`}>
                        #{rank}
                      </span>
                      <span
                        className={`text-[11px] ${
                          delta < 0 ? theme.negativeText : theme.mutedText
                        }`}
                      >
                        {delta < 0 ? `↓ ${delta} (from #${prevRank})` : 'Steady'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
