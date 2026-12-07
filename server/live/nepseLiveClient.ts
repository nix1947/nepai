import * as cheerio from 'cheerio';
import type { PriceRow } from '../../src/types/market.ts';
import type { LiveDataMode, LiveIndexQuote, LiveStockRaw } from '../../src/types/liveMarket.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';

const NEPSE_BASE = 'https://nepalstock.com.np';
const SHARESANSAR_LIVE_URL = 'https://www.sharesansar.com/live-trading';
const MEROLAGANI_LIVE_URL = 'https://merolagani.com/LatestMarket.aspx';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// Official NEPSE frontend payload offset table used by nepalstock.com.np/today-price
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

export interface NepseTodayPriceRecord {
  id?: number | null;
  businessDate?: string | null;
  securityId?: number | null;
  symbol?: string | null;
  securityName?: string | null;
  openPrice?: number | null;
  highPrice?: number | null;
  lowPrice?: number | null;
  closePrice?: number | null;
  totalTradedQuantity?: number | null;
  totalTradedValue?: number | null;
  previousDayClosePrice?: number | null;
  fiftyTwoWeekHigh?: number | null;
  fiftyTwoWeekLow?: number | null;
  lastUpdatedTime?: string | null;
  lastUpdatedPrice?: number | null;
  totalTrades?: number | null;
  averageTradedPrice?: number | null;
  marketCapitalization?: number | null;
}

export type OfficialTodayPriceResult =
  | {
      status: 'ok';
      date: string;
      marketStatus: 'OPEN' | 'CLOSE' | 'PRE_OPEN' | 'UNKNOWN';
      asOf: string | null;
      totalElements: number;
      rows: PriceRow[];
    }
  | {
      status: 'no_data';
      date: string | null;
      marketStatus: 'OPEN' | 'CLOSE' | 'PRE_OPEN' | 'UNKNOWN';
      asOf: string | null;
      rows: [];
      reason: string;
    };

interface NepseWasmExports {
  cdx: (s1: number, s2: number, s3: number, s4: number, s5: number) => number;
  rdx: (s1: number, s2: number, s3: number, s4: number, s5: number) => number;
  bdx: (s1: number, s2: number, s3: number, s4: number, s5: number) => number;
  ndx: (s1: number, s2: number, s3: number, s4: number, s5: number) => number;
  mdx: (s1: number, s2: number, s3: number, s4: number, s5: number) => number;
}

interface NepseProveResponse {
  serverTime?: number;
  salt1: number;
  salt2: number;
  salt3: number;
  salt4: number;
  salt5: number;
  accessToken: string;
  refreshToken?: string;
}

export interface RawLiveMarketFetchResult {
  tradingDate: string;
  observedAt: string;
  nepseAsOf: string | null;
  marketStatus: 'OPEN' | 'CLOSE' | 'PRE_OPEN' | 'UNKNOWN';
  dataMode: LiveDataMode;
  sourceName: string;
  latencyMs: number;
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
  limitations: string[];
}

export function decodeNepseSalterToken(
  accessToken: string,
  salts: [number, number, number, number, number],
  exportsObj: NepseWasmExports
): string {
  const [s1, s2, s3, s4, s5] = salts;
  const cdx = exportsObj.cdx(s1, s2, s3, s4, s5);
  const rdx = exportsObj.rdx(s1, s2, s4, s3, s5);
  const bdx = exportsObj.bdx(s1, s2, s4, s3, s5);
  const ndx = exportsObj.ndx(s1, s2, s4, s3, s5);
  const mdx = exportsObj.mdx(s1, s2, s4, s3, s5);

  return (
    accessToken.slice(0, cdx) +
    accessToken.slice(cdx + 1, rdx) +
    accessToken.slice(rdx + 1, bdx) +
    accessToken.slice(bdx + 1, ndx) +
    accessToken.slice(ndx + 1, mdx) +
    accessToken.slice(mdx + 1)
  );
}

function cleanNum(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const s = String(raw ?? '')
    .replace(/,/g, '')
    .replace(/%/g, '')
    .trim();
  if (!s || s === '-' || s === '--' || s === 'N/A') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function getNepalTodayStr(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getNepalDayOfMonth(date = new Date()): number {
  const raw = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kathmandu',
    day: 'numeric',
  }).format(date);
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 && n <= 31 ? n : date.getUTCDate();
}

export function computeNepsePostId(
  dummyId: number,
  salts: [number, number, number, number, number],
  dayOfMonth = getNepalDayOfMonth(),
  kind: 'today_price' | 'floorsheet' = 'today_price'
): number {
  const safeDummy = Number.isFinite(dummyId)
    ? Math.max(0, Math.min(NEPSE_DUMMY_DATA.length - 1, Math.trunc(dummyId)))
    : 0;
  const baseVal = NEPSE_DUMMY_DATA[safeDummy] ?? 147;
  const i = baseVal + safeDummy + 2 * dayOfMonth;
  const threshold = kind === 'floorsheet' ? 4 : 5;
  const saltIdx = i % 10 < threshold ? 1 : 3;
  return i + salts[saltIdx] * dayOfMonth - salts[saltIdx - 1];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function normalizeNepseTodayPriceRows(
  records: NepseTodayPriceRecord[],
  fallbackDate: string,
  store?: MarketStore
): { date: string; rows: PriceRow[] } {
  const rows: PriceRow[] = [];
  const seen = new Set<string>();
  let resolvedDate = fallbackDate;

  for (const rec of records) {
    const symbol = String(rec?.symbol || '').trim().toUpperCase();
    if (!symbol || !/^[A-Z0-9._-]{1,20}$/.test(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);

    const bDate = String(rec?.businessDate || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(bDate) && resolvedDate === fallbackDate) {
      resolvedDate = bDate;
    }

    const rowDate = /^\d{4}-\d{2}-\d{2}$/.test(bDate) ? bDate : resolvedDate;
    const prevClose =
      cleanNum(rec.previousDayClosePrice) ??
      cleanNum(rec.closePrice) ??
      cleanNum(rec.lastUpdatedPrice) ??
      0;
    const close =
      cleanNum(rec.closePrice) ??
      cleanNum(rec.lastUpdatedPrice) ??
      prevClose;
    const ltp = cleanNum(rec.lastUpdatedPrice) ?? close;
    const open = cleanNum(rec.openPrice) ?? (close > 0 ? close : prevClose);
    const high = cleanNum(rec.highPrice) ?? Math.max(open, close, ltp);
    const low = cleanNum(rec.lowPrice) ?? Math.min(open > 0 ? open : close, close, ltp);
    const volume = Math.max(0, Math.round(cleanNum(rec.totalTradedQuantity) ?? 0));
    const turnover = Math.max(0, round2(cleanNum(rec.totalTradedValue) ?? 0));
    const trans = Math.max(0, Math.round(cleanNum(rec.totalTrades) ?? 0));

    if (close <= 0 && prevClose <= 0 && volume === 0) continue;

    const vwap =
      cleanNum(rec.averageTradedPrice) ??
      (volume > 0 && turnover > 0 ? round2(turnover / volume) : null);
    const diff = prevClose > 0 ? round2(close - prevClose) : 0;
    const diffPct = prevClose > 0 ? round2((diff / prevClose) * 100) : 0;
    const priceRange = high >= low ? round2(high - low) : 0;
    const rangePct = low > 0 && high >= low ? round2((priceRange / low) * 100) : null;
    const vwapPct = vwap && vwap > 0 && close > 0 ? round2(((close - vwap) / vwap) * 100) : null;
    const closeLtp = round2(close - ltp);
    const closeLtpPct = ltp > 0 ? round2((closeLtp / ltp) * 100) : null;

    let d120: number | null = null;
    let d180: number | null = null;
    if (store) {
      const hist = store.getSymbolHistory(symbol);
      const closes = hist
        .filter((h) => h.date < rowDate && h.close > 0)
        .map((h) => h.close);
      if (close > 0) closes.push(close);
      if (closes.length >= 20) {
        const tail120 = closes.slice(-120);
        d120 = round2(tail120.reduce((s, v) => s + v, 0) / tail120.length);
      }
      if (closes.length >= 40) {
        const tail180 = closes.slice(-180);
        d180 = round2(tail180.reduce((s, v) => s + v, 0) / tail180.length);
      }
    }

    rows.push({
      date: rowDate,
      symbol,
      name: String(rec.securityName || symbol).trim(),
      conf: null,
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
      price_range: priceRange,
      diff_pct: diffPct,
      range_pct: rangePct,
      vwap_pct: vwapPct,
      d120,
      d180,
      w52_high: cleanNum(rec.fiftyTwoWeekHigh),
      w52_low: cleanNum(rec.fiftyTwoWeekLow),
    });
  }

  return { date: resolvedDate, rows };
}

export function evaluateShareSansarLiveHtml(html: string): {
  marketOpen: boolean | null;
  stocks: LiveStockRaw[];
  subIndices: LiveIndexQuote[];
} {
  const $ = cheerio.load(html);
  const bodyText = $('body').text();
  let marketOpen: boolean | null = null;
  if (/Market Open/i.test(bodyText)) marketOpen = true;
  else if (/Market Close/i.test(bodyText)) marketOpen = false;

  const subIndices: LiveIndexQuote[] = [];
  $('.mu-list-item, .index-box, [class*="index"]').each((idx, el) => {
    const title = $(el).find('h4, .mu-title').first().text().trim();
    const val = cleanNum($(el).find('.mu-value').first().text());
    const pct = cleanNum($(el).find('.mu-percent').first().text());
    if (title && val !== null) {
      subIndices.push({
        id: 1000 + idx,
        name: title,
        currentValue: val,
        change: pct !== null ? Number(((val * pct) / (100 + pct)).toFixed(2)) : 0,
        perChange: pct ?? 0,
        high: null,
        low: null,
        previousClose: null,
      });
    }
  });

  const table = $('table').first();
  const headers: string[] = [];
  table
    .find('thead tr')
    .last()
    .find('th')
    .each((_, el) => {
      headers.push($(el).text().toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim());
    });

  const col = (names: string[]): number => {
    for (const n of names) {
      const idx = headers.findIndex((h) => h === n || h.includes(n));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const cSym = col(['symbol']);
  const cLtp = col(['ltp']);
  const cDiff = col(['point change', 'diff']);
  const cPct = col(['% change', 'change']);
  const cOpen = col(['open']);
  const cHigh = col(['high']);
  const cLow = col(['low']);
  const cVol = col(['volume', 'qty']);
  const cPrev = col(['prev', 'pclose']);

  const stocks: LiveStockRaw[] = [];
  if (cSym !== -1) {
    table.find('tbody tr').each((_, tr) => {
      const tds = $(tr).find('td');
      if (tds.length < 6) return;
      const cell = (i: number) => (i >= 0 && i < tds.length ? $(tds[i]).text().trim() : '');
      const symbol = cell(cSym).toUpperCase();
      if (!symbol || !/^[A-Z0-9._-]{1,20}$/.test(symbol)) return;
      const anchorTitle = tds.eq(cSym).find('a').attr('title')?.trim() || symbol;
      const ltp = cleanNum(cell(cLtp)) ?? 0;
      const prevClose = cleanNum(cell(cPrev)) ?? ltp;
      const absChange = cleanNum(cell(cDiff)) ?? Number((ltp - prevClose).toFixed(2));
      const changePct =
        cleanNum(cell(cPct)) ??
        (prevClose > 0 ? Number((((ltp - prevClose) / prevClose) * 100).toFixed(2)) : 0);
      const volume = Math.round(cleanNum(cell(cVol)) ?? 0);
      const open = cleanNum(cell(cOpen)) ?? prevClose;
      const high = cleanNum(cell(cHigh)) ?? ltp;
      const low = cleanNum(cell(cLow)) ?? ltp;
      const approxAvgPrice = high > 0 && low > 0 ? (high + low + ltp) / 3 : ltp;

      stocks.push({
        symbol,
        companyName: anchorTitle,
        sector: getNepseSector(symbol, anchorTitle),
        ltp,
        open,
        high,
        low,
        prevClose,
        absChange,
        changePct,
        volume,
        turnover: Math.round(volume * approxAvgPrice * 100) / 100,
        transactions: 0,
        lastTradedVolume: null,
        vwap: approxAvgPrice > 0 ? Number(approxAvgPrice.toFixed(2)) : null,
        lastUpdatedTime: null,
      });
    });
  }

  return { marketOpen, stocks, subIndices };
}

export function evaluateMerolaganiLiveHtml(html: string): {
  asOfText: string | null;
  stocks: LiveStockRaw[];
} {
  const $ = cheerio.load(html);
  const asOfMatch = $.text().match(/As of\s*(\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2})/i);
  const asOfText = asOfMatch ? asOfMatch[1].replace(/\//g, '-') : null;

  const table = $('table').first();
  const headers: string[] = [];
  table
    .find('thead tr')
    .last()
    .find('th')
    .each((_, el) => {
      headers.push($(el).text().toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim());
    });

  const col = (names: string[]): number => {
    for (const n of names) {
      const idx = headers.findIndex((h) => h === n || h.includes(n));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const cSym = col(['symbol']);
  const cLtp = col(['ltp']);
  const cPct = col(['% change']);
  const cHigh = col(['high']);
  const cLow = col(['low']);
  const cOpen = col(['open']);
  const cVol = col(['qty']);
  const cPrev = col(['pclose']);

  const stocks: LiveStockRaw[] = [];
  if (cSym !== -1) {
    table.find('tbody tr').each((_, tr) => {
      const tds = $(tr).find('td');
      if (tds.length < 6) return;
      const cell = (i: number) => (i >= 0 && i < tds.length ? $(tds[i]).text().trim() : '');
      const symbol = cell(cSym).toUpperCase();
      if (!symbol || !/^[A-Z0-9._-]{1,20}$/.test(symbol)) return;
      const anchorTitle = tds.eq(cSym).find('a').attr('title')?.trim() || symbol;
      const ltp = cleanNum(cell(cLtp)) ?? 0;
      const prevClose = cleanNum(cell(cPrev)) ?? ltp;
      const changePct = cleanNum(cell(cPct)) ?? 0;
      const absChange = Number((ltp - prevClose).toFixed(2));
      const volume = Math.round(cleanNum(cell(cVol)) ?? 0);
      const open = cleanNum(cell(cOpen)) ?? prevClose;
      const high = cleanNum(cell(cHigh)) ?? ltp;
      const low = cleanNum(cell(cLow)) ?? ltp;
      const approxAvgPrice = high > 0 && low > 0 ? (high + low + ltp) / 3 : ltp;

      stocks.push({
        symbol,
        companyName: anchorTitle,
        sector: getNepseSector(symbol, anchorTitle),
        ltp,
        open,
        high,
        low,
        prevClose,
        absChange,
        changePct,
        volume,
        turnover: Math.round(volume * approxAvgPrice * 100) / 100,
        transactions: 0,
        lastTradedVolume: null,
        vwap: approxAvgPrice > 0 ? Number(approxAvgPrice.toFixed(2)) : null,
        lastUpdatedTime: asOfText,
      });
    });
  }

  return { asOfText, stocks };
}

export class NepseLiveClient {
  private wasmExports: NepseWasmExports | null = null;
  private cachedToken: string | null = null;
  private cachedSalts: [number, number, number, number, number] | null = null;
  private tokenObtainedAt = 0;
  private readonly tokenTtlMs = 20_000;

  private async fetchWithTimeout(
    url: string,
    init: RequestInit = {},
    timeoutMs = 7000
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        ...init,
        headers: {
          'User-Agent': USER_AGENT,
          ...(init.headers || {}),
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async ensureWasm(): Promise<NepseWasmExports> {
    if (this.wasmExports) return this.wasmExports;
    const res = await this.fetchWithTimeout(`${NEPSE_BASE}/assets/prod/css.wasm`, {}, 8000);
    if (!res.ok) {
      throw new Error(`NEPSE css.wasm returned HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(buf, {
      imports: { imported_func: () => {} },
    });
    this.wasmExports = instance.exports as unknown as NepseWasmExports;
    return this.wasmExports;
  }

  private async getSalterAuth(forceRefresh = false): Promise<{
    token: string;
    salts: [number, number, number, number, number];
  }> {
    const now = Date.now();
    if (
      !forceRefresh &&
      this.cachedToken &&
      this.cachedSalts &&
      now - this.tokenObtainedAt < this.tokenTtlMs
    ) {
      return { token: this.cachedToken, salts: this.cachedSalts };
    }

    const [wasm, proveRes] = await Promise.all([
      this.ensureWasm(),
      this.fetchWithTimeout(`${NEPSE_BASE}/api/authenticate/prove`, {
        headers: {
          Accept: 'application/json',
          Referer: `${NEPSE_BASE}/live-market`,
        },
      }),
    ]);

    if (!proveRes.ok) {
      throw new Error(`NEPSE prove endpoint returned HTTP ${proveRes.status}`);
    }
    const prove = (await proveRes.json()) as NepseProveResponse;
    if (!prove?.accessToken) {
      throw new Error('NEPSE prove endpoint missing accessToken');
    }

    const salts: [number, number, number, number, number] = [
      prove.salt1,
      prove.salt2,
      prove.salt3,
      prove.salt4,
      prove.salt5,
    ];
    const decoded = decodeNepseSalterToken(prove.accessToken, salts, wasm);
    this.cachedToken = decoded;
    this.cachedSalts = salts;
    this.tokenObtainedAt = Date.now();
    return { token: decoded, salts };
  }

  private async getSalterToken(forceRefresh = false): Promise<string> {
    const auth = await this.getSalterAuth(forceRefresh);
    return auth.token;
  }

  private async fetchNepseJson<T>(apiPath: string, allowRetry = true): Promise<T> {
    const token = await this.getSalterToken(false);
    const res = await this.fetchWithTimeout(`${NEPSE_BASE}${apiPath}`, {
      headers: {
        Authorization: `Salter ${token}`,
        Accept: 'application/json',
        Referer: `${NEPSE_BASE}/live-market`,
      },
    });

    if ((res.status === 401 || res.status === 403) && allowRetry) {
      const freshToken = await this.getSalterToken(true);
      const retryRes = await this.fetchWithTimeout(`${NEPSE_BASE}${apiPath}`, {
        headers: {
          Authorization: `Salter ${freshToken}`,
          Accept: 'application/json',
          Referer: `${NEPSE_BASE}/live-market`,
        },
      });
      if (!retryRes.ok) {
        throw new Error(`NEPSE ${apiPath} returned HTTP ${retryRes.status}`);
      }
      return (await retryRes.json()) as T;
    }

    if (!res.ok) {
      throw new Error(`NEPSE ${apiPath} returned HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  private async postNepseJson<T>(
    apiPath: string,
    buildBody: (salts: [number, number, number, number, number]) => Record<string, unknown>,
    referer = `${NEPSE_BASE}/today-price`,
    allowRetry = true
  ): Promise<T> {
    const auth = await this.getSalterAuth(false);
    const res = await this.fetchWithTimeout(
      `${NEPSE_BASE}${apiPath}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Salter ${auth.token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Origin: NEPSE_BASE,
          Referer: referer,
        },
        body: JSON.stringify(buildBody(auth.salts)),
      },
      12_000
    );

    if ((res.status === 401 || res.status === 403) && allowRetry) {
      const fresh = await this.getSalterAuth(true);
      const retryRes = await this.fetchWithTimeout(
        `${NEPSE_BASE}${apiPath}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Salter ${fresh.token}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Origin: NEPSE_BASE,
            Referer: referer,
          },
          body: JSON.stringify(buildBody(fresh.salts)),
        },
        12_000
      );
      if (!retryRes.ok) {
        throw new Error(`NEPSE POST ${apiPath} returned HTTP ${retryRes.status}`);
      }
      return (await retryRes.json()) as T;
    }

    if (!res.ok) {
      throw new Error(`NEPSE POST ${apiPath} returned HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  public async fetchOfficialTodayPrice(
    businessDate?: string,
    store?: MarketStore
  ): Promise<OfficialTodayPriceResult> {
    const openInfo = await this.fetchNepseJson<{ isOpen?: string; asOf?: string; id?: number }>(
      '/api/nots/nepse-data/market-open'
    );
    const rawOpen = String(openInfo?.isOpen || '').trim().toUpperCase();
    const marketStatus: 'OPEN' | 'CLOSE' | 'PRE_OPEN' | 'UNKNOWN' =
      rawOpen === 'OPEN'
        ? 'OPEN'
        : rawOpen === 'CLOSE'
          ? 'CLOSE'
          : rawOpen.includes('PRE')
            ? 'PRE_OPEN'
            : 'UNKNOWN';
    const nepseAsOf = openInfo?.asOf ? String(openInfo.asOf) : null;
    const defaultDate =
      businessDate && /^\d{4}-\d{2}-\d{2}$/.test(businessDate)
        ? businessDate
        : nepseAsOf && /^\d{4}-\d{2}-\d{2}/.test(nepseAsOf)
          ? nepseAsOf.slice(0, 10)
          : getNepalTodayStr();

    const dummyId = typeof openInfo?.id === 'number' ? openInfo.id : 0;
    const dateParam =
      businessDate && /^\d{4}-\d{2}-\d{2}$/.test(businessDate)
        ? `&businessDate=${encodeURIComponent(businessDate)}`
        : '';

    const allRecords: NepseTodayPriceRecord[] = [];
    let page = 0;
    let totalPages = 1;
    let totalElements = 0;

    while (page < totalPages && page < 5) {
      const resPage = await this.postNepseJson<{
        content?: NepseTodayPriceRecord[];
        totalPages?: number;
        totalElements?: number;
      }>(
        `/api/nots/nepse-data/today-price?page=${page}&size=500${dateParam}`,
        (salts) => ({
          id: computeNepsePostId(dummyId, salts, getNepalDayOfMonth()),
        }),
        `${NEPSE_BASE}/today-price`
      );
      const chunk = Array.isArray(resPage?.content) ? resPage.content : [];
      allRecords.push(...chunk);
      if (typeof resPage?.totalPages === 'number' && resPage.totalPages > 0) {
        totalPages = resPage.totalPages;
      }
      if (typeof resPage?.totalElements === 'number') {
        totalElements = resPage.totalElements;
      }
      if (chunk.length === 0) break;
      page++;
    }

    const normalized = normalizeNepseTodayPriceRows(allRecords, defaultDate, store);
    if (normalized.rows.length === 0) {
      return {
        status: 'no_data',
        date: defaultDate,
        marketStatus,
        asOf: nepseAsOf,
        rows: [],
        reason: `Official NEPSE /today-price returned 0 rows for ${defaultDate} (status: ${marketStatus}).`,
      };
    }

    return {
      status: 'ok',
      date: normalized.date,
      marketStatus,
      asOf: nepseAsOf,
      totalElements: totalElements || normalized.rows.length,
      rows: normalized.rows,
    };
  }

  public async fetchOfficialLiveSnapshot(): Promise<RawLiveMarketFetchResult> {
    const started = Date.now();
    const limitations: string[] = [
      'Official NEPSE public feed exposes aggregated LTP, open, high, low, cumulative volume/turnover, transaction counts, and last trade size — Level-2 order book bid/ask depth and intraday broker buyer/seller identities are not publicly available.',
    ];

    const [openInfo, livesRaw, txRaw, turnRaw, indexRaw, subIdxRaw, sectorwiseRaw, summaryRaw] =
      await Promise.all([
        this.fetchNepseJson<{ isOpen?: string; asOf?: string }>('/api/nots/nepse-data/market-open'),
        this.fetchNepseJson<Array<Record<string, unknown>>>('/api/nots/lives-market'),
        this.fetchNepseJson<Array<{ symbol?: string; totalTrades?: number; lastTradedPrice?: number; securityName?: string; securityId?: number }>>(
          '/api/nots/top-ten/transaction'
        ).catch(() => []),
        this.fetchNepseJson<Array<{ symbol?: string; turnover?: number; closingPrice?: number; securityName?: string; securityId?: number }>>(
          '/api/nots/top-ten/turnover'
        ).catch(() => []),
        this.fetchNepseJson<Array<Record<string, unknown>>>('/api/nots/nepse-index').catch(() => []),
        this.fetchNepseJson<Array<Record<string, unknown>>>('/api/nots').catch(() => []),
        this.fetchNepseJson<Array<Record<string, unknown>>>('/api/nots/sectorwise').catch(() => []),
        this.fetchNepseJson<Array<{ detail?: string; value?: number }>>(
          '/api/nots/market-summary'
        ).catch(() => []),
      ]);

    const txBySymbol = new Map<string, number>();
    for (const item of Array.isArray(txRaw) ? txRaw : []) {
      const sym = String(item?.symbol || '').trim().toUpperCase();
      const trades = cleanNum(item?.totalTrades);
      if (sym && trades !== null) {
        txBySymbol.set(sym, Math.round(trades));
      }
    }

    const stocks: LiveStockRaw[] = [];
    for (const row of Array.isArray(livesRaw) ? livesRaw : []) {
      const symbol = String(row.symbol || '').trim().toUpperCase();
      if (!symbol) continue;
      const companyName = String(row.securityName || symbol).trim();
      const ltp = cleanNum(row.lastTradedPrice) ?? cleanNum(row.previousClose) ?? 0;
      const prevClose = cleanNum(row.previousClose) ?? ltp;
      const absChange = Number((ltp - prevClose).toFixed(2));
      const changePct =
        cleanNum(row.percentageChange) ??
        (prevClose > 0 ? Number((((ltp - prevClose) / prevClose) * 100).toFixed(2)) : 0);
      const volume = Math.round(cleanNum(row.totalTradeQuantity) ?? 0);
      const turnover = cleanNum(row.totalTradeValue) ?? 0;
      const vwap =
        cleanNum(row.averageTradedPrice) ??
        (volume > 0 && turnover > 0 ? Number((turnover / volume).toFixed(2)) : null);

      stocks.push({
        symbol,
        securityId: row.securityId ? String(row.securityId) : null,
        companyName,
        sector: getNepseSector(symbol, companyName),
        ltp,
        open: cleanNum(row.openPrice) ?? prevClose,
        high: cleanNum(row.highPrice) ?? ltp,
        low: cleanNum(row.lowPrice) ?? ltp,
        prevClose,
        absChange,
        changePct,
        volume,
        turnover,
        transactions: txBySymbol.get(symbol) ?? 0,
        lastTradedVolume: cleanNum(row.lastTradedVolume),
        vwap,
        lastUpdatedTime: row.lastUpdatedDateTime ? String(row.lastUpdatedDateTime) : null,
      });
    }

    let usedAfterHoursMerge = false;
    let usedOfficialTodayPrice = false;
    if (stocks.length === 0) {
      // After session close, NEPSE resets /api/nots/lives-market to [] while retaining
      // full EOD closing OHLC, volume, turnover, transactions, and VWAP on /api/nots/nepse-data/today-price.
      const officialEod = await this.fetchOfficialTodayPrice().catch(() => null);
      if (officialEod && officialEod.status === 'ok' && officialEod.rows.length > 0) {
        for (const r of officialEod.rows) {
          stocks.push({
            symbol: r.symbol,
            securityId: null,
            companyName: r.name || r.symbol,
            sector: getNepseSector(r.symbol, r.name || r.symbol),
            ltp: r.ltp || r.close,
            open: r.open,
            high: r.high,
            low: r.low,
            prevClose: r.prev_close,
            absChange: r.diff,
            changePct: r.diff_pct ?? 0,
            volume: r.volume,
            turnover: r.turnover,
            transactions: r.trans || txBySymbol.get(r.symbol) || 0,
            lastTradedVolume: null,
            vwap: r.vwap,
            lastUpdatedTime: openInfo?.asOf || officialEod.date,
          });
        }
        usedOfficialTodayPrice = true;
        limitations.push(
          'NEPSE intraday /lives-market closed; displaying official NEPSE /today-price closing OHLC, volume, turnover, VWAP, and transaction counts.'
        );
      } else {
        const turnMap = new Map<
          string,
          { turnover: number; closingPrice: number | null; securityName: string; securityId: string | null }
        >();
        for (const item of Array.isArray(turnRaw) ? turnRaw : []) {
          const sym = String(item?.symbol || '').trim().toUpperCase();
          if (!sym) continue;
          turnMap.set(sym, {
            turnover: cleanNum(item?.turnover) ?? 0,
            closingPrice: cleanNum(item?.closingPrice),
            securityName: String(item?.securityName || sym).trim(),
            securityId: item?.securityId ? String(item.securityId) : null,
          });
        }

        const ssParsed = await this.fetchWithTimeout(SHARESANSAR_LIVE_URL, {}, 8000)
          .then((r) => (r.ok ? r.text() : ''))
          .then((html) => (html ? evaluateShareSansarLiveHtml(html) : { stocks: [], subIndices: [], marketOpen: null }))
          .catch(() => ({ stocks: [] as LiveStockRaw[], subIndices: [], marketOpen: null }));

        const ssMap = new Map<string, LiveStockRaw>();
        for (const s of ssParsed.stocks) ssMap.set(s.symbol, s);

        const allSyms = new Set<string>([...ssMap.keys(), ...turnMap.keys(), ...txBySymbol.keys()]);
        for (const sym of allSyms) {
          const ssRow = ssMap.get(sym);
          const officialTurn = turnMap.get(sym);
          const ltp = officialTurn?.closingPrice ?? ssRow?.ltp ?? 0;
          if (ltp <= 0 && !ssRow && !officialTurn) continue;
          const companyName = officialTurn?.securityName || ssRow?.companyName || sym;
          const prevClose = ssRow?.prevClose ?? ltp;
          const absChange = ssRow ? ssRow.absChange : Number((ltp - prevClose).toFixed(2));
          const changePct =
            ssRow?.changePct ??
            (prevClose > 0 ? Number((((ltp - prevClose) / prevClose) * 100).toFixed(2)) : 0);
          const volume = ssRow?.volume ?? 0;
          const turnover = officialTurn?.turnover ?? ssRow?.turnover ?? 0;
          const vwap =
            volume > 0 && turnover > 0 ? Number((turnover / volume).toFixed(2)) : ssRow?.vwap ?? null;

          stocks.push({
            symbol: sym,
            securityId: officialTurn?.securityId ?? null,
            companyName,
            sector: getNepseSector(sym, companyName),
            ltp,
            open: ssRow?.open ?? prevClose,
            high: ssRow?.high ?? ltp,
            low: ssRow?.low ?? ltp,
            prevClose,
            absChange,
            changePct,
            volume,
            turnover,
            transactions: txBySymbol.get(sym) ?? 0,
            lastTradedVolume: null,
            vwap,
            lastUpdatedTime: openInfo?.asOf || null,
          });
        }
        if (stocks.length === 0) {
          throw new Error('Official NEPSE lives-market returned 0 rows');
        }
        usedAfterHoursMerge = true;
        limitations.push(
          'NEPSE /api/nots/lives-market reset after session close; official NEPSE indices, turnover, and transactions are merged with retained daily OHLC/volume.'
        );
      }
    }

    const parseIdx = (item: Record<string, unknown>): LiveIndexQuote | null => {
      const name = String(item.index || '').trim();
      const val = cleanNum(item.currentValue) ?? cleanNum(item.close);
      if (!name || val === null) return null;
      return {
        id: Number(item.id) || 0,
        name,
        currentValue: val,
        change: cleanNum(item.change) ?? 0,
        perChange: cleanNum(item.perChange) ?? 0,
        high: cleanNum(item.high),
        low: cleanNum(item.low),
        previousClose: cleanNum(item.previousClose),
        fiftyTwoWeekHigh: cleanNum(item.fiftyTwoWeekHigh),
        fiftyTwoWeekLow: cleanNum(item.fiftyTwoWeekLow),
        generatedTime: item.generatedTime ? String(item.generatedTime) : null,
      };
    };

    const parsedIndices = (Array.isArray(indexRaw) ? indexRaw : [])
      .map(parseIdx)
      .filter((x): x is LiveIndexQuote => Boolean(x));

    const findIdx = (needle: string) =>
      parsedIndices.find((x) => x.name.toLowerCase() === needle.toLowerCase()) ?? null;

    const subIndices = (Array.isArray(subIdxRaw) ? subIdxRaw : [])
      .map(parseIdx)
      .filter((x): x is LiveIndexQuote => Boolean(x));

    const sectorSummary = (Array.isArray(sectorwiseRaw) ? sectorwiseRaw : [])
      .map((s) => ({
        sectorName: String(s.sectorName || '').trim(),
        turnover: cleanNum(s.turnOverValues) ?? 0,
        volume: Math.round(cleanNum(s.turnOverVolume) ?? 0),
        transactions: Math.round(cleanNum(s.totalTransaction) ?? 0),
      }))
      .filter((s) => s.sectorName && s.turnover > 0);

    const findSummaryVal = (substr: string): number | null => {
      const hit = (Array.isArray(summaryRaw) ? summaryRaw : []).find((x) =>
        String(x.detail || '').toLowerCase().includes(substr)
      );
      return hit ? cleanNum(hit.value) : null;
    };

    const rawOpen = String(openInfo?.isOpen || '').trim().toUpperCase();
    const marketStatus: RawLiveMarketFetchResult['marketStatus'] =
      rawOpen === 'OPEN'
        ? 'OPEN'
        : rawOpen === 'CLOSE'
          ? 'CLOSE'
          : rawOpen.includes('PRE')
            ? 'PRE_OPEN'
            : 'UNKNOWN';

    const nepseAsOf = openInfo?.asOf ? String(openInfo.asOf) : null;
    const tradingDate =
      nepseAsOf && /^\d{4}-\d{2}-\d{2}/.test(nepseAsOf)
        ? nepseAsOf.slice(0, 10)
        : getNepalTodayStr();

    return {
      tradingDate,
      observedAt: new Date().toISOString(),
      nepseAsOf,
      marketStatus,
      dataMode: marketStatus === 'OPEN' ? 'LIVE' : 'MARKET_CLOSED',
      sourceName: usedOfficialTodayPrice
        ? 'Official NEPSE (/api/nots/nepse-data/today-price)'
        : usedAfterHoursMerge
          ? 'Official NEPSE Indices + Turnover + Retained OHLC'
          : 'Official NEPSE (/api/nots/lives-market)',
      latencyMs: Date.now() - started,
      nepseIndex: findIdx('NEPSE Index'),
      sensitiveIndex: findIdx('Sensitive Index'),
      floatIndex: findIdx('Float Index'),
      sensitiveFloatIndex: findIdx('Sensitive Float Index'),
      subIndices,
      sectorSummary,
      marketSummary: {
        totalTurnover: findSummaryVal('turnover'),
        totalVolume: findSummaryVal('traded shares'),
        totalTransactions: findSummaryVal('transactions'),
        totalScripsTraded: findSummaryVal('scrips'),
      },
      stocks,
      limitations,
    };
  }

  public async fetchFallbackLiveSnapshot(): Promise<RawLiveMarketFetchResult> {
    const started = Date.now();
    try {
      const res = await this.fetchWithTimeout(SHARESANSAR_LIVE_URL, {}, 9000);
      if (!res.ok) throw new Error(`ShareSansar live-trading returned HTTP ${res.status}`);
      const html = await res.text();
      const parsed = evaluateShareSansarLiveHtml(html);
      if (parsed.stocks.length === 0) {
        throw new Error('ShareSansar live-trading returned 0 stock rows');
      }
      const totalVolume = parsed.stocks.reduce((a, b) => a + b.volume, 0);
      const totalTurnover = parsed.stocks.reduce((a, b) => a + b.turnover, 0);
      const nepseIdx =
        parsed.subIndices.find((s) => s.name.toLowerCase().includes('nepse index')) ?? null;
      return {
        tradingDate: getNepalTodayStr(),
        observedAt: new Date().toISOString(),
        nepseAsOf: null,
        marketStatus: parsed.marketOpen === true ? 'OPEN' : parsed.marketOpen === false ? 'CLOSE' : 'UNKNOWN',
        dataMode: parsed.marketOpen === true ? 'DELAYED' : 'MARKET_CLOSED',
        sourceName: 'ShareSansar Live Fallback (/live-trading)',
        latencyMs: Date.now() - started,
        nepseIndex: nepseIdx,
        sensitiveIndex: null,
        floatIndex: null,
        sensitiveFloatIndex: null,
        subIndices: parsed.subIndices,
        sectorSummary: [],
        marketSummary: {
          totalTurnover,
          totalVolume,
          totalTransactions: null,
          totalScripsTraded: parsed.stocks.filter((s) => s.volume > 0).length,
        },
        stocks: parsed.stocks,
        limitations: [
          'Fallback source active: ShareSansar /live-trading does not provide per-stock turnover or transaction counts directly; turnover is approximated via volume × intraday typical price.',
        ],
      };
    } catch (ssErr) {
      const res = await this.fetchWithTimeout(MEROLAGANI_LIVE_URL, {}, 9000);
      if (!res.ok) {
        throw new Error(
          `Both ShareSansar (${ssErr instanceof Error ? ssErr.message : 'err'}) and Merolagani (HTTP ${res.status}) failed`
        );
      }
      const html = await res.text();
      const parsed = evaluateMerolaganiLiveHtml(html);
      if (parsed.stocks.length === 0) {
        throw new Error('Merolagani LatestMarket returned 0 stock rows');
      }
      const totalVolume = parsed.stocks.reduce((a, b) => a + b.volume, 0);
      const totalTurnover = parsed.stocks.reduce((a, b) => a + b.turnover, 0);
      return {
        tradingDate: parsed.asOfText ? parsed.asOfText.slice(0, 10) : getNepalTodayStr(),
        observedAt: new Date().toISOString(),
        nepseAsOf: parsed.asOfText,
        marketStatus: 'UNKNOWN',
        dataMode: 'DELAYED',
        sourceName: 'Merolagani Fallback (/LatestMarket.aspx)',
        latencyMs: Date.now() - started,
        nepseIndex: null,
        sensitiveIndex: null,
        floatIndex: null,
        sensitiveFloatIndex: null,
        subIndices: [],
        sectorSummary: [],
        marketSummary: {
          totalTurnover,
          totalVolume,
          totalTransactions: null,
          totalScripsTraded: parsed.stocks.filter((s) => s.volume > 0).length,
        },
        stocks: parsed.stocks,
        limitations: [
          'Fallback source active: Merolagani LatestMarket does not report sub-indices or per-stock transaction counts.',
        ],
      };
    }
  }

  public async fetchLiveMarket(): Promise<RawLiveMarketFetchResult> {
    try {
      return await this.fetchOfficialLiveSnapshot();
    } catch (nepseErr) {
      const fallback = await this.fetchFallbackLiveSnapshot();
      fallback.limitations.unshift(
        `Official NEPSE endpoint unavailable (${nepseErr instanceof Error ? nepseErr.message : 'network error'}); using verified backup portal.`
      );
      return fallback;
    }
  }

  /**
   * Fetches genuine Level-2 bid/ask order book depth from NEPSE when securityId
   * is available and market depth is exposed by NEPSE. Never fabricates orders.
   */
  public async fetchOfficialMarketDepth(
    symbol: string,
    securityId: string | null | undefined
  ): Promise<import('../../src/types/liveMarket.ts').OrderBookDepthSnapshot> {
    const cleanSymbol = symbol.trim().toUpperCase();
    const observedAt = new Date().toISOString();
    const emptySnapshot = (reason: string): import('../../src/types/liveMarket.ts').OrderBookDepthSnapshot => ({
      symbol: cleanSymbol,
      securityId: securityId ? String(securityId) : null,
      observedAt,
      available: false,
      source: 'Official NEPSE (/api/nots/nepse-data/marketdepth)',
      reason,
      totalBuyQty: 0,
      totalSellQty: 0,
      bidAskRatio: null,
      imbalancePct: null,
      pressureLabel: 'Unavailable',
      bestBid: null,
      bestAsk: null,
      spreadNpr: null,
      spreadPct: null,
      bids: [],
      asks: [],
    });

    if (!securityId || !/^\d+$/.test(String(securityId))) {
      return emptySnapshot(
        'Numeric NEPSE securityId is unavailable in the active snapshot (market closed or fallback feed active).'
      );
    }

    try {
      const raw = await this.fetchNepseJson<Record<string, unknown>>(
        `/api/nots/nepse-data/marketdepth/${encodeURIComponent(String(securityId))}`
      );
      const depthContainer =
        (raw?.marketDepth as Record<string, unknown> | undefined) ?? raw;
      const buyListRaw = Array.isArray(depthContainer?.buyMarketDepthList)
        ? depthContainer.buyMarketDepthList
        : Array.isArray(raw?.buyDepth)
          ? raw.buyDepth
          : [];
      const sellListRaw = Array.isArray(depthContainer?.sellMarketDepthList)
        ? depthContainer.sellMarketDepthList
        : Array.isArray(raw?.sellDepth)
          ? raw.sellDepth
          : [];

      const parseLevels = (arr: unknown[]) =>
        arr
          .map((item) => {
            const rec = item as Record<string, unknown>;
            const price =
              cleanNum(rec.orderBookOpenPrice) ??
              cleanNum(rec.price) ??
              cleanNum(rec.buyPrice) ??
              cleanNum(rec.sellPrice) ??
              0;
            const quantity = Math.round(cleanNum(rec.quantity) ?? cleanNum(rec.qty) ?? 0);
            const orders = Math.round(cleanNum(rec.orderCount) ?? cleanNum(rec.orders) ?? 0);
            return { price, quantity, orders };
          })
          .filter((l) => l.price > 0 && l.quantity > 0);

      const bids = parseLevels(buyListRaw).sort((a, b) => b.price - a.price).slice(0, 10);
      const asks = parseLevels(sellListRaw).sort((a, b) => a.price - b.price).slice(0, 10);

      const totalBuyQty =
        Math.round(cleanNum(raw?.totalBuyQty) ?? 0) ||
        bids.reduce((sum, l) => sum + l.quantity, 0);
      const totalSellQty =
        Math.round(cleanNum(raw?.totalSellQty) ?? 0) ||
        asks.reduce((sum, l) => sum + l.quantity, 0);

      if (bids.length === 0 && asks.length === 0 && totalBuyQty === 0 && totalSellQty === 0) {
        return emptySnapshot(
          'NEPSE market depth returned no active resting buy/sell orders (session closed or depth book empty).'
        );
      }

      const bestBid = bids[0]?.price ?? null;
      const bestAsk = asks[0]?.price ?? null;
      const spreadNpr =
        bestBid !== null && bestAsk !== null && bestAsk >= bestBid
          ? round2(bestAsk - bestBid)
          : null;
      const mid = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
      const spreadPct =
        spreadNpr !== null && mid && mid > 0 ? round2((spreadNpr / mid) * 100) : null;
      const totalDepth = totalBuyQty + totalSellQty;
      const imbalancePct =
        totalDepth > 0 ? round2(((totalBuyQty - totalSellQty) / totalDepth) * 100) : null;
      const bidAskRatio =
        totalSellQty > 0 ? round2(totalBuyQty / totalSellQty) : totalBuyQty > 0 ? 10 : null;
      const pressureLabel: 'Bid-Heavy' | 'Balanced' | 'Ask-Heavy' | 'Unavailable' =
        imbalancePct === null
          ? 'Unavailable'
          : imbalancePct >= 15
            ? 'Bid-Heavy'
            : imbalancePct <= -15
              ? 'Ask-Heavy'
              : 'Balanced';

      return {
        symbol: cleanSymbol,
        securityId: String(securityId),
        observedAt,
        available: true,
        source: 'Official NEPSE (/api/nots/nepse-data/marketdepth)',
        reason: null,
        totalBuyQty,
        totalSellQty,
        bidAskRatio,
        imbalancePct,
        pressureLabel,
        bestBid,
        bestAsk,
        spreadNpr,
        spreadPct,
        bids,
        asks,
      };
    } catch (err) {
      return emptySnapshot(
        `Official NEPSE market depth unavailable (${err instanceof Error ? err.message : 'endpoint error'}).`
      );
    }
  }
}
