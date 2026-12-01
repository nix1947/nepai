import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, Flame, History, Pause, Play, Radio } from 'lucide-react';
import type {
  LiveAlertEvent,
  LivePulsePoint,
  LiveReplaySessionResponse,
  LiveStockQuantum,
} from '../../types/liveMarket';
import { formatCrore, formatInt, formatNum, formatPct } from '../../utils/format';
import type { LiveThemeTokens } from './liveTheme';

interface LiveIntradayReplayBarProps {
  pulses: LivePulsePoint[];
  alerts: LiveAlertEvent[];
  stocks: LiveStockQuantum[];
  tradingDate?: string;
  theme: LiveThemeTokens;
  onOpenDeepDive: (symbol: string) => void;
}

export const LiveIntradayReplayBar: React.FC<LiveIntradayReplayBarProps> = ({
  pulses,
  alerts,
  stocks,
  tradingDate,
  theme,
  onOpenDeepDive,
}) => {
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);
  const [playing, setPlaying] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string>(tradingDate || '');
  const [replaySession, setReplaySession] = useState<LiveReplaySessionResponse | null>(null);
  const [showReplayInspector, setShowReplayInspector] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const qs = selectedDate ? `?date=${encodeURIComponent(selectedDate)}` : '';
    fetch(`/api/live/replay${qs}`, { signal: controller.signal })
      .then(async (res) => (res.ok ? ((await res.json()) as LiveReplaySessionResponse) : null))
      .then((body) => {
        if (body) {
          setReplaySession(body);
          if (!selectedDate && body.tradingDate) {
            setSelectedDate(body.tradingDate);
          }
        }
      })
      .catch(() => null);
    return () => controller.abort();
  }, [selectedDate, pulses.length]);

  const isHistoricalDate = Boolean(
    replaySession && tradingDate && replaySession.tradingDate !== tradingDate
  );

  const timelineFrames = useMemo(() => {
    if (isHistoricalDate && replaySession && replaySession.frames.length > 0) {
      return replaySession.frames.map((f) => ({
        timestamp: f.timestamp,
        timeLabel: f.timeLabel,
        nepseIndex: f.nepseIndex,
        totalTurnover: f.totalTurnover,
        totalVolume: f.totalVolume,
        turnoverDelta: f.turnoverDelta,
        advancers: f.advancers,
        decliners: f.decliners,
        topContributorSymbol: f.topMovers[0]?.symbol ?? null,
        topContributorDeltaTurnover: f.topMovers[0]?.turnoverDelta ?? 0,
        topMovers: f.topMovers,
        spikeDetections: f.spikeDetections,
      }));
    }

    return pulses.map((p, idx) => {
      const matched = replaySession?.frames[idx];
      return {
        timestamp: p.timestamp,
        timeLabel: p.timeLabel,
        nepseIndex: p.nepseIndex,
        totalTurnover: p.totalTurnover,
        totalVolume: p.totalVolume,
        turnoverDelta: p.turnoverDelta,
        advancers: p.advancers,
        decliners: p.decliners,
        topContributorSymbol: p.topContributorSymbol,
        topContributorDeltaTurnover: p.topContributorDeltaTurnover,
        topMovers: matched?.topMovers ?? [],
        spikeDetections: matched?.spikeDetections ?? [],
      };
    });
  }, [isHistoricalDate, replaySession, pulses]);

  const effectiveIdx =
    timelineFrames.length === 0
      ? -1
      : selectedIndex < 0 || selectedIndex >= timelineFrames.length
        ? timelineFrames.length - 1
        : selectedIndex;

  useEffect(() => {
    if (!playing || timelineFrames.length < 2) return;
    const timer = setInterval(() => {
      setSelectedIndex((prev) => {
        const cur = prev < 0 ? 0 : prev;
        if (cur >= timelineFrames.length - 1) {
          setPlaying(false);
          return timelineFrames.length - 1;
        }
        return cur + 1;
      });
    }, 900);
    return () => clearInterval(timer);
  }, [playing, timelineFrames.length]);

  const activePulse = effectiveIdx >= 0 ? timelineFrames[effectiveIdx] : null;
  const isAtLiveEdge = effectiveIdx === timelineFrames.length - 1;

  // Build real signal tape from triggered surveillance alerts + top verified anomaly stocks
  const signalTape = useMemo(() => {
    const items: Array<{
      id: string;
      symbol: string;
      tag: string;
      detail: string;
      positive: boolean;
    }> = [];

    for (const a of alerts.slice(0, 6)) {
      items.push({
        id: a.id,
        symbol: a.symbol,
        tag: a.category,
        detail: `${a.changePct >= 0 ? '+' : ''}${a.changePct.toFixed(1)}% · ${a.title}`,
        positive: a.changePct >= 0,
      });
    }

    if (items.length < 6) {
      const topMovers = [...stocks]
        .filter((s) => s.signals.length > 0 && s.turnover >= 1_000_000)
        .sort((a, b) => b.anomalyScore - a.anomalyScore)
        .slice(0, 8);
      for (const s of topMovers) {
        if (items.some((x) => x.symbol === s.symbol)) continue;
        const sig = s.signals[0];
        items.push({
          id: `sig-${s.symbol}`,
          symbol: s.symbol,
          tag: sig.label,
          detail: `RVOL ${s.rvol.toFixed(1)}x · ${formatPct(s.changePct)}`,
          positive: s.changePct >= 0,
        });
        if (items.length >= 8) break;
      }
    }

    return items;
  }, [alerts, stocks]);

  return (
    <section className={`border rounded-xl p-4 space-y-3 ${theme.sectionCard}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <History className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
          <span className={`font-display text-sm font-bold ${theme.headingText}`}>
            Market Replay Timeline &amp; Spike Origin Inspector
          </span>
          <span className={`font-mono text-[11px] tabular-nums ${theme.mutedText}`}>
            · {timelineFrames.length} snapshot{timelineFrames.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {replaySession && replaySession.availableDates.length > 0 && (
            <label className="inline-flex items-center gap-1.5 text-xs">
              <Calendar className={`w-3.5 h-3.5 ${theme.mutedText}`} />
              <select
                value={selectedDate || replaySession.tradingDate}
                onChange={(e) => {
                  setPlaying(false);
                  setSelectedIndex(-1);
                  setSelectedDate(e.target.value);
                }}
                aria-label="Select replay session date"
                className={`px-2 py-1 text-xs font-mono rounded border ${theme.inputBg}`}
              >
                {replaySession.availableDates.map((d) => (
                  <option key={d} value={d}>
                    {d}
                    {d === tradingDate ? ' (Active)' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}

          {replaySession && (
            <button
              type="button"
              onClick={() => setShowReplayInspector((v) => !v)}
              className={`px-2.5 py-1 text-xs font-medium rounded border whitespace-nowrap ${
                showReplayInspector ? theme.activeChip : theme.inactiveChip
              }`}
            >
              {showReplayInspector ? 'Hide Spike Origins' : `Spike Origins (${replaySession.firstSpikeOrigins.length})`}
            </button>
          )}

          {timelineFrames.length >= 2 && (
            <>
              <button
                type="button"
                onClick={() => {
                  if (!playing && isAtLiveEdge) setSelectedIndex(0);
                  setPlaying((p) => !p);
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
              >
                {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{playing ? 'Pause Replay' : 'Replay Session'}</span>
              </button>
              {!isAtLiveEdge && (
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    setSelectedIndex(timelineFrames.length - 1);
                  }}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded whitespace-nowrap ${theme.accentButton}`}
                >
                  <Radio className="w-3 h-3" />
                  <span>Jump to Latest</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Real Session Snapshot Scrubber */}
      {timelineFrames.length >= 2 && activePulse ? (
        <div className={`p-3 rounded-lg border space-y-2.5 ${theme.subSurface}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
            <span className={theme.headingText}>
              Interval {effectiveIdx + 1}/{timelineFrames.length} ·{' '}
              <span className={theme.accentText}>{activePulse.timeLabel} NPT</span>
              {isHistoricalDate
                ? ` (${replaySession?.tradingDate} Replay)`
                : isAtLiveEdge
                  ? ' (Latest)'
                  : ' (Intraday Replay)'}
            </span>
            <div className={`flex flex-wrap items-center gap-3 ${theme.mutedText}`}>
              {activePulse.nepseIndex !== null && (
                <span>NEPSE {activePulse.nepseIndex.toFixed(2)}</span>
              )}
              <span>Turn {formatCrore(activePulse.totalTurnover)} Cr</span>
              <span>Δ +{formatCrore(activePulse.turnoverDelta)} Cr</span>
              <span className={theme.positiveText}>{activePulse.advancers} Up</span>
              <span className={theme.negativeText}>{activePulse.decliners} Down</span>
              {activePulse.topContributorSymbol && (
                <button
                  type="button"
                  onClick={() => onOpenDeepDive(activePulse.topContributorSymbol!)}
                  className={`font-bold hover:underline ${theme.accentText}`}
                >
                  Lead: {activePulse.topContributorSymbol} (+
                  {formatCrore(activePulse.topContributorDeltaTurnover, 2)} Cr)
                </button>
              )}
            </div>
          </div>

          <input
            type="range"
            min={0}
            max={timelineFrames.length - 1}
            value={effectiveIdx}
            onChange={(e) => {
              setPlaying(false);
              setSelectedIndex(Number(e.target.value));
            }}
            aria-label="Scrub recorded intraday session intervals"
            className="w-full accent-blue-600 cursor-pointer"
          />

          {(activePulse.topMovers.length > 0 || activePulse.spikeDetections.length > 0) && (
            <div className={`pt-2 border-t grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px] ${theme.border}`}>
              <div>
                <div className={`font-semibold mb-1 ${theme.headingText}`}>
                  Interval Top Turnover Contributors
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {activePulse.topMovers.slice(0, 5).map((m) => (
                    <button
                      key={m.symbol}
                      type="button"
                      onClick={() => onOpenDeepDive(m.symbol)}
                      className={`px-2 py-0.5 rounded border font-mono ${theme.sectionCard} ${theme.subSurfaceHover}`}
                    >
                      <span className={`font-bold ${theme.accentText}`}>{m.symbol}</span>{' '}
                      <span className={m.changePct >= 0 ? theme.positiveText : theme.negativeText}>
                        {formatPct(m.changePct)}
                      </span>{' '}
                      <span className={theme.mutedText}>+{formatCrore(m.turnoverDelta, 2)}Cr</span>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className={`font-semibold mb-1 ${theme.headingText}`}>
                  Interval Spike Detections
                </div>
                {activePulse.spikeDetections.length === 0 ? (
                  <span className={theme.mutedText}>No abnormal turnover/price burst in this slice.</span>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {activePulse.spikeDetections.slice(0, 4).map((sp, i) => (
                      <button
                        key={`${sp.symbol}-${i}`}
                        type="button"
                        onClick={() => onOpenDeepDive(sp.symbol)}
                        className={`px-2 py-0.5 rounded border font-mono ${theme.sectionCard} ${theme.subSurfaceHover}`}
                      >
                        <span className={`font-bold ${theme.warningText}`}>{sp.symbol}</span> · {sp.reason}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className={`text-xs ${theme.mutedText}`}>
          {activePulse
            ? `Recorded baseline at ${activePulse.timeLabel} NPT · Total Turnover ${formatCrore(
                activePulse.totalTurnover
              )} Cr · ${formatInt(activePulse.totalVolume)} shares. Keep terminal open during active hours to scrub multi-interval market shifts.`
            : 'Session timeline populates automatically on live polling intervals.'}
        </div>
      )}

      {/* First Unusual Spike Origins Timeline */}
      {showReplayInspector && replaySession && (
        <div className={`p-3 rounded-lg border space-y-2 ${theme.subSurface}`}>
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Flame className={`w-3.5 h-3.5 ${theme.warningText}`} />
            <span className={theme.headingText}>
              First Unusual Spike Origins ({replaySession.tradingDate})
            </span>
          </div>
          {replaySession.firstSpikeOrigins.length === 0 ? (
            <div className={`text-xs ${theme.mutedText}`}>
              No multi-interval unusual spikes recorded in this session yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
              {replaySession.firstSpikeOrigins.slice(0, 12).map((orig) => (
                <button
                  key={`${orig.symbol}-${orig.firstSpikedAt}`}
                  type="button"
                  onClick={() => onOpenDeepDive(orig.symbol)}
                  className={`p-2 rounded border text-left space-y-0.5 ${theme.sectionCard} ${theme.subSurfaceHover}`}
                >
                  <div className="flex items-center justify-between font-mono">
                    <span className={`font-bold ${theme.accentText}`}>{orig.symbol}</span>
                    <span className={theme.mutedText}>First at {orig.timeLabel} NPT</span>
                  </div>
                  <div className={`text-[11px] ${theme.bodyText}`}>{orig.reason}</div>
                  <div className={`text-[11px] font-mono ${theme.mutedText}`}>
                    LTP Rs {formatNum(orig.ltpAtSpike, 1)} ({formatPct(orig.changePctAtSpike)})
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Real Triggered Signal Tape */}
      {signalTape.length > 0 && (
        <div className={`pt-2 border-t ${theme.border} flex flex-wrap items-center gap-2`}>
          <span className={`text-[11px] font-mono font-semibold mr-1 ${theme.mutedText}`}>
            Active Signals:
          </span>
          {signalTape.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onOpenDeepDive(item.symbol)}
              className={`px-2.5 py-1 text-[11px] rounded border transition-colors text-left whitespace-nowrap ${theme.subSurface} ${theme.subSurfaceHover}`}
            >
              <span className={`font-mono font-bold ${theme.accentText}`}>{item.symbol}</span>
              <span className={`mx-1 ${theme.subtleText}`}>·</span>
              <span className={item.positive ? theme.positiveText : theme.negativeText}>
                {item.detail}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
};
