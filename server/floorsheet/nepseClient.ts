import type { FloorSheetContract } from '../../src/types/floorsheet.ts';
import type { PriceRow } from '../../src/types/market.ts';
import { isValidDateStr } from '../marketStore.ts';
import { ShareSansarClient } from '../scraper.ts';

const NEPSE_BASE = 'https://nepalstock.com.np';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// Salter payload offset table from NEPSE Angular SPA bundle
const NEPSE_DUMMY_DATA = [
  147, 117, 239, 143, 157, 312, 161, 612, 512, 804,
  411, 527, 170, 511, 421, 667, 764, 621, 301, 106,
  133, 793, 411, 511, 312, 423, 344, 346, 653, 758,
  342, 222, 236, 811, 711, 611, 122, 447, 128, 199,
  183, 135, 489, 703, 800, 745, 152, 863, 134, 211,
  142, 564, 375, 793, 212, 153, 138, 153, 648, 611,
  151, 649, 318, 143, 117, 756, 119, 141, 717, 113,
  112, 146, 162, 660, 693, 261, 362, 354, 251, 641,
  157, 178, 631, 192, 734, 445, 192, 883, 187, 122,
  591, 731, 852, 384, 565, 596, 451, 772, 624, 691,
];

interface NepseWasmExports {
  cdx: (a: number, b: number, c: number, d: number, e: number) => number;
  rdx: (a: number, b: number, c: number, d: number, e: number) => number;
  bdx: (a: number, b: number, c: number, d: number, e: number) => number;
  ndx: (a: number, b: number, c: number, d: number, e: number) => number;
  mdx: (a: number, b: number, c: number, d: number, e: number) => number;
}

interface NepseSession {
  accessToken: string;
  salts: [number, number, number, number, number];
  marketOpenId: number;
  isOpen: string;
  asOf: string;
  createdAtMs: number;
}

interface NepseRawFloorsheetRow {
  contractId?: string | number;
  stockSymbol?: string;
  securityName?: string;
  buyerMemberId?: string | number;
  buyerBrokerName?: string;
  sellerMemberId?: string | number;
  sellerBrokerName?: string;
  contractQuantity?: number | string;
  contractRate?: number | string;
  contractAmount?: number | string;
  businessDate?: string;
  tradeTime?: string | null;
}

interface NepseRawTodayPriceRow {
  securityId?: number;
  businessDate?: string;
  symbol?: string;
  securityName?: string;
  openPrice?: number | null;
  highPrice?: number | null;
  lowPrice?: number | null;
  closePrice?: number | null;
  lastUpdatedPrice?: number | null;
  lastUpdatedTime?: string | null;
  averageTradedPrice?: number | null;
  totalTradedQuantity?: number | null;
  totalTradedValue?: number | null;
  previousDayClosePrice?: number | null;
  totalTrades?: number | null;
  fiftyTwoWeekHigh?: number | null;
  fiftyTwoWeekLow?: number | null;
  marketCapitalization?: number | null; // Reported by NEPSE API in NPR Millions
}

export interface NormalizedFloorsheetValidation {
  contracts: FloorSheetContract[];
  duplicateCount: number;
  rejectedMalformedRows: number;
  computedTotalQty: number;
  computedTotalAmount: number;
  warnings: string[];
}

export interface NepseFloorsheetFetchResult {
  source: 'nepse_official' | 'sharesansar';
  sourceUrl: string;
  businessDate: string;
  marketStatus: string | null;
  expectedContracts: number | null;
  reportedTotalQty: number | null;
  reportedTotalAmount: number | null;
  rawContractCount: number;
  contracts: FloorSheetContract[];
  duplicateContractsRemoved: number;
  rejectedMalformedRows: number;
  computedTotalQty: number;
  computedTotalAmount: number;
  completenessRatio: number | null;
  isComplete: boolean;
  warnings: string[];
}

export interface NepseTodayPriceResult {
  source: 'nepse_official' | 'sharesansar';
  sourceUrl: string;
  fetchedAt: string;
  businessDate: string;
  marketStatus: string | null;
  totalMarketCapNpr: number | null;
  rows: PriceRow[];
  rawRows?: NepseRawTodayPriceRow[];
  warnings: string[];
}

let cachedWasmModule: WebAssembly.Module | null = null;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function getKathmanduDayOfMonth(): number {
  const dayStr = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kathmandu',
    day: 'numeric',
  }).format(new Date());
  return Number(dayStr) || new Date().getUTCDate();
}

export function getKathmanduTodayInfo(): {
  dateStr: string;
  weekday: string;
  weekdayNum: number;
  hour: number;
  minute: number;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    weekday: 'short',
  }).formatToParts(new Date());
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const wdMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    weekday: map.weekday || '',
    weekdayNum: wdMap[map.weekday || ''] ?? 0,
    hour: Number(map.hour === '24' ? '0' : map.hour),
    minute: Number(map.minute),
  };
}

/**
 * Normalizes broker IDs consistently (e.g. "053" or 53 -> "53", invalid/empty -> "UNKNOWN").
 */
export function normalizeBrokerId(raw: unknown): string {
  if (raw === null || raw === undefined) return 'UNKNOWN';
  const cleaned = String(raw).trim();
  if (!cleaned || cleaned === '-' || cleaned === 'N/A' || cleaned === 'null') return 'UNKNOWN';
  const stripped = cleaned.replace(/^0+(?=\d)/, '');
  return stripped.toUpperCase();
}

function parsePositiveNum(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/,/g, '').trim();
    if (!cleaned || cleaned === '-' || cleaned === 'N/A') return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Validates, deduplicates (by contractId), and normalizes raw floor sheet rows.
 * Never silently replaces missing mandatory numeric values with 0.
 */
export function validateAndNormalizeFloorsheet(
  rawRows: NepseRawFloorsheetRow[],
  fallbackBusinessDate: string
): NormalizedFloorsheetValidation {
  const seen = new Set<string>();
  const contracts: FloorSheetContract[] = [];
  let duplicateCount = 0;
  let rejectedMalformedRows = 0;
  let computedTotalQty = 0;
  let computedTotalAmount = 0;
  const warnings: string[] = [];

  for (const raw of rawRows) {
    const contractId = raw.contractId !== undefined && raw.contractId !== null
      ? String(raw.contractId).trim()
      : '';
    const symbol = String(raw.stockSymbol || '').trim().toUpperCase();
    const buyerBrokerId = normalizeBrokerId(raw.buyerMemberId);
    const sellerBrokerId = normalizeBrokerId(raw.sellerMemberId);
    const quantity = parsePositiveNum(raw.contractQuantity);
    const rate = parsePositiveNum(raw.contractRate);
    const amountRaw = parsePositiveNum(raw.contractAmount);
    const amount = amountRaw !== null
      ? amountRaw
      : quantity !== null && rate !== null
        ? round2(quantity * rate)
        : null;

    const rawDate = String(raw.businessDate || '').trim().slice(0, 10);
    const businessDate = isValidDateStr(rawDate) ? rawDate : fallbackBusinessDate;

    if (
      !contractId ||
      !symbol ||
      buyerBrokerId === 'UNKNOWN' ||
      sellerBrokerId === 'UNKNOWN' ||
      quantity === null ||
      quantity <= 0 ||
      rate === null ||
      rate <= 0 ||
      amount === null ||
      amount <= 0 ||
      !isValidDateStr(businessDate)
    ) {
      rejectedMalformedRows++;
      continue;
    }

    if (seen.has(contractId)) {
      duplicateCount++;
      continue;
    }
    seen.add(contractId);

    contracts.push({
      contractId,
      symbol,
      securityName: String(raw.securityName || symbol).trim(),
      buyerBrokerId,
      buyerBrokerName: String(raw.buyerBrokerName || `Broker ${buyerBrokerId}`).trim(),
      sellerBrokerId,
      sellerBrokerName: String(raw.sellerBrokerName || `Broker ${sellerBrokerId}`).trim(),
      quantity: Math.round(quantity),
      rate: round2(rate),
      amount: round2(amount),
      businessDate,
      tradeTime: raw.tradeTime ? String(raw.tradeTime) : null,
    });

    computedTotalQty += Math.round(quantity);
    computedTotalAmount += amount;
  }

  if (duplicateCount > 0) {
    warnings.push(`Deduplicated ${duplicateCount} duplicate contract record(s).`);
  }
  if (rejectedMalformedRows > 0) {
    warnings.push(`Rejected ${rejectedMalformedRows} malformed row(s) with missing or invalid fields.`);
  }

  return {
    contracts,
    duplicateCount,
    rejectedMalformedRows,
    computedTotalQty,
    computedTotalAmount: round2(computedTotalAmount),
    warnings,
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 20000
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export class NepseMarketClient {
  private session: NepseSession | null = null;
  private readonly shareSansar = new ShareSansarClient();

  private async getWasmExports(): Promise<NepseWasmExports> {
    if (!cachedWasmModule) {
      const res = await fetchWithTimeout(`${NEPSE_BASE}/assets/prod/css.wasm`, {
        headers: { 'User-Agent': USER_AGENT },
      });
      if (!res.ok) {
        throw new Error(`Failed to load NEPSE verification module (HTTP ${res.status})`);
      }
      const bytes = await res.arrayBuffer();
      cachedWasmModule = await WebAssembly.compile(bytes);
    }
    const inst = await WebAssembly.instantiate(cachedWasmModule, {
      imports: { imported_func: () => {} },
    });
    return inst.exports as unknown as NepseWasmExports;
  }

  private async createSession(force = false): Promise<NepseSession> {
    if (!force && this.session && Date.now() - this.session.createdAtMs < 8 * 60 * 1000) {
      return this.session;
    }

    const proveRes = await fetchWithTimeout(`${NEPSE_BASE}/api/authenticate/prove`, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        Referer: `${NEPSE_BASE}/floor-sheet`,
      },
    });
    if (!proveRes.ok) {
      throw new Error(`NEPSE authenticate/prove returned HTTP ${proveRes.status}`);
    }
    const prove = (await proveRes.json()) as {
      accessToken: string;
      salt1: number;
      salt2: number;
      salt3: number;
      salt4: number;
      salt5: number;
    };

    const ex = await this.getWasmExports();
    const { salt1, salt2, salt3, salt4, salt5 } = prove;
    const cdx = ex.cdx(salt1, salt2, salt3, salt4, salt5);
    const rdx = ex.rdx(salt1, salt2, salt4, salt3, salt5);
    const bdx = ex.bdx(salt1, salt2, salt4, salt3, salt5);
    const ndx = ex.ndx(salt1, salt2, salt4, salt3, salt5);
    const mdx = ex.mdx(salt1, salt2, salt4, salt3, salt5);
    const tok = prove.accessToken;
    const accessToken =
      tok.slice(0, cdx) +
      tok.slice(cdx + 1, rdx) +
      tok.slice(rdx + 1, bdx) +
      tok.slice(bdx + 1, ndx) +
      tok.slice(ndx + 1, mdx) +
      tok.slice(mdx + 1);

    const openRes = await fetchWithTimeout(`${NEPSE_BASE}/api/nots/nepse-data/market-open`, {
      headers: {
        'User-Agent': USER_AGENT,
        Authorization: `Salter ${accessToken}`,
        Accept: 'application/json',
        Referer: `${NEPSE_BASE}/floor-sheet`,
      },
    });
    if (!openRes.ok) {
      throw new Error(`NEPSE market-open returned HTTP ${openRes.status}`);
    }
    const openData = (await openRes.json()) as { id: number; isOpen: string; asOf: string };

    this.session = {
      accessToken,
      salts: [salt1, salt2, salt3, salt4, salt5],
      marketOpenId: Number(openData.id),
      isOpen: String(openData.isOpen || 'UNKNOWN'),
      asOf: String(openData.asOf || ''),
      createdAtMs: Date.now(),
    };
    return this.session;
  }

  private computePayloadId(sess: NepseSession, kind: 'floorsheet' | 'today_price'): number {
    const day = getKathmanduDayOfMonth();
    const dummy = NEPSE_DUMMY_DATA[sess.marketOpenId] ?? NEPSE_DUMMY_DATA[0];
    const base = dummy + sess.marketOpenId + 2 * day;
    const threshold = kind === 'floorsheet' ? 4 : 5;
    const idx = base % 10 < threshold ? 1 : 3;
    return base + sess.salts[idx] * day - sess.salts[idx - 1];
  }

  private async postNepse<T>(
    endpointPath: string,
    kind: 'floorsheet' | 'today_price',
    maxRetries = 3
  ): Promise<{ data: T; session: NepseSession }> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        const sess = await this.createSession(attempt > 0);
        const payloadId = this.computePayloadId(sess, kind);
        const res = await fetchWithTimeout(
          `${NEPSE_BASE}${endpointPath}`,
          {
            method: 'POST',
            headers: {
              'User-Agent': USER_AGENT,
              Authorization: `Salter ${sess.accessToken}`,
              Accept: 'application/json, text/plain, */*',
              'Content-Type': 'application/json',
              Origin: NEPSE_BASE,
              Referer: `${NEPSE_BASE}/floor-sheet`,
            },
            body: JSON.stringify({ id: payloadId }),
          },
          25000
        );

        if (res.status === 401 || res.status === 403 || res.status === 429) {
          this.session = null;
          const waitMs = (attempt + 1) * (res.status === 429 ? 2500 : 900);
          await new Promise((r) => setTimeout(r, waitMs));
          lastError = new Error(`NEPSE ${endpointPath} returned HTTP ${res.status}`);
          continue;
        }

        if (!res.ok) {
          throw new Error(`NEPSE ${endpointPath} returned HTTP ${res.status}`);
        }
        const data = (await res.json()) as T;
        return { data, session: sess };
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        this.session = null;
        await new Promise((r) => setTimeout(r, (attempt + 1) * 800));
      }
    }
    throw lastError ?? new Error(`NEPSE request failed for ${endpointPath}`);
  }

  public async fetchMarketStatus(): Promise<{
    isOpen: string;
    asOf: string;
    businessDate: string | null;
  }> {
    const sess = await this.createSession();
    const dateMatch = sess.asOf.match(/\b(20\d{2}-\d{2}-\d{2})/);
    return {
      isOpen: sess.isOpen,
      asOf: sess.asOf,
      businessDate: dateMatch && isValidDateStr(dateMatch[1]) ? dateMatch[1] : null,
    };
  }

  public async fetchTodayPrices(
    existingHints?: Map<
      string,
      {
        d120: number | null;
        d180: number | null;
        conf?: number | null;
        impliedShares?: number | null;
      }
    >
  ): Promise<NepseTodayPriceResult> {
    const warnings: string[] = [];
    const fetchedAt = new Date().toISOString();
    try {
      const { data: rawRows, session } = await this.postNepse<NepseRawTodayPriceRow[]>(
        '/api/nots/nepse-data/todays-price/',
        'today_price',
        3
      );

      if (Array.isArray(rawRows) && rawRows.length > 0) {
        const firstDate = String(rawRows[0]?.businessDate || '').slice(0, 10);
        const businessDate = isValidDateStr(firstDate)
          ? firstDate
          : session.asOf.slice(0, 10);

        if (isValidDateStr(businessDate)) {
          // Optional quick ShareSansar enrichment for conf/d120/d180 if published for same date
          const ssBySym = new Map<string, PriceRow>();
          try {
            const ssQuick = await this.shareSansar.fetchLatestOrHoliday();
            if (ssQuick.status === 'ok' && ssQuick.date === businessDate) {
              for (const sr of ssQuick.rows) {
                ssBySym.set(sr.symbol, sr);
              }
            }
          } catch {
            // Non-fatal: ShareSansar enrichment is optional when NEPSE primary succeeds
          }

          const seen = new Set<string>();
          const rows: PriceRow[] = [];
          let totalMarketCapNpr = 0;

          for (const raw of rawRows) {
            const symbol = String(raw.symbol || '').trim().toUpperCase();
            if (!symbol || seen.has(symbol)) continue;
            seen.add(symbol);

            const close = Number(raw.closePrice ?? raw.lastUpdatedPrice ?? 0);
            const ltp = Number(raw.lastUpdatedPrice ?? close);
            const prevClose = Number(raw.previousDayClosePrice ?? close);
            const open = Number(raw.openPrice ?? close);
            const high = Number(raw.highPrice ?? close);
            const low = Number(raw.lowPrice ?? close);
            const volume = Math.round(Number(raw.totalTradedQuantity ?? 0));
            const turnover = Number(raw.totalTradedValue ?? 0);
            const trans = Math.round(Number(raw.totalTrades ?? 0));
            const vwap =
              raw.averageTradedPrice !== null && raw.averageTradedPrice !== undefined
                ? Number(raw.averageTradedPrice)
                : volume > 0
                  ? round2(turnover / volume)
                  : null;
            const diff = prevClose > 0 ? round2(close - prevClose) : 0;
            const diffPct = prevClose > 0 ? round2((diff / prevClose) * 100) : null;
            const rangeVal = round2(high - low);
            const rangePct = low > 0 && high >= low ? round2(((high - low) / low) * 100) : null;
            const vwapPct =
              vwap !== null && vwap > 0 && close > 0
                ? round2(((close - vwap) / vwap) * 100)
                : null;
            const closeLtp = ltp ? round2(close - ltp) : null;
            const closeLtpPct = ltp > 0 ? round2(((close - ltp) / ltp) * 100) : null;
            const hint = existingHints?.get(symbol);
            const ssRow = ssBySym.get(symbol);

            // NEPSE today-price reports marketCapitalization in NPR Millions -> convert cleanly to raw NPR
            const officialCapMillion =
              raw.marketCapitalization !== null &&
              raw.marketCapitalization !== undefined &&
              Number.isFinite(Number(raw.marketCapitalization)) &&
              Number(raw.marketCapitalization) > 0
                ? Number(raw.marketCapitalization)
                : null;
            const marketCap =
              officialCapMillion !== null
                ? Math.round(officialCapMillion * 1_000_000)
                : hint?.impliedShares && hint.impliedShares > 0 && close > 0
                  ? Math.round(hint.impliedShares * close)
                  : null;
            if (marketCap && marketCap > 0) {
              totalMarketCapNpr += marketCap;
            }

            rows.push({
              date: businessDate,
              symbol,
              name: String(raw.securityName || ssRow?.name || '').trim(),
              conf: ssRow?.conf ?? hint?.conf ?? null,
              open,
              high,
              low,
              close,
              ltp,
              close_ltp: closeLtp,
              close_ltp_pct: closeLtpPct,
              vwap,
              volume,
              prev_close: prevClose,
              turnover,
              trans,
              diff,
              price_range: rangeVal,
              diff_pct: diffPct,
              range_pct: rangePct,
              vwap_pct: vwapPct,
              d120: ssRow?.d120 ?? hint?.d120 ?? null,
              d180: ssRow?.d180 ?? hint?.d180 ?? null,
              w52_high:
                raw.fiftyTwoWeekHigh !== null && raw.fiftyTwoWeekHigh !== undefined
                  ? Number(raw.fiftyTwoWeekHigh)
                  : ssRow?.w52_high ?? null,
              w52_low:
                raw.fiftyTwoWeekLow !== null && raw.fiftyTwoWeekLow !== undefined
                  ? Number(raw.fiftyTwoWeekLow)
                  : ssRow?.w52_low ?? null,
              market_cap: marketCap,
            });
          }

          if (rows.length > 0 && rows.some((r) => r.volume > 0 || r.turnover > 0)) {
            return {
              source: 'nepse_official',
              sourceUrl: `${NEPSE_BASE}/today-price`,
              fetchedAt,
              businessDate,
              marketStatus: session.isOpen,
              totalMarketCapNpr: totalMarketCapNpr > 0 ? totalMarketCapNpr : null,
              rows,
              rawRows,
              warnings,
            };
          }
        }
      }
      warnings.push('NEPSE todays-price returned empty/zero volume; trying ShareSansar fallback.');
    } catch (err) {
      warnings.push(
        `NEPSE today-price error: ${err instanceof Error ? err.message : String(err)}. Trying ShareSansar fallback.`
      );
    }

    const ssRes = await this.shareSansar.fetchLatestOrHoliday();
    if (ssRes.status !== 'ok') {
      throw new Error(ssRes.reason);
    }
    let fallbackCapTotal = 0;
    const enrichedFallbackRows = ssRes.rows.map((r) => {
      const hint = existingHints?.get(r.symbol);
      const derivedCap =
        r.market_cap && r.market_cap > 0
          ? r.market_cap
          : hint?.impliedShares && hint.impliedShares > 0 && r.close > 0
            ? Math.round(hint.impliedShares * r.close)
            : null;
      if (derivedCap && derivedCap > 0) fallbackCapTotal += derivedCap;
      return {
        ...r,
        market_cap: derivedCap,
      };
    });
    return {
      source: 'sharesansar',
      sourceUrl: 'https://www.sharesansar.com/today-share-price',
      fetchedAt,
      businessDate: ssRes.date,
      marketStatus: 'CLOSE',
      totalMarketCapNpr: fallbackCapTotal > 0 ? fallbackCapTotal : null,
      rows: enrichedFallbackRows,
      warnings,
    };
  }

  /**
   * Fetches the complete available floor sheet for the current business date on NEPSE
   * using polite concurrent paging with automatic rate-limit backoff and token refresh.
   */
  public async fetchCompleteFloorsheet(opts?: {
    concurrency?: number;
    pageSize?: number;
  }): Promise<NepseFloorsheetFetchResult> {
    const concurrency = Math.max(1, Math.min(4, opts?.concurrency ?? 3));
    const pageSize = Math.max(100, Math.min(500, opts?.pageSize ?? 500));

    interface NepseFloorsheetPageResponse {
      totalAmount?: number;
      totalQty?: number;
      floorsheets?: {
        content?: NepseRawFloorsheetRow[];
        totalElements?: number;
        totalPages?: number;
        number?: number;
        size?: number;
      };
    }

    const first = await this.postNepse<NepseFloorsheetPageResponse>(
      `/api/nots/nepse-data/floorsheet?page=0&size=${pageSize}&sort=contractId,desc`,
      'floorsheet',
      3
    );
    const fsPayload = first.data.floorsheets;
    const firstRows = fsPayload?.content ?? [];
    const totalElements = fsPayload?.totalElements ?? firstRows.length;
    const totalPages = fsPayload?.totalPages ?? (firstRows.length > 0 ? 1 : 0);
    const reportedTotalQty =
      typeof first.data.totalQty === 'number' ? first.data.totalQty : null;
    const reportedTotalAmount =
      typeof first.data.totalAmount === 'number' ? round2(first.data.totalAmount) : null;

    const firstDate = String(firstRows[0]?.businessDate || first.session.asOf || '').slice(0, 10);
    const businessDate = isValidDateStr(firstDate)
      ? firstDate
      : getKathmanduTodayInfo().dateStr;

    const allRawRows: NepseRawFloorsheetRow[] = [...firstRows];
    const warnings: string[] = [];

    if (totalPages > 1) {
      const remainingPages: number[] = [];
      for (let p = 1; p < totalPages; p++) remainingPages.push(p);

      let cursor = 0;
      const failedPages: number[] = [];

      const worker = async () => {
        while (cursor < remainingPages.length) {
          const p = remainingPages[cursor++];
          try {
            const pageRes = await this.postNepse<NepseFloorsheetPageResponse>(
              `/api/nots/nepse-data/floorsheet?page=${p}&size=${pageSize}&sort=contractId,desc`,
              'floorsheet',
              4
            );
            const rows = pageRes.data.floorsheets?.content ?? [];
            if (rows.length === 0) {
              failedPages.push(p);
            } else {
              allRawRows.push(...rows);
            }
          } catch {
            failedPages.push(p);
          }
          // Light politeness throttle to avoid hammering NEPSE WAF
          await new Promise((r) => setTimeout(r, 90));
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      if (failedPages.length > 0) {
        // Sequential recovery pass for any transient page failure
        const stillFailed: number[] = [];
        for (const p of failedPages) {
          try {
            await new Promise((r) => setTimeout(r, 350));
            const retryRes = await this.postNepse<NepseFloorsheetPageResponse>(
              `/api/nots/nepse-data/floorsheet?page=${p}&size=${pageSize}&sort=contractId,desc`,
              'floorsheet',
              3
            );
            const rows = retryRes.data.floorsheets?.content ?? [];
            if (rows.length > 0) allRawRows.push(...rows);
            else stillFailed.push(p);
          } catch {
            stillFailed.push(p);
          }
        }
        if (stillFailed.length > 0) {
          warnings.push(
            `${stillFailed.length} floor sheet page(s) failed recovery: ${stillFailed.slice(0, 10).join(', ')}`
          );
        }
      }
    }

    // If NEPSE returned empty (e.g., unusual outage), attempt ShareSansar AJAX fallback
    if (allRawRows.length === 0) {
      const ssRows = await this.fetchShareSansarFloorsheetFallback(businessDate);
      if (ssRows.length > 0) {
        const validated = validateAndNormalizeFloorsheet(ssRows, businessDate);
        return {
          source: 'sharesansar',
          sourceUrl: 'https://www.sharesansar.com/floorsheet',
          businessDate,
          marketStatus: first.session.isOpen,
          expectedContracts: ssRows.length,
          reportedTotalQty: null,
          reportedTotalAmount: null,
          rawContractCount: ssRows.length,
          contracts: validated.contracts,
          duplicateContractsRemoved: validated.duplicateCount,
          rejectedMalformedRows: validated.rejectedMalformedRows,
          computedTotalQty: validated.computedTotalQty,
          computedTotalAmount: validated.computedTotalAmount,
          completenessRatio: 1,
          isComplete: validated.contracts.length > 0,
          warnings: ['Primary NEPSE feed returned 0 rows; used ShareSansar fallback.', ...validated.warnings],
        };
      }
    }

    const validated = validateAndNormalizeFloorsheet(allRawRows, businessDate);
    const completenessRatio =
      totalElements > 0
        ? Math.min(1, round2(validated.contracts.length / totalElements))
        : validated.contracts.length > 0
          ? 1
          : 0;
    const isComplete =
      totalElements > 0
        ? validated.contracts.length >= Math.floor(totalElements * 0.985)
        : validated.contracts.length > 0;

    if (!isComplete && totalElements > 0) {
      warnings.push(
        `Incomplete floor sheet capture: saved ${validated.contracts.length} of ${totalElements} reported contracts (${(completenessRatio * 100).toFixed(1)}%).`
      );
    }

    return {
      source: 'nepse_official',
      sourceUrl: `${NEPSE_BASE}/floor-sheet`,
      businessDate,
      marketStatus: first.session.isOpen,
      expectedContracts: totalElements,
      reportedTotalQty,
      reportedTotalAmount,
      rawContractCount: allRawRows.length,
      contracts: validated.contracts,
      duplicateContractsRemoved: validated.duplicateCount,
      rejectedMalformedRows: validated.rejectedMalformedRows,
      computedTotalQty: validated.computedTotalQty,
      computedTotalAmount: validated.computedTotalAmount,
      completenessRatio,
      isComplete,
      warnings: [...warnings, ...validated.warnings],
    };
  }

  private async fetchShareSansarFloorsheetFallback(
    businessDate: string
  ): Promise<NepseRawFloorsheetRow[]> {
    try {
      const initRes = await fetchWithTimeout('https://www.sharesansar.com/floorsheet', {
        headers: { 'User-Agent': USER_AGENT },
      });
      if (!initRes.ok) return [];
      const anyHeaders = initRes.headers as unknown as { getSetCookie?: () => string[] };
      const cookies =
        typeof anyHeaders.getSetCookie === 'function'
          ? anyHeaders.getSetCookie().map((c) => c.split(';')[0]).join('; ')
          : '';

      const probeRes = await fetchWithTimeout(
        `https://www.sharesansar.com/floorsheet?draw=1&start=0&length=500&date=${encodeURIComponent(businessDate)}&company=&buyer=&seller=`,
        {
          headers: {
            'User-Agent': USER_AGENT,
            'X-Requested-With': 'XMLHttpRequest',
            Accept: 'application/json, text/javascript, */*; q=0.01',
            Referer: 'https://www.sharesansar.com/floorsheet',
            ...(cookies ? { Cookie: cookies } : {}),
          },
        }
      );
      if (!probeRes.ok) return [];
      const json = (await probeRes.json()) as {
        recordsTotal?: number;
        data?: Array<Record<string, unknown>>;
      };
      if (!json.recordsTotal || !Array.isArray(json.data) || json.data.length === 0) {
        return [];
      }

      const collected: Array<Record<string, unknown>> = [...json.data];
      const total = Number(json.recordsTotal);
      for (let start = 500; start < total; start += 500) {
        const pageRes = await fetchWithTimeout(
          `https://www.sharesansar.com/floorsheet?draw=${Math.floor(start / 500) + 1}&start=${start}&length=500&date=${encodeURIComponent(businessDate)}&company=&buyer=&seller=`,
          {
            headers: {
              'User-Agent': USER_AGENT,
              'X-Requested-With': 'XMLHttpRequest',
              Accept: 'application/json, text/javascript, */*; q=0.01',
              Referer: 'https://www.sharesansar.com/floorsheet',
              ...(cookies ? { Cookie: cookies } : {}),
            },
          }
        );
        if (!pageRes.ok) break;
        const nextJson = (await pageRes.json()) as { data?: Array<Record<string, unknown>> };
        if (Array.isArray(nextJson.data)) collected.push(...nextJson.data);
        await new Promise((r) => setTimeout(r, 250));
      }

      return collected.map((row) => ({
        contractId: String(row.contract_no ?? row.contractId ?? ''),
        stockSymbol: String(row.symbol ?? row.stockSymbol ?? '').replace(/<[^>]*>/g, '').trim(),
        buyerMemberId: String(row.buyer ?? row.buyerMemberId ?? ''),
        sellerMemberId: String(row.seller ?? row.sellerMemberId ?? ''),
        contractQuantity: String(row.qty ?? row.quantity ?? ''),
        contractRate: String(row.rate ?? ''),
        contractAmount: String(row.amount ?? ''),
        businessDate: String(row.date_ ?? businessDate).slice(0, 10),
      }));
    } catch {
      return [];
    }
  }
}
