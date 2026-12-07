import * as cheerio from 'cheerio';
import type { FloorSheetSessionFile } from '../../src/types/floorSheet.ts';
import {
  computeNepsePostId,
  decodeNepseSalterToken,
} from '../live/nepseLiveClient.ts';
import {
  isValidFloorSheetDate,
  normalizeAndValidateFloorSheetRows,
  type RawFloorSheetInputRow,
} from './floorSheetStore.ts';

const NEPSE_BASE = 'https://nepalstock.com.np';
const SHARESANSAR_FLOORSHEET_URL = 'https://www.sharesansar.com/floorsheet';
const MEROLAGANI_FLOORSHEET_URL = 'https://merolagani.com/Floorsheet.aspx';
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface NepseWasmExports {
  cdx: (s1: number, s2: number, s3: number, s4: number, s5: number) => number;
  rdx: (s1: number, s2: number, s3: number, s4: number, s5: number) => number;
  bdx: (s1: number, s2: number, s3: number, s4: number, s5: number) => number;
  ndx: (s1: number, s2: number, s3: number, s4: number, s5: number) => number;
  mdx: (s1: number, s2: number, s3: number, s4: number, s5: number) => number;
}

interface NepseProveResponse {
  salt1: number;
  salt2: number;
  salt3: number;
  salt4: number;
  salt5: number;
  accessToken: string;
}

export type FloorSheetFetchResult =
  | {
      status: 'ok';
      session: FloorSheetSessionFile;
      rawRecords: unknown[];
      marketStatus: string;
      attempts: number;
    }
  | {
      status: 'no_data';
      date: string | null;
      marketStatus: string;
      reason: string;
      attempts: number;
    };

function getNepalDateInfo(now = new Date()): {
  dateStr: string;
  dayOfMonth: number;
  weekday: string;
  minutesOfDay: number;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const dateStr = `${map.year}-${map.month}-${map.day}`;
  const dayOfMonth = Number(map.day) || now.getUTCDate();
  const hh = Number(map.hour || '0') % 24;
  const mm = Number(map.minute || '0');
  return {
    dateStr,
    dayOfMonth,
    weekday: map.weekday || '',
    minutesOfDay: hh * 60 + mm,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: { timeoutMs?: number; maxRetries?: number; fetchImpl?: typeof fetch } = {}
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxRetries = options.maxRetries ?? 3;
  const fetchImpl = options.fetchImpl ?? fetch;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        ...init,
        headers: {
          'User-Agent': USER_AGENT,
          ...(init.headers || {}),
        },
        signal: controller.signal,
      });

      if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
        if (attempt < maxRetries) {
          const retryAfter = Number(res.headers.get('retry-after') || '0');
          const waitMs =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(15_000, retryAfter * 1000)
              : Math.min(8000, 750 * Math.pow(2, attempt));
          await sleep(waitMs);
          continue;
        }
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries) {
        await sleep(Math.min(8000, 700 * Math.pow(2, attempt)));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Floor sheet request failed after retries.');
}

function extractCookies(res: Response): string {
  const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === 'function') {
    const raw = anyHeaders.getSetCookie();
    if (raw.length > 0) return raw.map((c) => c.split(';')[0]).join('; ');
  }
  const single = res.headers.get('set-cookie');
  if (!single) return '';
  return single
    .split(/,(?=\s*[^;=]+=[^;]+)/)
    .map((c) => c.split(';')[0].trim())
    .join('; ');
}

export function parseShareSansarFloorSheetHtml(
  html: string,
  fallbackDate?: string
): { tradingDate: string | null; rows: RawFloorSheetInputRow[] } {
  const $ = cheerio.load(html);
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();
  const dateMatch =
    $('#fromdate').attr('value') ||
    $('input[name="date"]').attr('value') ||
    bodyText.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] ||
    fallbackDate ||
    null;

  const tradingDate = dateMatch && isValidFloorSheetDate(dateMatch.trim()) ? dateMatch.trim() : null;
  const table = $('#headFixed').length ? $('#headFixed') : $('table').first();
  if (!table.length) return { tradingDate, rows: [] };

  const headers: string[] = [];
  table
    .find('thead tr')
    .last()
    .find('th')
    .each((_i, el) => {
      headers.push($(el).text().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
    });

  const findCol = (candidates: string[]): number => {
    for (const c of candidates) {
      const idx = headers.indexOf(c);
      if (idx !== -1) return idx;
    }
    for (const c of candidates) {
      const idx = headers.findIndex((h) => h.includes(c));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const cContract = findCol(['contract no', 'contract id', 'transact no']);
  const cSym = findCol(['symbol', 'stock symbol']);
  const cBuyer = findCol(['buyer', 'buyer broker']);
  const cSeller = findCol(['seller', 'seller broker']);
  const cQty = findCol(['quantity', 'qty']);
  const cRate = findCol(['rate', 'price']);
  const cAmt = findCol(['amount']);

  if (cSym === -1 || cBuyer === -1 || cSeller === -1 || cQty === -1 || cRate === -1) {
    return { tradingDate, rows: [] };
  }

  const rows: RawFloorSheetInputRow[] = [];
  table.find('tbody tr').each((_i, tr) => {
    const tds = $(tr).find('td');
    if (tds.length < 5) return;
    const text = (idx: number) => (idx >= 0 && idx < tds.length ? $(tds[idx]).text().trim() : '');
    const sym = text(cSym).toUpperCase();
    if (!sym || sym.includes('NO RECORD') || sym.includes('TOTAL')) return;
    rows.push({
      contractId: cContract >= 0 ? text(cContract) : undefined,
      symbol: sym,
      buyerBrokerId: text(cBuyer),
      sellerBrokerId: text(cSeller),
      quantity: text(cQty),
      rate: text(cRate),
      amount: cAmt >= 0 ? text(cAmt) : undefined,
      tradingDate: tradingDate ?? undefined,
    });
  });

  return { tradingDate, rows };
}

export function parseMeroLaganiFloorSheetHtml(
  html: string,
  fallbackDate?: string
): {
  tradingDate: string | null;
  asOfText: string | null;
  totalPages: number;
  totalRecords: number | null;
  rows: RawFloorSheetInputRow[];
} {
  const $ = cheerio.load(html);
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();
  const asOfMatch = bodyText.match(/As of\s*:?\s*(20\d{2})[\/-](\d{2})[\/-](\d{2})(?:\s+(\d{2}:\d{2}:\d{2}))?/i);
  const extractedDate = asOfMatch
    ? `${asOfMatch[1]}-${asOfMatch[2]}-${asOfMatch[3]}`
    : bodyText.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || fallbackDate || null;
  const tradingDate =
    extractedDate && isValidFloorSheetDate(extractedDate.trim()) ? extractedDate.trim() : null;
  const asOfText = asOfMatch ? asOfMatch[0] : null;

  const pagerText =
    $('#ctl00_ContentPlaceHolder1_PagerControl1_litRecords').text() ||
    bodyText;
  const pagesMatch = pagerText.match(/Total pages:\s*(\d+)/i);
  const recordsMatch = pagerText.match(/of\s+([\d,]+)\s+records/i);
  const totalPages = Math.max(1, Number(pagesMatch?.[1] || '1') || 1);
  const totalRecords = recordsMatch ? Number(recordsMatch[1].replace(/,/g, '')) || null : null;

  const table = $('table.table').first().length ? $('table.table').first() : $('table').first();
  if (!table.length) {
    return { tradingDate, asOfText, totalPages, totalRecords, rows: [] };
  }

  const headers: string[] = [];
  table
    .find('thead tr')
    .last()
    .find('th')
    .each((_i, el) => {
      headers.push($(el).text().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
    });

  const findCol = (candidates: string[]): number => {
    for (const c of candidates) {
      const idx = headers.indexOf(c);
      if (idx !== -1) return idx;
    }
    for (const c of candidates) {
      const idx = headers.findIndex((h) => h.includes(c));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const cContract = findCol(['transact no', 'contract no', 'contract id']);
  const cSym = findCol(['symbol', 'stock symbol']);
  const cBuyer = findCol(['buyer', 'buyer broker']);
  const cSeller = findCol(['seller', 'seller broker']);
  const cQty = findCol(['quantity', 'qty']);
  const cRate = findCol(['rate', 'price']);
  const cAmt = findCol(['amount']);

  if (cSym === -1 || cBuyer === -1 || cSeller === -1 || cQty === -1 || cRate === -1) {
    return { tradingDate, asOfText, totalPages, totalRecords, rows: [] };
  }

  const rows: RawFloorSheetInputRow[] = [];
  table.find('tbody tr').each((_i, tr) => {
    const tds = $(tr).find('td');
    if (tds.length < 5) return;
    const text = (idx: number) => (idx >= 0 && idx < tds.length ? $(tds[idx]).text().trim() : '');
    const sym = text(cSym).toUpperCase();
    if (!sym || sym.includes('NO RECORD') || sym.includes('TOTAL')) return;
    rows.push({
      contractId: cContract >= 0 ? text(cContract) : undefined,
      symbol: sym,
      buyerBrokerId: text(cBuyer),
      sellerBrokerId: text(cSeller),
      quantity: text(cQty),
      rate: text(cRate),
      amount: cAmt >= 0 ? text(cAmt) : undefined,
      tradingDate: tradingDate ?? undefined,
    });
  });

  return { tradingDate, asOfText, totalPages, totalRecords, rows };
}

export class FloorSheetScraper {
  private wasmExports: NepseWasmExports | null = null;
  private cachedToken: string | null = null;
  private cachedSalts: [number, number, number, number, number] | null = null;
  private tokenObtainedAt = 0;

  private async ensureWasm(fetchImpl: typeof fetch): Promise<NepseWasmExports> {
    if (this.wasmExports) return this.wasmExports;
    const res = await fetchWithRetry(`${NEPSE_BASE}/assets/prod/css.wasm`, {}, { fetchImpl });
    if (!res.ok) throw new Error(`NEPSE css.wasm HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(buf, {
      imports: { imported_func: () => {} },
    });
    this.wasmExports = instance.exports as unknown as NepseWasmExports;
    return this.wasmExports;
  }

  private async getSalterAuth(
    fetchImpl: typeof fetch,
    forceRefresh = false
  ): Promise<{ token: string; salts: [number, number, number, number, number] }> {
    if (
      !forceRefresh &&
      this.cachedToken &&
      this.cachedSalts &&
      Date.now() - this.tokenObtainedAt < 45_000
    ) {
      return { token: this.cachedToken, salts: this.cachedSalts };
    }
    const [wasm, proveRes] = await Promise.all([
      this.ensureWasm(fetchImpl),
      fetchWithRetry(
        `${NEPSE_BASE}/api/authenticate/prove`,
        { headers: { Accept: 'application/json', Referer: `${NEPSE_BASE}/floor-sheet` } },
        { fetchImpl }
      ),
    ]);
    if (!proveRes.ok) {
      throw new Error(`NEPSE /api/authenticate/prove HTTP ${proveRes.status}`);
    }
    const prove = (await proveRes.json()) as NepseProveResponse;
    if (!prove?.accessToken) throw new Error('NEPSE prove missing accessToken');
    const salts: [number, number, number, number, number] = [
      prove.salt1,
      prove.salt2,
      prove.salt3,
      prove.salt4,
      prove.salt5,
    ];
    const token = decodeNepseSalterToken(prove.accessToken, salts, wasm);
    this.cachedToken = token;
    this.cachedSalts = salts;
    this.tokenObtainedAt = Date.now();
    return { token, salts };
  }

  private async fetchNepseJson<T>(
    apiPath: string,
    fetchImpl: typeof fetch,
    allowRetry = true
  ): Promise<T> {
    const auth = await this.getSalterAuth(fetchImpl, false);
    const res = await fetchWithRetry(
      `${NEPSE_BASE}${apiPath}`,
      {
        headers: {
          Authorization: `Salter ${auth.token}`,
          Accept: 'application/json',
          Referer: `${NEPSE_BASE}/floor-sheet`,
        },
      },
      { fetchImpl }
    );
    if ((res.status === 401 || res.status === 403) && allowRetry) {
      const fresh = await this.getSalterAuth(fetchImpl, true);
      const retry = await fetchWithRetry(
        `${NEPSE_BASE}${apiPath}`,
        {
          headers: {
            Authorization: `Salter ${fresh.token}`,
            Accept: 'application/json',
            Referer: `${NEPSE_BASE}/floor-sheet`,
          },
        },
        { fetchImpl }
      );
      if (!retry.ok) throw new Error(`NEPSE ${apiPath} HTTP ${retry.status}`);
      return (await retry.json()) as T;
    }
    if (!res.ok) throw new Error(`NEPSE ${apiPath} HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  private async postNepseJson<T>(
    apiPath: string,
    buildBody: (salts: [number, number, number, number, number]) => Record<string, unknown>,
    fetchImpl: typeof fetch,
    allowRetry = true
  ): Promise<T> {
    const auth = await this.getSalterAuth(fetchImpl, false);
    const res = await fetchWithRetry(
      `${NEPSE_BASE}${apiPath}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Salter ${auth.token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Origin: NEPSE_BASE,
          Referer: `${NEPSE_BASE}/floor-sheet`,
        },
        body: JSON.stringify(buildBody(auth.salts)),
      },
      { fetchImpl, timeoutMs: 20_000 }
    );
    if ((res.status === 401 || res.status === 403) && allowRetry) {
      const fresh = await this.getSalterAuth(fetchImpl, true);
      const retry = await fetchWithRetry(
        `${NEPSE_BASE}${apiPath}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Salter ${fresh.token}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Origin: NEPSE_BASE,
            Referer: `${NEPSE_BASE}/floor-sheet`,
          },
          body: JSON.stringify(buildBody(fresh.salts)),
        },
        { fetchImpl, timeoutMs: 20_000 }
      );
      if (!retry.ok) throw new Error(`NEPSE POST ${apiPath} HTTP ${retry.status}`);
      return (await retry.json()) as T;
    }
    if (!res.ok) throw new Error(`NEPSE POST ${apiPath} HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  public async fetchOfficialFloorSheet(options?: {
    businessDate?: string;
    maxPages?: number;
    fetchImpl?: typeof fetch;
  }): Promise<FloorSheetFetchResult> {
    const fetchImpl = options?.fetchImpl ?? fetch;
    const maxPages = Math.max(1, Math.min(500, options?.maxPages ?? 350));
    let attempts = 1;

    const openInfo = await this.fetchNepseJson<{ isOpen?: string; asOf?: string; id?: number }>(
      '/api/nots/nepse-data/market-open',
      fetchImpl
    );

    const nepseAsOf = openInfo?.asOf ? String(openInfo.asOf) : null;
    const marketStatus = String(openInfo?.isOpen || 'UNKNOWN').toUpperCase();
    const { dateStr: nptToday, dayOfMonth } = getNepalDateInfo();
    const resolvedDate =
      options?.businessDate && isValidFloorSheetDate(options.businessDate)
        ? options.businessDate
        : nepseAsOf && isValidFloorSheetDate(nepseAsOf.slice(0, 10))
          ? nepseAsOf.slice(0, 10)
          : nptToday;

    if (marketStatus === 'OPEN' || marketStatus === 'PRE_OPEN') {
      return {
        status: 'no_data',
        date: resolvedDate,
        marketStatus,
        reason: `NEPSE market is currently ${marketStatus} (${resolvedDate}). Floor sheet download is only enabled after market CLOSE with unmasked broker IDs.`,
        attempts,
      };
    }

    const dummyId = typeof openInfo?.id === 'number' ? openInfo.id : 0;
    const rawRecords: RawFloorSheetInputRow[] = [];
    const seenContractKeys = new Set<string>();
    let page = 0;
    let totalPages = 1;

    while (page < totalPages && page < maxPages) {
      attempts++;
      const payload = await this.postNepseJson<{
        floorsheets?: {
          content?: RawFloorSheetInputRow[];
          totalPages?: number;
          totalElements?: number;
        };
        content?: RawFloorSheetInputRow[];
        totalPages?: number;
      }>(
        `/api/nots/nepse-data/floorsheet?page=${page}&size=500&sort=contractId,desc`,
        (salts) => ({
          id: computeNepsePostId(dummyId, salts, dayOfMonth, 'floorsheet'),
        }),
        fetchImpl
      );

      const fsContainer = payload?.floorsheets ?? payload;
      const chunk = Array.isArray(fsContainer?.content) ? fsContainer.content : [];
      if (typeof fsContainer?.totalPages === 'number' && fsContainer.totalPages > 0) {
        totalPages = fsContainer.totalPages;
      }

      if (chunk.length === 0) break;

      for (const item of chunk) {
        const key = String(item.contractId ?? item.id ?? '');
        if (key && seenContractKeys.has(key)) continue;
        if (key) seenContractKeys.add(key);
        rawRecords.push(item);
      }

      page++;
      // Small cooperative delay between pages to respect NEPSE rate limits
      if (page < totalPages && page % 10 === 0) {
        await sleep(120);
      }
    }

    if (rawRecords.length === 0) {
      return {
        status: 'no_data',
        date: resolvedDate,
        marketStatus,
        reason: `Official NEPSE /floorsheet returned 0 contracts for ${resolvedDate}.`,
        attempts,
      };
    }

    const firstBizDate = rawRecords.find(
      (r) =>
        typeof r.businessDate === 'string' &&
        isValidFloorSheetDate(String(r.businessDate).slice(0, 10))
    )?.businessDate;
    const actualFeedDate = firstBizDate ? String(firstBizDate).slice(0, 10) : resolvedDate;
    if (
      options?.businessDate &&
      isValidFloorSheetDate(options.businessDate) &&
      actualFeedDate !== options.businessDate
    ) {
      return {
        status: 'no_data',
        date: actualFeedDate,
        marketStatus,
        reason: `Official NEPSE /floorsheet currently serves ${actualFeedDate}, not requested ${options.businessDate}.`,
        attempts,
      };
    }

    const session = normalizeAndValidateFloorSheetRows(rawRecords, {
      tradingDate: actualFeedDate,
      source: 'NEPSE Official',
      sourceUrl: `${NEPSE_BASE}/floor-sheet`,
    });

    if (session.contracts.length === 0) {
      const hasMaskedBrokers = rawRecords.some(
        (r) =>
          (r.buyerBrokerId == null && r.buyerMemberId == null && r.buyer == null) ||
          (r.sellerBrokerId == null && r.sellerMemberId == null && r.seller == null)
      );
      return {
        status: 'no_data',
        date: actualFeedDate,
        marketStatus,
        reason: hasMaskedBrokers
          ? `Official NEPSE /floorsheet returned ${rawRecords.length} rows with broker IDs masked (marketStatus=${marketStatus}); waiting for post-close broker reveal (~3:10 PM NPT) or fallback.`
          : `Official NEPSE /floorsheet returned ${rawRecords.length} rows, none valid.`,
        attempts,
      };
    }

    return {
      status: 'ok',
      session,
      rawRecords,
      marketStatus,
      attempts,
    };
  }

  public async fetchMeroLaganiFloorSheetFallback(options?: {
    businessDate?: string;
    maxPages?: number;
    fetchImpl?: typeof fetch;
  }): Promise<FloorSheetFetchResult> {
    const fetchImpl = options?.fetchImpl ?? fetch;
    const maxPages = Math.max(1, Math.min(300, options?.maxPages ?? 200));
    let attempts = 1;

    const firstRes = await fetchWithRetry(
      MEROLAGANI_FLOORSHEET_URL,
      { headers: { Accept: 'text/html,application/xhtml+xml' } },
      { fetchImpl, timeoutMs: 20_000 }
    );
    if (!firstRes.ok) {
      throw new Error(`MeroLagani /Floorsheet.aspx HTTP ${firstRes.status}`);
    }
    const cookies = extractCookies(firstRes);
    const html1 = await firstRes.text();
    const firstParsed = parseMeroLaganiFloorSheetHtml(html1, options?.businessDate);

    if (!firstParsed.tradingDate || firstParsed.rows.length === 0) {
      return {
        status: 'no_data',
        date: firstParsed.tradingDate ?? options?.businessDate ?? null,
        marketStatus: 'UNKNOWN',
        reason: 'MeroLagani /Floorsheet.aspx returned 0 rows.',
        attempts,
      };
    }

    if (
      options?.businessDate &&
      isValidFloorSheetDate(options.businessDate) &&
      firstParsed.tradingDate !== options.businessDate
    ) {
      return {
        status: 'no_data',
        date: firstParsed.tradingDate,
        marketStatus: 'CLOSE',
        reason: `MeroLagani /Floorsheet.aspx serves ${firstParsed.tradingDate}, not requested ${options.businessDate}.`,
        attempts,
      };
    }

    const $form = cheerio.load(html1);
    const baseFields: Array<[string, string]> = [];
    $form('input').each((_i, el) => {
      const name = $form(el).attr('name');
      const type = ($form(el).attr('type') || '').toLowerCase();
      if (!name || type === 'submit' || type === 'button' || type === 'image') return;
      baseFields.push([name, $form(el).attr('value') || '']);
    });

    const rawRows: RawFloorSheetInputRow[] = [];
    const seenIds = new Set<string>();
    const addRows = (rows: RawFloorSheetInputRow[]) => {
      for (const r of rows) {
        const key = String(r.contractId ?? '');
        if (key && seenIds.has(key)) continue;
        if (key) seenIds.add(key);
        rawRows.push(r);
      }
    };
    addRows(firstParsed.rows);

    const targetPages = Math.min(firstParsed.totalPages, maxPages);
    const hasPagingToken = baseFields.some(([k]) => k.includes('__VIEWSTATE'));

    if (targetPages > 1 && hasPagingToken) {
      const batchSize = 4;
      for (let startPage = 2; startPage <= targetPages; startPage += batchSize) {
        const pageNums: number[] = [];
        for (let p = startPage; p < startPage + batchSize && p <= targetPages; p++) {
          pageNums.push(p);
        }
        const batchResults = await Promise.all(
          pageNums.map(async (pageNum) => {
            attempts++;
            const params = new URLSearchParams();
            for (const [k, v] of baseFields) {
              params.set(k, v);
            }
            params.set('ctl00$ContentPlaceHolder1$PagerControl1$hdnCurrentPage', String(pageNum));
            params.set('ctl00$ContentPlaceHolder1$PagerControl1$btnPaging', '');

            const pageRes = await fetchWithRetry(
              MEROLAGANI_FLOORSHEET_URL,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/x-www-form-urlencoded',
                  Referer: MEROLAGANI_FLOORSHEET_URL,
                  Origin: 'https://merolagani.com',
                  ...(cookies ? { Cookie: cookies } : {}),
                },
                body: params.toString(),
              },
              { fetchImpl, timeoutMs: 20_000, maxRetries: 2 }
            );
            if (!pageRes.ok) {
              throw new Error(`MeroLagani page ${pageNum} HTTP ${pageRes.status}`);
            }
            const pageHtml = await pageRes.text();
            return parseMeroLaganiFloorSheetHtml(pageHtml, firstParsed.tradingDate!);
          })
        );
        for (const parsedPage of batchResults) {
          addRows(parsedPage.rows);
        }
        await sleep(80);
      }
    }

    const session = normalizeAndValidateFloorSheetRows(rawRows, {
      tradingDate: firstParsed.tradingDate,
      source: 'MeroLagani Fallback',
      sourceUrl: MEROLAGANI_FLOORSHEET_URL,
    });

    if (session.contracts.length === 0 || session.validation.status === 'Invalid') {
      return {
        status: 'no_data',
        date: firstParsed.tradingDate,
        marketStatus: 'UNKNOWN',
        reason: `MeroLagani /Floorsheet.aspx returned ${rawRows.length} rows, none valid with broker IDs.`,
        attempts,
      };
    }

    const { dateStr: nptToday } = getNepalDateInfo();
    const isAsOfClose =
      Boolean(firstParsed.asOfText && /0?3:00:00|15:00/i.test(firstParsed.asOfText)) ||
      firstParsed.tradingDate < nptToday;

    if (!isAsOfClose) {
      return {
        status: 'no_data',
        date: firstParsed.tradingDate,
        marketStatus: 'OPEN',
        reason: `MeroLagani /Floorsheet.aspx (${firstParsed.asOfText || firstParsed.tradingDate}) is not settled after market close yet; skipping incomplete data.`,
        attempts,
      };
    }

    return {
      status: 'ok',
      session,
      rawRecords: rawRows,
      marketStatus: 'CLOSE',
      attempts,
    };
  }

  public async fetchShareSansarFloorSheetFallback(options?: {
    businessDate?: string;
    fetchImpl?: typeof fetch;
  }): Promise<FloorSheetFetchResult> {
    const fetchImpl = options?.fetchImpl ?? fetch;
    const res = await fetchWithRetry(
      SHARESANSAR_FLOORSHEET_URL,
      { headers: { Accept: 'text/html,application/xhtml+xml' } },
      { fetchImpl, timeoutMs: 14_000 }
    );
    if (!res.ok) {
      throw new Error(`ShareSansar /floorsheet HTTP ${res.status}`);
    }
    const cookies = extractCookies(res);
    const html = await res.text();
    const initial = parseShareSansarFloorSheetHtml(html, options?.businessDate);

    // If initial page contains rows, normalize and return; otherwise attempt paginated DataTables GET query
    const rawRows: RawFloorSheetInputRow[] = [...initial.rows];
    let tradingDate = initial.tradingDate;

    if (rawRows.length < 50) {
      try {
        const dtParams = new URLSearchParams({
          draw: '1',
          'columns[0][data]': 'DT_Row_Index',
          'columns[1][data]': 'symbol',
          'columns[2][data]': 'contract_no',
          'columns[3][data]': 'buyer',
          'columns[4][data]': 'seller',
          'columns[5][data]': 'quantity',
          'columns[6][data]': 'rate',
          'columns[7][data]': 'amount',
          'columns[8][data]': 'date_',
          start: '0',
          length: '500',
          'search[value]': '',
          'search[regex]': 'false',
          company: '',
          buyer: '',
          seller: '',
          ...(options?.businessDate ? { date: options.businessDate } : {}),
        });
        const ajaxRes = await fetchWithRetry(
          `${SHARESANSAR_FLOORSHEET_URL}?${dtParams.toString()}`,
          {
            method: 'GET',
            headers: {
              'X-Requested-With': 'XMLHttpRequest',
              Accept: 'application/json, text/javascript, */*; q=0.01',
              Referer: SHARESANSAR_FLOORSHEET_URL,
              ...(cookies ? { Cookie: cookies } : {}),
            },
          },
          { fetchImpl, maxRetries: 1, timeoutMs: 12_000 }
        );
        if (ajaxRes.ok) {
          const json = (await ajaxRes.json()) as { data?: Array<Record<string, unknown>> };
          if (Array.isArray(json?.data)) {
            for (const d of json.data) {
              const rowDate =
                typeof d.date_ === 'string' && isValidFloorSheetDate(d.date_.slice(0, 10))
                  ? d.date_.slice(0, 10)
                  : tradingDate ?? options?.businessDate;
              if (!tradingDate && rowDate && isValidFloorSheetDate(rowDate)) {
                tradingDate = rowDate;
              }
              rawRows.push({
                contractId: d.contract_no ?? d.contract_id ?? d.id,
                symbol: d.symbol ?? d.company_symbol,
                buyerBrokerId: d.buyer ?? d.buyer_broker,
                sellerBrokerId: d.seller ?? d.seller_broker,
                quantity: d.quantity ?? d.qty,
                rate: d.rate,
                amount: d.amount,
                tradingDate: rowDate,
              });
            }
          }
        }
      } catch {
        // fallback gracefully with initial HTML rows
      }
    }

    if (!tradingDate && options?.businessDate && isValidFloorSheetDate(options.businessDate)) {
      tradingDate = options.businessDate;
    }
    if (!tradingDate) {
      tradingDate = getNepalDateInfo().dateStr;
    }

    if (
      options?.businessDate &&
      isValidFloorSheetDate(options.businessDate) &&
      tradingDate !== options.businessDate
    ) {
      return {
        status: 'no_data',
        date: tradingDate,
        marketStatus: 'UNKNOWN',
        reason: `ShareSansar floor sheet serves ${tradingDate}, not requested ${options.businessDate}.`,
        attempts: 1,
      };
    }

    if (rawRows.length === 0) {
      return {
        status: 'no_data',
        date: tradingDate,
        marketStatus: 'UNKNOWN',
        reason: 'ShareSansar floor sheet fallback returned 0 rows.',
        attempts: 1,
      };
    }

    const session = normalizeAndValidateFloorSheetRows(rawRows, {
      tradingDate,
      source: 'ShareSansar Fallback',
      sourceUrl: SHARESANSAR_FLOORSHEET_URL,
    });

    if (session.contracts.length === 0 || session.validation.status !== 'Complete') {
      return {
        status: 'no_data',
        date: tradingDate,
        marketStatus: 'UNKNOWN',
        reason: `ShareSansar floor sheet rows did not pass full broker-ID validation (${session.validation.status}).`,
        attempts: 1,
      };
    }

    const nepalNow = getNepalDateInfo();
    const isIntradayBeforeClose =
      !options?.businessDate &&
      tradingDate === nepalNow.dateStr &&
      nepalNow.weekday !== 'Sat' &&
      nepalNow.weekday !== 'Sun' &&
      nepalNow.minutesOfDay < 15 * 60 + 5;

    if (isIntradayBeforeClose) {
      return {
        status: 'no_data',
        date: tradingDate,
        marketStatus: 'OPEN',
        reason: `ShareSansar floor sheet for ${tradingDate} is intraday (before 15:05 NPT close); waiting for market CLOSE.`,
        attempts: 1,
      };
    }

    return {
      status: 'ok',
      session,
      rawRecords: rawRows,
      marketStatus: 'CLOSE',
      attempts: 1,
    };
  }

  public async fetchFloorSheetWithFallback(options?: {
    businessDate?: string;
    fetchImpl?: typeof fetch;
  }): Promise<FloorSheetFetchResult> {
    let primary: FloorSheetFetchResult | null = null;
    let primaryError: unknown = null;
    try {
      primary = await this.fetchOfficialFloorSheet(options);
      if (primary.status === 'ok') return primary;
    } catch (err) {
      primaryError = err;
    }

    const merolaganiFallback = await this.fetchMeroLaganiFloorSheetFallback(options).catch(
      () => null
    );
    if (merolaganiFallback && merolaganiFallback.status === 'ok') return merolaganiFallback;

    const ssFallback = await this.fetchShareSansarFloorSheetFallback(options).catch(() => null);
    if (ssFallback && ssFallback.status === 'ok') return ssFallback;

    if (primary) return primary;
    if (merolaganiFallback) return merolaganiFallback;
    if (ssFallback) return ssFallback;
    throw primaryError instanceof Error
      ? primaryError
      : new Error('All floor sheet sources failed.');
  }
}
