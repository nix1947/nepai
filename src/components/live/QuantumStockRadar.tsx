import React, { useMemo, useState } from 'react';
import {
  ArrowDownUp,
  GitCompare,
  Search,
  Star,
} from 'lucide-react';
import { useCompareList, useWatchlist } from '../../hooks/useWatchlist';
import type {
  LiveStockQuantum,
  OpportunityCategoryId,
} from '../../types/liveMarket';
import { formatCrore, formatInt, formatNum, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface QuantumStockRadarProps {
  stocks: LiveStockQuantum[];
  categoryCounts: Record<OpportunityCategoryId, number>;
  selectedSector: string;
  theme: LiveThemeTokens;
  onSelectSymbol: (sym: string) => void;
  onOpenDeepDive: (sym: string) => void;
  onOpenCompareDrawer?: () => void;
}

const OPPORTUNITY_TABS: Array<{ id: OpportunityCategoryId; label: string }> = [
  { id: 'all', label: 'All Quantum Radar' },
  { id: 'early_momentum', label: '1. Early Momentum' },
  { id: 'volume_breakouts', label: '2. Volume Breakouts' },
  { id: 'turnover_explosion', label: '3. Turnover Explosion' },
  { id: 'price_breakout', label: '4. Price Breakout' },
  { id: 'accumulation_like', label: '5. Accumulation-Like' },
  { id: 'selling_pressure', label: '6. Selling Pressure' },
  { id: 'high_rvol', label: '7. High RVOL' },
  { id: 'high_rto', label: '8. High RTO' },
  { id: 'momentum_reversal', label: '9. Reversal' },
  { id: 'unusual_activity', label: '10. Unusual Activity' },
  { id: 'potential_breakout', label: '11. Potential Breakout' },
  { id: 'weakening_momentum', label: '12. Weakening Mom' },
];

type PresetFilter =
  | 'none'
  | 'circuit_watch'
  | 'institutional_flow'
  | 'quiet_accum'
  | 'vwap_reclaim'
  | 'capitulation';

const PRESET_FILTERS: Array<{ id: PresetFilter; label: string }> = [
  { id: 'none', label: 'All Signals' },
  { id: 'circuit_watch', label: 'Circuit Watch (>= +7%)' },
  { id: 'institutional_flow', label: 'High Capital Flow (2Cr+ & RVOL 1.5x+)' },
  { id: 'quiet_accum', label: 'Quiet Absorption (RVOL 1.8x+, Flat)' },
  { id: 'vwap_reclaim', label: 'Above VWAP + Rising' },
  { id: 'capitulation', label: 'Flush / Heavy Selling (-3% & RVOL 1.5x+)' },
];

type SortKey =
  | 'anomalyScore'
  | 'compositeOpportunityScore'
  | 'rvol'
  | 'rto'
  | 'priceMomentumScore'
  | 'turnover'
  | 'changePct'
  | 'directionalPressureScore';

export const QuantumStockRadar: React.FC<QuantumStockRadarProps> = ({
  stocks,
  categoryCounts,
  selectedSector,
  theme,
  onSelectSymbol,
  onOpenDeepDive,
  onOpenCompareDrawer,
}) => {
  const [category, setCategory] = useState<OpportunityCategoryId>('all');
  const [preset, setPreset] = useState<PresetFilter>('none');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('anomalyScore');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [viewMode, setViewMode] = useState<'radar' | 'smart_flow'>('radar');
  const [minTurnoverLakh, setMinTurnoverLakh] = useState(5);

  const { hasSymbol, toggleSymbol } = useWatchlist();
  const { hasCompare, toggleCompare, setCompareSymbols } = useCompareList();

  const toggleSort = (k: SortKey) => {
    if (sortBy === k) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(k);
      setSortDir('desc');
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const minTurn = minTurnoverLakh * 1e5;

    const list = stocks.filter((s) => {
      if (selectedSector !== 'ALL' && s.sector !== selectedSector) return false;
      if (s.turnover < minTurn) return false;
      if (q && !s.symbol.toLowerCase().includes(q) && !s.companyName.toLowerCase().includes(q)) {
        return false;
      }
      if (category !== 'all' && !s.signals.some((sig) => sig.category === category)) {
        return false;
      }
      if (viewMode === 'smart_flow' && s.directionalPressure === 'Neutral') {
        return false;
      }
      if (preset === 'circuit_watch' && s.changePct < 7.0) return false;
      if (preset === 'institutional_flow' && (s.turnover < 2e7 || s.rvol < 1.5)) return false;
      if (preset === 'quiet_accum' && (s.rvol < 1.8 || Math.abs(s.changePct) > 1.8)) return false;
      if (preset === 'vwap_reclaim' && (s.changePct <= 0.5 || !s.vwap || s.ltp <= s.vwap)) return false;
      if (preset === 'capitulation' && (s.changePct > -3.0 || s.rvol < 1.5)) return false;
      return true;
    });

    const mult = sortDir === 'desc' ? -1 : 1;
    list.sort((a, b) => {
      if (category !== 'all') {
        const as = a.signals.find((sig) => sig.category === category)?.score ?? 0;
        const bs = b.signals.find((sig) => sig.category === category)?.score ?? 0;
        if (bs !== as) return (as - bs) * mult;
      }
      return ((a[sortBy] as number) - (b[sortBy] as number)) * mult;
    });

    return list.slice(0, 120);
  }, [stocks, search, selectedSector, minTurnoverLakh, category, preset, viewMode, sortBy, sortDir]);

  const formatTimeNpt = (iso: string) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kathmandu',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(iso));

  const handleCompareTop4 = () => {
    const top4 = filtered.slice(0, 4).map((s) => s.symbol);
    if (top4.length >= 2) {
      setCompareSymbols(top4);
      onOpenCompareDrawer?.();
    }
  };

  return (
    <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
            Quantum Stock Radar &amp; Live Opportunity Discovery
          </h3>
          <p className={`text-xs ${theme.mutedText}`}>
            Explainable 0–100 anomaly, RVOL/RTO &amp; directional capital-flow scanner (analytical
            signals only; pressure inferred from price, VWAP, and trade stats).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {filtered.length >= 2 && (
            <button
              type="button"
              onClick={handleCompareTop4}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap ${theme.subSurface} ${theme.accentText} ${theme.subSurfaceHover}`}
            >
              <GitCompare className="w-3.5 h-3.5" />
              <span>Compare Top {Math.min(4, filtered.length)}</span>
            </button>
          )}
          <div className={`inline-flex p-0.5 rounded-md border text-xs ${theme.segmentedBg}`}>
            <button
              type="button"
              onClick={() => setViewMode('radar')}
              className={`px-3 py-1.5 rounded font-medium whitespace-nowrap ${
                viewMode === 'radar' ? theme.activeTab : theme.inactiveTab
              }`}
            >
              Quantum &amp; Opportunity Radar
            </button>
            <button
              type="button"
              onClick={() => setViewMode('smart_flow')}
              className={`px-3 py-1.5 rounded font-medium whitespace-nowrap ${
                viewMode === 'smart_flow' ? theme.activeTab : theme.inactiveTab
              }`}
            >
              Smart Money &amp; Capital Flow
            </button>
          </div>
        </div>
      </div>

      {/* Institutional Quick Presets */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`text-[11px] font-medium mr-1 ${theme.mutedText}`}>Presets:</span>
        {PRESET_FILTERS.map((pf) => (
          <button
            key={pf.id}
            type="button"
            onClick={() => setPreset(pf.id)}
            className={`px-2.5 py-1 text-[11px] rounded border transition-colors whitespace-nowrap ${
              preset === pf.id ? theme.activeChip : theme.inactiveChip
            }`}
          >
            {pf.label}
          </button>
        ))}
      </div>

      {/* 12 Dynamic Opportunity Scanner Category Buttons */}
      <div className="flex flex-wrap gap-1.5">
        {OPPORTUNITY_TABS.map((tab) => {
          const active = category === tab.id;
          const cnt = categoryCounts[tab.id] ?? 0;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategory(tab.id)}
              className={`px-2.5 py-1.5 text-xs rounded-md border transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                active ? theme.activeChip : theme.inactiveChip
              }`}
            >
              <span>{tab.label}</span>
              <span className="font-mono text-[10px] opacity-80 tabular-nums">{cnt}</span>
            </button>
          );
        })}
      </div>

      {/* Search & Min Liquidity Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 ${theme.mutedText}`} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter symbol or company…"
            className={`w-full pl-8 pr-3 py-1.5 text-xs rounded-md border focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
          />
        </div>

        <div className={`flex flex-wrap items-center gap-2 text-xs ${theme.mutedText}`}>
          <span>Min Turnover:</span>
          <select
            aria-label="Minimum turnover filter"
            value={minTurnoverLakh}
            onChange={(e) => setMinTurnoverLakh(Number(e.target.value))}
            className={`px-2.5 py-1.5 rounded-md border font-mono text-xs ${theme.inputBg}`}
          >
            <option value={0}>All Scrips</option>
            <option value={5}>Rs 5+ Lakh</option>
            <option value={25}>Rs 25+ Lakh</option>
            <option value={100}>Rs 1+ Crore</option>
            <option value={500}>Rs 5+ Crore</option>
          </select>
          <span className="font-mono text-[11px] tabular-nums">
            Showing {filtered.length} stock(s)
          </span>
        </div>
      </div>

      {/* Dense Institutional Table */}
      <div className={`overflow-x-auto border rounded-lg ${theme.subSurface}`}>
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className={`border-b text-[11px] ${theme.tableHeader}`}>
              <th className="py-2.5 px-3 font-medium">Watch</th>
              <th className="py-2.5 px-3 font-medium">Symbol</th>
              <th className="py-2.5 px-3 font-medium text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('changePct')}
                  className="inline-flex items-center gap-1 hover:underline"
                >
                  LTP / Δ% <ArrowDownUp className="w-3 h-3" />
                </button>
              </th>
              <th className="py-2.5 px-3 font-medium text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('turnover')}
                  className="inline-flex items-center gap-1 hover:underline"
                >
                  Turnover / Vol <ArrowDownUp className="w-3 h-3" />
                </button>
              </th>
              <th className="py-2.5 px-3 font-medium text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('rvol')}
                  className="inline-flex items-center gap-1 hover:underline"
                >
                  RVOL / RTO <ArrowDownUp className="w-3 h-3" />
                </button>
              </th>
              <th className="py-2.5 px-3 font-medium text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('compositeOpportunityScore')}
                  className="inline-flex items-center gap-1 hover:underline"
                >
                  Opp Score <ArrowDownUp className="w-3 h-3" />
                </button>
              </th>
              <th className="py-2.5 px-3 font-medium text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('priceMomentumScore')}
                  className="inline-flex items-center gap-1 hover:underline"
                >
                  Mom / Anomaly <ArrowDownUp className="w-3 h-3" />
                </button>
              </th>
              <th className="py-2.5 px-3 font-medium">Directional Pressure</th>
              <th className="py-2.5 px-3 font-medium">Explainable Signal &amp; First Detected</th>
            </tr>
          </thead>
          <tbody className={`divide-y ${theme.divider}`}>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={9} className={`py-10 text-center ${theme.mutedText}`}>
                  No stocks match the active category/preset/liquidity filter. Try resetting Presets
                  or lowering Min Turnover.
                </td>
              </tr>
            ) : (
              filtered.map((s) => {
                const activeSig =
                  (category !== 'all'
                    ? s.signals.find((sig) => sig.category === category)
                    : s.signals[0]) ?? null;
                const starred = hasSymbol(s.symbol);
                const compared = hasCompare(s.symbol);

                const pressureCls =
                  s.directionalPressure === 'Buying Pressure'
                    ? theme.positiveText
                    : s.directionalPressure === 'Selling Pressure'
                      ? theme.negativeText
                      : s.directionalPressure === 'Absorption / Flat Volume'
                        ? theme.accentText
                        : theme.warningText;

                return (
                  <tr
                    key={s.symbol}
                    className={`transition-colors ${theme.tableRowHover}`}
                  >
                    <td className="py-2 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => toggleSymbol(s.symbol)}
                          aria-label={`Watchlist ${s.symbol}`}
                          className={`p-1 ${theme.subtleText} hover:text-amber-500`}
                        >
                          <Star
                            className={`w-3.5 h-3.5 ${
                              starred ? 'fill-amber-400 text-amber-400' : ''
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleCompare(s.symbol)}
                          aria-label={`Compare ${s.symbol}`}
                          className={`p-1 ${
                            compared ? theme.accentText : `${theme.subtleText} hover:text-blue-500`
                          }`}
                        >
                          <GitCompare className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>

                    <td className="py-2 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectSymbol(s.symbol);
                          onOpenDeepDive(s.symbol);
                        }}
                        className="text-left group"
                      >
                        <div className={`font-mono font-bold group-hover:underline ${theme.accentText}`}>
                          {s.symbol}
                        </div>
                        <div className={`text-[11px] truncate max-w-[140px] ${theme.mutedText}`}>
                          {s.sector} · {s.liquidityTier === 'Institutional Deep' ? 'Deep Liq' : s.liquidityTier === 'Thin / Impact Risk' ? 'Thin Liq' : s.liquidityTier}
                        </div>
                      </button>
                    </td>

                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className={`font-semibold ${theme.headingText}`}>Rs {formatNum(s.ltp, 1)}</div>
                      <div
                        className={`text-[11px] ${
                          s.changePct > 0
                            ? theme.positiveText
                            : s.changePct < 0
                              ? theme.negativeText
                              : theme.mutedText
                        }`}
                      >
                        {formatPct(s.changePct)} · H/L {formatNum(s.high, 0)}/{formatNum(s.low, 0)}
                      </div>
                    </td>

                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className={theme.headingText}>{formatCrore(s.turnover)} Cr</div>
                      <div className={`text-[11px] ${theme.mutedText}`}>
                        {formatInt(s.volume)} sh
                        {s.transactions > 0 ? ` · ${s.transactions} tx` : ''}
                      </div>
                    </td>

                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div
                        className={
                          s.rvol >= 2 ? `${theme.warningText} font-semibold` : theme.bodyText
                        }
                      >
                        {s.rvol.toFixed(2)}x RVOL
                      </div>
                      <div className={`text-[11px] ${theme.mutedText}`}>{s.rto.toFixed(2)}x RTO</div>
                    </td>

                    <td
                      className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap"
                      title={`RVOL ${s.opportunityBreakdown.rvolPts}/25 · Turnover ${s.opportunityBreakdown.turnoverAccelPts}/25 · Mom ${s.opportunityBreakdown.momentumPts}/20 · Vol ${s.opportunityBreakdown.volatilityPts}/15 · Hist ${s.opportunityBreakdown.historicalActivityPts}/15`}
                    >
                      <div
                        className={`font-bold ${
                          s.compositeOpportunityScore >= 70
                            ? theme.positiveText
                            : s.compositeOpportunityScore >= 50
                              ? theme.accentText
                              : theme.headingText
                        }`}
                      >
                        {s.compositeOpportunityScore}/100
                      </div>
                      <div className={`text-[11px] ${theme.mutedText}`}>
                        #{s.ranks.opportunityRank}
                        {s.ranks.opportunityDelta !== 0 && (
                          <span className={s.ranks.opportunityDelta > 0 ? theme.positiveText : theme.negativeText}>
                            {' '}{s.ranks.opportunityDelta > 0 ? `↑+${s.ranks.opportunityDelta}` : `↓${s.ranks.opportunityDelta}`}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div
                        className={
                          s.anomalyScore >= 75
                            ? `${theme.warningText} font-bold`
                            : `${theme.headingText} font-semibold`
                        }
                      >
                        Anom {s.anomalyScore.toFixed(0)}
                      </div>
                      <div className={`text-[11px] ${theme.mutedText}`}>
                        Mom {s.priceMomentumScore.toFixed(0)} · {s.breakoutWatch.stage !== 'None' ? s.breakoutWatch.stage : s.activityState}
                      </div>
                    </td>

                    <td className="py-2 px-3 whitespace-nowrap">
                      <div className={`font-medium ${pressureCls}`}>{s.directionalPressure}</div>
                      <div className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
                        ClosePos {s.closePosPct.toFixed(0)}%
                        {s.vwapSpreadPct !== null
                          ? ` · VWAP ${s.vwapSpreadPct >= 0 ? '+' : ''}${s.vwapSpreadPct.toFixed(1)}%`
                          : ''}
                      </div>
                    </td>

                    <td className="py-2 px-3 max-w-[300px]">
                      {activeSig ? (
                        <div className="space-y-0.5">
                          <div className={`font-medium flex flex-wrap items-center gap-x-1.5 ${theme.headingText}`}>
                            <span>{activeSig.label}</span>
                            <span className={`font-mono text-[10px] tabular-nums ${theme.accentText}`}>
                              ({activeSig.score.toFixed(0)}/100 · {activeSig.strength} ·{' '}
                              {activeSig.trend})
                            </span>
                          </div>
                          <div className={`text-[11px] line-clamp-2 ${theme.mutedText}`}>
                            {activeSig.reason}{' '}
                            <span className={`font-mono ${theme.subtleText}`}>
                              [{activeSig.priceConfirmed ? 'Price Confirmed' : 'Vol Leading'} ·{' '}
                              {formatTimeNpt(activeSig.firstDetectedAt)}]
                            </span>
                          </div>
                        </div>
                      ) : (
                        <span className={theme.subtleText}>Normal session activity</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};
