import { GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import * as cheerio from 'cheerio';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  CompanyFeedArchiveSummary,
  CompanyNewsCrawlResponse,
  CompanyNewsCrawlSymbolResult,
  CorporateActionRecord,
  KnowledgeArchiveDocument,
  LockInEventRecord,
  NepseAlphaIntelSnapshot,
  NepseAlphaQuarterlyMetricSnapshot,
  QuarterCode,
  RegulatoryAgency,
  RegulatoryKbCitation,
  RegulatoryKbNotice,
  RegulatoryStanding,
  SectorGroup,
  ShareSansarCompanyAgmItem,
  ShareSansarCompanyAuctionItem,
  ShareSansarCompanyDividendItem,
  ShareSansarCompanyFeedDistillation,
  ShareSansarCompanyFeedSnapshot,
  ShareSansarCompanyNewsItem,
  ShareSansarCompanyRightShareItem,
} from '../../src/types/fundamental.ts';
import { getAppDb } from '../db/bootstrap.ts';
import { FundamentalsRepository } from '../db/repositories/fundamentalsRepository.ts';
import {
  mergeFinancialSnapshots,
  parseShareSansarNewsTables,
  scrapeCompanyFinancials,
  type CompanyFinancialSnapshot,
} from '../financialScraper.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import {
  FundamentalVault,
  normalizeShareSansarSnapshot,
} from './fundamentalVault.ts';
import {
  classifySectorGroup,
  getNepalFiscalYearCalendarContext,
  normalizeFiscalYear,
  parseNepalPeriodLabel,
} from './nepalCalendar.ts';
import { getNepalDateStr, RegulatoryKnowledgeBase } from './regulatoryKnowledgeBase.ts';

const PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MAX_HTML_BYTES = 5 * 1024 * 1024;

const ALLOWED_EXACT_HOSTS = new Set([
  'sharesansar.com',
  'www.sharesansar.com',
  'nepsealpha.com',
  'www.nepsealpha.com',
  'nepalstock.com',
  'www.nepalstock.com',
  'nepalstock.com.np',
  'www.nepalstock.com.np',
]);

function validateFeedUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    ALLOWED_EXACT_HOSTS.has(host) ||
    host.endsWith('.sharesansar.com') ||
    host.endsWith('.nepsealpha.com') ||
    host.endsWith('.nepalstock.com') ||
    host.endsWith('.nepalstock.com.np')
  ) {
    return parsed.toString();
  }
  throw new Error(`Host "${host}" is outside the ShareSansar/NepseAlpha/NEPSE allowlist.`);
}

function safeResolve(baseDir: string, ...segments: string[]): string {
  const root = path.resolve(baseDir);
  for (const seg of segments) {
    if (!seg || seg.includes('\0')) throw new Error('Invalid path segment.');
  }
  const target = path.resolve(root, ...segments);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error('Path traversal outside archive root rejected.');
  }
  return target;
}

function sanitizeSymbol(symbol: string): string {
  const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9._-]/g, '');
  if (!clean || clean.length > 20) throw new Error('Valid ticker symbol is required.');
  return clean;
}

function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha1Short(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 10);
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractCookies(res: Response): string {
  const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === 'function') {
    const list = anyHeaders.getSetCookie();
    if (list.length > 0) return list.map((c) => c.split(';')[0]).join('; ');
  }
  const single = res.headers.get('set-cookie');
  if (!single) return '';
  return single
    .split(/,(?=\s*[^;=]+=[^;]+)/)
    .map((c) => c.split(';')[0].trim())
    .join('; ');
}

function stripHtmlText(raw: string | null | undefined): string {
  if (!raw) return '';
  const $ = cheerio.load(`<div>${raw}</div>`);
  return $('div').text().replace(/\s+/g, ' ').trim();
}

function extractAnchorLink(rawHtml: string | null | undefined, baseUrl: string): {
  title: string;
  url: string | null;
} {
  if (!rawHtml) return { title: '', url: null };
  const $ = cheerio.load(`<div>${rawHtml}</div>`);
  const a = $('a').first();
  const title = (a.length ? a.text() : $('div').text()).replace(/\s+/g, ' ').trim();
  const href = (a.attr('href') || '').trim();
  if (!href) return { title, url: null };
  try {
    return {
      title,
      url: validateFeedUrl(new URL(href, baseUrl).toString()),
    };
  } catch {
    return { title, url: null };
  }
}

function parseOptionalNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/,/g, '').replace(/%/g, '').replace(/Rs\.?/gi, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === '--' || /^n\/?a$/i.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function normalizeIsoDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  const m = s.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  return m ? m[1] : null;
}

function parseRatioPct(raw: string): number | null {
  const m = raw.match(/(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/);
  if (m && Number(m[1]) > 0) {
    return Math.round((Number(m[2]) / Number(m[1])) * 10000) / 100;
  }
  return parseOptionalNumber(raw);
}

function parseJsonObjectSafe(rawText: string): Record<string, unknown> | null {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        const parsed = JSON.parse(candidate.slice(start, end + 1));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function strArr(v: unknown, limit = 8): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => (typeof x === 'string' ? x.trim() : ''))
    .filter(Boolean)
    .slice(0, limit);
}

function loadArchiveManifest(dataDir: string): Record<string, KnowledgeArchiveDocument> {
  const repo = new FundamentalsRepository(getAppDb(dataDir));
  const dbRows = repo.listKnowledgeArchiveManifest();
  if (dbRows.length > 0) {
    const out: Record<string, KnowledgeArchiveDocument> = {};
    for (const r of dbRows) {
      out[r.docId] = {
        ...(r.payload as unknown as KnowledgeArchiveDocument),
        docId: r.docId,
        symbol: r.symbol,
        docType: r.docType as KnowledgeArchiveDocument['docType'],
        title: r.title,
        sourceUrl: r.sourceUrl ?? '',
        sha256: r.sha256 ?? '',
        archivedAt: r.archivedAt,
      };
    }
    return out;
  }
  try {
    const p = safeResolve(path.resolve(dataDir, 'knowledge-archive'), 'manifest.json');
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const map = parsed as Record<string, KnowledgeArchiveDocument>;
      repo.upsertKnowledgeArchiveManifest(
        Object.values(map).map((doc) => ({
          docId: doc.docId,
          symbol: doc.symbol,
          docType: doc.docType,
          title: doc.title,
          sourceUrl: doc.sourceUrl ?? null,
          sha256: doc.sha256 ?? null,
          archivedAt: doc.archivedAt,
          payload: doc as unknown as Record<string, unknown>,
        }))
      );
      return map;
    }
    return {};
  } catch {
    return {};
  }
}

function saveArchiveManifest(
  dataDir: string,
  manifest: Record<string, KnowledgeArchiveDocument>
): void {
  const repo = new FundamentalsRepository(getAppDb(dataDir));
  repo.upsertKnowledgeArchiveManifest(
    Object.values(manifest).map((doc) => ({
      docId: doc.docId,
      symbol: doc.symbol,
      docType: doc.docType,
      title: doc.title,
      sourceUrl: doc.sourceUrl ?? null,
      sha256: doc.sha256 ?? null,
      archivedAt: doc.archivedAt,
      payload: doc as unknown as Record<string, unknown>,
    }))
  );
  const root = path.resolve(dataDir, 'knowledge-archive');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    safeResolve(root, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
    'utf8'
  );
}

function resolveCompanyMeta(
  store: MarketStore,
  vault: FundamentalVault,
  symbol: string
): { companyName: string; sector: string; sectorGroup: SectorGroup } {
  const dates = store.getDates();
  const latest = dates[dates.length - 1];
  const priceRow = latest
    ? store.getDayPrices(latest, false).find((r) => r.symbol.toUpperCase() === symbol)
    : null;
  const ledger = vault.getCompanyLedger(symbol);
  const companyName = priceRow?.name || ledger?.companyName || symbol;
  const sector = ledger?.sector || getNepseSector(symbol, companyName);
  const { sectorGroup } = classifySectorGroup(sector, companyName);
  return { companyName, sector, sectorGroup };
}

export function loadSavedCompanyFeedSnapshot(
  dataDir: string,
  symbol: string
): ShareSansarCompanyFeedSnapshot | null {
  try {
    const cleanSym = sanitizeSymbol(symbol);
    const repo = new FundamentalsRepository(getAppDb(dataDir));
    const fromDb = repo.getCompanyIntel(cleanSym);
    if (fromDb?.shareSansar) {
      return fromDb.shareSansar as ShareSansarCompanyFeedSnapshot;
    }
    const root = path.resolve(dataDir, 'knowledge-archive');
    const feedPath = safeResolve(root, 'sharesansar-raw', cleanSym, 'company-feed.json');
    if (!fs.existsSync(feedPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(feedPath, 'utf8')) as ShareSansarCompanyFeedSnapshot;
    repo.upsertCompanyIntel(cleanSym, { shareSansar: parsed });
    return parsed;
  } catch {
    return null;
  }
}

export function listSavedCompanyFeedSummaries(dataDir: string): CompanyFeedArchiveSummary[] {
  const repo = new FundamentalsRepository(getAppDb(dataDir));
  let allIntel = repo.listAllCompanyIntel();

  if (allIntel.length === 0) {
    const root = path.resolve(dataDir, 'knowledge-archive');
    const rawBase = safeResolve(root, 'sharesansar-raw');
    if (fs.existsSync(rawBase)) {
      for (const entry of fs.readdirSync(rawBase, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const feedPath = path.join(rawBase, entry.name, 'company-feed.json');
        if (!fs.existsSync(feedPath)) continue;
        try {
          const snap = JSON.parse(fs.readFileSync(feedPath, 'utf8')) as ShareSansarCompanyFeedSnapshot;
          repo.upsertCompanyIntel(entry.name.toUpperCase(), { shareSansar: snap });
        } catch {
          // skip corrupt file
        }
      }
      allIntel = repo.listAllCompanyIntel();
    }
  }

  const summaries: CompanyFeedArchiveSummary[] = [];
  for (const row of allIntel) {
    const snap = row.shareSansar as ShareSansarCompanyFeedSnapshot | null;
    if (!snap) continue;
    const na = (snap.nepseAlpha || row.nepseAlpha) as NepseAlphaIntelSnapshot | null;
    summaries.push({
      symbol: snap.symbol || row.symbol,
      companyName: snap.companyName || row.symbol,
      lastScrapedAt: snap.lastScrapedAt || row.updatedAt,
      newsCount: snap.counts?.news ?? snap.news?.length ?? 0,
      eventsCount: snap.counts?.events ?? snap.events?.length ?? 0,
      announcementsCount: snap.counts?.announcements ?? snap.announcements?.length ?? 0,
      dividendsCount: snap.counts?.dividends ?? snap.dividends?.length ?? 0,
      agmsCount: snap.counts?.agms ?? snap.agms?.length ?? 0,
      rightSharesCount: snap.counts?.rightShares ?? snap.rightShares?.length ?? 0,
      auctionsCount: snap.counts?.auctions ?? snap.auctions?.length ?? 0,
      archivedArticleBodies: snap.counts?.archivedArticleBodies ?? 0,
      executiveDigest: snap.distillation?.executiveDigest ?? null,
      aiDistilled: Boolean(snap.distillation?.aiDistilled),
      modelUsed: snap.distillation?.model ?? null,
      nepseAlphaStatus: na?.sourceMode ?? 'not_attempted',
      nepseAlphaUpdatedAt: na?.fetchedAt ?? null,
    });
  }
  return summaries.sort((a, b) => b.lastScrapedAt.localeCompare(a.lastScrapedAt));
}

function extractArticleBodyAndAttachments(
  html: string,
  pageUrl: string
): { bodyText: string; attachedFileUrls: string[] } {
  const $ = cheerio.load(html);
  const contentContainer = $(
    '#newsdetail-content, .newsdetail-content, .announcement-detail, .event-detail'
  ).first();
  const root = contentContainer.length > 0 ? contentContainer : $('main, article, body').first();

  const attachedFileUrls: string[] = [];
  root.find('a[href]').each((_i, el) => {
    const href = ($(el).attr('href') || '').trim();
    if (!href) return;
    if (/\.pdf(?:$|[?#])|fetchFiles|download|nepalstock\.com/i.test(href)) {
      try {
        const safe = validateFeedUrl(new URL(href, pageUrl).toString());
        if (!attachedFileUrls.includes(safe)) attachedFileUrls.push(safe);
      } catch {
        // ignore external untrusted URLs
      }
    }
  });

  root.find('script, style, noscript').remove();
  const bodyText = root.text().replace(/\s+/g, ' ').trim();
  return {
    bodyText: bodyText.slice(0, 12000),
    attachedFileUrls,
  };
}

function mergeNewsLists(
  incoming: ShareSansarCompanyNewsItem[],
  existing: ShareSansarCompanyNewsItem[],
  limit = 100
): { merged: ShareSansarCompanyNewsItem[]; addedCount: number } {
  const map = new Map<string, ShareSansarCompanyNewsItem>();
  const existingKeys = new Set<string>();

  for (const item of existing) {
    const key = (item.url || `${item.category}|${item.publishedDate}|${item.title}`).toLowerCase();
    existingKeys.add(key);
    map.set(key, item);
  }

  let addedCount = 0;
  for (const item of incoming) {
    const key = (item.url || `${item.category}|${item.publishedDate}|${item.title}`).toLowerCase();
    const prev = map.get(key);
    if (!prev) {
      addedCount++;
      map.set(key, item);
    } else {
      map.set(key, {
        ...prev,
        ...item,
        bodyText: prev.bodyText || item.bodyText || null,
        attachedFileUrls:
          item.attachedFileUrls && item.attachedFileUrls.length > 0
            ? item.attachedFileUrls
            : prev.attachedFileUrls,
      });
    }
  }

  const merged = Array.from(map.values())
    .sort((a, b) => (b.publishedDate || '').localeCompare(a.publishedDate || ''))
    .slice(0, limit);

  return { merged, addedCount };
}

function parseNepseAlphaHtmlContent(
  symbol: string,
  searchUrl: string,
  html: string
): NepseAlphaIntelSnapshot {
  const $ = cheerio.load(html);
  const nowIso = new Date().toISOString();

  // Collect quarterly / ratio / key-value facts from tables & summary blocks
  const tableFacts: string[] = [];
  let extractedEps: number | null = null;
  let extractedBvps: number | null = null;
  let extractedRoe: number | null = null;
  let extractedRoa: number | null = null;
  let extractedPe: number | null = null;
  let extractedPb: number | null = null;
  let extractedNpl: number | null = null;
  let extractedCar: number | null = null;
  let extractedNetProfitCr: number | null = null;
  let extractedRevenueCr: number | null = null;
  let extractedPaidUpCr: number | null = null;
  let extractedReservesCr: number | null = null;
  let detectedPeriodLabel: string | null = null;
  let detectedFy: string | null = null;
  let detectedQuarter: QuarterCode | null = null;

  $('tr').each((_i, tr) => {
    const cells = $(tr)
      .find('th, td')
      .map((_j, td) => $(td).text().replace(/\s+/g, ' ').trim())
      .get()
      .filter(Boolean);
    if (cells.length < 2) return;
    const rowText = cells.join(' | ');
    if (
      /eps|bvps|book\s*value|roe|roa|p\/e|p\/b|net\s*profit|paid[-\s]?up|reserve|npl|car|revenue|operating\s*profit|solvency|dividend|bonus|q[1-4]|208[0-4]/i.test(
        rowText
      )
    ) {
      if (tableFacts.length < 24) tableFacts.push(rowText.slice(0, 180));
    }

    // Check header / period hints
    for (const c of cells) {
      const p = parseNepalPeriodLabel(c);
      if (p && !detectedPeriodLabel) {
        detectedPeriodLabel = p.periodLabel;
        detectedFy = p.fiscalYear;
        detectedQuarter = p.quarter;
      }
    }

    const label = cells[0].toLowerCase();
    const valCell = cells[1];
    const numVal = parseOptionalNumber(valCell);
    if (numVal === null) return;

    if (/\beps\b|earnings\s*per\s*share/i.test(label) && extractedEps === null) {
      extractedEps = numVal;
    } else if (/\bbvps\b|book\s*value/i.test(label) && extractedBvps === null) {
      extractedBvps = numVal;
    } else if (/\broe\b|return\s*on\s*equity/i.test(label) && extractedRoe === null) {
      extractedRoe = numVal;
    } else if (/\broa\b|return\s*on\s*assets/i.test(label) && extractedRoa === null) {
      extractedRoa = numVal;
    } else if (/^p\/?e\b|price\s*to\s*earnings/i.test(label) && extractedPe === null) {
      extractedPe = numVal;
    } else if (/^p\/?b\b|price\s*to\s*book/i.test(label) && extractedPb === null) {
      extractedPb = numVal;
    } else if (/\bnpl\b|non[-\s]?performing/i.test(label) && extractedNpl === null) {
      extractedNpl = numVal;
    } else if (/\bcar\b|capital\s*adequacy/i.test(label) && extractedCar === null) {
      extractedCar = numVal;
    } else if (/net\s*profit/i.test(label) && extractedNetProfitCr === null) {
      extractedNetProfitCr = /million|mn/i.test(rowText) ? numVal / 10 : numVal > 5000 ? numVal / 1e7 : numVal;
    } else if (/paid[-\s]?up/i.test(label) && extractedPaidUpCr === null) {
      extractedPaidUpCr = /million|mn/i.test(rowText) ? numVal / 10 : numVal > 5000 ? numVal / 1e7 : numVal;
    } else if (/reserve/i.test(label) && extractedReservesCr === null) {
      extractedReservesCr = /million|mn/i.test(rowText) ? numVal / 10 : numVal > 5000 ? numVal / 1e7 : numVal;
    } else if (/revenue|interest\s*income|net\s*premium/i.test(label) && extractedRevenueCr === null) {
      extractedRevenueCr = /million|mn/i.test(rowText) ? numVal / 10 : numVal > 5000 ? numVal / 1e7 : numVal;
    }
  });

  $('script, style, noscript').remove();
  const plainText = $('body').text().replace(/\s+/g, ' ').trim();
  const dividendNotes = plainText
    .split(/(?<=[.!?])\s+/)
    .filter((s) => /dividend|bonus|right\s*share|agm|rating/i.test(s) && s.length <= 220)
    .slice(0, 6);

  const hasMetrics =
    extractedEps !== null ||
    extractedBvps !== null ||
    extractedRoe !== null ||
    extractedNetProfitCr !== null ||
    tableFacts.length > 0;

  return {
    symbol,
    companyName: null,
    searchUrl,
    infoUrl: `https://nepsealpha.com/stocks/${encodeURIComponent(symbol)}/info`,
    fetchedAt: nowIso,
    sourceMode: 'live',
    sector: null,
    listedDate: null,
    sentimentToday: null,
    ltp: null,
    changePct: null,
    volume: null,
    asOfDate: null,
    marketCapNpr: null,
    paidUpCapitalNpr: extractedPaidUpCr !== null ? extractedPaidUpCr * 1e7 : null,
    week52HighAdj: null,
    week52LowAdj: null,
    epsTtm: extractedEps,
    epsReported: extractedEps,
    epsReportedPeriod: detectedPeriodLabel,
    peRatioTtm: extractedPe,
    peAvg3to5Yr: null,
    pbRatio: extractedPb,
    pbAvg3to5Yr: null,
    roeTtmPct: extractedRoe,
    bookValueAdj: extractedBvps,
    generalInfo: null,
    quarterlyPerformance: [],
    recentPriceHistory: [],
    announcements: [],
    summary: hasMetrics
      ? `Extracted ${tableFacts.length} financial ratio/quarterly rows directly from NepseAlpha for ${symbol}.`
      : `Archived NepseAlpha search snapshot (${plainText.length} chars) for ${symbol}.`,
    quarterlySignals: tableFacts.slice(0, 8),
    valuationAndTechnicalNotes: [
      extractedPe !== null ? `NepseAlpha P/E: ${extractedPe}x` : '',
      extractedPb !== null ? `NepseAlpha P/B: ${extractedPb}x` : '',
      extractedRoe !== null ? `NepseAlpha ROE: ${extractedRoe}%` : '',
    ].filter(Boolean),
    dividendAndCorporateNotes: dividendNotes,
    extractedMetrics: hasMetrics
      ? {
          fiscalYear: detectedFy,
          quarter: detectedQuarter,
          periodLabel: detectedPeriodLabel,
          eps: extractedEps,
          bvps: extractedBvps,
          roePct: extractedRoe,
          roaPct: extractedRoa,
          pe: extractedPe,
          pb: extractedPb,
          netProfitCr: extractedNetProfitCr,
          revenueCr: extractedRevenueCr,
          paidUpCapitalCr: extractedPaidUpCr,
          reservesCr: extractedReservesCr,
          nplPct: extractedNpl,
          carPct: extractedCar,
          solvencyRatio: null,
        }
      : null,
    rawTextExcerpt: plainText.slice(0, 8000),
    citations: [{ title: `NepseAlpha ${symbol}`, uri: searchUrl }],
    warning: null,
  };
}

export async function extractAndArchiveNepseAlphaIntel(
  store: MarketStore,
  vault: FundamentalVault,
  options: {
    symbol: string;
    dataDir: string;
    rawHtmlOverride?: string | null;
    fetchImpl?: typeof fetch;
    aiClientOverride?: GoogleGenAI | null;
  }
): Promise<{
  snapshot: NepseAlphaIntelSnapshot;
  quarterlyUpsertedPeriods: string[];
  rawTextPath: string | null;
}> {
  const symbol = sanitizeSymbol(options.symbol);
  const dataDir = path.resolve(options.dataDir);
  const fetchImpl = options.fetchImpl ?? fetch;
  const archiveRoot = path.resolve(dataDir, 'knowledge-archive');
  const alphaDir = safeResolve(archiveRoot, 'nepsealpha-raw', symbol);
  fs.mkdirSync(alphaDir, { recursive: true });

  const searchUrl = validateFeedUrl(`https://nepsealpha.com/search?q=${encodeURIComponent(symbol)}`);
  const { companyName, sector, sectorGroup } = resolveCompanyMeta(store, vault, symbol);
  const nowIso = new Date().toISOString();

  let snapshot: NepseAlphaIntelSnapshot | null = null;
  let rawHtmlSaved: string | null = null;

  // 1. User-provided NepseAlpha HTML override (always works even behind Cloudflare!)
  if (options.rawHtmlOverride && options.rawHtmlOverride.trim().length > 100) {
    rawHtmlSaved = options.rawHtmlOverride;
    snapshot = {
      ...parseNepseAlphaHtmlContent(symbol, searchUrl, rawHtmlSaved),
      sourceMode: 'manual_html',
    };
  }

  // 2. Attempt direct HTTP fetch to nepsealpha.com/search?q=SYMBOL (and /stocks/SYMBOL/info)
  if (!snapshot) {
    let cloudflareBlocked = false;
    for (const candidateUrl of [
      searchUrl,
      validateFeedUrl(`https://nepsealpha.com/stocks/${encodeURIComponent(symbol)}/info`),
    ]) {
      try {
        const res = await fetchImpl(candidateUrl, {
          signal: AbortSignal.timeout(10000),
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });
        const cfMitigated = (res.headers.get('cf-mitigated') || '').toLowerCase();
        const html = await res.text();
        if (
          res.status === 403 ||
          cfMitigated.includes('challenge') ||
          /<title>\s*Just a moment\.\.\.\s*<\/title>/i.test(html)
        ) {
          cloudflareBlocked = true;
          continue;
        }
        if (res.ok && html.length > 500 && html.length <= MAX_HTML_BYTES) {
          rawHtmlSaved = html;
          snapshot = parseNepseAlphaHtmlContent(symbol, candidateUrl, html);
          break;
        }
      } catch {
        // try next URL or fall back cleanly
      }
    }

    // 3. Gemini Search Grounding against nepsealpha.com (quarterly reports, ratios, announcements)
    const ai = options.aiClientOverride !== undefined ? options.aiClientOverride : getAiClient();
    if (!snapshot && ai) {
      try {
        const cal = getNepalFiscalYearCalendarContext();
        const prompt = `Search NepseAlpha (site:nepsealpha.com) for the NEPSE-listed company ${symbol} (${companyName}, sector: ${sector}).
Focus on NepseAlpha's quarterly financial report summary, financial ratios (EPS, BVPS, ROE, P/E, P/B, Net Profit, Revenue, Paid-up Capital, Reserves, NPL, CAR, Solvency), valuation/financial health notes, and dividend/corporate actions up to FY ${cal.currentFy} / ${cal.latestCompletedFy}.
STRICT ANTI-FABRICATION RULE: Only extract verified figures present in search results from nepsealpha.com; use null if unavailable.

Respond strictly with ONE valid JSON object:
{
  "summary": "2-3 sentence synthesis of NepseAlpha's financial & quarterly standing for ${symbol}",
  "quarterlySignals": ["Up to 5 factual points from latest NepseAlpha quarterly/annual summary"],
  "valuationAndTechnicalNotes": ["Up to 4 factual notes on P/E, P/B, ROE, market cap, or trend on NepseAlpha"],
  "dividendAndCorporateNotes": ["Up to 4 dividend/bonus/right-share/AGM facts found on NepseAlpha"],
  "latestQuarter": {
    "fiscalYear": "e.g. 2082/83 or null",
    "quarter": "Q1" | "Q2" | "Q3" | "Q4" | "Annual" | null,
    "periodLabel": "e.g. Q1 2083/84 or Q4 2082/83 or null",
    "eps": null,
    "bvps": null,
    "roePct": null,
    "roaPct": null,
    "pe": null,
    "pb": null,
    "netProfitCr": null,
    "revenueCr": null,
    "paidUpCapitalCr": null,
    "reservesCr": null,
    "nplPct": null,
    "carPct": null,
    "solvencyRatio": null
  }
}`;

        const runCall = async (model: string): Promise<GenerateContentResponse> =>
          ai.models.generateContent({
            model,
            contents: prompt,
            config: { tools: [{ googleSearch: {} }] },
          });

        let response: GenerateContentResponse;
        try {
          response = await runCall(PRIMARY_MODEL);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('NOT_FOUND')) {
            response = await runCall(FALLBACK_MODEL);
          } else {
            throw err;
          }
        }

        const parsed = parseJsonObjectSafe(response.text || '');
        const citations: Array<{ title: string; uri: string }> = [];
        const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        for (const ch of chunks) {
          const uri = ch?.web?.uri;
          const title = ch?.web?.title || uri;
          if (uri && title && !citations.some((c) => c.uri === uri)) {
            citations.push({ title, uri });
          }
        }

        const lq =
          parsed?.latestQuarter && typeof parsed.latestQuarter === 'object'
            ? (parsed.latestQuarter as Record<string, unknown>)
            : null;
        const fyNorm =
          lq && typeof lq.fiscalYear === 'string' && lq.fiscalYear.trim()
            ? normalizeFiscalYear(lq.fiscalYear)
            : null;
        const qCodeRaw = lq && typeof lq.quarter === 'string' ? lq.quarter.trim() : null;
        const qCode: QuarterCode | null =
          qCodeRaw === 'Q1' ||
          qCodeRaw === 'Q2' ||
          qCodeRaw === 'Q3' ||
          qCodeRaw === 'Q4' ||
          qCodeRaw === 'Annual'
            ? qCodeRaw
            : null;

        const extractedMetrics: NepseAlphaQuarterlyMetricSnapshot | null = lq
          ? {
              fiscalYear: fyNorm,
              quarter: qCode,
              periodLabel:
                typeof lq.periodLabel === 'string' && lq.periodLabel.trim()
                  ? lq.periodLabel.trim()
                  : fyNorm && qCode
                    ? `${qCode} ${fyNorm}`
                    : null,
              eps: parseOptionalNumber(lq.eps),
              bvps: parseOptionalNumber(lq.bvps),
              roePct: parseOptionalNumber(lq.roePct),
              roaPct: parseOptionalNumber(lq.roaPct),
              pe: parseOptionalNumber(lq.pe),
              pb: parseOptionalNumber(lq.pb),
              netProfitCr: parseOptionalNumber(lq.netProfitCr),
              revenueCr: parseOptionalNumber(lq.revenueCr),
              paidUpCapitalCr: parseOptionalNumber(lq.paidUpCapitalCr),
              reservesCr: parseOptionalNumber(lq.reservesCr),
              nplPct: parseOptionalNumber(lq.nplPct),
              carPct: parseOptionalNumber(lq.carPct),
              solvencyRatio: parseOptionalNumber(lq.solvencyRatio),
            }
          : null;

        const infoUrl = `https://nepsealpha.com/stocks/${encodeURIComponent(symbol)}/info`;
        snapshot = {
          symbol,
          companyName,
          searchUrl,
          infoUrl,
          fetchedAt: nowIso,
          sourceMode: 'gemini_grounded',
          sector,
          listedDate: null,
          sentimentToday: null,
          ltp: null,
          changePct: null,
          volume: null,
          asOfDate: null,
          marketCapNpr: null,
          paidUpCapitalNpr: extractedMetrics?.paidUpCapitalCr != null ? extractedMetrics.paidUpCapitalCr * 1e7 : null,
          week52HighAdj: null,
          week52LowAdj: null,
          epsTtm: extractedMetrics?.eps ?? null,
          epsReported: extractedMetrics?.eps ?? null,
          epsReportedPeriod: extractedMetrics?.periodLabel ?? null,
          peRatioTtm: extractedMetrics?.pe ?? null,
          peAvg3to5Yr: null,
          pbRatio: extractedMetrics?.pb ?? null,
          pbAvg3to5Yr: null,
          roeTtmPct: extractedMetrics?.roePct ?? null,
          bookValueAdj: extractedMetrics?.bvps ?? null,
          generalInfo: null,
          quarterlyPerformance: [],
          recentPriceHistory: [],
          announcements: [],
          summary:
            typeof parsed?.summary === 'string' && parsed.summary.trim()
              ? parsed.summary.trim()
              : `NepseAlpha search-grounded quarterly summary extracted for ${symbol}.`,
          quarterlySignals: strArr(parsed?.quarterlySignals, 6),
          valuationAndTechnicalNotes: strArr(parsed?.valuationAndTechnicalNotes, 5),
          dividendAndCorporateNotes: strArr(parsed?.dividendAndCorporateNotes, 5),
          extractedMetrics,
          rawTextExcerpt: (response.text || '').slice(0, 6000),
          citations: citations.length > 0 ? citations.slice(0, 8) : [{ title: `NepseAlpha ${symbol}`, uri: searchUrl }],
          warning: cloudflareBlocked
            ? 'Direct HTTP blocked by Cloudflare Turnstile; extracted via Gemini Search Grounding (site:nepsealpha.com).'
            : null,
        };
      } catch (err) {
        snapshot = {
          symbol,
          companyName,
          searchUrl,
          infoUrl: `https://nepsealpha.com/stocks/${encodeURIComponent(symbol)}/info`,
          fetchedAt: nowIso,
          sourceMode: cloudflareBlocked ? 'cloudflare_blocked' : 'not_attempted',
          sector,
          listedDate: null,
          sentimentToday: null,
          ltp: null,
          changePct: null,
          volume: null,
          asOfDate: null,
          marketCapNpr: null,
          paidUpCapitalNpr: null,
          week52HighAdj: null,
          week52LowAdj: null,
          epsTtm: null,
          epsReported: null,
          epsReportedPeriod: null,
          peRatioTtm: null,
          peAvg3to5Yr: null,
          pbRatio: null,
          pbAvg3to5Yr: null,
          roeTtmPct: null,
          bookValueAdj: null,
          generalInfo: null,
          quarterlyPerformance: [],
          recentPriceHistory: [],
          announcements: [],
          summary: null,
          quarterlySignals: [],
          valuationAndTechnicalNotes: [],
          dividendAndCorporateNotes: [],
          extractedMetrics: null,
          rawTextExcerpt: null,
          citations: [{ title: `NepseAlpha ${symbol}`, uri: searchUrl }],
          warning: `NepseAlpha Gemini extraction fallback failed: ${err instanceof Error ? err.message : 'error'}`,
        };
      }
    }

    // 4. Re-use previously saved NepseAlpha snapshot if fresh HTTP hit Cloudflare & no GEMINI_API_KEY
    if (!snapshot) {
      const repoNa = new FundamentalsRepository(getAppDb(dataDir));
      const fromDbNa = repoNa.getCompanyIntel(symbol)?.nepseAlpha as NepseAlphaIntelSnapshot | null;
      if (fromDbNa && fromDbNa.sourceMode !== 'cloudflare_blocked' && fromDbNa.summary) {
        return {
          snapshot: fromDbNa,
          quarterlyUpsertedPeriods: [],
          rawTextPath: path.relative(process.cwd(), safeResolve(alphaDir, 'nepsealpha-intel.txt')),
        };
      }
      const prevPath = safeResolve(alphaDir, 'nepsealpha-intel.json');
      if (fs.existsSync(prevPath)) {
        try {
          const prev = JSON.parse(fs.readFileSync(prevPath, 'utf8')) as NepseAlphaIntelSnapshot;
          if (prev && prev.sourceMode !== 'cloudflare_blocked' && prev.summary) {
            repoNa.upsertCompanyIntel(symbol, { nepseAlpha: prev });
            return {
              snapshot: prev,
              quarterlyUpsertedPeriods: [],
              rawTextPath: path.relative(process.cwd(), safeResolve(alphaDir, 'nepsealpha-intel.txt')),
            };
          }
        } catch {
          // ignore
        }
      }

      snapshot = {
        symbol,
        companyName,
        searchUrl,
        infoUrl: `https://nepsealpha.com/stocks/${encodeURIComponent(symbol)}/info`,
        fetchedAt: nowIso,
        sourceMode: cloudflareBlocked ? 'cloudflare_blocked' : 'not_attempted',
        sector,
        listedDate: null,
        sentimentToday: null,
        ltp: null,
        changePct: null,
        volume: null,
        asOfDate: null,
        marketCapNpr: null,
        paidUpCapitalNpr: null,
        week52HighAdj: null,
        week52LowAdj: null,
        epsTtm: null,
        epsReported: null,
        epsReportedPeriod: null,
        peRatioTtm: null,
        peAvg3to5Yr: null,
        pbRatio: null,
        pbAvg3to5Yr: null,
        roeTtmPct: null,
        bookValueAdj: null,
        generalInfo: null,
        quarterlyPerformance: [],
        recentPriceHistory: [],
        announcements: [],
        summary: null,
        quarterlySignals: [],
        valuationAndTechnicalNotes: [],
        dividendAndCorporateNotes: [],
        extractedMetrics: null,
        rawTextExcerpt: null,
        citations: [{ title: `NepseAlpha ${symbol}`, uri: searchUrl }],
        warning: cloudflareBlocked
          ? 'NepseAlpha direct fetch encountered Cloudflare Turnstile (403). Configure GEMINI_API_KEY for Google Search extraction of NepseAlpha quarterly reports, or import saved NepseAlpha HTML.'
          : 'NepseAlpha unavailable right now.',
      };
    }
  }

  // Save NepseAlpha files permanently inside data/knowledge-archive/nepsealpha-raw/<SYMBOL>/
  const jsonAbs = safeResolve(alphaDir, 'nepsealpha-intel.json');
  const txtAbs = safeResolve(alphaDir, 'nepsealpha-intel.txt');
  const htmlAbs = safeResolve(alphaDir, 'nepsealpha-raw.html');

  if (rawHtmlSaved) {
    fs.writeFileSync(htmlAbs, rawHtmlSaved, 'utf8');
  }

  const finalSnapshot: NepseAlphaIntelSnapshot = snapshot!;

  const txtLines = [
    `# NepseAlpha Intelligence — ${symbol} (${companyName})`,
    `Source: ${finalSnapshot.searchUrl}`,
    `Mode: ${finalSnapshot.sourceMode} | FetchedAt: ${finalSnapshot.fetchedAt}`,
    finalSnapshot.summary ? `\nSummary:\n${finalSnapshot.summary}` : '',
    finalSnapshot.quarterlySignals.length
      ? `\nQuarterly Signals:\n- ${finalSnapshot.quarterlySignals.join('\n- ')}`
      : '',
    finalSnapshot.valuationAndTechnicalNotes.length
      ? `\nValuation & Ratios:\n- ${finalSnapshot.valuationAndTechnicalNotes.join('\n- ')}`
      : '',
    finalSnapshot.dividendAndCorporateNotes.length
      ? `\nDividend & Corporate Notes:\n- ${finalSnapshot.dividendAndCorporateNotes.join('\n- ')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const jsonPayload = JSON.stringify(finalSnapshot, null, 2);
  new FundamentalsRepository(getAppDb(dataDir)).upsertCompanyIntel(symbol, {
    nepseAlpha: finalSnapshot,
  });
  fs.writeFileSync(jsonAbs, jsonPayload, 'utf8');
  fs.writeFileSync(txtAbs, txtLines, 'utf8');

  // Register in manifest when substantive content exists
  if (finalSnapshot.sourceMode !== 'cloudflare_blocked' && finalSnapshot.sourceMode !== 'not_attempted') {
    const manifest = loadArchiveManifest(dataDir);
    const docId = `${symbol}:nepsealpha-intel`;
    manifest[docId] = {
      docId,
      symbol,
      companyName,
      fiscalYear:
        finalSnapshot.extractedMetrics && 'fiscalYear' in finalSnapshot.extractedMetrics
          ? (finalSnapshot.extractedMetrics.fiscalYear as string | null) ?? null
          : null,
      docType: 'nepsealpha_intel',
      title: `${symbol} NepseAlpha Quarterly & Profile Intelligence (${finalSnapshot.sourceMode})`,
      sourceUrl: finalSnapshot.searchUrl,
      savedFilePath: path.relative(process.cwd(), jsonAbs),
      textFilePath: path.relative(process.cwd(), txtAbs),
      distilledFilePath: path.relative(process.cwd(), jsonAbs),
      sha256: sha256Hex(jsonPayload),
      byteSize: Buffer.byteLength(jsonPayload, 'utf8'),
      textLength: txtLines.length,
      immutable: false,
      archivedAt: nowIso,
      aiDistilled: snapshot.sourceMode === 'gemini_grounded',
      modelUsed: snapshot.sourceMode === 'gemini_grounded' ? PRIMARY_MODEL : snapshot.sourceMode,
      summarySnippet: (snapshot.summary || txtLines).slice(0, 260),
    };
    saveArchiveManifest(dataDir, manifest);
  }

  // Cross-fill missing quarterly record into FundamentalVault when verified metrics were extracted
  const quarterlyUpsertedPeriods: string[] = [];
  const emRaw = finalSnapshot.extractedMetrics;
  const em =
    emRaw && 'fiscalYear' in emRaw && 'quarter' in emRaw
      ? (emRaw as NepseAlphaQuarterlyMetricSnapshot)
      : null;
  if (
    em &&
    em.fiscalYear &&
    em.quarter &&
    (em.eps !== null || em.netProfitCr !== null || em.roePct !== null || em.bvps !== null)
  ) {
    vault.initIfNeeded();
    if (!vault.hasQuarterData(symbol, em.fiscalYear, em.quarter)) {
      const ledger = vault.getCompanyLedger(symbol);
      const periodHeader =
        em.quarter === 'Annual'
          ? `Annual ${em.fiscalYear}`
          : `${em.quarter === 'Q1' ? '1st Quarter' : em.quarter === 'Q2' ? '2nd Quarter' : em.quarter === 'Q3' ? '3rd Quarter' : '4th Quarter'} ${em.fiscalYear}`;

      const moneyRows: Array<{ label: string; val: number | null }> = [
        { label: 'Revenue', val: em.revenueCr },
        { label: 'Net Profit', val: em.netProfitCr },
        { label: 'Share Capital', val: em.paidUpCapitalCr },
        { label: 'Reserves', val: em.reservesCr },
      ];
      const ratioRows: Array<{ label: string; val: number | null }> = [
        { label: 'Basic Earnings Per Share', val: em.eps },
        { label: 'Net Worth Per Share', val: em.bvps },
        { label: 'Return on Equity', val: em.roePct },
        { label: 'Return on Assets', val: em.roaPct },
        { label: 'P/E Ratio', val: em.pe },
        { label: 'P/B Ratio', val: em.pb },
        { label: 'Non-Performing Loan (%)', val: em.nplPct },
        { label: 'Capital Adequacy Ratio (%)', val: em.carPct },
        { label: 'Solvency Ratio', val: em.solvencyRatio },
      ];

      const alphaSnap: CompanyFinancialSnapshot = {
        symbol,
        companyName: ledger?.companyName || companyName,
        sector: ledger?.sector || sector,
        companyId: '',
        scrapedAt: nowIso,
        sourceUrl: searchUrl,
        periods: [periodHeader],
        tabs: [
          {
            key: 'profit_loss',
            title: 'NepseAlpha Financials (Rs. in Crore)',
            headers: ['Particulars (in Crore)', periodHeader],
            rows: moneyRows
              .filter((r) => r.val !== null)
              .map((r) => ({
                section: 'NepseAlpha Summary',
                isSectionHeader: false,
                particulars: r.label,
                values: [String(r.val)],
                numericValues: [r.val],
              })),
          },
          {
            key: 'key_metrics',
            title: 'NepseAlpha Ratios',
            headers: ['Particulars', periodHeader],
            rows: ratioRows
              .filter((r) => r.val !== null)
              .map((r) => ({
                section: 'Ratios',
                isSectionHeader: false,
                particulars: r.label,
                values: [String(r.val)],
                numericValues: [r.val],
              })),
          },
        ],
      };

      const recs = normalizeShareSansarSnapshot(alphaSnap);
      for (const rec of recs) {
        rec.dataSource = 'ShareSansar + Official Search';
        rec.validationStatus = 'CrossChecked';
        rec.validationNotes = Array.from(
          new Set([
            ...rec.validationNotes,
            `Cross-filled via NepseAlpha (${finalSnapshot.sourceMode})`,
          ])
        );
        vault.upsertStatementRecord(rec, [
          {
            title: `${symbol} ${rec.periodLabel} NepseAlpha`,
            uri: searchUrl,
            category: 'Financial Portal',
          },
        ]);
        quarterlyUpsertedPeriods.push(rec.periodLabel);
      }
      if (quarterlyUpsertedPeriods.length > 0) {
        vault.writeConsolidatedQuarterlyCsv();
      }
    }
  }

  return {
    snapshot: finalSnapshot,
    quarterlyUpsertedPeriods,
    rawTextPath: path.relative(process.cwd(), txtAbs),
  };
}

export async function scrapeCompanyNewsAndDisclosuresFromShareSansar(
  store: MarketStore,
  vault: FundamentalVault,
  options: {
    symbol: string;
    dataDir?: string;
    fetchArticles?: boolean;
    maxArticlesToFetch?: number;
    maxNewsRows?: number;
    syncQuarterlyWidget?: boolean;
    fetchImpl?: typeof fetch;
  }
): Promise<{
  snapshot: ShareSansarCompanyFeedSnapshot;
  newItemsCount: number;
  articlesFetchedCount: number;
  quarterlyPeriodsUpserted: string[];
  feedFilePath: string;
  errors: string[];
}> {
  const symbol = sanitizeSymbol(options.symbol);
  const dataDir = options.dataDir
    ? path.resolve(options.dataDir)
    : path.resolve(vault.vaultDir, '..', '..');
  const fetchArticles = options.fetchArticles !== false;
  const maxArticlesToFetch = Math.max(0, Math.min(20, options.maxArticlesToFetch ?? 10));
  const maxNewsRows = Math.max(10, Math.min(50, options.maxNewsRows ?? 30));
  const fetchImpl = options.fetchImpl ?? fetch;
  const { companyName: fallbackName, sector: fallbackSector } = resolveCompanyMeta(
    store,
    vault,
    symbol
  );

  const archiveRoot = path.resolve(dataDir, 'knowledge-archive');
  const rawDir = safeResolve(archiveRoot, 'sharesansar-raw', symbol);
  fs.mkdirSync(rawDir, { recursive: true });

  const feedJsonAbs = safeResolve(rawDir, 'company-feed.json');
  const feedTxtAbs = safeResolve(rawDir, 'company-feed.txt');
  const articlesAbs = safeResolve(rawDir, 'company-articles.json');

  const existingFeed = loadSavedCompanyFeedSnapshot(dataDir, symbol);
  const intelRepo = new FundamentalsRepository(getAppDb(dataDir));
  const dbIntel = intelRepo.getCompanyIntel(symbol);
  let savedArticles: Record<
    string,
    { url: string; title: string; publishedDate: string; bodyText: string; attachedFileUrls: string[] }
  > = {};
  if (dbIntel?.articlesCache && typeof dbIntel.articlesCache === 'object') {
    savedArticles = dbIntel.articlesCache as typeof savedArticles;
  } else if (fs.existsSync(articlesAbs)) {
    try {
      savedArticles = JSON.parse(fs.readFileSync(articlesAbs, 'utf8'));
      intelRepo.upsertCompanyIntel(symbol, { articlesCache: savedArticles });
    } catch {
      savedArticles = {};
    }
  }

  const companyUrl = validateFeedUrl(`https://www.sharesansar.com/company/${symbol.toLowerCase()}`);
  const errors: string[] = [];

  // 1. Load ShareSansar company page to capture CSRF _token, session cookies, and #companyid
  let companyId: string | null = existingFeed?.companyId ?? null;
  let companyName = existingFeed?.companyName || fallbackName;
  let sector = existingFeed?.sector || fallbackSector;
  let csrfToken = '';
  let cookies = '';

  const companyRes = await fetchImpl(companyUrl, {
    signal: AbortSignal.timeout(15000),
    headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
  });
  if (!companyRes.ok) {
    throw new Error(`ShareSansar company page returned HTTP ${companyRes.status} for ${symbol}`);
  }
  cookies = extractCookies(companyRes);
  const companyHtml = await companyRes.text();
  const $page = cheerio.load(companyHtml);
  csrfToken =
    $page('meta[name="_token"]').attr('content') ||
    $page('meta[name=_token]').attr('content') ||
    $page('input[name="_token"]').val()?.toString() ||
    '';
  companyId = $page('#companyid').text().trim() || companyId;
  const pageTitle = $page('title').text().trim();
  if (pageTitle && !/404|not found/i.test(pageTitle)) {
    companyName = pageTitle.split('- ||')[0]?.trim() || companyName;
  }
  const pageSector = $page('#sector').text().trim();
  if (pageSector) sector = pageSector;

  if (!companyId || !csrfToken) {
    throw new Error(`ShareSansar companyId or CSRF token missing for ${symbol}`);
  }

  const ajaxHeaders: Record<string, string> = {
    'User-Agent': BROWSER_UA,
    'X-CSRF-Token': csrfToken,
    'X-Requested-With': 'XMLHttpRequest',
    Referer: companyUrl,
    ...(cookies ? { Cookie: cookies } : {}),
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    Accept: 'application/json, text/javascript, */*; q=0.01',
  };

  const postDataTables = async <T extends Record<string, unknown>>(
    endpoint: string,
    length: number
  ): Promise<T[]> => {
    try {
      const targetUrl = validateFeedUrl(`https://www.sharesansar.com/${endpoint}`);
      const res = await fetchImpl(targetUrl, {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers: ajaxHeaders,
        body: new URLSearchParams({
          draw: '1',
          start: '0',
          length: String(length),
          company: companyId!,
        }).toString(),
      });
      if (!res.ok) {
        errors.push(`${endpoint}: HTTP ${res.status}`);
        return [];
      }
      const json = (await res.json()) as { data?: T[] };
      return Array.isArray(json?.data) ? json.data : [];
    } catch (err) {
      errors.push(`${endpoint}: ${err instanceof Error ? err.message : 'fetch failed'}`);
      return [];
    }
  };

  // 2. Fetch all 7 ShareSansar company tabs (News, Events, Announcements, Dividends, AGM, Right Share, Auction)
  const [rawNews, rawEvents, rawAnnouncements, rawDividends, rawAgms, rawRights, rawAuctions] =
    await Promise.all([
      postDataTables<{ title?: string; slug?: string; published_date?: string }>(
        'company-news',
        maxNewsRows
      ),
      postDataTables<{ title?: string; slug?: string; published_date?: string }>(
        'company-events',
        maxNewsRows
      ),
      postDataTables<{ title?: string; slug?: string; published_date?: string }>(
        'company-announcements',
        maxNewsRows
      ),
      postDataTables<Record<string, unknown>>('company-dividend', 25),
      postDataTables<Record<string, unknown>>('company-agm', 25),
      postDataTables<Record<string, unknown>>('company-rightshare', 25),
      postDataTables<Record<string, unknown>>('company-auction', 25),
    ]);

  const mapNewsRows = (
    rows: Array<{ title?: string; slug?: string; published_date?: string }>,
    category: ShareSansarCompanyNewsItem['category']
  ): ShareSansarCompanyNewsItem[] => {
    const out: ShareSansarCompanyNewsItem[] = [];
    for (const r of rows) {
      const link = extractAnchorLink(r.title, companyUrl);
      if (!link.title) continue;
      const publishedDate = normalizeIsoDate(r.published_date) || getNepalDateStr();
      const articleCached = link.url ? savedArticles[link.url] : undefined;
      out.push({
        id: sha1Short(`${category}|${link.url || link.title}|${publishedDate}`),
        category,
        title: link.title,
        slug: typeof r.slug === 'string' ? r.slug.trim() || null : null,
        url: link.url,
        publishedDate,
        bodyText: articleCached?.bodyText ?? null,
        attachedFileUrls: articleCached?.attachedFileUrls,
      });
    }
    return out;
  };

  const incomingNews = mapNewsRows(rawNews, 'news');
  const incomingEvents = mapNewsRows(rawEvents, 'event');
  const incomingAnnouncements = mapNewsRows(rawAnnouncements, 'announcement');

  const newsMerged = mergeNewsLists(incomingNews, existingFeed?.news ?? [], 120);
  const eventsMerged = mergeNewsLists(incomingEvents, existingFeed?.events ?? [], 100);
  const annMerged = mergeNewsLists(
    incomingAnnouncements,
    existingFeed?.announcements ?? [],
    120
  );

  const dividends: ShareSansarCompanyDividendItem[] = rawDividends.map((d) => {
    const bonusPct = parseOptionalNumber(d.bonus_share);
    const cashPct = parseOptionalNumber(d.cash_dividend);
    const totalPct = parseOptionalNumber(d.total_dividend);
    return {
      fiscalYear:
        typeof d.year === 'string' && d.year.trim() ? normalizeFiscalYear(d.year.trim()) : null,
      bonusPct,
      cashPct,
      totalPct,
      bonusSharePct: bonusPct,
      cashDividendPct: cashPct,
      totalDividendPct: totalPct,
      announcementDate: normalizeIsoDate(d.announcement_date),
      bookCloseDate: normalizeIsoDate(d.bookclose_date),
      distributionDate: normalizeIsoDate(d.distribution_date),
      bonusListingDate: normalizeIsoDate(d.bonus_listing_date),
    };
  });

  const agms: ShareSansarCompanyAgmItem[] = rawAgms.map((a) => {
    const agm = stripHtmlText(String(a.agm || 'AGM'));
    return {
      agm,
      agmLabel: agm,
      meetingDate: normalizeIsoDate(a.meeting_date),
      bookCloseDate: normalizeIsoDate(a.bookclose_date),
      venueTime: stripHtmlText(String(a.venue_time || '')) || null,
      agenda: stripHtmlText(String(a.agenda || '')) || null,
    };
  });

  const rightShares: ShareSansarCompanyRightShareItem[] = rawRights.map((r) => {
    const ratioValue = String(r.ratio_value || '').trim() || 'Right';
    const bookCloseDate = normalizeIsoDate(r.final_date);
    let announcementUrl: string | null = null;
    if (typeof r.announcement_link === 'string' && r.announcement_link.trim()) {
      try {
        announcementUrl = validateFeedUrl(r.announcement_link.trim());
      } catch {
        announcementUrl = null;
      }
    }
    return {
      ratioValue,
      ratio: ratioValue,
      ratioPct: parseRatioPct(ratioValue),
      totalUnits: parseOptionalNumber(r.total_units),
      issuePrice: parseOptionalNumber(r.issue_price),
      openingDate: normalizeIsoDate(r.opening_date),
      closingDate: normalizeIsoDate(r.closing_date),
      bookCloseDate,
      finalDate: bookCloseDate,
      listingDate: normalizeIsoDate(r.listing_date),
      issueManager:
        typeof r.issue_manager === 'string' && r.issue_manager.trim()
          ? r.issue_manager.trim()
          : null,
      announcementUrl,
    };
  });

  const auctions: ShareSansarCompanyAuctionItem[] = rawAuctions.map((a) => {
    let announcementUrl: string | null = null;
    if (typeof a.announcement_link === 'string' && a.announcement_link.trim()) {
      try {
        announcementUrl = validateFeedUrl(a.announcement_link.trim());
      } catch {
        announcementUrl = null;
      }
    }
    const totalAuctionUnits = parseOptionalNumber(a.total_auction);
    return {
      shareType:
        typeof a.displayable_share_type === 'string' && a.displayable_share_type.trim()
          ? a.displayable_share_type.trim()
          : 'Shares',
      totalAuctionUnits,
      totalAuction: totalAuctionUnits,
      totalAllotted: parseOptionalNumber(a.total_alloted),
      bidOpeningDate: normalizeIsoDate(a.bid_opening_date),
      cutOffPrice: parseOptionalNumber(a.cut_off_price),
      openingDate: normalizeIsoDate(a.opening_date),
      closingDate: normalizeIsoDate(a.closing_date),
      issueManager:
        typeof a.issue_manager === 'string' && a.issue_manager.trim()
          ? a.issue_manager.trim()
          : null,
      announcementUrl,
    };
  });

  // 3. Deduplicated full article body fetching (ONLY unseen recent articles!)
  let articlesFetchedCount = 0;
  const quarterlyPeriodsUpserted: string[] = [];
  let workingQuarterSnapshot: CompanyFinancialSnapshot | null = null;

  if (fetchArticles && maxArticlesToFetch > 0) {
    const combinedRecent = [
      ...annMerged.merged.slice(0, 8),
      ...newsMerged.merged.slice(0, 8),
      ...eventsMerged.merged.slice(0, 6),
    ].sort((a, b) => (b.publishedDate || '').localeCompare(a.publishedDate || ''));

    const unseenTargets = combinedRecent
      .filter((item) => item.url && !savedArticles[item.url])
      .slice(0, maxArticlesToFetch);

    for (let i = 0; i < unseenTargets.length; i += 3) {
      const chunk = unseenTargets.slice(i, i + 3);
      await Promise.allSettled(
        chunk.map(async (item) => {
          if (!item.url) return;
          const res = await fetchImpl(item.url, {
            signal: AbortSignal.timeout(12000),
            headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
          });
          if (!res.ok) return;
          const html = await res.text();
          articlesFetchedCount++;
          const extracted = extractArticleBodyAndAttachments(html, item.url);
          savedArticles[item.url] = {
            url: item.url,
            title: item.title,
            publishedDate: item.publishedDate || getNepalDateStr(),
            bodyText: extracted.bodyText,
            attachedFileUrls: extracted.attachedFileUrls,
          };
          item.bodyText = extracted.bodyText;
          item.attachedFileUrls = extracted.attachedFileUrls;

          // Automatically parse any HTML financial tables inside earnings news!
          const parsedSnap = parseShareSansarNewsTables(html, {
            symbol,
            companyName,
            sector,
            companyId: companyId || '',
            sourceUrl: item.url,
            scrapedAt: item.publishedDate
              ? `${item.publishedDate}T06:00:00.000Z`
              : new Date().toISOString(),
          });
          if (parsedSnap) {
            workingQuarterSnapshot = workingQuarterSnapshot
              ? mergeFinancialSnapshots(workingQuarterSnapshot, parsedSnap)
              : parsedSnap;
          }
        })
      );
    }

    if (articlesFetchedCount > 0) {
      intelRepo.upsertCompanyIntel(symbol, { articlesCache: savedArticles });
      fs.writeFileSync(articlesAbs, JSON.stringify(savedArticles, null, 2), 'utf8');
    }
  }

  // Re-attach cached article bodies onto latest items
  for (const list of [newsMerged.merged, eventsMerged.merged, annMerged.merged]) {
    for (const item of list) {
      if (item.url && savedArticles[item.url]) {
        item.bodyText = savedArticles[item.url].bodyText;
        item.attachedFileUrls = savedArticles[item.url].attachedFileUrls;
      }
    }
  }

  // 4. Sync ShareSansar Quarterly Reports widget when requested or on live crawl
  const shouldSyncQuarterly =
    options.syncQuarterlyWidget !== undefined
      ? options.syncQuarterlyWidget
      : !options.fetchImpl;
  if (shouldSyncQuarterly) {
    try {
      const widgetSnap = await scrapeCompanyFinancials(dataDir, symbol);
      workingQuarterSnapshot = workingQuarterSnapshot
        ? mergeFinancialSnapshots(widgetSnap, workingQuarterSnapshot)
        : widgetSnap;
    } catch {
      // non-fatal if quarterly widget temporarily unavailable
    }
  }

  if (workingQuarterSnapshot) {
    vault.initIfNeeded();
    const recs = normalizeShareSansarSnapshot(workingQuarterSnapshot);
    for (const rec of recs) {
      vault.upsertStatementRecord(rec, [
        {
          title: `${symbol} ${rec.periodLabel} ShareSansar Feed`,
          uri: rec.sourceUrl || companyUrl,
          category: 'ShareSansar',
        },
      ]);
      if (!quarterlyPeriodsUpserted.includes(rec.periodLabel)) {
        quarterlyPeriodsUpserted.push(rec.periodLabel);
      }
    }
    if (quarterlyPeriodsUpserted.length > 0) {
      vault.writeConsolidatedQuarterlyCsv();
    }
  }

  const newItemsCount =
    newsMerged.addedCount +
    eventsMerged.addedCount +
    annMerged.addedCount +
    Math.max(0, dividends.length - (existingFeed?.dividends?.length ?? 0)) +
    Math.max(0, agms.length - (existingFeed?.agms?.length ?? 0)) +
    Math.max(0, rightShares.length - (existingFeed?.rightShares?.length ?? 0)) +
    Math.max(0, auctions.length - (existingFeed?.auctions?.length ?? 0));

  const snapshot: ShareSansarCompanyFeedSnapshot = {
    symbol,
    companyId,
    companyName,
    sector,
    sourceUrl: companyUrl,
    lastScrapedAt: new Date().toISOString(),
    counts: {
      news: newsMerged.merged.length,
      events: eventsMerged.merged.length,
      announcements: annMerged.merged.length,
      dividends: dividends.length,
      agms: agms.length,
      rightShares: rightShares.length,
      auctions: auctions.length,
      archivedArticleBodies: Object.keys(savedArticles).length,
    },
    news: newsMerged.merged,
    events: eventsMerged.merged,
    announcements: annMerged.merged,
    dividends,
    agms,
    rightShares,
    auctions,
    nepseAlpha: existingFeed?.nepseAlpha ?? null,
    distillation: existingFeed?.distillation ?? null,
  };

  // Write human-readable permanent text snapshot alongside JSON
  const txtSections = [
    `# ${symbol} (${companyName}) — ShareSansar Full Company Feed`,
    `Sector: ${sector} | Source: ${companyUrl} | Scraped: ${snapshot.lastScrapedAt}`,
    `\n## Dividends (${dividends.length})`,
    ...dividends.map(
      (d) =>
        `- FY ${d.fiscalYear || '?'} | Bonus ${d.bonusPct ?? 0}% | Cash ${d.cashPct ?? 0}% | Total ${d.totalPct ?? 0}% | BookClose ${d.bookCloseDate || '—'}`
    ),
    `\n## AGM History (${agms.length})`,
    ...agms.map(
      (a) => `- ${a.agm} (${a.meetingDate || '—'}, BookClose ${a.bookCloseDate || '—'}): ${a.agenda || '—'}`
    ),
    `\n## Right Shares (${rightShares.length})`,
    ...rightShares.map(
      (r) =>
        `- ${r.ratioValue} (${r.totalUnits ?? '—'} units @ Rs ${r.issuePrice ?? 100}) | ${r.openingDate || '—'} to ${r.closingDate || '—'}`
    ),
    `\n## Auctions (${auctions.length})`,
    ...auctions.map(
      (a) => `- ${a.shareType}: ${a.totalAuctionUnits ?? '—'} units (Cut-off Rs ${a.cutOffPrice ?? '—'})`
    ),
    `\n## Recent Announcements (${annMerged.merged.length})`,
    ...annMerged.merged
      .slice(0, 20)
      .map((n) => `[${n.publishedDate}] ${n.title}${n.bodyText ? `\n  ${n.bodyText.slice(0, 350)}` : ''}`),
    `\n## Recent Events (${eventsMerged.merged.length})`,
    ...eventsMerged.merged
      .slice(0, 15)
      .map((n) => `[${n.publishedDate}] ${n.title}${n.bodyText ? `\n  ${n.bodyText.slice(0, 300)}` : ''}`),
    `\n## Recent News (${newsMerged.merged.length})`,
    ...newsMerged.merged
      .slice(0, 20)
      .map((n) => `[${n.publishedDate}] ${n.title}${n.bodyText ? `\n  ${n.bodyText.slice(0, 350)}` : ''}`),
  ];

  const feedJsonText = JSON.stringify(snapshot, null, 2);
  const feedPlainText = txtSections.join('\n');
  intelRepo.upsertCompanyIntel(symbol, { shareSansar: snapshot });
  fs.writeFileSync(feedJsonAbs, feedJsonText, 'utf8');
  fs.writeFileSync(feedTxtAbs, feedPlainText, 'utf8');

  const manifest = loadArchiveManifest(dataDir);
  const feedDocId = `${symbol}:sharesansar-company-feed`;
  manifest[feedDocId] = {
    docId: feedDocId,
    symbol,
    companyName,
    fiscalYear: dividends[0]?.fiscalYear ?? null,
    docType: 'sharesansar_news',
    title: `${symbol} ShareSansar Full Feed (${snapshot.counts.news} News, ${snapshot.counts.events} Events, ${snapshot.counts.announcements} Announcements, ${snapshot.counts.dividends} Div, ${snapshot.counts.agms} AGM)`,
    sourceUrl: companyUrl,
    savedFilePath: path.relative(process.cwd(), feedJsonAbs),
    textFilePath: path.relative(process.cwd(), feedTxtAbs),
    distilledFilePath: manifest[feedDocId]?.distilledFilePath ?? null,
    sha256: sha256Hex(feedJsonText),
    byteSize: Buffer.byteLength(feedJsonText, 'utf8'),
    textLength: feedPlainText.length,
    immutable: false,
    archivedAt: snapshot.lastScrapedAt,
    aiDistilled: Boolean(snapshot.distillation?.aiDistilled),
    modelUsed: snapshot.distillation?.model ?? null,
    summarySnippet:
      snapshot.distillation?.executiveDigest.slice(0, 260) ??
      annMerged.merged[0]?.title ??
      newsMerged.merged[0]?.title ??
      null,
  };
  saveArchiveManifest(dataDir, manifest);

  return {
    snapshot,
    newItemsCount,
    articlesFetchedCount,
    quarterlyPeriodsUpserted,
    feedFilePath: path.relative(process.cwd(), feedJsonAbs),
    errors,
  };
}

function buildStructuredRecordsFromSnapshot(
  snapshot: ShareSansarCompanyFeedSnapshot
): {
  corporateActions: CorporateActionRecord[];
  lockInEvents: LockInEventRecord[];
  notices: RegulatoryKbNotice[];
  detectedLockInFlag: boolean;
} {
  const sym = snapshot.symbol;
  const nowIso = new Date().toISOString();
  const todayIso = getNepalDateStr();
  const corporateActions: CorporateActionRecord[] = [];
  const lockInEvents: LockInEventRecord[] = [];
  const notices: RegulatoryKbNotice[] = [];
  let detectedLockInFlag = false;

  for (const d of snapshot.dividends.slice(0, 10)) {
    if ((d.bonusPct ?? 0) === 0 && (d.cashPct ?? 0) === 0) continue;
    const status: CorporateActionRecord['status'] =
      d.distributionDate && d.distributionDate <= todayIso
        ? 'Completed'
        : d.bookCloseDate && d.bookCloseDate < todayIso
          ? 'Book Closed'
          : 'Proposed';
    const headline = [
      d.fiscalYear ? `FY ${d.fiscalYear}` : null,
      d.bonusPct ? `${d.bonusPct}% Bonus` : null,
      d.cashPct ? `${d.cashPct}% Cash` : null,
      d.bookCloseDate ? `Book Close ${d.bookCloseDate}` : null,
    ]
      .filter(Boolean)
      .join(' · ');

    corporateActions.push({
      id: sha1Short(`ca|${sym}|div|${d.fiscalYear || ''}|${d.bookCloseDate || d.announcementDate || ''}`),
      symbol: sym,
      companyName: snapshot.companyName,
      fiscalYear: d.fiscalYear,
      actionType: 'Dividend',
      bonusPct: d.bonusPct,
      cashPct: d.cashPct,
      rightRatioPct: null,
      bookClosureDate: d.bookCloseDate,
      exDate: d.bookCloseDate,
      agmDate: null,
      status,
      headline,
      sourceLabel: 'ShareSansar Dividend History',
      sourceUrl: snapshot.sourceUrl,
      retrievedAt: nowIso,
      method: 'Portal Feed',
    });
  }

  for (const a of snapshot.agms.slice(0, 5)) {
    const status: CorporateActionRecord['status'] =
      a.meetingDate && a.meetingDate < todayIso ? 'Completed' : 'Proposed';
    corporateActions.push({
      id: sha1Short(`ca|${sym}|agm|${a.agm}|${a.meetingDate || a.bookCloseDate || ''}`),
      symbol: sym,
      companyName: snapshot.companyName,
      fiscalYear: null,
      actionType: 'AGM',
      bonusPct: null,
      cashPct: null,
      rightRatioPct: null,
      bookClosureDate: a.bookCloseDate,
      exDate: a.bookCloseDate,
      agmDate: a.meetingDate,
      status,
      headline: `${a.agm}${a.meetingDate ? ` (${a.meetingDate})` : ''}${a.agenda ? ` · ${a.agenda.slice(0, 90)}` : ''}`,
      sourceLabel: 'ShareSansar AGM History',
      sourceUrl: snapshot.sourceUrl,
      retrievedAt: nowIso,
      method: 'Portal Feed',
    });
  }

  for (const r of snapshot.rightShares.slice(0, 6)) {
    const status: CorporateActionRecord['status'] =
      r.closingDate && r.closingDate < todayIso ? 'Completed' : 'Proposed';
    corporateActions.push({
      id: sha1Short(`ca|${sym}|right|${r.ratioValue}|${r.openingDate || r.bookCloseDate || ''}`),
      symbol: sym,
      companyName: snapshot.companyName,
      fiscalYear: null,
      actionType: 'Right Share',
      bonusPct: null,
      cashPct: null,
      rightRatioPct: r.ratioPct,
      bookClosureDate: r.bookCloseDate,
      exDate: r.bookCloseDate,
      agmDate: null,
      status,
      headline: `Right Share ${r.ratioValue}${r.issuePrice ? ` @ Rs ${r.issuePrice}` : ''}${r.openingDate ? ` (${r.openingDate} to ${r.closingDate || '—'})` : ''}`,
      sourceLabel: 'ShareSansar Right Share History',
      sourceUrl: r.announcementUrl || snapshot.sourceUrl,
      retrievedAt: nowIso,
      method: 'Portal Feed',
    });
  }

  const scanItems = [...snapshot.announcements, ...snapshot.events, ...snapshot.news].slice(0, 35);
  for (const item of scanItems) {
    const hay = `${item.title} ${item.bodyText || ''}`;
    if (/lock[-\s]?in|unlock/i.test(hay)) {
      const unlockIso = normalizeIsoDate(hay) || item.publishedDate || todayIso;
      const cat: LockInEventRecord['shareholderCategory'] = /promoter/i.test(hay)
        ? 'Promoter'
        : /local|affected/i.test(hay)
          ? 'Local Affected'
          : /employee/i.test(hay)
            ? 'Employee'
            : 'Mixed';
      if (unlockIso >= todayIso) detectedLockInFlag = true;
      lockInEvents.push({
        id: sha1Short(`lock|${sym}|${unlockIso}|${cat}`),
        symbol: sym,
        companyName: snapshot.companyName,
        shareholderCategory: cat,
        unlockDate: unlockIso,
        lockedShares: null,
        pctOfTotalShares: null,
        headline: item.title,
        sourceLabel: 'ShareSansar Company Disclosure',
        sourceUrl: item.url || snapshot.sourceUrl,
        retrievedAt: nowIso,
        method: 'Portal Feed',
      });
    }

    let agency: RegulatoryAgency | null = null;
    if (/icra|icranp/i.test(hay)) agency = 'ICRA';
    else if (/care[-\s]?np|care\s*ratings/i.test(hay)) agency = 'CARE';
    else if (/infomerics|irn/i.test(hay)) agency = 'INFOMERICS';
    else if (/sebon|securities\s*board/i.test(hay)) agency = 'SEBON';
    else if (/\bnia\b|insurance\s*authority|beema/i.test(hay)) agency = 'NIA';
    else if (/\bnrb\b|rastra\s*bank/i.test(hay)) agency = 'NRB';
    else if (/cdsc/i.test(hay)) agency = 'CDSC';

    if (agency) {
      notices.push({
        id: sha1Short(`${agency}|${item.title}|${item.url || ''}`),
        agency,
        title: item.title.slice(0, 180),
        publishedDate: item.publishedDate || todayIso,
        summary: (item.bodyText || item.title).slice(0, 360),
        url: item.url || snapshot.sourceUrl,
        symbols: [sym],
        sectorGroups: [classifySectorGroup(snapshot.sector, snapshot.companyName).sectorGroup],
        impact: /upgrade|profit|bonus|approv|launch|waiver|growth|reaffirm/i.test(hay)
          ? 'Positive'
          : /downgrade|penalty|fine|decline|loss|lock[-\s]?in|warning/i.test(hay)
            ? 'Negative'
            : 'Neutral',
        ratingGrade: null,
        ratingOutlook: 'Not Rated',
        retrievedAt: nowIso,
        method: 'Direct Scrape',
      });
    }
  }

  return { corporateActions, lockInEvents, notices, detectedLockInFlag };
}

function buildDeterministicFeedDistillation(
  snapshot: ShareSansarCompanyFeedSnapshot,
  contentHash: string
): ShareSansarCompanyFeedDistillation {
  const sym = snapshot.symbol;
  const allRecent = [...snapshot.announcements.slice(0, 8), ...snapshot.events.slice(0, 6), ...snapshot.news.slice(0, 8)];
  const tailwinds: string[] = [];
  const riskFlags: string[] = [];
  const catalysts: string[] = [];
  const quarterlyTakeaways: string[] = [];

  if (snapshot.dividends[0]) {
    const d = snapshot.dividends[0];
    const line = `Latest dividend (FY ${d.fiscalYear || 'Recent'}): ${d.bonusPct ?? 0}% bonus + ${d.cashPct ?? 0}% cash (${d.totalPct ?? 0}% total).`;
    tailwinds.push(line);
    catalysts.push(line);
  }
  if (snapshot.agms[0]) {
    const a = snapshot.agms[0];
    catalysts.push(`${a.agm} (${a.meetingDate || 'Date TBA'}): ${(a.agenda || '').slice(0, 120)}`);
  }
  if (snapshot.rightShares[0]) {
    const r = snapshot.rightShares[0];
    catalysts.push(`Right share issue ${r.ratioValue} (${r.openingDate || '—'} to ${r.closingDate || '—'}).`);
  }
  if (snapshot.nepseAlpha?.quarterlySignals.length) {
    quarterlyTakeaways.push(...snapshot.nepseAlpha.quarterlySignals.slice(0, 4));
  }

  let ratingMention: string | null = null;
  for (const item of allRecent) {
    const hay = `${item.title} ${item.bodyText || ''}`;
    if (!ratingMention && /icranp|care-np|irn|credit rating/i.test(hay)) {
      ratingMention = item.title;
    }
    if (/net profit|quarterly|q1|q2|q3|q4|premium|revenue/i.test(hay) && quarterlyTakeaways.length < 5) {
      quarterlyTakeaways.push(`[${item.publishedDate}] ${item.title}`);
    }
    if (/launch|growth|profit|dividend|bonus|approv|expansion|dividend/i.test(hay) && tailwinds.length < 5) {
      tailwinds.push(`[${item.publishedDate}] ${item.title}`);
    }
    if (/lock[-\s]?in|unlock|decline|loss|downgrade|action|fine|auction/i.test(hay) && riskFlags.length < 5) {
      riskFlags.push(`[${item.publishedDate}] ${item.title}`);
    }
  }

  const hasWarning = riskFlags.length > 0;
  const standing: RegulatoryStanding = hasWarning ? 'Watch' : tailwinds.length > 0 ? 'Positive' : 'Clean';
  const latestAnn = snapshot.announcements[0]?.title || snapshot.news[0]?.title || 'No recent announcements.';

  return {
    symbol: sym,
    generatedAt: new Date().toISOString(),
    model: 'structured-feed-extractor',
    aiDistilled: false,
    contentHash,
    executiveDigest: `Archived ${snapshot.counts.news} news, ${snapshot.counts.events} events, ${snapshot.counts.announcements} announcements, ${snapshot.counts.dividends} dividends, and ${snapshot.counts.agms} AGMs from ShareSansar${snapshot.nepseAlpha?.summary ? ' + NepseAlpha' : ''}. Latest disclosure: ${latestAnn}`,
    quarterlyTakeaways: quarterlyTakeaways.slice(0, 5),
    tailwinds: tailwinds.slice(0, 5),
    riskFlags: riskFlags.slice(0, 5),
    upcomingCatalysts: catalysts.slice(0, 5),
    regulatoryStanding: standing,
    ratingMention,
    keyDisclosuresSummary: `${latestAnn}${snapshot.nepseAlpha?.summary ? ` · NepseAlpha: ${snapshot.nepseAlpha.summary}` : ''}`.slice(0, 500),
  };
}

export async function distillAndSyncCompanyFeedToKb(
  store: MarketStore,
  vault: FundamentalVault,
  kb: RegulatoryKnowledgeBase,
  snapshot: ShareSansarCompanyFeedSnapshot,
  options: {
    dataDir: string;
    distillWithAi?: boolean;
    force?: boolean;
    aiClientOverride?: GoogleGenAI | null;
  }
): Promise<{
  distillation: ShareSansarCompanyFeedDistillation;
  distilledFilePath: string;
  corporateActionsSynced: number;
  noticesAdded: number;
}> {
  const sym = snapshot.symbol;
  const { sectorGroup } = resolveCompanyMeta(store, vault, sym);
  const archiveRoot = path.resolve(options.dataDir, 'knowledge-archive');
  const rawDir = safeResolve(archiveRoot, 'sharesansar-raw', sym);
  fs.mkdirSync(rawDir, { recursive: true });

  const distJsonAbs = safeResolve(rawDir, 'company-news.distilled.json');
  const distTxtAbs = safeResolve(rawDir, 'company-news.distilled.txt');

  // Hash of feed items + NepseAlpha summary to avoid redundant Gemini calls when feed is unchanged
  const digestMaterial = JSON.stringify({
    news: snapshot.news.slice(0, 12).map((n) => `${n.publishedDate}|${n.title}`),
    events: snapshot.events.slice(0, 8).map((n) => `${n.publishedDate}|${n.title}`),
    announcements: snapshot.announcements.slice(0, 12).map((n) => `${n.publishedDate}|${n.title}`),
    dividends: snapshot.dividends.slice(0, 5),
    agms: snapshot.agms.slice(0, 3),
    rightShares: snapshot.rightShares.slice(0, 3),
    nepseAlpha: snapshot.nepseAlpha?.summary ?? null,
  });
  const contentHash = sha256Hex(digestMaterial);

  let distillation: ShareSansarCompanyFeedDistillation | null = null;
  if (
    !options.force &&
    snapshot.distillation &&
    snapshot.distillation.contentHash === contentHash &&
    (snapshot.distillation.aiDistilled || options.distillWithAi === false)
  ) {
    distillation = snapshot.distillation;
  }

  const ai = options.aiClientOverride !== undefined ? options.aiClientOverride : getAiClient();
  if (!distillation && options.distillWithAi !== false && ai) {
    const contextText = [
      `Company: ${sym} (${snapshot.companyName}, Sector: ${snapshot.sector})`,
      snapshot.dividends.length
        ? `Dividend History:\n${snapshot.dividends.slice(0, 5).map((d) => `- FY ${d.fiscalYear}: Bonus ${d.bonusPct ?? 0}%, Cash ${d.cashPct ?? 0}%, Total ${d.totalPct ?? 0}%, BookClose ${d.bookCloseDate || '—'}`).join('\n')}`
        : '',
      snapshot.agms.length
        ? `AGM History:\n${snapshot.agms.slice(0, 3).map((a) => `- ${a.agm} (${a.meetingDate || '—'}): ${a.agenda || '—'}`).join('\n')}`
        : '',
      snapshot.rightShares.length
        ? `Right Shares:\n${snapshot.rightShares.slice(0, 3).map((r) => `- ${r.ratioValue} (${r.openingDate}..${r.closingDate})`).join('\n')}`
        : '',
      snapshot.auctions.length
        ? `Auctions:\n${snapshot.auctions.slice(0, 3).map((a) => `- ${a.shareType}: ${a.totalAuctionUnits} units @ Rs ${a.cutOffPrice}`).join('\n')}`
        : '',
      `Latest Announcements:\n${snapshot.announcements.slice(0, 12).map((n) => `- [${n.publishedDate}] ${n.title}${n.bodyText ? ` :: ${n.bodyText.slice(0, 280)}` : ''}`).join('\n')}`,
      `Latest Events:\n${snapshot.events.slice(0, 8).map((n) => `- [${n.publishedDate}] ${n.title}${n.bodyText ? ` :: ${n.bodyText.slice(0, 220)}` : ''}`).join('\n')}`,
      `Latest News:\n${snapshot.news.slice(0, 12).map((n) => `- [${n.publishedDate}] ${n.title}${n.bodyText ? ` :: ${n.bodyText.slice(0, 280)}` : ''}`).join('\n')}`,
      snapshot.nepseAlpha?.summary
        ? `NepseAlpha Quarterly & Ratio Intel (${snapshot.nepseAlpha.sourceMode}):\n${snapshot.nepseAlpha.summary}\n${snapshot.nepseAlpha.quarterlySignals.join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 42000);

    const prompt = `You are a Nepal NEPSE equity research analyst distilling archived company news, events, announcements, dividends, AGM resolutions, right shares, and quarterly disclosures for ${sym} (${snapshot.companyName}).
Distill STRICTLY from the verified archived data provided below (no speculation).

Respond strictly with ONE valid JSON object:
{
  "executiveDigest": "3-sentence investor synthesis covering recent quarterly earnings, corporate actions, governance events, and operational momentum",
  "quarterlyTakeaways": ["2-5 concrete takeaways on quarterly revenue, profit, EPS, margin, or balance sheet"],
  "tailwinds": ["2-5 concrete growth, product, dividend, rating, or operational tailwinds"],
  "riskFlags": ["1-5 concrete risks: lock-in expiry, promoter/auction supply, regulatory alerts, margin compression"],
  "upcomingCatalysts": ["1-4 AGM dates, book closures, dividends, right shares, or new business initiatives"],
  "regulatoryStanding": "Clean" | "Positive" | "Watch" | "Alert",
  "ratingMention": "Exact ICRA/CARE/Infomerics rating string if observed in the data, else null",
  "keyDisclosuresSummary": "2-sentence dense summary for KB indexing"
}

--- ARCHIVED COMPANY DATA ---
${contextText}`;

    const runCall = async (model: string): Promise<GenerateContentResponse> =>
      ai.models.generateContent({
        model,
        contents: prompt,
      });

    let usedModel = PRIMARY_MODEL;
    try {
      let resp: GenerateContentResponse;
      try {
        resp = await runCall(PRIMARY_MODEL);
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('NOT_FOUND')) {
          usedModel = FALLBACK_MODEL;
          resp = await runCall(FALLBACK_MODEL);
        } else {
          throw err;
        }
      }

      const parsed = parseJsonObjectSafe(resp.text || '');
      if (parsed && typeof parsed.executiveDigest === 'string' && parsed.executiveDigest.trim()) {
        const standingRaw = String(parsed.regulatoryStanding || 'Clean');
        const standing: RegulatoryStanding =
          standingRaw === 'Positive' ||
          standingRaw === 'Watch' ||
          standingRaw === 'Alert' ||
          standingRaw === 'Clean'
            ? standingRaw
            : 'Clean';

        distillation = {
          symbol: sym,
          generatedAt: new Date().toISOString(),
          model: usedModel,
          aiDistilled: true,
          contentHash,
          executiveDigest: parsed.executiveDigest.trim(),
          quarterlyTakeaways: strArr(parsed.quarterlyTakeaways, 5),
          tailwinds: strArr(parsed.tailwinds, 6),
          riskFlags: strArr(parsed.riskFlags, 6),
          upcomingCatalysts: strArr(parsed.upcomingCatalysts, 5),
          regulatoryStanding: standing,
          ratingMention:
            typeof parsed.ratingMention === 'string' && parsed.ratingMention.trim()
              ? parsed.ratingMention.trim()
              : null,
          keyDisclosuresSummary:
            typeof parsed.keyDisclosuresSummary === 'string' && parsed.keyDisclosuresSummary.trim()
              ? parsed.keyDisclosuresSummary.trim()
              : parsed.executiveDigest.trim().slice(0, 400),
        };
      }
    } catch {
      // fall through cleanly to deterministic structured distillation
    }
  }

  if (!distillation) {
    distillation = buildDeterministicFeedDistillation(snapshot, contentHash);
  }

  snapshot.distillation = distillation;
  new FundamentalsRepository(getAppDb(options.dataDir)).upsertCompanyIntel(sym, {
    shareSansar: snapshot,
    distilled: distillation,
  });
  const feedJsonAbs = safeResolve(rawDir, 'company-feed.json');
  fs.writeFileSync(feedJsonAbs, JSON.stringify(snapshot, null, 2), 'utf8');

  const distTxt = [
    `# ${sym} (${snapshot.companyName}) — Distilled Company Intelligence`,
    `Model: ${distillation.model} | AI Distilled: ${distillation.aiDistilled} | Generated: ${distillation.generatedAt}`,
    `\nExecutive Digest:\n${distillation.executiveDigest}`,
    distillation.quarterlyTakeaways.length
      ? `\nQuarterly Takeaways:\n- ${distillation.quarterlyTakeaways.join('\n- ')}`
      : '',
    distillation.tailwinds.length
      ? `\nTailwinds:\n- ${distillation.tailwinds.join('\n- ')}`
      : '',
    distillation.riskFlags.length
      ? `\nRisk Flags:\n- ${distillation.riskFlags.join('\n- ')}`
      : '',
    distillation.upcomingCatalysts.length
      ? `\nUpcoming Catalysts:\n- ${distillation.upcomingCatalysts.join('\n- ')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  fs.writeFileSync(distJsonAbs, JSON.stringify(distillation, null, 2), 'utf8');
  fs.writeFileSync(distTxtAbs, distTxt, 'utf8');

  const manifest = loadArchiveManifest(options.dataDir);
  const feedDocId = `${sym}:sharesansar-company-feed`;
  if (manifest[feedDocId]) {
    manifest[feedDocId].distilledFilePath = path.relative(process.cwd(), distJsonAbs);
    manifest[feedDocId].aiDistilled = distillation.aiDistilled;
    manifest[feedDocId].modelUsed = distillation.model;
    manifest[feedDocId].summarySnippet = distillation.executiveDigest.slice(0, 260);
    saveArchiveManifest(options.dataDir, manifest);
  }

  // Build structured Corporate Actions, Lock-in Events & Regulatory Notices and update KB
  const structured = buildStructuredRecordsFromSnapshot(snapshot);
  const nepseCitations: RegulatoryKbCitation[] = snapshot.nepseAlpha?.citations
    ? snapshot.nepseAlpha.citations.map((c) => ({
        title: c.title,
        uri: c.uri,
        agency: 'NEPSE' as RegulatoryAgency,
      }))
    : [];

  const combinedTailwinds = [...distillation.tailwinds];

  const kbOut = kb.recordCompanyNewsFeedDistillation({
    symbol: sym,
    companyName: snapshot.companyName,
    sector: snapshot.sector,
    sectorGroup,
    sourceUrl: snapshot.sourceUrl,
    executiveDigest: distillation.executiveDigest,
    keyDisclosuresSummary: distillation.keyDisclosuresSummary,
    tailwinds: combinedTailwinds,
    riskFlags: distillation.riskFlags,
    ratingMention: distillation.ratingMention,
    regulatoryStanding: distillation.regulatoryStanding,
    lockInOverhangFlag: structured.detectedLockInFlag,
    corporateActions: structured.corporateActions,
    lockInEvents: structured.lockInEvents,
    notices: structured.notices,
    citations: nepseCitations,
  });

  return {
    distillation,
    distilledFilePath: path.relative(process.cwd(), distJsonAbs),
    corporateActionsSynced: kbOut.corporateActionsSynced,
    noticesAdded: kbOut.noticesAdded,
  };
}

interface DailyCompanyIntelCursor {
  lastRunDate: string | null;
  lastScrapedBySymbol: Record<string, string>;
}

function loadCursor(dataDir: string): DailyCompanyIntelCursor {
  const repo = new FundamentalsRepository(getAppDb(dataDir));
  const fromDb = repo.getArchiveMisc<Partial<DailyCompanyIntelCursor>>('company_intel_cursor');
  if (fromDb && typeof fromDb === 'object') {
    return {
      lastRunDate: typeof fromDb.lastRunDate === 'string' ? fromDb.lastRunDate : null,
      lastScrapedBySymbol:
        fromDb.lastScrapedBySymbol && typeof fromDb.lastScrapedBySymbol === 'object'
          ? (fromDb.lastScrapedBySymbol as Record<string, string>)
          : {},
    };
  }
  try {
    const p = safeResolve(path.resolve(dataDir, 'knowledge-archive'), 'sharesansar-raw', '_daily-cursor.json');
    if (!fs.existsSync(p)) return { lastRunDate: null, lastScrapedBySymbol: {} };
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    const out: DailyCompanyIntelCursor = {
      lastRunDate: typeof parsed?.lastRunDate === 'string' ? parsed.lastRunDate : null,
      lastScrapedBySymbol:
        parsed?.lastScrapedBySymbol && typeof parsed.lastScrapedBySymbol === 'object'
          ? (parsed.lastScrapedBySymbol as Record<string, string>)
          : {},
    };
    repo.setArchiveMisc('company_intel_cursor', out);
    return out;
  } catch {
    return { lastRunDate: null, lastScrapedBySymbol: {} };
  }
}

function saveCursor(dataDir: string, cursor: DailyCompanyIntelCursor): void {
  const repo = new FundamentalsRepository(getAppDb(dataDir));
  repo.setArchiveMisc('company_intel_cursor', cursor);
  const rawDir = safeResolve(path.resolve(dataDir, 'knowledge-archive'), 'sharesansar-raw');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(
    safeResolve(rawDir, '_daily-cursor.json'),
    JSON.stringify(cursor, null, 2),
    'utf8'
  );
}

export async function runDailyCompanyIntelCrawl(
  store: MarketStore,
  vault: FundamentalVault,
  kb: RegulatoryKnowledgeBase,
  options?: {
    symbol?: string;
    symbols?: string[];
    batchSize?: number;
    distillWithAi?: boolean;
    fetchArticles?: boolean;
    maxArticlesToFetch?: number;
    includeNepseAlpha?: boolean;
    nepseAlphaHtml?: string | null;
    force?: boolean;
    dataDir?: string;
    fetchImpl?: typeof fetch;
    aiClientOverride?: GoogleGenAI | null;
  }
): Promise<CompanyNewsCrawlResponse> {
  vault.initIfNeeded();
  kb.initIfNeeded();

  const dataDir = options?.dataDir
    ? path.resolve(options.dataDir)
    : path.resolve(vault.vaultDir, '..', '..');
  const todayNpt = getNepalDateStr();
  const explicitList = Array.from(
    new Set(
      [
        ...(options?.symbol ? [options.symbol] : []),
        ...(options?.symbols ?? []),
      ]
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z0-9._-]{1,20}$/.test(s))
    )
  );

  const isSingleMode = explicitList.length === 1;
  const batchSize = Math.max(1, Math.min(35, options?.batchSize ?? 12));
  const cursor = loadCursor(dataDir);

  let targetSymbols: string[] = explicitList;
  if (targetSymbols.length === 0) {
    // Build candidate equity universe sorted by turnover, then pick least-recently-scraped symbols
    const dates = store.getDates();
    const latest = dates[dates.length - 1];
    const ranked = latest
      ? store
          .getDayPrices(latest, true)
          .sort((a, b) => b.turnover - a.turnover)
          .map((r) => r.symbol.toUpperCase())
      : [];
    const vaultSyms = vault.getAllLedgers().map((l) => l.symbol.toUpperCase());
    const pool = Array.from(new Set([...ranked, ...vaultSyms]));

    const staleCutoffMs = Date.now() - 18 * 60 * 60 * 1000;
    const prioritized = pool
      .filter((sym) => {
        if (options?.force) return true;
        const last = cursor.lastScrapedBySymbol[sym];
        if (!last) return true;
        const ts = Date.parse(last);
        return Number.isNaN(ts) || ts < staleCutoffMs;
      })
      .sort((a, b) => {
        const ta = cursor.lastScrapedBySymbol[a] ? Date.parse(cursor.lastScrapedBySymbol[a]) : 0;
        const tb = cursor.lastScrapedBySymbol[b] ? Date.parse(cursor.lastScrapedBySymbol[b]) : 0;
        if ((ta === 0) !== (tb === 0)) return ta === 0 ? -1 : 1;
        return ta - tb;
      });

    targetSymbols = (prioritized.length > 0 ? prioritized : pool).slice(0, batchSize);
  }

  const results: CompanyNewsCrawlSymbolResult[] = [];
  const allErrors: string[] = [];
  let totalNewItems = 0;
  let totalArticlesFetched = 0;
  let totalQuarterlyPeriodsSynced = 0;
  let corporateActionsSynced = 0;
  let noticesAdded = 0;

  for (const sym of targetSymbols) {
    try {
      const feedOut = await scrapeCompanyNewsAndDisclosuresFromShareSansar(store, vault, {
        symbol: sym,
        dataDir,
        fetchArticles: options?.fetchArticles !== false,
        maxArticlesToFetch: options?.maxArticlesToFetch ?? (isSingleMode ? 12 : 6),
        syncQuarterlyWidget: true,
        fetchImpl: options?.fetchImpl,
      });

      let nepseAlphaStatus: NepseAlphaIntelSnapshot['sourceMode'] =
        feedOut.snapshot.nepseAlpha?.sourceMode ?? 'not_attempted';
      const quarterlyPeriods = [...feedOut.quarterlyPeriodsUpserted];

      if (options?.includeNepseAlpha !== false) {
        const alphaOut = await extractAndArchiveNepseAlphaIntel(store, vault, {
          symbol: sym,
          dataDir,
          rawHtmlOverride: isSingleMode ? options?.nepseAlphaHtml : null,
          fetchImpl: options?.fetchImpl,
          aiClientOverride: options?.aiClientOverride,
        });
        feedOut.snapshot.nepseAlpha = alphaOut.snapshot;
        nepseAlphaStatus = alphaOut.snapshot.sourceMode;
        for (const qp of alphaOut.quarterlyUpsertedPeriods) {
          if (!quarterlyPeriods.includes(qp)) quarterlyPeriods.push(qp);
        }
      }

      const distOut = await distillAndSyncCompanyFeedToKb(store, vault, kb, feedOut.snapshot, {
        dataDir,
        distillWithAi: options?.distillWithAi !== false,
        force: options?.force,
        aiClientOverride: options?.aiClientOverride,
      });

      cursor.lastScrapedBySymbol[sym] = new Date().toISOString();
      cursor.lastRunDate = todayNpt;

      totalNewItems += feedOut.newItemsCount;
      totalArticlesFetched += feedOut.articlesFetchedCount;
      totalQuarterlyPeriodsSynced += quarterlyPeriods.length;
      corporateActionsSynced += distOut.corporateActionsSynced;
      noticesAdded += distOut.noticesAdded;

      results.push({
        symbol: sym,
        companyName: feedOut.snapshot.companyName,
        newItemsCount: feedOut.newItemsCount,
        articlesFetchedCount: feedOut.articlesFetchedCount,
        quarterlyPeriodsUpserted: quarterlyPeriods,
        counts: {
          news: feedOut.snapshot.counts.news,
          events: feedOut.snapshot.counts.events,
          announcements: feedOut.snapshot.counts.announcements,
          dividends: feedOut.snapshot.counts.dividends,
          agms: feedOut.snapshot.counts.agms,
          rightShares: feedOut.snapshot.counts.rightShares,
          auctions: feedOut.snapshot.counts.auctions,
        },
        nepseAlphaStatus,
        aiDistilled: distOut.distillation.aiDistilled,
        modelUsed: distOut.distillation.model,
        corporateActionsSynced: distOut.corporateActionsSynced,
        noticesAdded: distOut.noticesAdded,
        executiveDigest: distOut.distillation.executiveDigest,
        feedFilePath: feedOut.feedFilePath,
        distilledFilePath: distOut.distilledFilePath,
        errors: feedOut.errors,
      });
    } catch (err) {
      const msg = `${sym}: ${err instanceof Error ? err.message : 'crawl failed'}`;
      allErrors.push(msg);
      results.push({
        symbol: sym,
        companyName: sym,
        newItemsCount: 0,
        articlesFetchedCount: 0,
        quarterlyPeriodsUpserted: [],
        counts: {
          news: 0,
          events: 0,
          announcements: 0,
          dividends: 0,
          agms: 0,
          rightShares: 0,
          auctions: 0,
        },
        nepseAlphaStatus: 'not_attempted',
        aiDistilled: false,
        modelUsed: null,
        corporateActionsSynced: 0,
        noticesAdded: 0,
        executiveDigest: null,
        feedFilePath: null,
        distilledFilePath: null,
        errors: [msg],
      });
    }
  }

  saveCursor(dataDir, cursor);

  return {
    crawledAt: new Date().toISOString(),
    dateNpt: todayNpt,
    mode: isSingleMode ? 'single' : 'batch',
    geminiConfigured: Boolean(
      options?.aiClientOverride !== undefined ? options.aiClientOverride : getAiClient()
    ),
    symbolsProcessed: results.map((r) => r.symbol),
    totalNewItems,
    totalArticlesFetched,
    totalQuarterlyPeriodsSynced,
    corporateActionsSynced,
    noticesAdded,
    results,
    errors: allErrors,
  };
}
