import type {
  AlertMetricType,
  AlertSeverity,
  LiveAlertEvent,
  LiveAlertRule,
  LiveMarketCommandSummary,
  LiveStockQuantum,
} from '../../src/types/liveMarket.ts';
import type { IntradayStore } from './intradayStore.ts';

export class LiveAlertEngine {
  private readonly store: IntradayStore;
  private rules: LiveAlertRule[] = [];
  private events: LiveAlertEvent[] = [];
  private lastFiredAt = new Map<string, number>(); // key: `${ruleId}:${symbol}` -> epoch ms
  private prevAdvancers: number | null = null;

  constructor(store: IntradayStore) {
    this.store = store;
    const loaded = store.loadAlertsState();
    this.rules = loaded.rules;
    this.events = loaded.events;
  }

  public getRules(): LiveAlertRule[] {
    return [...this.rules];
  }

  public getEvents(limit = 60): LiveAlertEvent[] {
    return this.events.slice(0, limit);
  }

  public addRule(input: {
    name?: string;
    symbol: string;
    metric: AlertMetricType;
    threshold: number;
    severity?: AlertSeverity;
    cooldownMinutes?: number;
  }): LiveAlertRule {
    const cleanSym =
      input.symbol.trim().toUpperCase() === 'MARKET'
        ? 'MARKET'
        : input.symbol.trim().toUpperCase();
    if (cleanSym !== 'MARKET' && !/^[A-Z0-9._-]{1,20}$/.test(cleanSym)) {
      throw new Error('Invalid ticker symbol for alert rule');
    }
    if (!Number.isFinite(input.threshold)) {
      throw new Error('Alert threshold must be a finite number');
    }
    const rule: LiveAlertRule = {
      id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: (input.name || `${cleanSym} ${input.metric} >= ${input.threshold}`).trim().slice(0, 80),
      symbol: cleanSym,
      metric: input.metric,
      threshold: input.threshold,
      severity: input.severity || 'High',
      cooldownMinutes: Math.max(1, Math.min(180, Math.round(input.cooldownMinutes ?? 15))),
      enabled: true,
      createdAt: new Date().toISOString(),
    };
    this.rules.unshift(rule);
    this.persist();
    return rule;
  }

  public deleteRule(id: string): boolean {
    const idx = this.rules.findIndex((r) => r.id === id);
    if (idx === -1) return false;
    this.rules.splice(idx, 1);
    this.persist();
    return true;
  }

  public toggleRule(id: string, enabled: boolean): LiveAlertRule | null {
    const r = this.rules.find((item) => item.id === id);
    if (!r) return null;
    r.enabled = enabled;
    this.persist();
    return r;
  }

  public acknowledgeAll(): void {
    for (const ev of this.events) ev.acknowledged = true;
    this.persist();
  }

  public evaluate(
    summary: LiveMarketCommandSummary,
    stocks: LiveStockQuantum[]
  ): LiveAlertEvent[] {
    const now = Date.now();
    const nowIso = summary.observedAt;
    const emitted: LiveAlertEvent[] = [];

    const canFire = (key: string, cooldownMin: number): boolean => {
      const last = this.lastFiredAt.get(key);
      if (!last) return true;
      return now - last >= cooldownMin * 60_000;
    };

    const pushEvent = (
      key: string,
      ev: Omit<LiveAlertEvent, 'id' | 'timestamp' | 'acknowledged'>
    ) => {
      this.lastFiredAt.set(key, now);
      const item: LiveAlertEvent = {
        ...ev,
        id: `evt-${now}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: nowIso,
        acknowledged: false,
      };
      this.events.unshift(item);
      emitted.push(item);
    };

    // 1. User-configured & built-in rules (only scan active liquid stocks for MARKET-wide rules)
    for (const rule of this.rules) {
      if (!rule.enabled) continue;
      const targets =
        rule.symbol === 'MARKET'
          ? stocks.filter((s) => s.turnover >= 1_000_000).slice(0, 60)
          : stocks.filter((s) => s.symbol === rule.symbol);

      for (const s of targets) {
        const val = this.extractMetric(s, rule.metric);
        if (val === null) continue;
        const triggered =
          rule.metric === 'ltp_below' ? val <= rule.threshold : val >= rule.threshold;
        if (!triggered) continue;

        const key = `${rule.id}:${s.symbol}`;
        if (!canFire(key, rule.cooldownMinutes)) continue;

        const category: LiveAlertEvent['category'] =
          rule.metric === 'rvol' || rule.metric === 'volume'
            ? 'Volume Surge'
            : rule.metric === 'rto' || rule.metric === 'turnover'
              ? 'Turnover Spike'
              : rule.metric === 'ltp_above' || rule.metric === 'change_pct'
                ? 'Price Breakout'
                : 'Custom Rule';

        pushEvent(key, {
          ruleId: rule.id,
          symbol: s.symbol,
          severity: rule.severity,
          category,
          title: `${s.symbol} triggered ${rule.name}`,
          message: `${s.symbol} ${rule.metric.toUpperCase()} hit ${val.toFixed(2)} (threshold ${rule.threshold}) at LTP Rs ${s.ltp.toFixed(1)} (${s.changePct >= 0 ? '+' : ''}${s.changePct.toFixed(2)}%).`,
          metricValue: val,
          ltp: s.ltp,
          changePct: s.changePct,
        });
      }
    }

    // 2. Quantitative pattern detectors: Confirmed Breakouts, Divergences & Probabilistic Confluence
    for (const s of stocks.slice(0, 50)) {
      if (s.turnover < 1_500_000) continue;

      // Probabilistic Early-Warning Confluence (3+ independent indicators aligned)
      const bullFactors: string[] = [];
      if (s.breakoutWatch.stage === 'Breaking Out' || s.breakoutWatch.stage === 'Approaching High') {
        bullFactors.push(s.breakoutWatch.stage);
      }
      if (s.rvol >= 1.6) bullFactors.push(`RVOL ${s.rvol.toFixed(2)}x`);
      if (s.rto >= 1.6) bullFactors.push(`RTO ${s.rto.toFixed(2)}x`);
      if (s.vwapSpreadPct !== null && s.vwapSpreadPct > 0.25 && s.closePosPct >= 70) {
        bullFactors.push(`Above VWAP (+${s.vwapSpreadPct.toFixed(1)}%) & High Close`);
      }
      if (s.ranks.opportunityDelta >= 5) {
        bullFactors.push(`Rank +${s.ranks.opportunityDelta} climb`);
      }
      if (s.intradayPatterns.some((p) => p.bias === 'Bullish')) {
        bullFactors.push(s.intradayPatterns.find((p) => p.bias === 'Bullish')!.name);
      }

      if (bullFactors.length >= 3 && s.changePct > 0) {
        const key = `prob-bull:${s.symbol}`;
        if (canFire(key, 35)) {
          const band: LiveAlertEvent['probabilityBand'] =
            bullFactors.length >= 4 ? 'High Confluence' : 'Moderate Confluence';
          pushEvent(key, {
            ruleId: 'auto-prob-confluence-bull',
            symbol: s.symbol,
            severity: bullFactors.length >= 4 ? 'High' : 'Medium',
            category: 'Probabilistic Confluence',
            title: `${s.symbol} Probabilistic Breakout Confluence (${bullFactors.length} factors)`,
            message: `Probabilistic Signal (${band} — not a guarantee): ${bullFactors.join(' + ')} at LTP Rs ${s.ltp.toFixed(1)} (${s.changePct >= 0 ? '+' : ''}${s.changePct.toFixed(2)}%).`,
            metricValue: s.compositeOpportunityScore,
            ltp: s.ltp,
            changePct: s.changePct,
            isProbabilistic: true,
            probabilityBand: band,
            confluenceFactors: bullFactors,
          });
        }
      }

      const bearFactors: string[] = [];
      if (s.divergenceType === 'Bearish Distribution Divergence') {
        bearFactors.push('Distribution Divergence');
      }
      if (s.rvol >= 1.5 && s.changePct <= -1.2) {
        bearFactors.push(`Heavy Sell RVOL ${s.rvol.toFixed(2)}x`);
      }
      if (s.closePosPct <= 28 && s.high > s.prevClose * 1.015) {
        bearFactors.push('Intraday Rejection Fade');
      }
      if (s.riskLevel === 'Elevated Risk') {
        bearFactors.push('Elevated Volatility Risk');
      }
      if (bearFactors.length >= 3) {
        const key = `prob-bear:${s.symbol}`;
        if (canFire(key, 35)) {
          const band: LiveAlertEvent['probabilityBand'] =
            bearFactors.length >= 4 ? 'High Confluence' : 'Moderate Confluence';
          pushEvent(key, {
            ruleId: 'auto-prob-confluence-bear',
            symbol: s.symbol,
            severity: 'High',
            category: 'Probabilistic Confluence',
            title: `${s.symbol} Probabilistic Weakness Confluence (${bearFactors.length} factors)`,
            message: `Probabilistic Signal (${band} — not a guarantee): ${bearFactors.join(' + ')} at LTP Rs ${s.ltp.toFixed(1)} (${s.changePct.toFixed(2)}%).`,
            metricValue: s.volatilityScore,
            ltp: s.ltp,
            changePct: s.changePct,
            isProbabilistic: true,
            probabilityBand: band,
            confluenceFactors: bearFactors,
          });
        }
      }

      if (s.changePct >= 3.0 && s.rvol >= 2.0 && s.closePosPct >= 75) {
        const key = `confirmed-breakout:${s.symbol}`;
        if (canFire(key, 30)) {
          pushEvent(key, {
            ruleId: 'auto-confirmed-breakout',
            symbol: s.symbol,
            severity: 'High',
            category: 'Confirmed Breakout',
            title: `${s.symbol} Volume-Confirmed Breakout`,
            message: `${s.symbol} +${s.changePct.toFixed(2)}% at Rs ${s.ltp.toFixed(1)} with ${s.rvol.toFixed(2)}x RVOL and ${s.closePosPct.toFixed(0)}% range strength.`,
            metricValue: s.rvol,
            ltp: s.ltp,
            changePct: s.changePct,
          });
        }
      }

      if (s.rvol >= 2.2 && Math.abs(s.changePct) <= 0.9) {
        const key = `pv-divergence:${s.symbol}`;
        if (canFire(key, 30)) {
          pushEvent(key, {
            ruleId: 'auto-pv-divergence',
            symbol: s.symbol,
            severity: 'Medium',
            category: 'Divergence',
            title: `${s.symbol} Price-Volume Divergence`,
            message: `${s.symbol} volume surged ${s.rvol.toFixed(2)}x baseline while price held within ${s.changePct.toFixed(2)}%.`,
            metricValue: s.rvol,
            ltp: s.ltp,
            changePct: s.changePct,
          });
        }
      }

      if (s.high > s.prevClose * 1.03 && s.closePosPct <= 30 && s.rvol >= 1.5) {
        const key = `mom-weakening:${s.symbol}`;
        if (canFire(key, 30)) {
          pushEvent(key, {
            ruleId: 'auto-momentum-weakening',
            symbol: s.symbol,
            severity: 'Medium',
            category: 'Momentum Weakening',
            title: `${s.symbol} Intraday Fade / Rejection`,
            message: `${s.symbol} faded from high Rs ${s.high.toFixed(1)} to Rs ${s.ltp.toFixed(1)} (${s.closePosPct.toFixed(0)}% range position) on ${s.rvol.toFixed(2)}x RVOL.`,
            metricValue: s.closePosPct,
            ltp: s.ltp,
            changePct: s.changePct,
          });
        }
      }
    }

    // 3. Market-wide breadth shift alert
    if (this.prevAdvancers !== null) {
      const shift = summary.advancers - this.prevAdvancers;
      if (Math.abs(shift) >= 18 && canFire('market-breadth-shift', 15)) {
        pushEvent('market-breadth-shift', {
          ruleId: 'auto-market-shift',
          symbol: 'NEPSE',
          severity: 'High',
          category: 'Market Shift',
          title: `Market Breadth ${shift > 0 ? 'Surge' : 'Pullback'} (${shift > 0 ? '+' : ''}${shift} advancers)`,
          message: `Advancing stocks shifted by ${shift > 0 ? '+' : ''}${shift} to ${summary.advancers}/${summary.decliners} (Sentiment ${summary.sentimentScore.toFixed(0)}/100).`,
          metricValue: shift,
          ltp: summary.nepseIndex?.currentValue ?? 0,
          changePct: summary.nepseIndex?.perChange ?? 0,
        });
      }
    }
    this.prevAdvancers = summary.advancers;

    if (emitted.length > 0) {
      this.events = this.events.slice(0, 150);
      this.persist();
    }
    return emitted;
  }

  private extractMetric(s: LiveStockQuantum, metric: AlertMetricType): number | null {
    switch (metric) {
      case 'rvol':
        return s.rvol;
      case 'rto':
        return s.rto;
      case 'change_pct':
        return s.changePct;
      case 'ltp_above':
      case 'ltp_below':
        return s.ltp;
      case 'turnover':
        return s.turnover;
      case 'volume':
        return s.volume;
      case 'anomaly_score':
        return s.anomalyScore;
      case 'opportunity_score':
        return s.compositeOpportunityScore;
    }
  }

  private persist(): void {
    this.store.saveAlertsState({
      rules: this.rules,
      events: this.events.slice(0, 150),
    });
  }
}
