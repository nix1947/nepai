import {
  DEFAULT_CUSTOM_POSITIONAL_ALGO,
  type CustomPositionalAlgoConfig,
  type TradeDeskResponse,
} from '../types/tradeDesk';
import type { PaperTradingState } from '../types/liveMarket';

interface MemCacheEntry<T> {
  value: T;
  savedAt: number;
}

const memCache = new Map<string, MemCacheEntry<unknown>>();
const MAX_SESSION_BYTES = 1_800_000;

export function readInstantCache<T>(key: string, maxAgeMs = 600_000): T | null {
  const now = Date.now();
  const mem = memCache.get(key);
  if (mem && now - mem.savedAt <= maxAgeMs) {
    return mem.value as T;
  }
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MemCacheEntry<T>;
    if (!parsed || typeof parsed.savedAt !== 'number' || now - parsed.savedAt > maxAgeMs) {
      return null;
    }
    memCache.set(key, parsed);
    return parsed.value;
  } catch {
    return null;
  }
}

export function writeInstantCache<T>(key: string, value: T, persistSession = true): void {
  const entry: MemCacheEntry<T> = { value, savedAt: Date.now() };
  if (memCache.size >= 40) {
    const first = memCache.keys().next().value;
    if (first !== undefined) memCache.delete(first);
  }
  memCache.set(key, entry);

  if (!persistSession) return;
  try {
    const serialized = JSON.stringify(entry);
    if (serialized.length <= MAX_SESSION_BYTES) {
      window.sessionStorage.setItem(key, serialized);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function readSavedPositionalAlgoConfig(): CustomPositionalAlgoConfig {
  try {
    const saved = window.localStorage.getItem('nepse_custom_positional_algo_v1');
    if (saved) {
      const parsed = JSON.parse(saved) as Partial<CustomPositionalAlgoConfig>;
      return {
        ...DEFAULT_CUSTOM_POSITIONAL_ALGO,
        ...parsed,
        weights: {
          ...DEFAULT_CUSTOM_POSITIONAL_ALGO.weights,
          ...(parsed.weights ?? {}),
        },
      };
    }
  } catch {
    // ignore
  }
  return DEFAULT_CUSTOM_POSITIONAL_ALGO;
}

export function buildTradeDeskCacheKey(params: {
  lookbackDays: number;
  deployBudget: number;
  deployGoal: string;
  maxWeightPct: number;
  minAvgTurnCr: number;
  roundLot10: boolean;
  positionalAlgoConfig: CustomPositionalAlgoConfig;
  holdingsKey: string;
}): string {
  return `nepse_td_resp_v1:${JSON.stringify([
    params.lookbackDays,
    params.deployBudget,
    params.deployGoal,
    params.maxWeightPct,
    params.minAvgTurnCr,
    params.roundLot10,
    params.positionalAlgoConfig,
    params.holdingsKey,
  ])}`;
}

export async function prefetchTradeDeskAndPaper(): Promise<void> {
  try {
    const paperPromise = fetch('/api/live/paper')
      .then((r) => (r.ok ? (r.json() as Promise<PaperTradingState>) : null))
      .then((data) => {
        if (data) writeInstantCache('nepse_paper_state_v1', data);
      })
      .catch(() => null);

    let holdingsPayload: Array<{
      symbol: string;
      shares: number;
      buyPrice: number;
      stopLoss: number | null;
      targetPrice: number | null;
    }> = [];
    try {
      const rawHoldings = window.localStorage.getItem('nepse_portfolio_holdings_v1');
      if (rawHoldings) {
        const parsed = JSON.parse(rawHoldings);
        if (Array.isArray(parsed)) {
          holdingsPayload = parsed
            .filter((h) => h && typeof h.symbol === 'string' && Number(h.shares) > 0)
            .map((h) => ({
              symbol: String(h.symbol),
              shares: Number(h.shares),
              buyPrice: Number(h.buyPrice),
              stopLoss: h.stopLoss ?? null,
              targetPrice: h.targetPrice ?? null,
            }));
        }
      }
    } catch {
      holdingsPayload = [];
    }

    const positionalAlgoConfig = readSavedPositionalAlgoConfig();
    const tdKey = buildTradeDeskCacheKey({
      lookbackDays: 20,
      deployBudget: 200_000,
      deployGoal: 'balanced',
      maxWeightPct: 25,
      minAvgTurnCr: 0.35,
      roundLot10: true,
      positionalAlgoConfig,
      holdingsKey: JSON.stringify(holdingsPayload),
    });

    const tdPromise = fetch('/api/trade-desk/recommendations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lookbackDays: 20,
        deployBudgetNpr: 200_000,
        deployGoal: 'balanced',
        maxSingleStockPct: 25,
        minAvgTurnCr: 0.35,
        roundLot10: true,
        refreshLive: false,
        positionalAlgoConfig,
        heldHoldings: holdingsPayload,
      }),
    })
      .then((r) => (r.ok ? (r.json() as Promise<TradeDeskResponse>) : null))
      .then((data) => {
        if (data) writeInstantCache(tdKey, data);
      })
      .catch(() => null);

    await Promise.all([paperPromise, tdPromise]);
  } catch {
    // non-fatal prefetch
  }
}
