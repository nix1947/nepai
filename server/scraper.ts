import * as cheerio from 'cheerio';
import type { PriceRow } from '../src/types/market.ts';
import type { LiveIndexQuote } from '../src/types/liveMarket.ts';
import { isValidDateStr } from './marketStore.ts';

const SHARESANSAR_TODAY_URL = 'https://www.sharesansar.com/today-share-price';
const SHARESANSAR_AJAX_URL = 'https://www.sharesansar.com/ajaxtodayshareprice';
const SHARESANSAR_LIVE_URL = 'https://www.sharesansar.com/live-trading';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export interface LiveTradingFeedResult {
  status: 'ok' | 'no_data';
  asOf: string;
  tradingDate: string;
  marketStatus: string;
  indices: LiveIndexQuote[];
  rows: PriceRow[];
  reason?: string;
}

interface SessionContext {
  token: string;
  cookieHeader: string;
  latestHtml: string;
}

function cleanNumber(raw: string): number | null {
  const s = raw.replace(/,/g, '').replace(/%/g, '').trim();
  if (!s || s === '-' || s === 'N/A' || s === '--') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function extractCookies(res: Response): string {
  const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === 'function') {
    const rawCookies = anyHeaders.getSetCookie();
    if (rawCookies.length > 0) {
      return rawCookies.map((c) => c.split(';')[0]).join('; ');
    }
  }
  const single = res.headers.get('set-cookie');
  if (!single) return '';
  return single
    .split(/,(?=\s*[^;=]+=[^;]+)/)
    .map((c) => c.split(';')[0].trim())
    .join('; ');
}

function extractDateFromHtml(html: string): string | null {
  const $ = cheerio.load(html);
  // Check hidden/input date field or heading text
  const inputVal = $('input[name="date"]').attr('value') || $('#fromdate').attr('value') || '';
  if (isValidDateStr(inputVal.trim())) return inputVal.trim();

  const textCandidates = [
    $('h5').text(),
    $('.text-org').text(),
    $('span.text-org').text(),
    $('#headFixed').prevAll().text(),
    $.text(),
  ];

  for (const txt of textCandidates) {
    const match = txt.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
    if (match && isValidDateStr(match[1])) {
      return match[1];
    }
  }
  return null;
}

function parsePriceTable(html: string, dateStr: string): PriceRow[] {
  const $ = cheerio.load(html);
  const table = $('#headFixed').length ? $('#headFixed') : $('table').first();
  if (!table.length) return [];

  const headerCells: string[] = [];
  table
    .find('thead tr')
    .last()
    .find('th')
    .each((_, el) => {
      headerCells.push(normalizeHeader($(el).text()));
    });

  const findCol = (candidates: string[]): number => {
    for (const c of candidates) {
      const idx = headerCells.indexOf(c);
      if (idx !== -1) return idx;
    }
    for (const c of candidates) {
      const idx = headerCells.findIndex((h) => h.includes(c));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const cSym = findCol(['symbol']);
  if (cSym === -1) return [];

  const cConf = findCol(['conf']);
  const cOpen = findCol(['open']);
  const cHigh = findCol(['high']);
  const cLow = findCol(['low']);
  const cClose = findCol(['close']);
  const cLtp = findCol(['ltp']);
  const cCloseLtp = findCol(['close ltp']);
  const cCloseLtpPct = findCol(['close ltp %', 'close ltp pct']);
  const cVwap = findCol(['vwap']);
  const cVol = findCol(['vol', 'volume', 'qty']);
  const cPrev = findCol(['prev close', 'previous close']);
  const cTurn = findCol(['turnover']);
  const cTrans = findCol(['trans', 'transactions']);
  const cDiff = findCol(['diff']);
  const cRange = findCol(['range']);
  const cDiffPct = findCol(['diff %', 'diff pct']);
  const cRangePct = findCol(['range %', 'range pct']);
  const cVwapPct = findCol(['vwap %', 'vwap pct']);
  const c120 = findCol(['120 days', 'd120']);
  const c180 = findCol(['180 days', 'd180']);
  const c52H = findCol(['52 weeks high', '52w high']);
  const c52L = findCol(['52 weeks low', '52w low']);

  const rows: PriceRow[] = [];
  const seen = new Set<string>();

  table.find('tbody tr').each((_, tr) => {
    const tds = $(tr).find('td');
    if (tds.length < 6) return;

    const text = (idx: number) => (idx >= 0 && idx < tds.length ? $(tds[idx]).text().trim() : '');
    const symCell = tds.eq(cSym);
    const symbol = symCell.text().trim().toUpperCase();
    if (!symbol || symbol.includes('NO RECORD') || seen.has(symbol)) return;
    seen.add(symbol);

    const anchorTitle = symCell.find('a').attr('title')?.trim() || '';
    const close = cleanNumber(text(cClose)) ?? 0;
    const ltp = cleanNumber(text(cLtp)) ?? close;
    const prevClose = cleanNumber(text(cPrev)) ?? close;
    const open = cleanNumber(text(cOpen)) ?? close;
    const high = cleanNumber(text(cHigh)) ?? close;
    const low = cleanNumber(text(cLow)) ?? close;
    const vol = Math.round(cleanNumber(text(cVol)) ?? 0);
    const turnover = cleanNumber(text(cTurn)) ?? 0;
    const trans = Math.round(cleanNumber(text(cTrans)) ?? 0);
    const diff = cleanNumber(text(cDiff)) ?? (prevClose ? Math.round((close - prevClose) * 100) / 100 : 0);
    const diffPct =
      cleanNumber(text(cDiffPct)) ??
      (prevClose > 0 ? Math.round((diff / prevClose) * 10000) / 100 : 0);

    rows.push({
      date: dateStr,
      symbol,
      name: anchorTitle,
      conf: cleanNumber(text(cConf)),
      open,
      high,
      low,
      close,
      ltp,
      close_ltp: cleanNumber(text(cCloseLtp)),
      close_ltp_pct: cleanNumber(text(cCloseLtpPct)),
      vwap: cleanNumber(text(cVwap)),
      volume: vol,
      prev_close: prevClose,
      turnover,
      trans,
      diff,
      price_range: cleanNumber(text(cRange)),
      diff_pct: diffPct,
      range_pct: cleanNumber(text(cRangePct)),
      vwap_pct: cleanNumber(text(cVwapPct)),
      d120: cleanNumber(text(c120)),
      d180: cleanNumber(text(c180)),
      w52_high: cleanNumber(text(c52H)),
      w52_low: cleanNumber(text(c52L)),
    });
  });

  return rows;
}

export type LatestFeedResult =
  | { status: 'ok'; date: string; rows: PriceRow[] }
  | { status: 'no_data'; date: string | null; rows: []; reason: string };

export function evaluateLatestHtml(html: string): LatestFeedResult {
  const $ = cheerio.load(html);
  const dateStr = extractDateFromHtml(html);
  const hasPriceTable = $('#headFixed').length > 0 || $('table').length > 0;
  const bodyText = $('body').text() || html;
  const holidayBannerMatch = bodyText.match(
    /\b(no record found|no trading|public holiday|market closed|market is closed)\b/i
  );

  if (!dateStr) {
    if (hasPriceTable || holidayBannerMatch) {
      return {
        status: 'no_data',
        date: null,
        rows: [],
        reason: holidayBannerMatch
          ? `ShareSansar reported "${holidayBannerMatch[0]}"`
          : 'No trading date published on market feed page (holiday or closed)',
      };
    }
    throw new Error('Could not determine the trading date from market feed page.');
  }

  if (holidayBannerMatch && !$('#headFixed tbody tr').length) {
    return {
      status: 'no_data',
      date: dateStr,
      rows: [],
      reason: `ShareSansar reported "${holidayBannerMatch[0]}" for ${dateStr}`,
    };
  }

  const rows = parsePriceTable(html, dateStr);
  if (rows.length === 0) {
    return {
      status: 'no_data',
      date: dateStr,
      rows: [],
      reason: `Market feed returned 0 rows for ${dateStr} (holiday or no trading data)`,
    };
  }

  const hasAnyTradingActivity = rows.some(
    (r) => r.volume > 0 || r.turnover > 0 || r.trans > 0
  );
  if (!hasAnyTradingActivity) {
    return {
      status: 'no_data',
      date: dateStr,
      rows: [],
      reason: `Zero volume and turnover across all ${rows.length} symbols for ${dateStr} (holiday or closed)`,
    };
  }

  return { status: 'ok', date: dateStr, rows };
}

export class ShareSansarClient {
  private async initSession(): Promise<SessionContext> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(SHARESANSAR_TODAY_URL, {
        method: 'GET',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Market feed returned HTTP ${res.status}`);
      }
      const html = await res.text();
      const $ = cheerio.load(html);
      const token =
        $('meta[name="csrf-token"]').attr('content') ||
        $('input[name="_token"]').attr('value') ||
        '';
      const cookieHeader = extractCookies(res);
      return { token, cookieHeader, latestHtml: html };
    } finally {
      clearTimeout(timer);
    }
  }

  public async fetchLatestOrHoliday(): Promise<LatestFeedResult> {
    const session = await this.initSession();
    return evaluateLatestHtml(session.latestHtml);
  }

  public async fetchLatest(): Promise<{ date: string; rows: PriceRow[] }> {
    const res = await this.fetchLatestOrHoliday();
    if (res.status !== 'ok') {
      throw new Error(res.reason);
    }
    return { date: res.date, rows: res.rows };
  }

  public async fetchByDate(
    dateStr: string,
    existingSession?: SessionContext
  ): Promise<{ date: string; rows: PriceRow[]; session: SessionContext }> {
    if (!isValidDateStr(dateStr)) {
      throw new Error(`Invalid date format: ${dateStr}`);
    }
    const session = existingSession ?? (await this.initSession());
    if (!session.token) {
      throw new Error('Could not extract CSRF token for historical query.');
    }

    const body = new URLSearchParams({
      _token: session.token,
      sector: 'all_sec',
      date: dateStr,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(SHARESANSAR_AJAX_URL, {
        method: 'POST',
        headers: {
          'User-Agent': USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: SHARESANSAR_TODAY_URL,
          Origin: 'https://www.sharesansar.com',
          ...(session.cookieHeader ? { Cookie: session.cookieHeader } : {}),
        },
        body: body.toString(),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`Market feed AJAX returned HTTP ${res.status} for ${dateStr}`);
      }

      const html = await res.text();
      if (/no record found/i.test(html)) {
        return { date: dateStr, rows: [], session };
      }

      const rows = parsePriceTable(html, dateStr);
      return { date: dateStr, rows, session };
    } finally {
      clearTimeout(timer);
    }
  }

  public async createSession(): Promise<SessionContext> {
    return this.initSession();
  }

  private liveCache: { fetchedAt: number; result: LiveTradingFeedResult } | null = null;

  public async fetchLiveTrading(force = false): Promise<LiveTradingFeedResult> {
    const now = Date.now();
    if (!force && this.liveCache && now - this.liveCache.fetchedAt < 15_000) {
      return this.liveCache.result;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18_000);
    try {
      const res = await fetch(SHARESANSAR_LIVE_URL, {
        method: 'GET',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Live trading feed returned HTTP ${res.status}`);
      }
      const html = await res.text();
      const parsed = parseLiveTradingHtml(html);
      this.liveCache = { fetchedAt: Date.now(), result: parsed };
      return parsed;
    } finally {
      clearTimeout(timer);
    }
  }
}

export function parseLiveTradingHtml(html: string): LiveTradingFeedResult {
  const $ = cheerio.load(html);
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();

  // Extract timestamp: e.g. "As of : 2026-12-01 14:55:00"
  let asOf = '';
  let tradingDate = '';
  const asOfMatch = bodyText.match(/As of\s*:?\s*(20\d{2}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}:\d{2})?)/i);
  if (asOfMatch) {
    asOf = asOfMatch[1].trim();
    tradingDate = asOf.slice(0, 10);
  } else {
    const dateFallback = extractDateFromHtml(html);
    if (dateFallback) {
      tradingDate = dateFallback;
      asOf = dateFallback;
    }
  }

  const statusMatch = bodyText.match(/\b(Market\s+(?:Open|Closed|Pre-Open|Halted))\b/i);
  const marketStatus = statusMatch ? statusMatch[1].replace(/\s+/g, ' ').trim() : 'Market Session';

  // Extract all NEPSE indices & sub-indices from .mu-list widgets
  const indices: LiveIndexQuote[] = [];
  const seenIdx = new Set<string>();
  $('.mu-list').each((_, el) => {
    const name = $(el).find('h4').first().text().replace(/\s+/g, ' ').trim();
    if (!name || seenIdx.has(name)) return;
    seenIdx.add(name);
    const fullText = $(el).text().replace(/\s+/g, ' ').trim();
    const tail = fullText.slice(name.length).trim();
    const nums = tail.match(/-?\d[\d,]*(?:\.\d+)?%?/g) || [];
    // Expected tokens: [turnover, value, changePct%]
    let turnover = 0;
    let value = 0;
    let changePct = 0;
    if (nums.length >= 3) {
      turnover = cleanNumber(nums[0]) ?? 0;
      value = cleanNumber(nums[1]) ?? 0;
      changePct = cleanNumber(nums[2]) ?? 0;
    } else if (nums.length === 2) {
      value = cleanNumber(nums[0]) ?? 0;
      changePct = cleanNumber(nums[1]) ?? 0;
    }
    if (value > 0) {
      const denom = 100 + changePct;
      const pointChange =
        denom > 0 ? Math.round(((value * changePct) / denom) * 100) / 100 : 0;
      indices.push({
        name,
        value,
        changePct,
        pointChange,
        turnover,
        isPrimary:
          name.toLowerCase().includes('nepse') ||
          name.toLowerCase().includes('sensitive') ||
          name.toLowerCase().includes('float'),
      });
    }
  });

  // Sort NEPSE Index -> Sensitive Index -> Float Index -> others alphabetically
  indices.sort((a, b) => {
    const rank = (n: string) => {
      const l = n.toLowerCase();
      if (l === 'nepse index') return 0;
      if (l === 'sensitive index') return 1;
      if (l === 'float index') return 2;
      if (l.includes('sensitive float')) return 3;
      return 10;
    };
    const ra = rank(a.name);
    const rb = rank(b.name);
    return ra !== rb ? ra - rb : a.name.localeCompare(b.name);
  });

  // Parse main stock table (#headFixed)
  const table = $('#headFixed').length ? $('#headFixed') : $('table').first();
  if (!table.length || !tradingDate) {
    return {
      status: 'no_data',
      asOf: asOf || new Date().toISOString(),
      tradingDate: tradingDate || '',
      marketStatus,
      indices,
      rows: [],
      reason: 'Live trading table unavailable in feed HTML',
    };
  }

  const headerCells: string[] = [];
  table
    .find('thead tr')
    .last()
    .find('th')
    .each((_, el) => {
      headerCells.push(normalizeHeader($(el).text()));
    });

  const findCol = (candidates: string[]): number => {
    for (const c of candidates) {
      const idx = headerCells.indexOf(c);
      if (idx !== -1) return idx;
    }
    for (const c of candidates) {
      const idx = headerCells.findIndex((h) => h.includes(c));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const cSym = findCol(['symbol']);
  if (cSym === -1) {
    return {
      status: 'no_data',
      asOf,
      tradingDate,
      marketStatus,
      indices,
      rows: [],
      reason: 'Could not locate Symbol column in live trading table',
    };
  }

  const cLtp = findCol(['ltp']);
  const cPointChg = findCol(['point change', 'diff']);
  const cPctChg = findCol(['change', 'diff %']);
  const cOpen = findCol(['open']);
  const cHigh = findCol(['high']);
  const cLow = findCol(['low']);
  const cVol = findCol(['volume', 'vol', 'qty']);
  const cPrev = findCol(['prev close', 'prev. close', 'previous close']);

  const rows: PriceRow[] = [];
  const seen = new Set<string>();

  table.find('tbody tr').each((_, tr) => {
    const tds = $(tr).find('td');
    if (tds.length < 6) return;
    const text = (idx: number) => (idx >= 0 && idx < tds.length ? $(tds[idx]).text().trim() : '');
    const symCell = tds.eq(cSym);
    const symbol = symCell.text().trim().toUpperCase();
    if (!symbol || symbol.includes('NO RECORD') || seen.has(symbol)) return;
    seen.add(symbol);

    const anchorTitle = symCell.find('a').attr('title')?.trim() || '';
    const ltp = cleanNumber(text(cLtp)) ?? 0;
    const prevClose = cleanNumber(text(cPrev)) ?? ltp;
    const open = cleanNumber(text(cOpen)) ?? ltp;
    const high = cleanNumber(text(cHigh)) ?? ltp;
    const low = cleanNumber(text(cLow)) ?? ltp;
    const volume = Math.round(cleanNumber(text(cVol)) ?? 0);
    const pointChange =
      cleanNumber(text(cPointChg)) ??
      (prevClose > 0 ? Math.round((ltp - prevClose) * 100) / 100 : 0);
    const diffPct =
      cleanNumber(text(cPctChg)) ??
      (prevClose > 0 ? Math.round((pointChange / prevClose) * 10000) / 100 : 0);

    // Typical price VWAP proxy when intraday live-trading omits turnover/vwap columns
    const typical = high > 0 && low > 0 ? Math.round(((high + low + ltp) / 3) * 100) / 100 : ltp;
    const estTurnover = volume > 0 && typical > 0 ? Math.round(volume * typical * 100) / 100 : 0;
    const priceRange = high > 0 && low > 0 ? Math.round((high - low) * 100) / 100 : 0;
    const rangePct = low > 0 ? Math.round((priceRange / low) * 10000) / 100 : 0;
    const vwapPct = typical > 0 ? Math.round(((ltp - typical) / typical) * 10000) / 100 : 0;

    rows.push({
      date: tradingDate,
      symbol,
      name: anchorTitle,
      conf: null,
      open,
      high,
      low,
      close: ltp,
      ltp,
      close_ltp: 0,
      close_ltp_pct: 0,
      vwap: typical > 0 ? typical : null,
      volume,
      prev_close: prevClose,
      turnover: estTurnover,
      trans: 0,
      diff: pointChange,
      price_range: priceRange,
      diff_pct: diffPct,
      range_pct: rangePct,
      vwap_pct: vwapPct,
      d120: null,
      d180: null,
      w52_high: null,
      w52_low: null,
    });
  });

  if (rows.length === 0) {
    return {
      status: 'no_data',
      asOf,
      tradingDate,
      marketStatus,
      indices,
      rows: [],
      reason: 'No active rows in live trading table',
    };
  }

  return {
    status: 'ok',
    asOf: asOf || tradingDate,
    tradingDate,
    marketStatus,
    indices,
    rows,
  };
}
