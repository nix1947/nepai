import React, { useMemo, useState } from 'react';
import { Layers, RefreshCw, ShieldAlert, TrendingUp, Users } from 'lucide-react';
import type { NDayFloorsheetResponse } from '../../types/tradeDeskIntel';

interface FloorsheetIntelNDayPanelProps {
  data: NDayFloorsheetResponse | null;
  loading: boolean;
  error: string | null;
  windowDays: number;
  onWindowDaysChange: (days: number) => void;
  onRefresh: () => void;
  onInspectSymbol: (symbol: string) => void;
}

type FsSubTab = 'accumulation' | 'distribution' | 'brokers' | 'all_symbols';

export const FloorsheetIntelNDayPanel: React.FC<FloorsheetIntelNDayPanelProps> = ({
  data,
  loading,
  error,
  windowDays,
  onWindowDaysChange,
  onRefresh,
  onInspectSymbol,
}) => {
  const [subTab, setSubTab] = useState<FsSubTab>('accumulation');
  const [search, setSearch] = useState('');

  const filteredSymbols = useMemo(() => {
    const base =
      subTab === 'accumulation'
        ? data?.topAccumulation ?? []
        : subTab === 'distribution'
          ? data?.stealthDistributionAlerts ?? []
          : data?.symbols ?? [];
    const q = search.trim().toUpperCase();
    if (!q) return base;
    return base.filter(
      (s) =>
        s.symbol.includes(q) ||
        s.companyName.toUpperCase().includes(q) ||
        s.sector.toUpperCase().includes(q)
    );
  }, [data, subTab, search]);

  return (
    <div className="space-y-4">
      {/* Header & N-Day Selector */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Layers className="w-4 h-4 text-blue-500" />
              <span>N-Day Floorsheet Broker Accumulation &amp; Distribution Engine</span>
            </h3>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              {data?.dataCoverageNote ?? 'Analyzing historical archived floorsheet broker sessions...'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {[5, 10, 20, 30, 60, 90].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onWindowDaysChange(d)}
                className={`px-2.5 py-1 rounded border font-mono whitespace-nowrap shrink-0 ${
                  windowDays === d
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {d}D
              </button>
            ))}
            <button
              type="button"
              disabled={loading}
              onClick={onRefresh}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap gap-1.5 text-xs">
            {(
              [
                {
                  id: 'accumulation',
                  label: `Consistent Accumulation (${data?.topAccumulation.length ?? 0})`,
                  icon: TrendingUp,
                },
                {
                  id: 'distribution',
                  label: `Stealth Distribution (${data?.stealthDistributionAlerts.length ?? 0})`,
                  icon: ShieldAlert,
                },
                {
                  id: 'brokers',
                  label: `Broker Net Leaderboard (${data?.topBrokers.length ?? 0})`,
                  icon: Users,
                },
                {
                  id: 'all_symbols',
                  label: `All Symbols (${data?.symbols.length ?? 0})`,
                  icon: Layers,
                },
              ] as Array<{ id: FsSubTab; label: string; icon: React.ComponentType<{ className?: string }> }>
            ).map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSubTab(t.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded border font-medium whitespace-nowrap shrink-0 ${
                    subTab === t.id
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                      : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {subTab !== 'brokers' && (
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter ticker..."
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs w-40"
            />
          )}
        </div>
      </div>

      {error && (
        <div className="border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 rounded-lg p-3 text-xs">
          {error}
        </div>
      )}

      {/* Broker Leaderboard View */}
      {subTab === 'brokers' ? (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3">Broker</th>
                <th className="py-2.5 px-3 text-right">Buy (Cr)</th>
                <th className="py-2.5 px-3 text-right">Sell (Cr)</th>
                <th className="py-2.5 px-3 text-right">Net Flow (Cr)</th>
                <th className="py-2.5 px-3 text-right">Net Buy Days</th>
                <th className="py-2.5 px-3 text-right">Symbols</th>
                <th className="py-2.5 px-3">Top Accumulated Scrips</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
              {(data?.topBrokers ?? []).map((b) => (
                <tr key={b.brokerId} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                  <td className="py-2 px-3 font-semibold text-slate-900 dark:text-slate-100">
                    Broker #{b.brokerId}
                  </td>
                  <td className="py-2 px-3 text-right">{b.buyValueCr.toFixed(2)}</td>
                  <td className="py-2 px-3 text-right">{b.sellValueCr.toFixed(2)}</td>
                  <td
                    className={`py-2 px-3 text-right font-semibold ${
                      b.netValueCr >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {b.netValueCr >= 0 ? '+' : ''}
                    {b.netValueCr.toFixed(2)}
                  </td>
                  <td className="py-2 px-3 text-right">
                    {b.netBuyDays}/{b.activeDays}
                  </td>
                  <td className="py-2 px-3 text-right">{b.symbolsTraded}</td>
                  <td className="py-2 px-3 font-sans text-slate-700 dark:text-slate-300">
                    {b.topAccumulatedSymbols.length > 0
                      ? b.topAccumulatedSymbols
                          .map((s) => `${s.symbol} (+${s.netValueCr.toFixed(2)} Cr, ${s.buyDays}d)`)
                          .join(' · ')
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        /* Symbol Multi-Session Cards */
        <div className="space-y-2.5">
          {filteredSymbols.length === 0 ? (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
              {loading
                ? 'Loading floorsheet intelligence...'
                : 'No symbols matched this floorsheet filter across archived sessions.'}
            </div>
          ) : (
            filteredSymbols.slice(0, 40).map((s) => (
              <div
                key={s.symbol}
                className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => onInspectSymbol(s.symbol)}
                      className="text-sm font-bold font-mono text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400"
                    >
                      {s.symbol}
                    </button>
                    <span className="text-slate-600 dark:text-slate-300">{s.companyName}</span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-500">{s.sector}</span>
                    <span className="text-slate-400">·</span>
                    <span
                      className={`font-semibold ${
                        s.stealthDistributionWarning
                          ? 'text-rose-600 dark:text-rose-400'
                          : s.preBreakoutAccumulation
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-blue-600 dark:text-blue-400'
                      }`}
                    >
                      {s.patternLabel}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
                    <span>LTP {s.ltp.toFixed(1)}</span>
                    <span>
                      Win Chg{' '}
                      <strong
                        className={
                          (s.priceChangeWindowPct ?? 0) >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }
                      >
                        {s.priceChangeWindowPct !== null
                          ? `${s.priceChangeWindowPct >= 0 ? '+' : ''}${s.priceChangeWindowPct.toFixed(1)}%`
                          : '—'}
                      </strong>
                    </span>
                    <span>
                      NAS Avg <strong className="text-blue-600 dark:text-blue-400">{s.avgNas.toFixed(0)}</strong>
                    </span>
                    <span>
                      Accum <strong>{s.accumulationScore}</strong> · Dist{' '}
                      <strong className={s.distributionScore >= 55 ? 'text-rose-500' : ''}>
                        {s.distributionScore}
                      </strong>
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs pt-1 border-t border-slate-100 dark:border-slate-800">
                  <div className="space-y-1 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    <div>
                      Sessions: {s.sessionsPresent} · Total Turn {s.totalTurnoverCr.toFixed(2)} Cr · Top5 Flow{' '}
                      <strong className={s.netTop5FlowCr >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                        {s.netTop5FlowCr >= 0 ? '+' : ''}
                        {s.netTop5FlowCr.toFixed(2)} Cr
                      </strong>
                    </div>
                    <div>
                      Top3 Buy Share {s.top3BuyerConcentrationPct.toFixed(1)}% · Top3 Sell Share{' '}
                      {s.top3SellerConcentrationPct.toFixed(1)}% · Avg Buy Shift{' '}
                      {s.avgBuyPriceShiftPct !== null
                        ? `${s.avgBuyPriceShiftPct >= 0 ? '+' : ''}${s.avgBuyPriceShiftPct.toFixed(2)}%`
                        : '—'}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="text-slate-700 dark:text-slate-200">
                      Repeated Buyers:{' '}
                      {s.repeatedBuyers.length > 0
                        ? s.repeatedBuyers
                            .slice(0, 4)
                            .map((rb) => `#${rb.brokerId} (${rb.buyDays}d, +${rb.netValueCr.toFixed(2)} Cr)`)
                            .join(' · ')
                        : 'None concentrated'}
                    </div>
                    <p className="text-slate-500 dark:text-slate-400">{s.explanation}</p>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
