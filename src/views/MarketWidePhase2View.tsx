import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bell,
  Compass,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  EmptyFloorSheetState,
  FloorSheetToolbar,
  formatNprCompact,
} from '../components/floorsheet/FloorSheetHelpers';
import type {
  BrokerFingerprintProfile,
  MarketWidePhase2Intelligence,
  Phase2AlertEvent,
  Phase2AlertType,
} from '../types/phase2';

interface MarketWidePhase2ViewProps {
  onInspectStockFloorSheet: (symbol: string, date?: string) => void;
  onInspectBroker: (brokerId: string, date?: string) => void;
}

const ALERT_TYPE_LABELS: Record<'ALL' | Phase2AlertType, string> = {
  ALL: 'All Alerts',
  '3_CONSEC_ACCUM': 'Consec Accum',
  '5_CONSEC_DIST': 'Consec Dist',
  SUDDEN_BROKER_ROTATION: 'Broker Rotation',
  UNUSUAL_BUY_CONC: 'Buy Concentration',
  SUDDEN_SELL_CONC: 'Sell Concentration',
  EARLY_BREAKOUT_READY: 'Early Breakout',
  SUPPLY_ABSORPTION: 'Supply Absorption',
  SELLER_EXHAUSTION: 'Seller Exhaustion',
  PRICE_BROKER_DIVERGENCE: 'Price-Flow Divergence',
  FAILED_BREAKOUT: 'Failed Breakout',
  DIST_AFTER_ACCUM: 'Dist After Accum',
};

export const MarketWidePhase2View: React.FC<MarketWidePhase2ViewProps> = ({
  onInspectStockFloorSheet,
  onInspectBroker,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [tab, setTab] = useState<'market' | 'rotation' | 'alerts'>('market');
  const [marketWide, setMarketWide] = useState<MarketWidePhase2Intelligence | null>(null);
  const [brokers, setBrokers] = useState<BrokerFingerprintProfile[]>([]);
  const [alertsForDate, setAlertsForDate] = useState<Phase2AlertEvent[]>([]);
  const [alertHistory, setAlertHistory] = useState<Phase2AlertEvent[]>([]);
  const [alertFilter, setAlertFilter] = useState<'ALL' | Phase2AlertType>('ALL');
  const [loading, setLoading] = useState<boolean>(true);
  const [selectedBroker, setSelectedBroker] = useState<BrokerFingerprintProfile | null>(null);

  const loadData = useCallback(async (dateOverride?: string) => {
    setLoading(true);
    try {
      const qs = dateOverride ? `?date=${encodeURIComponent(dateOverride)}` : '';
      const [mwRes, brRes, alRes] = await Promise.all([
        fetch(`/api/phase2/market-wide${qs}`),
        fetch(`/api/phase2/brokers${qs}`),
        fetch(`/api/phase2/alerts${qs}`),
      ]);
      const mw = (await mwRes.json()) as MarketWidePhase2Intelligence;
      const br = (await brRes.json()) as { profiles?: BrokerFingerprintProfile[] };
      const al = (await alRes.json()) as {
        alertsForDate?: Phase2AlertEvent[];
        history?: Phase2AlertEvent[];
      };

      if (mwRes.ok) {
        setMarketWide(mw);
        if (mw.tradingDate && (!dateOverride || dateOverride !== mw.tradingDate)) {
          setSelectedDate(mw.tradingDate);
        }
      }
      if (brRes.ok && Array.isArray(br.profiles)) {
        setBrokers(br.profiles);
      }
      if (alRes.ok) {
        setAlertsForDate(al.alertsForDate ?? []);
        setAlertHistory(al.history ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const triggerAlertScan = async () => {
    const res = await fetch('/api/phase2/alerts/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: selectedDate || undefined }),
    });
    if (res.ok) {
      const json = await res.json();
      setAlertsForDate(json.alertsForDate ?? []);
      setAlertHistory(json.history ?? []);
    }
  };

  const displayedAlerts = useMemo(() => {
    const src = alertsForDate.length > 0 ? alertsForDate : alertHistory;
    if (alertFilter === 'ALL') return src;
    return src.filter((a) => a.alertType === alertFilter);
  }, [alertsForDate, alertHistory, alertFilter]);

  return (
    <div className="space-y-4">
      <FloorSheetToolbar
        title="Market-Wide Rotation, Broker Fingerprints & Phase 2 Alerts"
        subtitle="Sector-wide accumulation vs distribution breadth, Seller↔Buyer broker fingerprints, emerging leadership & deduplicated 11-trigger alerts."
        selectedDate={selectedDate}
        availableDates={marketWide?.availableDates ?? []}
        validation={null}
        onDateChange={(d) => {
          setSelectedDate(d);
          void loadData(d);
        }}
        onDataUpdated={(d) => {
          if (d) setSelectedDate(d);
          void loadData(d ?? '');
        }}
        rightExtra={
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5">
            <button
              type="button"
              onClick={() => setTab('market')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium ${
                tab === 'market'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Market-Wide Rotation
            </button>
            <button
              type="button"
              onClick={() => setTab('rotation')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium ${
                tab === 'rotation'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Broker Fingerprints ({brokers.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('alerts')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium ${
                tab === 'alerts'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              11-Type Alerts ({displayedAlerts.length})
            </button>
          </div>
        }
      />

      {loading && !marketWide ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
          Analyzing cross-sector broker flow and rotation regimes…
        </div>
      ) : !marketWide || !marketWide.tradingDate ? (
        <EmptyFloorSheetState note={marketWide?.rotationNarrative} />
      ) : (
        <>
          {tab === 'market' && (
            <div className="space-y-4">
              {/* Breadth Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs tabular-nums">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-slate-500">Accumulating Stocks</div>
                  <div className="text-lg font-semibold text-emerald-600 dark:text-emerald-400 mt-1">
                    {marketWide.marketBreadth.accumulatingCount}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-slate-500">Distributing Stocks</div>
                  <div className="text-lg font-semibold text-rose-600 dark:text-rose-400 mt-1">
                    {marketWide.marketBreadth.distributingCount}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-slate-500">Advancers / Decliners</div>
                  <div className="text-lg font-semibold text-slate-900 dark:text-slate-100 mt-1">
                    {marketWide.marketBreadth.advancers} / {marketWide.marketBreadth.decliners}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-slate-500">Avg Top-5 Buyer Conc.</div>
                  <div className="text-lg font-semibold text-slate-900 dark:text-slate-100 mt-1">
                    {marketWide.marketBreadth.marketBuyerConcentrationAvgPct.toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-slate-500">Avg Top-5 Seller Conc.</div>
                  <div className="text-lg font-semibold text-slate-900 dark:text-slate-100 mt-1">
                    {marketWide.marketBreadth.marketSellerConcentrationAvgPct.toFixed(1)}%
                  </div>
                </div>
              </div>

              {/* Observable Money Rotation Narrative */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1.5 text-xs">
                <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-indigo-500" />
                  Observable Cross-Sector Flow & Rotation Summary
                </div>
                <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                  {marketWide.rotationNarrative}
                </p>
                <p className="text-[11px] text-slate-500">{marketWide.observableEvidenceNotice}</p>
              </div>

              {/* Sector Broker Rotation Table */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Sector-Wise Accumulation, Selling Pressure & Broker Rotation
                  </h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs tabular-nums">
                    <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2 px-3 text-left">Sector</th>
                        <th className="py-2 px-2 text-right">Stocks</th>
                        <th className="py-2 px-2 text-right">Accum / Dist</th>
                        <th className="py-2 px-2 text-right">Turnover</th>
                        <th className="py-2 px-2 text-right">Net Top-5 Flow</th>
                        <th className="py-2 px-2 text-right">Avg CAI</th>
                        <th className="py-2 px-2 text-right">Avg CDI</th>
                        <th className="py-2 px-2 text-right">Rotation</th>
                        <th className="py-2 px-3 text-left">Leader</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {marketWide.sectorFlow.map((sec) => (
                        <tr key={sec.sector}>
                          <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                            {sec.sector}
                          </td>
                          <td className="py-2 px-2 text-right">{sec.stocksTraded}</td>
                          <td className="py-2 px-2 text-right">
                            <span className="text-emerald-600 dark:text-emerald-400">
                              {sec.accumulatingStocks}
                            </span>{' '}
                            /{' '}
                            <span className="text-rose-600 dark:text-rose-400">
                              {sec.distributingStocks}
                            </span>
                          </td>
                          <td className="py-2 px-2 text-right">{formatNprCompact(sec.totalTurnover)}</td>
                          <td
                            className={`py-2 px-2 text-right font-medium ${
                              sec.netTop5Flow >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {formatNprCompact(sec.netTop5Flow, true)}
                          </td>
                          <td className="py-2 px-2 text-right">{sec.avgContinuousAccum.toFixed(1)}</td>
                          <td className="py-2 px-2 text-right">{sec.avgContinuousDist.toFixed(1)}</td>
                          <td className="py-2 px-2 text-right">{sec.avgBrokerRotation.toFixed(1)}</td>
                          <td className="py-2 px-3">
                            {sec.leaderSymbol ? (
                              <button
                                type="button"
                                onClick={() => onInspectStockFloorSheet(sec.leaderSymbol, selectedDate)}
                                className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                              >
                                {sec.leaderSymbol}
                              </button>
                            ) : (
                              '–'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Emerging vs Weakening Leadership */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
                  <h3 className="text-sm font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                    <TrendingUp className="w-4 h-4" />
                    Emerging Leadership ({marketWide.emergingLeadership.length})
                  </h3>
                  <div className="space-y-1.5 text-xs">
                    {marketWide.emergingLeadership.map((s) => (
                      <div
                        key={s.symbol}
                        className="flex items-center justify-between rounded-lg border border-slate-100 dark:border-slate-800 px-3 py-2"
                      >
                        <div>
                          <button
                            type="button"
                            onClick={() => onInspectStockFloorSheet(s.symbol, selectedDate)}
                            className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                          >
                            {s.symbol}
                          </button>
                          <span className="ml-2 text-slate-500">{s.earlyBreakoutStage}</span>
                        </div>
                        <div className="tabular-nums text-right">
                          <span className="font-medium text-emerald-600 dark:text-emerald-400">
                            BRS {s.metrics12.breakoutReadinessScore.toFixed(0)}
                          </span>
                          <span className="ml-2 text-slate-500">
                            CAI {s.metrics12.continuousAccumIndex.toFixed(0)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {marketWide.emergingLeadership.length === 0 && (
                      <p className="text-xs text-slate-500">No emerging breakout leaders in current session.</p>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
                  <h3 className="text-sm font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                    <TrendingDown className="w-4 h-4" />
                    Weakening / Distribution Pressure ({marketWide.weakeningLeadership.length})
                  </h3>
                  <div className="space-y-1.5 text-xs">
                    {marketWide.weakeningLeadership.map((s) => (
                      <div
                        key={s.symbol}
                        className="flex items-center justify-between rounded-lg border border-slate-100 dark:border-slate-800 px-3 py-2"
                      >
                        <div>
                          <button
                            type="button"
                            onClick={() => onInspectStockFloorSheet(s.symbol, selectedDate)}
                            className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                          >
                            {s.symbol}
                          </button>
                          <span className="ml-2 text-rose-600 dark:text-rose-400">
                            {s.dumpAlert.active ? `Dump ${s.dumpAlert.severity}` : 'Dist Divergence'}
                          </span>
                        </div>
                        <div className="tabular-nums text-right">
                          <span className="font-medium text-rose-600 dark:text-rose-400">
                            DPS {s.metrics12.dumpProbabilityScore.toFixed(0)}
                          </span>
                          <span className="ml-2 text-slate-500">
                            CDI {s.metrics12.continuousDistIndex.toFixed(0)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {marketWide.weakeningLeadership.length === 0 && (
                      <p className="text-xs text-slate-500">No severe weakening leadership detected in current session.</p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'rotation' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <Compass className="w-4 h-4 text-indigo-500" />
                    Broker Behavioural Fingerprints & Side Transitions
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Tracks multi-session broker code rotation only — never infers or claims underlying client identities.
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs tabular-nums">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2 px-3 text-left">Broker #</th>
                      <th className="py-2 px-2 text-left">Transition Regime</th>
                      <th className="py-2 px-2 text-right">BRI</th>
                      <th className="py-2 px-2 text-right">Accum % / Dist %</th>
                      <th className="py-2 px-2 text-right">Recent Net Flow</th>
                      <th className="py-2 px-2 text-right">Flow Delta</th>
                      <th className="py-2 px-3 text-left">Repeat Buy Symbols</th>
                      <th className="py-2 px-3 text-right">Dossier</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {brokers.slice(0, 60).map((b) => (
                      <tr key={b.brokerId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2 px-3 font-semibold text-indigo-600 dark:text-indigo-400">
                          <button
                            type="button"
                            onClick={() => onInspectBroker(b.brokerId, selectedDate)}
                            className="hover:underline"
                          >
                            Broker #{b.brokerId}
                          </button>
                        </td>
                        <td className="py-2 px-2">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-medium border ${
                              b.transitionType === 'Seller -> Buyer' || b.transitionType === 'Steady Accumulator'
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                                : b.transitionType === 'Buyer -> Seller' || b.transitionType === 'Steady Distributor'
                                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                                  : 'bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                            }`}
                          >
                            {b.transitionType}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-right font-semibold">{b.brokerRotationIndex.toFixed(0)}</td>
                        <td className="py-2 px-2 text-right">
                          {b.accumFreqPct.toFixed(0)}% / {b.distFreqPct.toFixed(0)}%
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-medium ${
                            b.netFlowRecent >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {formatNprCompact(b.netFlowRecent, true)}
                        </td>
                        <td className="py-2 px-2 text-right">
                          {formatNprCompact(b.netFlowDelta, true)}
                        </td>
                        <td className="py-2 px-3 text-slate-600 dark:text-slate-300">
                          {b.repeatBuyingSymbols.join(', ') || '–'}
                        </td>
                        <td className="py-2 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedBroker(b)}
                            className="rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            Fingerprint
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'alerts' && (
            <div className="space-y-3">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(ALERT_TYPE_LABELS) as Array<'ALL' | Phase2AlertType>).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setAlertFilter(k)}
                      className={`px-2 py-1 rounded text-[11px] font-medium border ${
                        alertFilter === k
                          ? 'bg-indigo-600 border-indigo-600 text-white'
                          : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {ALERT_TYPE_LABELS[k]}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={triggerAlertScan}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3 py-1.5 text-xs font-medium text-white"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Re-Evaluate Alerts
                </button>
              </div>

              <div className="space-y-2">
                {displayedAlerts.map((al) => (
                  <div
                    key={al.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 text-xs space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Bell className="w-3.5 h-3.5 text-indigo-500" />
                        <button
                          type="button"
                          onClick={() => onInspectStockFloorSheet(al.symbol, al.tradingDate)}
                          className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          {al.symbol}
                        </button>
                        <span className="font-medium text-slate-900 dark:text-slate-100">
                          {al.label}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                            al.severity === 'Critical'
                              ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                              : al.severity === 'High'
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                                : 'bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                          }`}
                        >
                          {al.severity}
                        </span>
                      </div>
                      <span className="text-[11px] tabular-nums text-slate-500">
                        {al.tradingDate}
                      </span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-300">{al.message}</p>
                    {al.evidence.length > 0 && (
                      <p className="text-[11px] text-slate-500">
                        Evidence: {al.evidence.join(' · ')}
                      </p>
                    )}
                  </div>
                ))}
                {displayedAlerts.length === 0 && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500">
                    No alerts triggered for this filter on {selectedDate}.
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Broker Fingerprint Modal */}
      {selectedBroker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60">
          <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Broker #{selectedBroker.brokerId} — Behavioural Fingerprint
                </h2>
                <p className="text-xs text-slate-500">
                  {selectedBroker.sessionsObserved} session(s) observed · Consistency{' '}
                  {selectedBroker.participationConsistencyPct.toFixed(1)}% · Regime{' '}
                  {selectedBroker.transitionType}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBroker(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 tabular-nums">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-slate-500">Rotation Index</div>
                <div className="font-semibold text-sm mt-0.5">
                  {selectedBroker.brokerRotationIndex.toFixed(1)}/100
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-slate-500">Buy-Bias 5D Outcome</div>
                <div className="font-semibold text-sm mt-0.5">
                  {selectedBroker.historicalOutcomes.buyBiasAvg5dReturnPct !== null
                    ? `${selectedBroker.historicalOutcomes.buyBiasAvg5dReturnPct >= 0 ? '+' : ''}${selectedBroker.historicalOutcomes.buyBiasAvg5dReturnPct.toFixed(2)}% (n=${selectedBroker.historicalOutcomes.buyBiasSampleCount})`
                    : `n=${selectedBroker.historicalOutcomes.buyBiasSampleCount}`}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <div className="text-slate-500">Sell-Bias 5D Outcome</div>
                <div className="font-semibold text-sm mt-0.5">
                  {selectedBroker.historicalOutcomes.sellBiasAvg5dReturnPct !== null
                    ? `${selectedBroker.historicalOutcomes.sellBiasAvg5dReturnPct >= 0 ? '+' : ''}${selectedBroker.historicalOutcomes.sellBiasAvg5dReturnPct.toFixed(2)}% (n=${selectedBroker.historicalOutcomes.sellBiasSampleCount})`
                    : `n=${selectedBroker.historicalOutcomes.sellBiasSampleCount}`}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold text-slate-800 dark:text-slate-200">
                Top Stock Preferences
              </div>
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full tabular-nums">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-1.5 px-2.5 text-left">Symbol</th>
                      <th className="py-1.5 px-2 text-right">Sessions</th>
                      <th className="py-1.5 px-2 text-right">Net Value</th>
                      <th className="py-1.5 px-2.5 text-left">Bias</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {selectedBroker.stockPreferences.map((sp) => (
                      <tr key={sp.symbol}>
                        <td className="py-1.5 px-2.5 font-medium">{sp.symbol}</td>
                        <td className="py-1.5 px-2 text-right">{sp.sessionsPresent}</td>
                        <td
                          className={`py-1.5 px-2 text-right font-medium ${
                            sp.netValue >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {formatNprCompact(sp.netValue, true)}
                        </td>
                        <td className="py-1.5 px-2.5">{sp.bias}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold text-slate-800 dark:text-slate-200">
                Session Participation Timeline
              </div>
              <div className="max-h-40 overflow-y-auto space-y-1">
                {selectedBroker.timeline.map((pt) => (
                  <div
                    key={pt.date}
                    className="flex justify-between rounded border border-slate-100 dark:border-slate-800 px-2.5 py-1.5 tabular-nums"
                  >
                    <span>{pt.date}</span>
                    <span>{pt.role}</span>
                    <span>{formatNprCompact(pt.netValue, true)}</span>
                    <span>{pt.netRatioPct >= 0 ? '+' : ''}{pt.netRatioPct.toFixed(1)}%</span>
                  </div>
                ))}
              </div>
            </div>

            <p className="text-[11px] text-amber-700 dark:text-amber-300">
              {selectedBroker.clientDisclaimer}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
