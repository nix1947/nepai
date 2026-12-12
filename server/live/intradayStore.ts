import fs from 'fs';
import path from 'path';
import type {
  LiveAlertEvent,
  LiveAlertRule,
  LiveIndexQuote,
  LivePulsePoint,
  LiveStockRaw,
  StockIntradayPoint,
} from '../../src/types/liveMarket.ts';
import { getAppDb } from '../db/bootstrap.ts';
import { LiveTradingRepository } from '../db/repositories/liveTradingRepository.ts';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SYMBOL_RE = /^[A-Z0-9._-]{1,20}$/;

export interface CompactIntradayTick {
  timestamp: string;
  tradingDate: string;
  nepseIndex: number | null;
  totalTurnover: number;
  totalVolume: number;
  totalTransactions: number;
  advancers: number;
  decliners: number;
  unchanged: number;
  stocks: Record<
    string,
    {
      ltp: number;
      high: number;
      low: number;
      volume: number;
      turnover: number;
      trans: number;
      changePct: number;
    }
  >;
}

export interface PersistedLastSession {
  tradingDate: string;
  observedAt: string;
  nepseAsOf: string | null;
  marketStatus: 'OPEN' | 'CLOSE' | 'PRE_OPEN' | 'UNKNOWN';
  sourceName: string;
  nepseIndex: LiveIndexQuote | null;
  sensitiveIndex: LiveIndexQuote | null;
  floatIndex: LiveIndexQuote | null;
  sensitiveFloatIndex: LiveIndexQuote | null;
  subIndices: LiveIndexQuote[];
  sectorSummary: Array<{
    sectorName: string;
    turnover: number;
    volume: number;
    transactions: number;
  }>;
  marketSummary: {
    totalTurnover: number | null;
    totalVolume: number | null;
    totalTransactions: number | null;
    totalScripsTraded: number | null;
  };
  stocks: LiveStockRaw[];
}

export interface PersistedAlertsState {
  rules: LiveAlertRule[];
  events: LiveAlertEvent[];
}

const DEFAULT_RULES: LiveAlertRule[] = [
  {
    id: 'builtin-rvol-surge',
    name: 'Relative Volume >= 2.5x',
    symbol: 'MARKET',
    metric: 'rvol',
    threshold: 2.5,
    severity: 'High',
    cooldownMinutes: 15,
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-rto-explosion',
    name: 'Relative Turnover >= 3.0x',
    symbol: 'MARKET',
    metric: 'rto',
    threshold: 3.0,
    severity: 'High',
    cooldownMinutes: 15,
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'builtin-anomaly-critical',
    name: 'Quantum Anomaly Score >= 80',
    symbol: 'MARKET',
    metric: 'anomaly_score',
    threshold: 80,
    severity: 'Critical',
    cooldownMinutes: 20,
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

export class IntradayStore {
  public readonly dataDir: string;
  public readonly baseDir: string;
  public readonly repo: LiveTradingRepository;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.baseDir = path.resolve(this.dataDir, 'live-intraday');
    if (!fs.existsSync(this.baseDir)) {
      try {
        fs.mkdirSync(this.baseDir, { recursive: true });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'EROFS' && code !== 'EACCES' && code !== 'EPERM' && code !== 'EIO') {
          throw err;
        }
      }
    }
    this.repo = new LiveTradingRepository(getAppDb(this.dataDir));
    this.bootstrapLegacyIfEmpty();
  }

  public safeResolve(relativeFile: string): string {
    const clean = relativeFile.replace(/^[/\\]+/, '');
    const resolved = path.resolve(this.baseDir, clean);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw new Error(`Unsafe intraday store path rejected: ${relativeFile}`);
    }
    return resolved;
  }

  private getSessionFilePath(tradingDate: string): string {
    if (!DATE_RE.test(tradingDate)) {
      throw new Error(`Invalid trading date: ${tradingDate}`);
    }
    return this.safeResolve(`ticks-${tradingDate}.jsonl`);
  }

  private parseLegacyTicksFile(filePath: string, maxLines = 10_000): CompactIntradayTick[] {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return [];
    const lines = raw.split('\n');
    const slice = lines.length > maxLines ? lines.slice(-maxLines) : lines;
    const out: CompactIntradayTick[] = [];
    for (const line of slice) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as CompactIntradayTick;
        if (parsed && typeof parsed.timestamp === 'string' && parsed.stocks) {
          out.push(parsed);
        }
      } catch {
        // ignore partial line
      }
    }
    return out;
  }

  private bootstrapLegacyIfEmpty(): void {
    try {
      if (this.repo.countIntradayTicks() === 0 && fs.existsSync(this.baseDir)) {
        const tickFiles = fs
          .readdirSync(this.baseDir)
          .filter((f) => f.startsWith('ticks-') && f.endsWith('.jsonl'))
          .sort();
        for (const f of tickFiles) {
          const parsed = this.parseLegacyTicksFile(this.safeResolve(f), 50_000);
          if (parsed.length > 0) {
            this.repo.appendTicksBatch(parsed);
          }
        }
      }

      if (!this.repo.getIntradayKvState<PersistedLastSession>('last_session')) {
        const lastPath = this.safeResolve('last-session.json');
        if (fs.existsSync(lastPath)) {
          const parsed = JSON.parse(fs.readFileSync(lastPath, 'utf8')) as PersistedLastSession;
          if (parsed && Array.isArray(parsed.stocks)) {
            this.repo.setIntradayKvState('last_session', parsed);
          }
        }
      }

      if (!this.repo.getIntradayKvState<PersistedAlertsState>('alerts_state')) {
        const alertsPath = this.safeResolve('alerts-state.json');
        if (fs.existsSync(alertsPath)) {
          const raw = JSON.parse(fs.readFileSync(alertsPath, 'utf8')) as Partial<PersistedAlertsState>;
          const rules = Array.isArray(raw.rules) && raw.rules.length > 0 ? raw.rules : [...DEFAULT_RULES];
          const events = Array.isArray(raw.events) ? raw.events.slice(0, 150) : [];
          this.repo.setIntradayKvState('alerts_state', { rules, events });
        }
      }
    } catch {
      // non-fatal legacy bootstrap
    }
  }

  public appendTick(tick: CompactIntradayTick): void {
    this.repo.appendTick(tick);
    try {
      const filePath = this.getSessionFilePath(tick.tradingDate);
      fs.appendFileSync(filePath, `${JSON.stringify(tick)}\n`, 'utf8');
    } catch {
      // ignore backup append error
    }
  }

  public loadSessionTicks(tradingDate: string, maxLines = 10_000): CompactIntradayTick[] {
    if (!DATE_RE.test(tradingDate)) return [];
    const fromDb = this.repo.loadSessionTicks(tradingDate, maxLines);
    if (fromDb.length > 0) return fromDb;

    const filePath = this.getSessionFilePath(tradingDate);
    const legacy = this.parseLegacyTicksFile(filePath, maxLines);
    if (legacy.length > 0) {
      this.repo.appendTicksBatch(legacy);
    }
    return legacy;
  }

  public buildPulsesFromTicks(ticks: CompactIntradayTick[]): LivePulsePoint[] {
    const pulses: LivePulsePoint[] = [];
    let prev: CompactIntradayTick | null = null;
    for (const t of ticks) {
      const turnoverDelta = prev ? Math.max(0, t.totalTurnover - prev.totalTurnover) : 0;
      const volumeDelta = prev ? Math.max(0, t.totalVolume - prev.totalVolume) : 0;
      let topSym: string | null = null;
      let topDelta = 0;
      if (prev) {
        for (const [sym, val] of Object.entries(t.stocks)) {
          const prevVal = prev.stocks[sym];
          const delta = prevVal ? Math.max(0, val.turnover - prevVal.turnover) : 0;
          if (delta > topDelta) {
            topDelta = delta;
            topSym = sym;
          }
        }
      }
      pulses.push({
        timestamp: t.timestamp,
        timeLabel: this.formatNptTime(t.timestamp),
        nepseIndex: t.nepseIndex,
        totalTurnover: t.totalTurnover,
        totalVolume: t.totalVolume,
        totalTransactions: t.totalTransactions,
        turnoverDelta,
        volumeDelta,
        advancers: t.advancers,
        decliners: t.decliners,
        unchanged: t.unchanged,
        topContributorSymbol: topSym,
        topContributorDeltaTurnover: topDelta,
      });
      prev = t;
    }
    return pulses;
  }

  public getStockIntradaySeries(symbol: string, tradingDate: string): StockIntradayPoint[] {
    const cleanSym = symbol.trim().toUpperCase();
    if (!SYMBOL_RE.test(cleanSym) || !DATE_RE.test(tradingDate)) return [];
    const ticks = this.loadSessionTicks(tradingDate, 10_000);
    const series: StockIntradayPoint[] = [];
    let prevVol: number | null = null;
    let prevTurn: number | null = null;
    for (const t of ticks) {
      const item = t.stocks[cleanSym];
      if (!item) continue;
      series.push({
        timestamp: t.timestamp,
        timeLabel: this.formatNptTime(t.timestamp),
        ltp: item.ltp,
        high: item.high,
        low: item.low,
        volume: item.volume,
        turnover: item.turnover,
        volumeDelta: prevVol !== null ? Math.max(0, item.volume - prevVol) : 0,
        turnoverDelta: prevTurn !== null ? Math.max(0, item.turnover - prevTurn) : 0,
        changePct: item.changePct,
      });
      prevVol = item.volume;
      prevTurn = item.turnover;
    }
    return series;
  }

  public getHistoricalEquivalentTimeFactor(
    currentMinutesFromOpen: number,
    excludeDate: string
  ): { factor: number | null; sampleDates: number } {
    const recentDates = this.listRecordedDates()
      .filter((d) => DATE_RE.test(d) && d !== excludeDate)
      .slice(0, 10);

    const ratios: number[] = [];
    for (const dateStr of recentDates) {
      const ticks = this.loadSessionTicks(dateStr, 10_000);
      if (ticks.length < 4) continue;
      const finalTurn = ticks[ticks.length - 1]?.totalTurnover ?? 0;
      if (finalTurn <= 0) continue;

      let closest: CompactIntradayTick | null = null;
      let bestDiff = Infinity;
      for (const tick of ticks) {
        const mins = this.getNptMinutesSinceOpen(tick.timestamp);
        if (mins === null) continue;
        const diff = Math.abs(mins - currentMinutesFromOpen);
        if (diff < bestDiff) {
          bestDiff = diff;
          closest = tick;
        }
      }
      if (closest && bestDiff <= 25 && closest.totalTurnover > 0) {
        ratios.push(Math.max(0.05, Math.min(1, closest.totalTurnover / finalTurn)));
      }
    }

    if (ratios.length === 0) return { factor: null, sampleDates: 0 };
    const avg = ratios.reduce((a, b) => a + b, 0) / ratios.length;
    return { factor: Math.max(0.05, Math.min(1, avg)), sampleDates: ratios.length };
  }

  public saveLastSession(session: PersistedLastSession): void {
    this.repo.setIntradayKvState('last_session', session);
    try {
      const filePath = this.safeResolve('last-session.json');
      fs.writeFileSync(filePath, JSON.stringify(session, null, 2), 'utf8');
    } catch {
      // ignore backup write error
    }
  }

  public loadLastSession(): PersistedLastSession | null {
    const fromDb = this.repo.getIntradayKvState<PersistedLastSession>('last_session');
    if (fromDb && Array.isArray(fromDb.stocks)) return fromDb;

    const filePath = this.safeResolve('last-session.json');
    if (!fs.existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as PersistedLastSession;
      if (parsed && Array.isArray(parsed.stocks)) {
        this.repo.setIntradayKvState('last_session', parsed);
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  public loadAlertsState(): PersistedAlertsState {
    const fromDb = this.repo.getIntradayKvState<Partial<PersistedAlertsState>>('alerts_state');
    if (fromDb) {
      const rules = Array.isArray(fromDb.rules) && fromDb.rules.length > 0 ? fromDb.rules : [...DEFAULT_RULES];
      const events = Array.isArray(fromDb.events) ? fromDb.events.slice(0, 150) : [];
      return { rules, events };
    }

    const filePath = this.safeResolve('alerts-state.json');
    if (!fs.existsSync(filePath)) {
      return { rules: [...DEFAULT_RULES], events: [] };
    }
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PersistedAlertsState>;
      const rules = Array.isArray(raw.rules) && raw.rules.length > 0 ? raw.rules : [...DEFAULT_RULES];
      const events = Array.isArray(raw.events) ? raw.events.slice(0, 150) : [];
      this.repo.setIntradayKvState('alerts_state', { rules, events });
      return { rules, events };
    } catch {
      return { rules: [...DEFAULT_RULES], events: [] };
    }
  }

  public saveAlertsState(state: PersistedAlertsState): void {
    const trimmed = {
      rules: state.rules.slice(0, 50),
      events: state.events.slice(0, 150),
    };
    this.repo.setIntradayKvState('alerts_state', trimmed);
    try {
      const filePath = this.safeResolve('alerts-state.json');
      fs.writeFileSync(filePath, JSON.stringify(trimmed, null, 2), 'utf8');
    } catch {
      // ignore backup write error
    }
  }

  public listRecordedDates(): string[] {
    const dbDates = this.repo.listRecordedDates();
    if (dbDates.length > 0) return dbDates;
    if (!fs.existsSync(this.baseDir)) return [];
    return fs
      .readdirSync(this.baseDir)
      .filter((f) => f.startsWith('ticks-') && f.endsWith('.jsonl'))
      .map((f) => f.slice(6, -6))
      .filter((d) => DATE_RE.test(d))
      .sort()
      .reverse();
  }

  public getReplaySession(tradingDate?: string): {
    tradingDate: string;
    availableDates: string[];
    frames: Array<{
      timestamp: string;
      timeLabel: string;
      nepseIndex: number | null;
      totalTurnover: number;
      totalVolume: number;
      turnoverDelta: number;
      volumeDelta: number;
      advancers: number;
      decliners: number;
      unchanged: number;
      topMovers: Array<{
        symbol: string;
        ltp: number;
        changePct: number;
        volume: number;
        turnover: number;
        turnoverDelta: number;
        volumeDelta: number;
      }>;
      spikeDetections: Array<{
        symbol: string;
        reason: string;
        changePct: number;
        turnoverDelta: number;
      }>;
    }>;
    firstSpikeOrigins: Array<{
      symbol: string;
      firstSpikedAt: string;
      timeLabel: string;
      reason: string;
      ltpAtSpike: number;
      changePctAtSpike: number;
    }>;
  } {
    const availableDates = this.listRecordedDates();
    const targetDate =
      tradingDate && DATE_RE.test(tradingDate)
        ? tradingDate
        : availableDates[0] || new Date().toISOString().slice(0, 10);

    const ticks = DATE_RE.test(targetDate) ? this.loadSessionTicks(targetDate, 10_000) : [];
    const seenSpike = new Set<string>();
    const firstSpikeOrigins: Array<{
      symbol: string;
      firstSpikedAt: string;
      timeLabel: string;
      reason: string;
      ltpAtSpike: number;
      changePctAtSpike: number;
    }> = [];

    const frames: Array<{
      timestamp: string;
      timeLabel: string;
      nepseIndex: number | null;
      totalTurnover: number;
      totalVolume: number;
      turnoverDelta: number;
      volumeDelta: number;
      advancers: number;
      decliners: number;
      unchanged: number;
      topMovers: Array<{
        symbol: string;
        ltp: number;
        changePct: number;
        volume: number;
        turnover: number;
        turnoverDelta: number;
        volumeDelta: number;
      }>;
      spikeDetections: Array<{
        symbol: string;
        reason: string;
        changePct: number;
        turnoverDelta: number;
      }>;
    }> = [];

    let prev: CompactIntradayTick | null = null;
    for (const t of ticks) {
      const timeLabel = this.formatNptTime(t.timestamp);
      const turnoverDelta = prev ? Math.max(0, t.totalTurnover - prev.totalTurnover) : 0;
      const volumeDelta = prev ? Math.max(0, t.totalVolume - prev.totalVolume) : 0;

      const movers: Array<{
        symbol: string;
        ltp: number;
        changePct: number;
        volume: number;
        turnover: number;
        turnoverDelta: number;
        volumeDelta: number;
      }> = [];
      const spikes: Array<{
        symbol: string;
        reason: string;
        changePct: number;
        turnoverDelta: number;
      }> = [];

      for (const [symbol, val] of Object.entries(t.stocks)) {
        const prevVal = prev?.stocks[symbol];
        const tDelta = prevVal ? Math.max(0, val.turnover - prevVal.turnover) : 0;
        const vDelta = prevVal ? Math.max(0, val.volume - prevVal.volume) : 0;

        movers.push({
          symbol,
          ltp: val.ltp,
          changePct: val.changePct,
          volume: val.volume,
          turnover: val.turnover,
          turnoverDelta: tDelta,
          volumeDelta: vDelta,
        });

        const priceJump = prevVal ? val.changePct - prevVal.changePct : val.changePct;
        const isFirstBigMover = !prev && val.turnover >= 15_000_000 && Math.abs(val.changePct) >= 2.5;
        const isIntradaySurge =
          Boolean(prev) &&
          (tDelta >= 2_500_000 || (Math.abs(priceJump) >= 1.1 && val.turnover >= 1_500_000));

        if (isFirstBigMover || isIntradaySurge) {
          const reason = isIntradaySurge
            ? `+Rs ${(tDelta / 1e5).toFixed(1)}L turnover burst (${priceJump >= 0 ? '+' : ''}${priceJump.toFixed(2)}% step)`
            : `Strong opening turnover Rs ${(val.turnover / 1e7).toFixed(2)}Cr (${val.changePct >= 0 ? '+' : ''}${val.changePct.toFixed(2)}%)`;

          spikes.push({
            symbol,
            reason,
            changePct: val.changePct,
            turnoverDelta: tDelta,
          });

          if (!seenSpike.has(symbol)) {
            seenSpike.add(symbol);
            firstSpikeOrigins.push({
              symbol,
              firstSpikedAt: t.timestamp,
              timeLabel,
              reason,
              ltpAtSpike: val.ltp,
              changePctAtSpike: val.changePct,
            });
          }
        }
      }

      movers.sort((a, b) =>
        prev
          ? b.turnoverDelta - a.turnoverDelta || b.turnover - a.turnover
          : b.turnover - a.turnover
      );
      spikes.sort((a, b) => b.turnoverDelta - a.turnoverDelta || Math.abs(b.changePct) - Math.abs(a.changePct));

      frames.push({
        timestamp: t.timestamp,
        timeLabel,
        nepseIndex: t.nepseIndex,
        totalTurnover: t.totalTurnover,
        totalVolume: t.totalVolume,
        turnoverDelta,
        volumeDelta,
        advancers: t.advancers,
        decliners: t.decliners,
        unchanged: t.unchanged,
        topMovers: movers.slice(0, 12),
        spikeDetections: spikes.slice(0, 8),
      });

      prev = t;
    }

    return {
      tradingDate: targetDate,
      availableDates,
      frames,
      firstSpikeOrigins: firstSpikeOrigins.slice(0, 24),
    };
  }

  private formatNptTime(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kathmandu',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(d);
  }

  private getNptMinutesSinceOpen(iso: string): number | null {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kathmandu',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    const hh = Number(map.hour === '24' ? '0' : map.hour);
    const mm = Number(map.minute);
    const total = hh * 60 + mm;
    const openMins = 11 * 60;
    return Math.max(0, Math.min(240, total - openMins));
  }
}
