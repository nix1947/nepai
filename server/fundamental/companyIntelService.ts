import * as cheerio from 'cheerio';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import type {
  CompanyCreditRatingInfo,
  CompanyIntelDetailResponse,
  CompanyIntelIndexEntry,
  CompanyIntelSummaryResponse,
  CorporateActionRecord,
  DistilledCompanyIntelligence,
  LockInEventRecord,
  NepseAlphaAnnouncementItem,
  NepseAlphaGeneralInfo,
  NepseAlphaIntelSnapshot,
  NepseAlphaQuarterlyPoint,
  NepseAlphaSourceMode,
  RegulatoryStanding,
  ShareSansarAgmRecord,
  ShareSansarAuctionRecord,
  ShareSansarCompanyFeedSnapshot,
  ShareSansarDividendRecord,
  ShareSansarFeedArticle,
  ShareSansarRightShareRecord,
} from '../../src/types/fundamental.ts';
import { getAppDb } from '../db/bootstrap.ts';
import { FundamentalsRepository } from '../db/repositories/fundamentalsRepository.ts';
import {
  getSavedFinancials,
  isValidSymbol,
  scrapeCompanyFinancials,
} from '../financialScraper.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import {
  FundamentalVault,
  normalizeShareSansarSnapshot,
} from './fundamentalVault.ts';
import { classifySectorGroup } from './nepalCalendar.ts';
import { getNepalDateStr, type RegulatoryKnowledgeBase } from './regulatoryKnowledgeBase.ts';

const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
const JINA_UA = 'aistudio-build';
const SITEMAP_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

interface DailyCursorFile {
  lastRunDate: string | null;
  lastScrapedBySymbol: Record<string, string>;
}

interface ManifestRecord {
  docId: string;
  symbol: string;
  companyName: string;
  fiscalYear: string | null;
  docType: string;
  title: string;
  sourceUrl: string;
  savedFilePath: string;
  textFilePath?: string;
  distilledFilePath?: string;
  sha256: string;
  byteSize: number;
  textLength: number;
  immutable: boolean;
  archivedAt: string;
  aiDistilled: boolean;
  modelUsed: string | null;
  summarySnippet: string | null;
}

interface CachedArticleEntry {
  url: string;
  title: string;
  publishedDate: string | null;
  bodyText: string | null;
  attachedFileUrls: string[];
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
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

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function stripTags(raw: string | null | undefined): string {
  if (!raw) return '';
  return cheerio
    .load(`<div>${raw}</div>`)('div')
    .text()
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAnchorAndUrl(rawHtml: string | null | undefined, baseOrigin: string): {
  title: string;
  url: string | null;
} {
  if (!rawHtml) return { title: '', url: null };
  const $ = cheerio.load(`<div>${rawHtml}</div>`);
  const a = $('a').first();
  const title = (a.length ? a.text() : $('div').text()).replace(/\s+/g, ' ').trim();
  const hrefRaw = a.attr('href')?.trim() || '';
  if (!hrefRaw) return { title, url: null };
  try {
    const resolved = new URL(hrefRaw, baseOrigin);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return { title, url: resolved.toString() };
    }
  } catch {
    return { title, url: null };
  }
  return { title, url: null };
}

function parseNumber(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (!raw) return null;
  const cleaned = String(raw).replace(/,/g, '').replace(/NPR/gi, '').replace(/%/g, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === '--' || cleaned.toLowerCase() === 'n/a') {
    return null;
  }
  const m = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function parseUnitsShort(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const s = raw.replace(/,/g, '').trim();
  const m = s.match(/(-?\d+(?:\.\d+)?)\s*([KMB])?/i);
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const suffix = (m[2] || '').toUpperCase();
  if (suffix === 'K') return Math.round(base * 1_000);
  if (suffix === 'M') return Math.round(base * 1_000_000);
  if (suffix === 'B') return Math.round(base * 1_000_000_000);
  return Math.round(base);
}

function parsePairedCell(raw: string | null | undefined): {
  primary: number | null;
  yoyPct: number | null;
} {
  if (!raw) return { primary: null, yoyPct: null };
  const s = raw.replace(/,/g, '').trim();
  const nums = s.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length === 0) return { primary: null, yoyPct: null };
  const primary = Number(nums[0]);
  const yoyPct = nums.length >= 2 ? Number(nums[nums.length - 1]) : null;
  return {
    primary: Number.isFinite(primary) ? primary : null,
    yoyPct: yoyPct !== null && Number.isFinite(yoyPct) ? yoyPct : null,
  };
}

function extractIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  const iso = s.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const slash = s.match(/\b(20\d{2})\/(\d{2})\/(\d{2})\b/);
  if (slash) return `${slash[1]}-${slash[2]}-${slash[3]}`;
  return null;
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

function parseJsonObjectSafe(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (!t) return null;
  try {
    const u = new URL(t);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch {
    return null;
  }
  return null;
}

function csvCell(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function isCloudflareChallengeHtml(html: string): boolean {
  if (!html || html.trim().length < 200) return true;
  if (
    /Company General Information|Promoter Holding|Paid Up Capital|PERatioTTM|id=["']nepse_app_content["']|data-page=/i.test(
      html
    ) ||
    /<article|<div[^>]+class="[^"]*post-content/i.test(html)
  ) {
    return false;
  }
  if (
    /Just a moment|cf-browser-verification|Attention Required!\s*\|\s*Cloudflare|Enable JavaScript and cookies to continue|__cf_chl_opt|challenge-platform/i.test(
      html
    )
  ) {
    return true;
  }
  return false;
}

export function parseNepseAlphaInfoHtml(
  html: string,
  symbolInput: string,
  meta?: {
    infoUrl?: string;
    searchUrl?: string;
    sourceMode?: NepseAlphaSourceMode;
    fetchedAt?: string;
  }
): NepseAlphaIntelSnapshot {
  const symbol = symbolInput.trim().toUpperCase();
  const infoUrl = meta?.infoUrl || `https://nepsealpha.com/stocks/${symbol}/info`;
  const searchUrl = meta?.searchUrl || `https://nepsealpha.com/search?q=${encodeURIComponent(symbol)}`;
  const fetchedAt = meta?.fetchedAt || new Date().toISOString();
  const sourceMode: NepseAlphaSourceMode = meta?.sourceMode || 'jina_reader_html';

  const $ = cheerio.load(html);

  // Extract Inertia.js embedded page props (available even before Vue/React DOM hydration)
  type InertiaProps = {
    stock_info?: {
      symbol?: string;
      full_name?: string;
      sector?: string;
      latest_todayprice?: Record<string, unknown>;
      general_info?: Record<string, unknown>;
    };
    stocksGenralInfo?: {
      website?: string;
      email?: string;
      head_office_location?: string;
      contact_no?: string;
      share_registrar?: string;
      promoter_holding?: string | number;
      public_holding?: string | number;
      ceo?: string;
      listed_date?: string;
      stock_profile?: string;
      end_of_lock_period?: string;
    };
    otherHoldings?: {
      brk_holding?: Array<{ broker?: string | number; quantity?: number | string }>;
      mutual_fund_hold?: number | string;
    };
    masterData?: {
      mfi_14?: number;
      shares_outstnading?: number;
      _52_weeks_hi?: number;
      _52_weeks_lo?: number;
      eps?: number;
      book_value?: number;
    };
    latestPrice?: {
      today_price?: number;
      percent_change?: number;
      volume?: number;
      updated_at?: string;
    };
    funda_table?: {
      roe?: number;
      roa?: number;
      ltp?: number;
      pe_ratio?: number;
      pb_ratio?: number;
      peg_ratio?: number;
      graham_number?: number;
      total_dividend_payout_ratio?: number;
      total_dividend_to_ltp?: number;
      percent_change_daily?: number;
    };
    financialsEPS?: {
      value?: number;
      fiscal_year?: string;
      quarter?: number | string;
    };
    pe_pb_avg?: {
      pe_avg?: number;
      pb_avg?: number;
    };
    quartesGrowths?: Array<{
      particulars?: string;
      fiscal_year?: string;
      quarter?: number | string;
      value?: number | null;
      financial_date?: string;
    }>;
    otherQuartGrowths?: Array<{
      pe_ratio?: number | null;
      pb_ratio?: number | null;
      ps?: number | null;
      date?: string;
    }>;
  };

  let inertiaProps: InertiaProps | null = null;
  const rawDataPage = $('#nepse_app_content').attr('data-page');
  if (rawDataPage) {
    try {
      const parsedPage = JSON.parse(rawDataPage) as { component?: string; props?: InertiaProps };
      if (parsedPage && parsedPage.props && (parsedPage.props.stock_info || parsedPage.props.stocksGenralInfo || parsedPage.props.funda_table)) {
        inertiaProps = parsedPage.props;
      }
    } catch {
      inertiaProps = null;
    }
  }

  $('script, style, noscript').remove();
  const fullText = $('body').text().replace(/\s+/g, ' ').trim();

  // 1. Company Name + Sentiment + Quote Header
  let companyName: string | null = null;
  const h1Candidates = $('h1, h2, .company-name, title')
    .map((_i, el) => $(el).text().replace(/\s+/g, ' ').trim())
    .get();
  for (const cand of h1Candidates) {
    if (!cand) continue;
    const primarySegment = (cand.split('|')[0] || cand).trim();
    const stripped = primarySegment
      .replace(/-\s*NepseAlpha.*$/i, '')
      .replace(new RegExp(`\\b${symbol}\\b`, 'gi'), '')
      .replace(/Weakly Bearish.*$|Strongly Bullish.*$|Neutral Sentiment.*$/i, '')
      .replace(/[|·]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (stripped.length >= 4 && stripped.length <= 120 && !/just a moment|cloudflare|nepsealpha/i.test(stripped)) {
      companyName = stripped;
      break;
    }
  }
  if (!companyName) {
    const titleEscaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = fullText.match(
      new RegExp(`([A-Z][A-Za-z0-9&.,'()\\-\\s]{5,90}(?:Limited|Ltd\\.?|Bank|Insurance|Hydropower|Power|Finance|Microfinance|Laghubitta))\\s+${titleEscaped}\\b`)
    );
    if (m) companyName = m[1].trim();
  }

  const sentimentMatch = fullText.match(
    /((?:Strongly|Weakly|Moderately)?\s*(?:Bullish|Bearish|Neutral)\s+Sentiment\s+Today)/i
  );
  const sentimentToday = sentimentMatch ? sentimentMatch[1].replace(/\s+/g, ' ').trim() : null;

  const quotePriceMatch = fullText.match(
    /Sentiment Today\s+([\d,.]+)\s*\(([+-]?[\d.]+)\)\s*%\s*Volume:\s*([\d,.]+)\s+([A-Za-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+20\d{2})/i
  );
  const ltp = quotePriceMatch ? parseNumber(quotePriceMatch[1]) : null;
  const changePct = quotePriceMatch ? parseNumber(quotePriceMatch[2]) : null;
  const volume = quotePriceMatch ? parseNumber(quotePriceMatch[3]) : null;
  const asOfDate = quotePriceMatch ? quotePriceMatch[4].trim() : null;

  const sectorMatch = fullText.match(/Sector:\s*([A-Za-z &/.-]{3,60}?)(?:\s+Listed Date|\s+Market|\s*$)/i);
  const sector = sectorMatch ? sectorMatch[1].trim() : null;

  const listedDateMatch = fullText.match(/Listed Date\s+([A-Za-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+20\d{2}|\d{4}-\d{2}-\d{2})/i);
  const listedDate = listedDateMatch ? listedDateMatch[1].trim() : null;

  const mcapMatch = fullText.match(/Market Capitalization\s+NPR\s+([\d,]+(?:\.\d+)?)/i);
  const marketCapNpr = mcapMatch ? parseNumber(mcapMatch[1]) : null;

  const paidUpMatch = fullText.match(/Paid Up Capital\s+NPR\s+([\d,]+(?:\.\d+)?)/i);
  const paidUpCapitalNpr = paidUpMatch ? parseNumber(paidUpMatch[1]) : null;

  const w52Match = fullText.match(
    /52 Weeks High\/Low(?:\s+Book Close Adj\.)?\s+NPR\s+([\d,.]+)\s*\/\s*NPR\s+([\d,.]+)/i
  );
  const week52HighAdj = w52Match ? parseNumber(w52Match[1]) : null;
  const week52LowAdj = w52Match ? parseNumber(w52Match[2]) : null;

  const epsTtmMatch = fullText.match(/EPSTTM\s+(-?[\d,.]+)/i);
  const epsTtm = epsTtmMatch ? parseNumber(epsTtmMatch[1]) : null;

  const epsRepMatch = fullText.match(/EPSReported\s+(-?[\d,.]+)\s*(FY-[\d-]+\/Q\d)?/i);
  const epsReported = epsRepMatch ? parseNumber(epsRepMatch[1]) : null;
  const epsReportedPeriod = epsRepMatch?.[2]?.trim() || null;

  const peTtmMatch = fullText.match(
    /PERatioTTM\s+(-?[\d,.]+)(?:\s*\((?:3-5 Yrs Avg:\s*([\d,.]+)|([\d,.]+)\s*3-5 Yrs Avg)\))?/i
  );
  const peRatioTtm = peTtmMatch ? parseNumber(peTtmMatch[1]) : null;
  const peAvg3to5Yr = peTtmMatch ? parseNumber(peTtmMatch[2] || peTtmMatch[3]) : null;

  const pbMatch = fullText.match(
    /PBRatio\s+(-?[\d,.]+)(?:\s*\((?:3-5 Yrs Avg:\s*([\d,.]+)|([\d,.]+)\s*3-5 Yrs Avg)\))?/i
  );
  const pbRatio = pbMatch ? parseNumber(pbMatch[1]) : null;
  const pbAvg3to5Yr = pbMatch ? parseNumber(pbMatch[2] || pbMatch[3]) : null;

  const roeMatch = fullText.match(/ROETTM\s+(-?[\d,.]+)\s*%/i);
  const roeTtmPct = roeMatch ? parseNumber(roeMatch[1]) : null;

  const bvMatch = fullText.match(/Book Value(?:\s*\([^)]*\))?\s+NPR\s+(-?[\d,.]+)/i);
  const bookValueAdj = bvMatch ? parseNumber(bvMatch[1]) : null;

  // 2. Parse leaf tables accurately
  let generalInfo: NepseAlphaGeneralInfo | null = null;
  const quarterlyPerformance: NepseAlphaQuarterlyPoint[] = [];
  const recentPriceHistory: NepseAlphaIntelSnapshot['recentPriceHistory'] = [];

  const leafTables = $('table').filter((_, t) => $(t).find('table').length === 0);
  leafTables.each((_, tbl) => {
    const tblText = $(tbl).text().replace(/\s+/g, ' ').trim();
    const rows = $(tbl).find('tr');

    // A) Company General Information Table
    if (/Share Registrar|Promoter Holding|Management Head/i.test(tblText)) {
      const info: NepseAlphaGeneralInfo = {
        shareRegistrar: null,
        website: null,
        email: null,
        contactNo: null,
        headOffice: null,
        managementHead: null,
        promoterHoldingPct: null,
        promoterShares: null,
        publicHoldingPct: null,
        publicShares: null,
        lockedHoldingPct: null,
        lockedShares: null,
        topBrokers1Y: [],
        mutualFundHoldingLabel: null,
        mutualFundUnits: null,
      };

      rows.each((__, tr) => {
        const cells = $(tr)
          .find('th, td')
          .map((___, td) => $(td).text().replace(/\s+/g, ' ').trim())
          .get();
        if (cells.length < 2) return;
        const k = cells[0].toLowerCase();
        const v = cells[1];

        if (k.includes('share registrar')) info.shareRegistrar = v || null;
        else if (k.includes('website')) info.website = safeHttpUrl(v) || v || null;
        else if (k.includes('email')) info.email = v || null;
        else if (k.includes('contact no')) info.contactNo = v || null;
        else if (k.includes('head office')) info.headOffice = v || null;
        else if (k.includes('management head')) info.managementHead = v || null;
        else if (k.includes('promoter holding')) {
          const m = v.match(/([\d.]+)\s*%\s*\/\s*([\d,]+(?:\.\d+)?)/);
          if (m) {
            info.promoterHoldingPct = parseNumber(m[1]);
            info.promoterShares = parseNumber(m[2]);
          } else {
            info.promoterHoldingPct = parseNumber(v);
          }
        } else if (k.includes('public holding')) {
          const m = v.match(/([\d.]+)\s*%\s*\/\s*([\d,]+(?:\.\d+)?)/);
          if (m) {
            info.publicHoldingPct = parseNumber(m[1]);
            info.publicShares = parseNumber(m[2]);
          } else {
            info.publicHoldingPct = parseNumber(v);
          }
        } else if (k.includes('locked holding')) {
          const m = v.match(/([\d.]+)\s*%\s*\/\s*([\d,]+(?:\.\d+)?)/);
          if (m) {
            info.lockedHoldingPct = parseNumber(m[1]);
            info.lockedShares = parseNumber(m[2]);
          } else {
            info.lockedHoldingPct = parseNumber(v);
          }
        } else if (k.includes('broker holding')) {
          const matches = v.matchAll(/([BA]?\d{1,3})\s+([\d,.]+\s*[KMB]?)/gi);
          for (const m of matches) {
            const unitsLabel = m[2].replace(/\s+/g, '');
            info.topBrokers1Y.push({
              brokerId: m[1].toUpperCase(),
              unitsLabel,
              estimatedUnits: parseUnitsShort(unitsLabel),
            });
          }
        } else if (k.includes('mutual fund holding')) {
          info.mutualFundHoldingLabel = v || null;
          info.mutualFundUnits = parseUnitsShort(v);
        } else if (k.includes('lock') && (k.includes('end') || k.includes('date') || k.includes('expir'))) {
          info.lockInEndDate = v || null;
        }
      });

      const lockExpiredByDate = Boolean(
        info.lockInEndDate && Number.isFinite(Date.parse(info.lockInEndDate)) && Date.parse(info.lockInEndDate) <= Date.now()
      );
      if (
        (info.publicHoldingPct === 100 && (info.promoterHoldingPct === null || info.promoterHoldingPct === 0)) ||
        (lockExpiredByDate && (info.promoterHoldingPct === null || info.promoterHoldingPct === 0))
      ) {
        info.promoterHoldingPct = 0;
        info.promoterShares = 0;
        info.publicHoldingPct = 100;
        info.lockedHoldingPct = 0;
        info.lockedShares = 0;
        info.allSharesPublicUnlocked = true;
      }

      generalInfo = info;
      return;
    }

    // B) Quarterly Financial Performance Matrix (8 quarters)
    if (/PE Ratio/i.test(tblText) && /PB Ratio/i.test(tblText) && /Net Profit/i.test(tblText)) {
      const matrixRows: string[][] = [];
      rows.each((__, tr) => {
        const cells = $(tr)
          .find('th, td')
          .map((___, td) => $(td).text().replace(/\s+/g, ' ').trim())
          .get();
        if (cells.length >= 2) matrixRows.push(cells);
      });
      if (matrixRows.length >= 2) {
        const headerRow = matrixRows[0];
        const periods = headerRow.slice(1);
        const points: NepseAlphaQuarterlyPoint[] = periods.map((p) => ({
          period: p,
          peRatio: null,
          pbRatio: null,
          psRatio: null,
          roeTtmPct: null,
          roaTtmPct: null,
          netMarginTtmPct: null,
          assetTurnoverTtmPct: null,
          epsTtm: null,
          epsTtmYoyPct: null,
          bvps: null,
          bvpsYoyPct: null,
          netProfitTillQtrCr: null,
          netProfitTillQtrYoyPct: null,
          revenueTillQtrCr: null,
          revenueTillQtrYoyPct: null,
          netProfitTtmCr: null,
          netProfitTtmYoyPct: null,
          revenueTtmCr: null,
          revenueTtmYoyPct: null,
        }));

        for (const row of matrixRows.slice(1)) {
          const label = row[0].toLowerCase();
          for (let i = 0; i < points.length; i++) {
            const val = row[i + 1] ?? '';
            const pt = points[i];
            if (label === 'pe ratio') pt.peRatio = parseNumber(val);
            else if (label === 'pb ratio') pt.pbRatio = parseNumber(val);
            else if (label === 'ps ratio') pt.psRatio = parseNumber(val);
            else if (label.includes('roe ttm')) pt.roeTtmPct = parseNumber(val);
            else if (label.includes('roa ttm')) pt.roaTtmPct = parseNumber(val);
            else if (label.includes('net margin')) pt.netMarginTtmPct = parseNumber(val);
            else if (label.includes('asset turnover')) pt.assetTurnoverTtmPct = parseNumber(val);
            else if (label.includes('eps ttm')) {
              const parsed = parsePairedCell(val);
              pt.epsTtm = parsed.primary;
              pt.epsTtmYoyPct = parsed.yoyPct;
            } else if (label.includes('bvps')) {
              const parsed = parsePairedCell(val);
              pt.bvps = parsed.primary;
              pt.bvpsYoyPct = parsed.yoyPct;
            } else if (label.includes('net profit till qtr')) {
              const parsed = parsePairedCell(val);
              pt.netProfitTillQtrCr = parsed.primary;
              pt.netProfitTillQtrYoyPct = parsed.yoyPct;
            } else if (label.includes('revenue till qtr')) {
              const parsed = parsePairedCell(val);
              pt.revenueTillQtrCr = parsed.primary;
              pt.revenueTillQtrYoyPct = parsed.yoyPct;
            } else if (label.includes('net profit ttm')) {
              const parsed = parsePairedCell(val);
              pt.netProfitTtmCr = parsed.primary;
              pt.netProfitTtmYoyPct = parsed.yoyPct;
            } else if (label.includes('revenue ttm')) {
              const parsed = parsePairedCell(val);
              pt.revenueTtmCr = parsed.primary;
              pt.revenueTtmYoyPct = parsed.yoyPct;
            }
          }
        }
        quarterlyPerformance.push(...points);
      }
      return;
    }

    // C) Recent Price History Table
    if (/Turn Over/i.test(tblText) && /Percent Change/i.test(tblText)) {
      rows.slice(1, 31).each((__, tr) => {
        const cells = $(tr)
          .find('td')
          .map((___, td) => $(td).text().replace(/\s+/g, ' ').trim())
          .get();
        if (cells.length >= 8 && /^\d{4}-\d{2}-\d{2}$/.test(cells[1])) {
          recentPriceHistory.push({
            date: cells[1],
            open: parseNumber(cells[2]),
            high: parseNumber(cells[3]),
            low: parseNumber(cells[4]),
            close: parseNumber(cells[5]),
            changePct: parseNumber(cells[6]),
            volume: parseNumber(cells[7]),
            turnover: parseNumber(cells[8]),
          });
        }
      });
    }
  });

  // 3. Merge/fill from NepseAlpha Inertia data-page JSON (authoritative structured props)
  let inertiaExtraNotes: string[] = [];
  let inertiaProfileText: string | null = null;
  let extraMetricsFromInertia: Record<string, number | null> = {};

  if (inertiaProps) {
    const round2 = (n: number): number => Math.round(n * 100) / 100;
    const toPctIfRatio = (raw: number | string | null | undefined): number | null => {
      if (raw === null || raw === undefined) return null;
      const num = typeof raw === 'number' ? raw : parseNumber(String(raw));
      if (num === null) return null;
      return num > 0 && num <= 1 ? round2(num * 100) : round2(num);
    };
    const formatShortUnits = (units: number): string => {
      if (units >= 1_000_000) return `${(units / 1_000_000).toFixed(2)}M`;
      if (units >= 1_000) return `${Math.round(units / 1_000)}K`;
      return String(Math.round(units));
    };

    const si = inertiaProps.stock_info;
    const gi = inertiaProps.stocksGenralInfo;
    const md = inertiaProps.masterData;
    const lp = inertiaProps.latestPrice;
    const ft = inertiaProps.funda_table;
    const fe = inertiaProps.financialsEPS;
    const avg = inertiaProps.pe_pb_avg;
    const oh = inertiaProps.otherHoldings;

    const inertiaName = si?.full_name?.trim() || null;
    const inertiaSector = si?.sector?.trim() || null;
    const inertiaListed = gi?.listed_date?.trim() || null;
    const sharesOut = typeof md?.shares_outstnading === 'number' && md.shares_outstnading > 0 ? md.shares_outstnading : null;

    const finalName = inertiaName || companyName;
    const finalSector = inertiaSector || sector;
    const finalListed = inertiaListed || listedDate;
    const finalLtp = ltp ?? (typeof lp?.today_price === 'number' ? round2(lp.today_price) : typeof ft?.ltp === 'number' ? round2(ft.ltp) : null);
    const finalChangePct =
      changePct ??
      (typeof lp?.percent_change === 'number'
        ? round2(lp.percent_change)
        : typeof ft?.percent_change_daily === 'number'
        ? round2(ft.percent_change_daily)
        : null);
    const finalVolume = volume ?? (typeof lp?.volume === 'number' ? lp.volume : null);
    const finalAsOf =
      asOfDate ?? (typeof lp?.updated_at === 'string' && lp.updated_at.length >= 10 ? lp.updated_at.slice(0, 10) : null);

    const finalMcap = marketCapNpr ?? (finalLtp && sharesOut ? Math.round(finalLtp * sharesOut) : null);
    const finalPaidUp = paidUpCapitalNpr ?? (sharesOut ? Math.round(sharesOut * 100) : null);
    const finalW52Hi = week52HighAdj ?? (typeof md?._52_weeks_hi === 'number' ? round2(md._52_weeks_hi) : null);
    const finalW52Lo = week52LowAdj ?? (typeof md?._52_weeks_lo === 'number' ? round2(md._52_weeks_lo) : null);
    const finalEpsTtm = epsTtm ?? (typeof md?.eps === 'number' ? round2(md.eps) : null);
    const finalEpsRep = epsReported ?? (typeof fe?.value === 'number' ? round2(fe.value) : null);
    const finalEpsPeriod =
      epsReportedPeriod ?? (fe?.fiscal_year && fe?.quarter ? `FY-${fe.fiscal_year}/Q${fe.quarter}` : null);
    const finalPe = peRatioTtm ?? (typeof ft?.pe_ratio === 'number' ? round2(ft.pe_ratio) : null);
    const finalPeAvg = peAvg3to5Yr ?? (typeof avg?.pe_avg === 'number' ? round2(avg.pe_avg) : null);
    const finalPb = pbRatio ?? (typeof ft?.pb_ratio === 'number' ? round2(ft.pb_ratio) : null);
    const finalPbAvg = pbAvg3to5Yr ?? (typeof avg?.pb_avg === 'number' ? round2(avg.pb_avg) : null);
    const finalRoe = roeTtmPct ?? (typeof ft?.roe === 'number' ? round2(ft.roe * 100) : null);
    const finalBv = bookValueAdj ?? (typeof md?.book_value === 'number' ? round2(md.book_value) : null);

    const promoterPctVal = toPctIfRatio(gi?.promoter_holding);
    const publicPctVal = toPctIfRatio(gi?.public_holding);
    const mfUnitsVal =
      typeof oh?.mutual_fund_hold === 'number'
        ? Math.round(oh.mutual_fund_hold)
        : oh?.mutual_fund_hold
        ? parseNumber(String(oh.mutual_fund_hold))
        : null;

    const inertiaBrokers = Array.isArray(oh?.brk_holding)
      ? oh.brk_holding
          .filter((b) => b && b.broker !== undefined && b.quantity !== undefined)
          .map((b) => {
            const rawBrk = String(b.broker).trim().toUpperCase();
            const brokerId = /^\d+$/.test(rawBrk) ? `B${rawBrk}` : rawBrk;
            const qty = typeof b.quantity === 'number' ? b.quantity : parseNumber(String(b.quantity)) || 0;
            return {
              brokerId,
              unitsLabel: formatShortUnits(qty),
              estimatedUnits: Math.round(qty),
            };
          })
      : [];

    if (!generalInfo && (gi || oh)) {
      const lockDate = gi?.end_of_lock_period?.trim() || null;
      const lockExpiredByDate = Boolean(
        lockDate && Number.isFinite(Date.parse(lockDate)) && Date.parse(lockDate) <= Date.now()
      );
      const isUnlockedAllPublic =
        (publicPctVal === 100 && (promoterPctVal === null || promoterPctVal === 0)) ||
        (lockExpiredByDate && (promoterPctVal === null || promoterPctVal === 0));

      const normalizedPromoterPct = isUnlockedAllPublic ? 0 : promoterPctVal;
      const normalizedPublicPct = isUnlockedAllPublic ? 100 : publicPctVal;
      const normalizedPromoterShares = isUnlockedAllPublic
        ? 0
        : normalizedPromoterPct !== null && sharesOut
        ? Math.round(sharesOut * (normalizedPromoterPct / 100))
        : null;
      const normalizedPublicShares = isUnlockedAllPublic
        ? sharesOut
          ? Math.round(sharesOut)
          : null
        : normalizedPublicPct !== null && sharesOut
        ? Math.round(sharesOut * (normalizedPublicPct / 100))
        : null;
      const normalizedLockedPct = isUnlockedAllPublic
        ? 0
        : normalizedPromoterPct !== null && normalizedPublicPct !== null
        ? round2(Math.max(0, 100 - normalizedPromoterPct - normalizedPublicPct))
        : null;
      const normalizedLockedShares = isUnlockedAllPublic ? 0 : null;

      generalInfo = {
        shareRegistrar: gi?.share_registrar?.trim() || null,
        website: gi?.website ? safeHttpUrl(gi.website) || gi.website.trim() : null,
        email: gi?.email?.trim() || null,
        contactNo: gi?.contact_no?.trim() || null,
        headOffice: gi?.head_office_location?.trim() || null,
        managementHead: gi?.ceo?.trim() || null,
        promoterHoldingPct: normalizedPromoterPct,
        promoterShares: normalizedPromoterShares,
        publicHoldingPct: normalizedPublicPct,
        publicShares: normalizedPublicShares,
        lockedHoldingPct: normalizedLockedPct,
        lockedShares: normalizedLockedShares,
        lockInEndDate: lockDate,
        allSharesPublicUnlocked: isUnlockedAllPublic,
        topBrokers1Y: inertiaBrokers,
        mutualFundHoldingLabel: mfUnitsVal !== null ? formatShortUnits(mfUnitsVal) : null,
        mutualFundUnits: mfUnitsVal,
      };
    }

    if (quarterlyPerformance.length === 0 && Array.isArray(inertiaProps.quartesGrowths) && inertiaProps.quartesGrowths.length > 0) {
      const otherByDate = new Map<string, { pe_ratio?: number | null; pb_ratio?: number | null; ps?: number | null }>();
      for (const oq of inertiaProps.otherQuartGrowths || []) {
        if (oq.date) otherByDate.set(oq.date, oq);
      }
      const qtrMap = new Map<string, { date: string; pt: NepseAlphaQuarterlyPoint }>();
      for (const g of inertiaProps.quartesGrowths) {
        if (!g.fiscal_year || g.quarter === undefined || !g.particulars) continue;
        const period = `${g.fiscal_year}/Q${g.quarter}`;
        const fdate = g.financial_date || '';
        let entry = qtrMap.get(period);
        if (!entry) {
          const oq = fdate ? otherByDate.get(fdate) : undefined;
          entry = {
            date: fdate,
            pt: {
              period,
              peRatio: typeof oq?.pe_ratio === 'number' ? round2(oq.pe_ratio) : null,
              pbRatio: typeof oq?.pb_ratio === 'number' ? round2(oq.pb_ratio) : null,
              psRatio: typeof oq?.ps === 'number' ? round2(oq.ps) : null,
              roeTtmPct: null,
              roaTtmPct: null,
              netMarginTtmPct: null,
              assetTurnoverTtmPct: null,
              epsTtm: null,
              epsTtmYoyPct: null,
              bvps: null,
              bvpsYoyPct: null,
              netProfitTillQtrCr: null,
              netProfitTillQtrYoyPct: null,
              revenueTillQtrCr: null,
              revenueTillQtrYoyPct: null,
              netProfitTtmCr: null,
              netProfitTtmYoyPct: null,
              revenueTtmCr: null,
              revenueTtmYoyPct: null,
            },
          };
          qtrMap.set(period, entry);
        }
        const v = typeof g.value === 'number' && Number.isFinite(g.value) ? g.value : null;
        if (v === null) continue;
        switch (g.particulars) {
          case 'roe_ttm':
            entry.pt.roeTtmPct = round2(v * 100);
            break;
          case 'roa_ttm':
            entry.pt.roaTtmPct = round2(v * 100);
            break;
          case 'net_margin_ttm':
            entry.pt.netMarginTtmPct = round2(v * 100);
            break;
          case 'asset_turnover_ttm':
            entry.pt.assetTurnoverTtmPct = round2(v * 100);
            break;
          case 'eps_ttm':
            entry.pt.epsTtm = round2(v);
            break;
          case 'eps_yoy_growth':
            entry.pt.epsTtmYoyPct = round2(v * 100);
            break;
          case 'bvps':
            entry.pt.bvps = v > 10_000 && sharesOut ? round2(v / sharesOut) : round2(v);
            break;
          case 'bvps_yoy_growth':
            entry.pt.bvpsYoyPct = round2(v * 100);
            break;
          case 'net_profit_till_qtr':
            entry.pt.netProfitTillQtrCr = round2(v / 1e7);
            break;
          case 'netprofitqtrly_yoy_growth':
            entry.pt.netProfitTillQtrYoyPct = round2(v * 100);
            break;
          case 'revenue_till_qtr':
            entry.pt.revenueTillQtrCr = round2(v / 1e7);
            break;
          case 'revenuetillqtr_yoy_growth':
            entry.pt.revenueTillQtrYoyPct = round2(v * 100);
            break;
          case 'net_profit_ttm':
            entry.pt.netProfitTtmCr = round2(v / 1e7);
            break;
          case 'netprofitttmqtrl_yoy_growth':
            entry.pt.netProfitTtmYoyPct = round2(v * 100);
            break;
          case 'revenue_ttm':
            entry.pt.revenueTtmCr = round2(v / 1e7);
            break;
          case 'revenuettm_yoy_growth':
            entry.pt.revenueTtmYoyPct = round2(v * 100);
            break;
        }
      }
      const sortedPts = Array.from(qtrMap.values())
        .sort((a, b) => a.date.localeCompare(b.date) || a.pt.period.localeCompare(b.pt.period))
        .map((x) => x.pt);
      quarterlyPerformance.push(...sortedPts);
    }

    if (typeof ft?.graham_number === 'number' || typeof md?.mfi_14 === 'number') {
      const graham = typeof ft?.graham_number === 'number' ? round2(ft.graham_number) : null;
      const mfi14 = typeof md?.mfi_14 === 'number' ? round2(md.mfi_14) : null;
      const divYieldPct = typeof ft?.total_dividend_to_ltp === 'number' ? round2(ft.total_dividend_to_ltp * 100) : null;
      const roaPct = typeof ft?.roa === 'number' ? round2(ft.roa * 100) : null;
      extraMetricsFromInertia = {
        grahamNumber: graham,
        mfi14,
        dividendYieldPct: divYieldPct,
        roaTtmPct: roaPct,
      };
      const extras: string[] = [];
      if (graham !== null) extras.push(`Graham Number Rs ${graham}`);
      if (mfi14 !== null) extras.push(`MFI(14) ${mfi14}`);
      if (divYieldPct !== null) extras.push(`Dividend Yield ${divYieldPct}%`);
      if (extras.length > 0) inertiaExtraNotes.push(`Quant Signals: ${extras.join(' · ')}.`);
    }

    if (gi?.stock_profile) {
      inertiaProfileText = cheerio.load(gi.stock_profile).text().replace(/\s+/g, ' ').trim() || null;
    }

    // Re-bind synthesized fields using Inertia values when table-text missed them
    return finishSnapshot({
      companyName: finalName,
      sector: finalSector,
      listedDate: finalListed,
      ltp: finalLtp,
      changePct: finalChangePct,
      volume: finalVolume,
      asOfDate: finalAsOf,
      marketCapNpr: finalMcap,
      paidUpCapitalNpr: finalPaidUp,
      week52HighAdj: finalW52Hi,
      week52LowAdj: finalW52Lo,
      epsTtm: finalEpsTtm,
      epsReported: finalEpsRep,
      epsReportedPeriod: finalEpsPeriod,
      peRatioTtm: finalPe,
      peAvg3to5Yr: finalPeAvg,
      pbRatio: finalPb,
      pbAvg3to5Yr: finalPbAvg,
      roeTtmPct: finalRoe,
      bookValueAdj: finalBv,
      hasInertia: true,
    });
  }

  return finishSnapshot({
    companyName,
    sector,
    listedDate,
    ltp,
    changePct,
    volume,
    asOfDate,
    marketCapNpr,
    paidUpCapitalNpr,
    week52HighAdj,
    week52LowAdj,
    epsTtm,
    epsReported,
    epsReportedPeriod,
    peRatioTtm,
    peAvg3to5Yr,
    pbRatio,
    pbAvg3to5Yr,
    roeTtmPct,
    bookValueAdj,
    hasInertia: false,
  });

  function finishSnapshot(v: {
    companyName: string | null;
    sector: string | null;
    listedDate: string | null;
    ltp: number | null;
    changePct: number | null;
    volume: number | null;
    asOfDate: string | null;
    marketCapNpr: number | null;
    paidUpCapitalNpr: number | null;
    week52HighAdj: number | null;
    week52LowAdj: number | null;
    epsTtm: number | null;
    epsReported: number | null;
    epsReportedPeriod: string | null;
    peRatioTtm: number | null;
    peAvg3to5Yr: number | null;
    pbRatio: number | null;
    pbAvg3to5Yr: number | null;
    roeTtmPct: number | null;
    bookValueAdj: number | null;
    hasInertia: boolean;
  }): NepseAlphaIntelSnapshot {
    // Synthesize readable signals & extractedMetrics
    const quarterlySignals: string[] = [];
    const latestQ = quarterlyPerformance[quarterlyPerformance.length - 1];
    if (latestQ) {
      if (latestQ.epsTtm !== null) {
        quarterlySignals.push(
          `NepseAlpha ${latestQ.period}: EPS TTM Rs ${latestQ.epsTtm.toFixed(2)} (${
            latestQ.epsTtmYoyPct !== null ? `${latestQ.epsTtmYoyPct >= 0 ? '+' : ''}${latestQ.epsTtmYoyPct}% YoY` : 'YoY n/a'
          }), BVPS Rs ${latestQ.bvps?.toFixed(2) ?? '—'}.`
        );
      }
      if (latestQ.netProfitTillQtrCr !== null || latestQ.revenueTillQtrCr !== null) {
        quarterlySignals.push(
          `${latestQ.period} Cumulative: Net Profit Rs ${latestQ.netProfitTillQtrCr ?? '—'} Cr (${
            latestQ.netProfitTillQtrYoyPct !== null ? `${latestQ.netProfitTillQtrYoyPct >= 0 ? '+' : ''}${latestQ.netProfitTillQtrYoyPct}% YoY` : '—'
          }), Revenue Rs ${latestQ.revenueTillQtrCr ?? '—'} Cr (${
            latestQ.revenueTillQtrYoyPct !== null ? `${latestQ.revenueTillQtrYoyPct >= 0 ? '+' : ''}${latestQ.revenueTillQtrYoyPct}% YoY` : '—'
          }).`
        );
      }
      if (latestQ.roeTtmPct !== null || latestQ.netMarginTtmPct !== null) {
        quarterlySignals.push(
          `TTM Profitability (${latestQ.period}): ROE ${latestQ.roeTtmPct ?? '—'}%, ROA ${latestQ.roaTtmPct ?? '—'}%, Net Margin ${latestQ.netMarginTtmPct ?? '—'}%.`
        );
      }
    }

    const valuationAndTechnicalNotes: string[] = [...inertiaExtraNotes];
    if (sentimentToday) {
      valuationAndTechnicalNotes.push(`Technical/Market Sentiment: ${sentimentToday}${v.ltp ? ` at Rs ${v.ltp}` : ''}.`);
    }
    if (v.peRatioTtm !== null || v.pbRatio !== null) {
      valuationAndTechnicalNotes.push(
        `NepseAlpha Valuation: P/E TTM ${v.peRatioTtm ?? '—'}x${v.peAvg3to5Yr ? ` (3-5Y Avg ${v.peAvg3to5Yr}x)` : ''}, P/B ${v.pbRatio ?? '—'}x${v.pbAvg3to5Yr ? ` (3-5Y Avg ${v.pbAvg3to5Yr}x)` : ''}.`
      );
    }
    if (v.week52HighAdj !== null && v.week52LowAdj !== null) {
      valuationAndTechnicalNotes.push(`52-Week Book-Close Adj Range: Rs ${v.week52LowAdj} – Rs ${v.week52HighAdj}.`);
    }

    const dividendAndCorporateNotes: string[] = [];
    if (generalInfo) {
      const g: NepseAlphaGeneralInfo = generalInfo;
      if (g.allSharesPublicUnlocked || (g.publicHoldingPct === 100 && (g.promoterHoldingPct === 0 || g.promoterHoldingPct === null))) {
        dividendAndCorporateNotes.push(
          `Shareholding Structure: 100% Public Free-Float (Lock-in completed${g.lockInEndDate ? ` on ${g.lockInEndDate}` : ''}; all shares unified into tradable public pool).`
        );
      } else if (g.promoterHoldingPct !== null || g.publicHoldingPct !== null) {
        dividendAndCorporateNotes.push(
          `Shareholding Structure: Promoter ${g.promoterHoldingPct ?? '—'}% / Public Tradable ${g.publicHoldingPct ?? '—'}% / Locked ${g.lockedHoldingPct ?? 0}%.`
        );
      }
      if (g.topBrokers1Y.length > 0) {
        dividendAndCorporateNotes.push(
          `Top 3 1Y Net Holding Brokers: ${g.topBrokers1Y.map((b) => `${b.brokerId} (${b.unitsLabel})`).join(', ')}.`
        );
      }
      if (g.mutualFundHoldingLabel) {
        dividendAndCorporateNotes.push(`Mutual Fund Holding: ${g.mutualFundHoldingLabel}.`);
      }
      if (g.managementHead || g.shareRegistrar) {
        dividendAndCorporateNotes.push(
          `Governance: Management Head ${g.managementHead || '—'} · Registrar ${g.shareRegistrar || '—'}.`
        );
      }
    }

    const hasUsefulContent =
      (v.hasInertia || fullText.length >= 100) &&
      Boolean(
        (v.companyName && (v.ltp !== null || v.epsTtm !== null || generalInfo || quarterlyPerformance.length > 0)) ||
          v.ltp !== null ||
          v.epsTtm !== null ||
          generalInfo ||
          quarterlyPerformance.length > 0
      );

    const summary = hasUsefulContent
      ? [
          `${v.companyName || symbol} (${symbol})${v.sector ? ` · ${v.sector}` : ''}`,
          v.ltp !== null ? `LTP Rs ${v.ltp}${v.changePct !== null ? ` (${v.changePct >= 0 ? '+' : ''}${v.changePct}%)` : ''}` : null,
          v.epsTtm !== null ? `EPS TTM Rs ${v.epsTtm}${v.epsReported !== null ? ` / Reported Rs ${v.epsReported} (${v.epsReportedPeriod || 'Latest'})` : ''}` : null,
          v.peRatioTtm !== null ? `P/E TTM ${v.peRatioTtm}x${v.peAvg3to5Yr ? ` vs 3-5Y Avg ${v.peAvg3to5Yr}x` : ''}` : null,
          v.pbRatio !== null ? `P/B ${v.pbRatio}x${v.pbAvg3to5Yr ? ` vs 3-5Y Avg ${v.pbAvg3to5Yr}x` : ''}` : null,
          generalInfo
            ? (generalInfo as NepseAlphaGeneralInfo).allSharesPublicUnlocked
              ? '100% Public Free-Float (Lock-in completed)'
              : `Promoter/Public ${(generalInfo as NepseAlphaGeneralInfo).promoterHoldingPct ?? '—'}%/${(generalInfo as NepseAlphaGeneralInfo).publicHoldingPct ?? '—'}%`
            : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : null;

    const extractedMetrics: Record<string, string | number | null> = {
      ltp: v.ltp,
      changePct: v.changePct,
      marketCapNpr: v.marketCapNpr,
      paidUpCapitalNpr: v.paidUpCapitalNpr,
      epsTtm: v.epsTtm,
      epsReported: v.epsReported,
      peRatioTtm: v.peRatioTtm,
      peAvg3to5Yr: v.peAvg3to5Yr,
      pbRatio: v.pbRatio,
      pbAvg3to5Yr: v.pbAvg3to5Yr,
      roeTtmPct: v.roeTtmPct,
      bookValueAdj: v.bookValueAdj,
      week52HighAdj: v.week52HighAdj,
      week52LowAdj: v.week52LowAdj,
      promoterPct: (generalInfo as NepseAlphaGeneralInfo | null)?.promoterHoldingPct ?? null,
      publicPct: (generalInfo as NepseAlphaGeneralInfo | null)?.publicHoldingPct ?? null,
      lockedPct: (generalInfo as NepseAlphaGeneralInfo | null)?.lockedHoldingPct ?? null,
      mutualFundUnits: (generalInfo as NepseAlphaGeneralInfo | null)?.mutualFundUnits ?? null,
      managementHead: (generalInfo as NepseAlphaGeneralInfo | null)?.managementHead ?? null,
      shareRegistrar: (generalInfo as NepseAlphaGeneralInfo | null)?.shareRegistrar ?? null,
      ...extraMetricsFromInertia,
    };

    const excerptSource = fullText.length >= 100 ? fullText : inertiaProfileText || summary || '';

    return {
      symbol,
      companyName: v.companyName,
      searchUrl,
      infoUrl,
      fetchedAt,
      sourceMode: hasUsefulContent ? sourceMode : 'cloudflare_blocked',
      sector: v.sector,
      listedDate: v.listedDate,
      sentimentToday,
      ltp: v.ltp,
      changePct: v.changePct,
      volume: v.volume,
      asOfDate: v.asOfDate,
      marketCapNpr: v.marketCapNpr,
      paidUpCapitalNpr: v.paidUpCapitalNpr,
      week52HighAdj: v.week52HighAdj,
      week52LowAdj: v.week52LowAdj,
      epsTtm: v.epsTtm,
      epsReported: v.epsReported,
      epsReportedPeriod: v.epsReportedPeriod,
      peRatioTtm: v.peRatioTtm,
      peAvg3to5Yr: v.peAvg3to5Yr,
      pbRatio: v.pbRatio,
      pbAvg3to5Yr: v.pbAvg3to5Yr,
      roeTtmPct: v.roeTtmPct,
      bookValueAdj: v.bookValueAdj,
      generalInfo,
      quarterlyPerformance,
      recentPriceHistory,
      announcements: [],
      summary,
      quarterlySignals,
      valuationAndTechnicalNotes,
      dividendAndCorporateNotes,
      extractedMetrics: hasUsefulContent ? extractedMetrics : null,
      rawTextExcerpt: hasUsefulContent && excerptSource ? excerptSource.slice(0, 1800) : null,
      citations: [{ title: `NepseAlpha ${symbol}`, uri: infoUrl }],
      warning: hasUsefulContent ? null : 'NepseAlpha profile tables were not found in retrieved HTML.',
    };
  }
}

export class CompanyIntelService {
  private readonly dataDir: string;
  private readonly archiveDir: string;
  private readonly nepseAlphaDir: string;
  private readonly shareSansarDir: string;
  private readonly manifestPath: string;
  private readonly cursorPath: string;
  private readonly indexJsonPath: string;
  private readonly indexCsvPath: string;
  private readonly sitemapCachePath: string;
  private readonly repo: FundamentalsRepository;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.archiveDir = path.resolve(this.dataDir, 'knowledge-archive');
    this.nepseAlphaDir = path.resolve(this.archiveDir, 'nepsealpha-raw');
    this.shareSansarDir = path.resolve(this.archiveDir, 'sharesansar-raw');
    this.manifestPath = path.resolve(this.archiveDir, 'manifest.json');
    this.cursorPath = path.resolve(this.shareSansarDir, '_daily-cursor.json');
    this.indexJsonPath = path.resolve(this.archiveDir, 'company-intel-index.json');
    this.indexCsvPath = path.resolve(this.archiveDir, 'company-intel-index.csv');
    this.sitemapCachePath = path.resolve(this.archiveDir, '.sitemap-cache.json');
    this.repo = new FundamentalsRepository(getAppDb(this.dataDir));
  }

  private ensureDirs(symbol?: string): void {
    fs.mkdirSync(this.archiveDir, { recursive: true });
    fs.mkdirSync(this.nepseAlphaDir, { recursive: true });
    fs.mkdirSync(this.shareSansarDir, { recursive: true });
    if (symbol) {
      const sym = symbol.trim().toUpperCase();
      if (!isValidSymbol(sym)) throw new Error(`Invalid ticker symbol: ${symbol}`);
      fs.mkdirSync(path.resolve(this.nepseAlphaDir, sym), { recursive: true });
      fs.mkdirSync(path.resolve(this.shareSansarDir, sym), { recursive: true });
    }
  }

  private loadManifest(): Record<string, ManifestRecord> {
    const rows = this.repo.listKnowledgeArchiveManifest();
    if (rows.length > 0) {
      const out: Record<string, ManifestRecord> = {};
      for (const r of rows) {
        out[r.docId] = {
          ...(r.payload as unknown as ManifestRecord),
          docId: r.docId,
          symbol: r.symbol,
          docType: r.docType,
          title: r.title,
          sourceUrl: r.sourceUrl ?? '',
          sha256: r.sha256 ?? '',
          archivedAt: r.archivedAt,
        };
      }
      return out;
    }
    if (!fs.existsSync(this.manifestPath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8')) as Record<string, ManifestRecord>;
      this.repo.upsertKnowledgeArchiveManifest(
        Object.values(parsed).map((doc) => ({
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
      return parsed;
    } catch {
      return {};
    }
  }

  private saveManifest(manifest: Record<string, ManifestRecord>): void {
    this.repo.upsertKnowledgeArchiveManifest(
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
    this.ensureDirs();
    fs.writeFileSync(this.manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  }

  private loadCursor(): DailyCursorFile {
    const fromDb = this.repo.getArchiveMisc<Partial<DailyCursorFile>>('company_intel_cursor');
    if (fromDb) {
      return {
        lastRunDate: typeof fromDb.lastRunDate === 'string' ? fromDb.lastRunDate : null,
        lastScrapedBySymbol: fromDb.lastScrapedBySymbol || {},
      };
    }
    if (!fs.existsSync(this.cursorPath)) {
      return { lastRunDate: null, lastScrapedBySymbol: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.cursorPath, 'utf8')) as Partial<DailyCursorFile>;
      const out: DailyCursorFile = {
        lastRunDate: typeof parsed.lastRunDate === 'string' ? parsed.lastRunDate : null,
        lastScrapedBySymbol: parsed.lastScrapedBySymbol || {},
      };
      this.repo.setArchiveMisc('company_intel_cursor', out);
      return out;
    } catch {
      return { lastRunDate: null, lastScrapedBySymbol: {} };
    }
  }

  private saveCursor(cursor: DailyCursorFile): void {
    this.repo.setArchiveMisc('company_intel_cursor', cursor);
    this.ensureDirs();
    fs.writeFileSync(this.cursorPath, JSON.stringify(cursor, null, 2), 'utf8');
  }

  private async fetchNepseAlphaAnnouncementUrls(symbol: string): Promise<string[]> {
    const symLower = symbol.trim().toLowerCase();
    const pattern = new RegExp(`-np-news-alert-${symLower}\\d{4}-\\d{2}-\\d{2}`, 'i');
    let allAlertUrls: string[] = [];

    // Check 12h sitemap cache first in SQLite, then disk backup
    try {
      const cachedDb = this.repo.getArchiveMisc<{ fetchedAtMs?: number; urls?: string[] }>(
        'company_intel_sitemap'
      );
      if (
        cachedDb &&
        typeof cachedDb.fetchedAtMs === 'number' &&
        Date.now() - cachedDb.fetchedAtMs < SITEMAP_CACHE_TTL_MS &&
        Array.isArray(cachedDb.urls)
      ) {
        allAlertUrls = cachedDb.urls;
      } else if (fs.existsSync(this.sitemapCachePath)) {
        const cached = JSON.parse(fs.readFileSync(this.sitemapCachePath, 'utf8')) as {
          fetchedAtMs?: number;
          urls?: string[];
        };
        if (
          typeof cached.fetchedAtMs === 'number' &&
          Date.now() - cached.fetchedAtMs < SITEMAP_CACHE_TTL_MS &&
          Array.isArray(cached.urls)
        ) {
          allAlertUrls = cached.urls;
          this.repo.setArchiveMisc('company_intel_sitemap', cached);
        }
      }
    } catch {
      // ignore corrupt cache
    }

    if (allAlertUrls.length === 0) {
      try {
        const res = await fetch('https://nepsealpha.com/sitemap.xml', {
          signal: AbortSignal.timeout(20_000),
          headers: { 'User-Agent': BROWSER_UA },
        });
        if (res.ok) {
          const xml = await res.text();
          const locs = xml.match(/https?:\/\/nepsealpha\.com\/announcement\/[^<]+/gi) || [];
          allAlertUrls = Array.from(new Set(locs.filter((u) => /-np-news-alert-/i.test(u))));
          const payload = { fetchedAtMs: Date.now(), urls: allAlertUrls };
          this.repo.setArchiveMisc('company_intel_sitemap', payload);
          this.ensureDirs();
          fs.writeFileSync(
            this.sitemapCachePath,
            JSON.stringify(payload),
            'utf8'
          );
        }
      } catch {
        // Ignore transient sitemap failure; main /stocks/{SYM}/info bypass still succeeds
      }
    }

    return allAlertUrls
      .filter((u) => pattern.test(u))
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 5);
  }

  public async fetchNepseAlphaCompanyIntel(symbolInput: string): Promise<NepseAlphaIntelSnapshot> {
    const symbol = symbolInput.trim().toUpperCase();
    const infoUrl = `https://nepsealpha.com/stocks/${encodeURIComponent(symbol)}/info`;
    const searchUrl = `https://nepsealpha.com/search?q=${encodeURIComponent(symbol)}`;
    const warnings: string[] = [];

    let snapshot: NepseAlphaIntelSnapshot | null = null;

    // Tier 1: Direct fetch (succeeds on non-CF IPs)
    try {
      const resDirect = await fetch(infoUrl, {
        signal: AbortSignal.timeout(8_500),
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (resDirect.ok) {
        const htmlDirect = await resDirect.text();
        if (
          !isCloudflareChallengeHtml(htmlDirect) &&
          /Company General Information|Market Capitalization|nepse_app_content|data-page=/i.test(htmlDirect)
        ) {
          snapshot = parseNepseAlphaInfoHtml(htmlDirect, symbol, {
            infoUrl,
            searchUrl,
            sourceMode: 'direct',
          });
        } else {
          warnings.push(`Direct NepseAlpha fetch challenged by Cloudflare (HTTP ${resDirect.status}).`);
        }
      } else {
        warnings.push(`Direct NepseAlpha fetch returned HTTP ${resDirect.status}.`);
      }
    } catch (err) {
      warnings.push(`Direct NepseAlpha fetch failed: ${err instanceof Error ? err.message : 'network error'}`);
    }

    // Tier 2: Jina Reader HTML Bypass (try standard then X-No-Cache + wait-for-selector if cached shell was stale)
    if (!snapshot || snapshot.sourceMode === 'cloudflare_blocked') {
      const candidateTargets: Array<{ target: string; mode: NepseAlphaSourceMode; headers: Record<string, string> }> = [
        {
          target: `https://r.jina.ai/${infoUrl}`,
          mode: 'jina_reader_html',
          headers: { 'X-Return-Format': 'html', 'User-Agent': JINA_UA, Accept: 'text/html,*/*;q=0.8' },
        },
        {
          target: `https://r.jina.ai/${infoUrl}`,
          mode: 'jina_reader_html',
          headers: {
            'X-Return-Format': 'html',
            'X-No-Cache': 'true',
            'X-Wait-For-Selector': 'table',
            'User-Agent': JINA_UA,
            Accept: 'text/html,*/*;q=0.8',
          },
        },
        {
          target: `https://r.jina.ai/${searchUrl}`,
          mode: 'jina_reader_html',
          headers: {
            'X-Return-Format': 'html',
            'X-No-Cache': 'true',
            'User-Agent': JINA_UA,
            Accept: 'text/html,*/*;q=0.8',
          },
        },
      ];

      for (const cand of candidateTargets) {
        try {
          const resJina = await fetch(cand.target, {
            signal: AbortSignal.timeout(25_000),
            headers: cand.headers,
          });
          if (resJina.ok) {
            const htmlJina = await resJina.text();
            if (!isCloudflareChallengeHtml(htmlJina)) {
              const parsed = parseNepseAlphaInfoHtml(htmlJina, symbol, {
                infoUrl,
                searchUrl,
                sourceMode: cand.mode,
              });
              if (parsed.sourceMode !== 'cloudflare_blocked') {
                snapshot = parsed;
                break;
              }
            }
          } else {
            warnings.push(`Jina HTML bypass HTTP ${resJina.status} for ${cand.target}`);
          }
        } catch (err) {
          warnings.push(`Jina HTML bypass failed: ${err instanceof Error ? err.message : 'error'}`);
        }
      }
    }

    // Tier 3: NepseAlpha Sitemap symbol announcements via Jina HTML
    if (snapshot && snapshot.sourceMode !== 'cloudflare_blocked') {
      try {
        const annUrls = await this.fetchNepseAlphaAnnouncementUrls(symbol);
        const items: NepseAlphaAnnouncementItem[] = [];
        for (const annUrl of annUrls) {
          try {
            const annRes = await fetch(`https://r.jina.ai/${annUrl}`, {
              signal: AbortSignal.timeout(14_000),
              headers: { 'X-Return-Format': 'html', 'User-Agent': JINA_UA },
            });
            if (!annRes.ok) continue;
            const annHtml = await annRes.text();
            if (isCloudflareChallengeHtml(annHtml)) continue;
            const $a = cheerio.load(annHtml);
            $a('nav, header, footer, script, style, noscript').remove();
            const title =
              $a('h1, .post-title, title').first().text().replace(/\s+/g, ' ').trim() ||
              annUrl.split('/').pop() ||
              symbol;
            const dateMatch = annUrl.match(/(\d{4}-\d{2}-\d{2})/);
            const bodyRaw = $a('article, .post-content, main, .card-body')
              .first()
              .text()
              .replace(/\s+/g, ' ')
              .trim();
            items.push({
              title: title.replace(/\s*-\s*NepseAlpha.*$/i, '').trim(),
              url: annUrl,
              publishedDate: dateMatch ? dateMatch[1] : null,
              bodyText: bodyRaw ? bodyRaw.slice(0, 1200) : null,
            });
            if (items[items.length - 1].url) {
              snapshot.citations.push({ title: items[items.length - 1].title, uri: annUrl });
            }
            await new Promise((r) => setTimeout(r, 200));
          } catch {
            // Skip individual broken announcement link
          }
        }
        snapshot.announcements = items;
        if (items.length > 0) {
          snapshot.dividendAndCorporateNotes = Array.from(
            new Set([
              ...snapshot.dividendAndCorporateNotes,
              ...items.slice(0, 3).map((a) => `NepseAlpha Announcement (${a.publishedDate || 'Recent'}): ${a.title}`),
            ])
          );
        }
      } catch (err) {
        warnings.push(`Sitemap announcements note: ${err instanceof Error ? err.message : 'skipped'}`);
      }
      snapshot.warning = warnings.length > 0 && snapshot.sourceMode === 'direct' ? null : null;
      return snapshot;
    }

    // Tier 4: Gemini Google Search grounding fallback if both Direct & Jina failed
    const ai = getAiClient();
    if (ai) {
      try {
        const prompt = `Search nepsealpha.com and Nepali capital-markets portals for verified profile, latest quarterly metrics, P/E, P/B, ROE, promoter/public holding %, broker holding, and corporate announcements for NEPSE ticker ${symbol}.
Return ONLY valid JSON:
{
  "companyName": "string or null",
  "sector": "string or null",
  "ltp": number_or_null,
  "epsTtm": number_or_null,
  "peRatioTtm": number_or_null,
  "pbRatio": number_or_null,
  "roeTtmPct": number_or_null,
  "promoterHoldingPct": number_or_null,
  "publicHoldingPct": number_or_null,
  "summary": "2-sentence factual summary or null",
  "quarterlySignals": ["..."],
  "valuationAndTechnicalNotes": ["..."],
  "dividendAndCorporateNotes": ["..."]
}`;
        let response: GenerateContentResponse;
        try {
          response = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: prompt,
            config: { tools: [{ googleSearch: {} }] },
          });
        } catch (innerErr) {
          const msg = innerErr instanceof Error ? innerErr.message : String(innerErr);
          if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('NOT_FOUND')) {
            response = await ai.models.generateContent({
              model: 'gemini-3.1-flash-lite',
              contents: prompt,
              config: { tools: [{ googleSearch: {} }] },
            });
          } else {
            throw innerErr;
          }
        }
        const parsed = parseJsonObjectSafe(response.text || '');
        if (parsed) {
          return {
            symbol,
            companyName: typeof parsed.companyName === 'string' ? parsed.companyName : null,
            searchUrl,
            infoUrl,
            fetchedAt: new Date().toISOString(),
            sourceMode: 'gemini_grounded',
            sector: typeof parsed.sector === 'string' ? parsed.sector : null,
            listedDate: null,
            sentimentToday: null,
            ltp: parseNumber(parsed.ltp as string | number | null),
            changePct: null,
            volume: null,
            asOfDate: null,
            marketCapNpr: null,
            paidUpCapitalNpr: null,
            week52HighAdj: null,
            week52LowAdj: null,
            epsTtm: parseNumber(parsed.epsTtm as string | number | null),
            epsReported: null,
            epsReportedPeriod: null,
            peRatioTtm: parseNumber(parsed.peRatioTtm as string | number | null),
            peAvg3to5Yr: null,
            pbRatio: parseNumber(parsed.pbRatio as string | number | null),
            pbAvg3to5Yr: null,
            roeTtmPct: parseNumber(parsed.roeTtmPct as string | number | null),
            bookValueAdj: null,
            generalInfo: null,
            quarterlyPerformance: [],
            recentPriceHistory: [],
            announcements: [],
            summary: typeof parsed.summary === 'string' ? parsed.summary : null,
            quarterlySignals: Array.isArray(parsed.quarterlySignals)
              ? parsed.quarterlySignals.map(String)
              : [],
            valuationAndTechnicalNotes: Array.isArray(parsed.valuationAndTechnicalNotes)
              ? parsed.valuationAndTechnicalNotes.map(String)
              : [],
            dividendAndCorporateNotes: Array.isArray(parsed.dividendAndCorporateNotes)
              ? parsed.dividendAndCorporateNotes.map(String)
              : [],
            extractedMetrics: {
              epsTtm: parseNumber(parsed.epsTtm as string | number | null),
              peRatioTtm: parseNumber(parsed.peRatioTtm as string | number | null),
              pbRatio: parseNumber(parsed.pbRatio as string | number | null),
              roeTtmPct: parseNumber(parsed.roeTtmPct as string | number | null),
            },
            rawTextExcerpt: null,
            citations: [{ title: `NepseAlpha ${symbol}`, uri: infoUrl }],
            warning: warnings.join(' | ') || null,
          };
        }
      } catch (err) {
        warnings.push(`Gemini fallback error: ${err instanceof Error ? err.message.slice(0, 180) : 'failed'}`);
      }
    }

    return {
      symbol,
      companyName: null,
      searchUrl,
      infoUrl,
      fetchedAt: new Date().toISOString(),
      sourceMode: 'cloudflare_blocked',
      sector: null,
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
      citations: [{ title: `NepseAlpha ${symbol}`, uri: infoUrl }],
      warning: warnings.join(' | ') || 'NepseAlpha could not be retrieved.',
    };
  }

  public async fetchShareSansarCompanyFeed(symbolInput: string): Promise<{
    feed: ShareSansarCompanyFeedSnapshot;
    articlesCache: Record<string, CachedArticleEntry>;
  }> {
    const symbol = symbolInput.trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      throw new Error(`Invalid ticker symbol: ${symbol}`);
    }

    const companyUrl = `https://www.sharesansar.com/company/${encodeURIComponent(symbol.toLowerCase())}`;
    const res1 = await fetch(companyUrl, {
      signal: AbortSignal.timeout(15_000),
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    if (!res1.ok) {
      throw new Error(`ShareSansar company page returned HTTP ${res1.status} for ${symbol}`);
    }

    const cookieHeader = extractCookies(res1);
    const html1 = await res1.text();
    const $1 = cheerio.load(html1);

    const token =
      $1('meta[name="_token"]').attr('content') ||
      $1('meta[name=_token]').attr('content') ||
      $1('input[name="_token"]').val()?.toString() ||
      '';
    const companyId = $1('#companyid').text().trim();
    const pageSymbol = $1('#symbol').text().trim().toUpperCase() || symbol;
    const sector = $1('#sector').text().trim() || getNepseSector(pageSymbol);
    const rawTitle = $1('title').text().trim();
    const companyName = rawTitle.split('- ||')[0]?.trim() || pageSymbol;

    if (!token || !companyId) {
      throw new Error(`ShareSansar company metadata/CSRF token missing for ${symbol}`);
    }

    const postAjax = async (endpoint: string, length = 30): Promise<Record<string, unknown>[]> => {
      try {
        const res = await fetch(`https://www.sharesansar.com/${endpoint}`, {
          method: 'POST',
          signal: AbortSignal.timeout(15_000),
          headers: {
            'User-Agent': BROWSER_UA,
            'X-CSRF-Token': token,
            Cookie: cookieHeader,
            'X-Requested-With': 'XMLHttpRequest',
            Referer: companyUrl,
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            Accept: 'application/json, text/javascript, */*; q=0.01',
          },
          body: new URLSearchParams({
            company: companyId,
            symbol: pageSymbol,
            sector,
            draw: '1',
            start: '0',
            length: String(length),
          }).toString(),
        });
        if (!res.ok) return [];
        const json = (await res.json()) as { data?: unknown };
        return Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : [];
      } catch {
        return [];
      }
    };

    const [
      rawNews,
      rawEvents,
      rawAnnouncements,
      rawDividends,
      rawAgms,
      rawRights,
      rawAuctions,
      rawPrices,
    ] = await Promise.all([
      postAjax('company-news', 30),
      postAjax('company-events', 30),
      postAjax('company-announcements', 30),
      postAjax('company-dividend', 50),
      postAjax('company-agm', 50),
      postAjax('company-rightshare', 50),
      postAjax('company-auction', 50),
      postAjax('company-price-history', 25),
    ]);

    const articlesPath = path.resolve(this.shareSansarDir, pageSymbol, 'company-articles.json');
    let articlesCache: Record<string, CachedArticleEntry> = {};
    const dbSnap = this.repo.getCompanyIntel(pageSymbol);
    if (dbSnap?.articlesCache && typeof dbSnap.articlesCache === 'object') {
      articlesCache = dbSnap.articlesCache as Record<string, CachedArticleEntry>;
    } else if (fs.existsSync(articlesPath)) {
      try {
        articlesCache = JSON.parse(fs.readFileSync(articlesPath, 'utf8')) as Record<
          string,
          CachedArticleEntry
        >;
        this.repo.upsertCompanyIntel(pageSymbol, { articlesCache });
      } catch {
        articlesCache = {};
      }
    }

    const mapFeedRows = (
      rows: Record<string, unknown>[],
      category: 'news' | 'event' | 'announcement'
    ): ShareSansarFeedArticle[] =>
      rows.slice(0, 30).map((row) => {
        const parsedTitle = extractAnchorAndUrl(String(row.title || ''), 'https://www.sharesansar.com');
        const slug = String(row.slug || parsedTitle.url?.split('/').pop() || '').trim();
        const publishedDate =
          extractIsoDate(String(row.published_date || '')) ||
          extractIsoDate(slug) ||
          null;
        const url = parsedTitle.url;
        const cached = url ? articlesCache[url] : undefined;
        return {
          id: sha256(`${category}|${url || parsedTitle.title}`).slice(0, 10),
          category,
          title: parsedTitle.title || stripTags(String(row.title || '')),
          slug,
          url,
          publishedDate,
          bodyText: cached?.bodyText ?? null,
          attachedFileUrls: cached?.attachedFileUrls ?? [],
        };
      });

    const news = mapFeedRows(rawNews, 'news');
    const events = mapFeedRows(rawEvents, 'event');
    const announcements = mapFeedRows(rawAnnouncements, 'announcement');

    // Hydrate top recent/financial/lock-in/ownership items whose article body isn't archived yet
    const priorityTargets = [
      ...news.slice(0, 8),
      ...events.slice(0, 4),
      ...announcements.slice(0, 4),
      ...[...news, ...events, ...announcements].filter((item) =>
        /profit|quarter|dividend|bonus|lock[-\s]?in|ownership|agm|right|rating|ceo|merger/i.test(
          item.title
        )
      ),
    ];
    const seenUrls = new Set<string>();
    let fetchedBodies = 0;
    for (const item of priorityTargets) {
      if (!item.url || seenUrls.has(item.url)) continue;
      seenUrls.add(item.url);
      if (item.bodyText !== null && item.bodyText.length > 0) continue;
      if (fetchedBodies >= 12) break;
      fetchedBodies++;
      try {
        const artRes = await fetch(item.url, {
          signal: AbortSignal.timeout(12_000),
          headers: { 'User-Agent': BROWSER_UA },
        });
        if (!artRes.ok) continue;
        const artHtml = await artRes.text();
        const $a = cheerio.load(artHtml);
        const attachedFileUrls: string[] = [];
        $a('#newsdetail-content a, .newsdetail a, .featured-news-detail a, main a').each((_i, el) => {
          const href = $a(el).attr('href')?.trim() || '';
          if (/\.(pdf|docx?|xlsx?)$/i.test(href) || /fetchFiles/i.test(href)) {
            const safe = safeHttpUrl(href.startsWith('http') ? href : `https://www.sharesansar.com${href}`);
            if (safe && !attachedFileUrls.includes(safe)) attachedFileUrls.push(safe);
          }
        });
        const bodyRaw =
          $a('#newsdetail-content').text() ||
          $a('.news-detail-content, .featured-news-detail p, article p')
            .map((_i, p) => $a(p).text())
            .get()
            .join(' ');
        const cleanBody = bodyRaw.replace(/\s+/g, ' ').trim();
        item.bodyText = cleanBody ? cleanBody.slice(0, 4000) : item.title;
        item.attachedFileUrls = attachedFileUrls;
        articlesCache[item.url] = {
          url: item.url,
          title: item.title,
          publishedDate: item.publishedDate,
          bodyText: item.bodyText,
          attachedFileUrls,
        };
        await new Promise((r) => setTimeout(r, 120));
      } catch {
        // Ignore individual article timeout
      }
    }

    const dividends: ShareSansarDividendRecord[] = rawDividends.map((row) => {
      const bonusSharePct = parseNumber(row.bonus_share as string | number | null);
      const cashDividendPct = parseNumber(row.cash_dividend as string | number | null);
      const totalDividendPct = parseNumber(row.total_dividend as string | number | null);
      return {
        fiscalYear: stripTags(String(row.fiscal_year || '')) || null,
        bonusSharePct,
        cashDividendPct,
        totalDividendPct,
        bonusPct: bonusSharePct,
        cashPct: cashDividendPct,
        totalPct: totalDividendPct,
        announcementDate: extractIsoDate(String(row.announcement_date || '')) || null,
        distributionDate: extractIsoDate(String(row.distribution_date || '')) || null,
        bookCloseDate: extractIsoDate(String(row.bookclose_date || '')) || null,
        bonusListingDate: extractIsoDate(String(row.bonus_listing_date || '')) || null,
      };
    });

    const agms: ShareSansarAgmRecord[] = rawAgms.map((row) => {
      const agmLabel = stripTags(String(row.agm || 'AGM'));
      return {
        agm: agmLabel,
        agmLabel,
        venueTime: stripTags(String(row.venue_time || '')) || null,
        bookCloseDate: extractIsoDate(String(row.bookclose_date || '')) || null,
        meetingDate: extractIsoDate(String(row.meeting_date || '')) || null,
        agenda: stripTags(String(row.agenda || '')) || null,
      };
    });

    const rightShares: ShareSansarRightShareRecord[] = rawRights.map((row) => {
      const ratio = stripTags(String(row.ratio_value || '')) || null;
      const ratioValue = ratio || 'Right';
      const colon = ratio?.match(/(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/);
      const ratioPct =
        colon && Number(colon[1]) > 0
          ? Math.round((Number(colon[2]) / Number(colon[1])) * 10000) / 100
          : null;
      const finalDate = extractIsoDate(String(row.final_date || '')) || null;
      return {
        ratio,
        ratioValue,
        ratioPct,
        totalUnits: parseNumber(row.total_units as string | number | null),
        issuePrice: parseNumber(row.issue_price as string | number | null),
        openingDate: extractIsoDate(String(row.opening_date || '')) || null,
        closingDate: extractIsoDate(String(row.closing_date || '')) || null,
        finalDate,
        bookCloseDate: finalDate,
        listingDate: extractIsoDate(String(row.listing_date || '')) || null,
        issueManager: stripTags(String(row.issue_manager || '')) || null,
        announcementUrl: null,
      };
    });

    const auctions: ShareSansarAuctionRecord[] = rawAuctions.map((row) => {
      const totalAuction = parseNumber(row.total_auction as string | number | null);
      return {
        shareType:
          Number(row.share_type) === 1
            ? 'Promoter'
            : Number(row.share_type) === 2
              ? 'Public / Ordinary'
              : stripTags(String(row.share_type || '')) || null,
        totalAuction,
        totalAuctionUnits: totalAuction,
        totalAllotted: parseNumber(row.total_alloted as string | number | null),
        openingDate: extractIsoDate(String(row.opening_date || '')) || null,
        closingDate: extractIsoDate(String(row.closing_date || '')) || null,
        bidOpeningDate: extractIsoDate(String(row.bid_opening_date || '')) || null,
        cutOffPrice: stripTags(String(row.cut_off_price || '')) || null,
        issueManager: stripTags(String(row.issue_manager || '')) || null,
        announcementUrl: null,
      };
    });

    const recentPriceHistory = rawPrices.slice(0, 25).map((row) => ({
      date: extractIsoDate(String(row.published_date || '')) || String(row.published_date || ''),
      open: parseNumber(row.open as string | number | null),
      high: parseNumber(row.high as string | number | null),
      low: parseNumber(row.low as string | number | null),
      close: parseNumber(row.close as string | number | null),
      changePct: parseNumber(row.per_change as string | number | null),
      volume: parseNumber(row.traded_quantity as string | number | null),
      turnover: parseNumber(row.traded_amount as string | number | null),
    }));

    const archivedArticleBodies = Object.values(articlesCache).filter((a) => Boolean(a.bodyText)).length;

    const feed: ShareSansarCompanyFeedSnapshot = {
      symbol: pageSymbol,
      companyId,
      companyName,
      sector,
      sourceUrl: companyUrl,
      lastScrapedAt: new Date().toISOString(),
      counts: {
        news: news.length,
        events: events.length,
        announcements: announcements.length,
        dividends: dividends.length,
        agms: agms.length,
        rightShares: rightShares.length,
        auctions: auctions.length,
        archivedArticleBodies,
      },
      news,
      events,
      announcements,
      dividends,
      agms,
      rightShares,
      auctions,
      recentPriceHistory,
    };

    return { feed, articlesCache };
  }

  public distillDeterministic(
    symbolInput: string,
    shareSansar: ShareSansarCompanyFeedSnapshot | null,
    nepseAlpha: NepseAlphaIntelSnapshot | null
  ): DistilledCompanyIntelligence {
    const symbol = symbolInput.trim().toUpperCase();
    const companyName =
      shareSansar?.companyName || nepseAlpha?.companyName || symbol;
    const allTexts = [
      ...(shareSansar?.news ?? []).map((n) => `${n.publishedDate || ''} ${n.title} ${n.bodyText || ''}`),
      ...(shareSansar?.events ?? []).map((e) => `${e.publishedDate || ''} ${e.title} ${e.bodyText || ''}`),
      ...(shareSansar?.announcements ?? []).map((a) => `${a.publishedDate || ''} ${a.title} ${a.bodyText || ''}`),
      ...(nepseAlpha?.announcements ?? []).map((a) => `${a.publishedDate || ''} ${a.title} ${a.bodyText || ''}`),
    ];

    const quarterlyTakeaways: string[] = [];
    if (nepseAlpha?.quarterlyPerformance && nepseAlpha.quarterlyPerformance.length > 0) {
      const qList = nepseAlpha.quarterlyPerformance;
      const latest = qList[qList.length - 1];
      if (latest.netProfitTillQtrCr !== null || latest.epsTtm !== null) {
        quarterlyTakeaways.push(
          `Latest reported quarter (${latest.period}): Net profit cumulative Rs ${latest.netProfitTillQtrCr ?? '—'} Cr (${
            latest.netProfitTillQtrYoyPct !== null ? `${latest.netProfitTillQtrYoyPct >= 0 ? '+' : ''}${latest.netProfitTillQtrYoyPct}% YoY` : 'YoY n/a'
          }), Revenue cumulative Rs ${latest.revenueTillQtrCr ?? '—'} Cr (${
            latest.revenueTillQtrYoyPct !== null ? `${latest.revenueTillQtrYoyPct >= 0 ? '+' : ''}${latest.revenueTillQtrYoyPct}% YoY` : 'YoY n/a'
          }), EPS TTM Rs ${latest.epsTtm ?? '—'}.`
        );
      }
      if (qList.length >= 2) {
        const first = qList[0];
        quarterlyTakeaways.push(
          `Multi-quarter TTM trajectory (${first.period} → ${latest.period}): ROE ${first.roeTtmPct ?? '—'}% → ${latest.roeTtmPct ?? '—'}%, Net Margin ${first.netMarginTtmPct ?? '—'}% → ${latest.netMarginTtmPct ?? '—'}%, P/E ${first.peRatio ?? '—'}x → ${latest.peRatio ?? '—'}x.`
        );
      }
    }
    for (const ann of shareSansar?.announcements ?? []) {
      if (/quarter|profit|financial/i.test(ann.title) && quarterlyTakeaways.length < 5) {
        quarterlyTakeaways.push(`${ann.publishedDate || 'Filing'}: ${ann.title}`);
      }
    }

    const valuationAndHoldingsDigest: string[] = [];
    if (nepseAlpha) {
      if (nepseAlpha.peRatioTtm !== null || nepseAlpha.pbRatio !== null) {
        valuationAndHoldingsDigest.push(
          `Valuation Multiples: P/E TTM ${nepseAlpha.peRatioTtm ?? '—'}x${
            nepseAlpha.peAvg3to5Yr ? ` vs 3-5Y avg ${nepseAlpha.peAvg3to5Yr}x` : ''
          }; P/B ${nepseAlpha.pbRatio ?? '—'}x${
            nepseAlpha.pbAvg3to5Yr ? ` vs 3-5Y avg ${nepseAlpha.pbAvg3to5Yr}x` : ''
          }; ROE TTM ${nepseAlpha.roeTtmPct ?? '—'}%; Adj BVPS Rs ${nepseAlpha.bookValueAdj ?? '—'}.`
        );
      }
      if (nepseAlpha.generalInfo) {
        const g = nepseAlpha.generalInfo;
        const ownershipSummary = g.allSharesPublicUnlocked
          ? `Ownership & Liquidity Structure: 100% Public Free-Float (Lock-in completed${g.lockInEndDate ? ` ${g.lockInEndDate}` : ''}; 0% locked promoter shares)`
          : `Ownership & Liquidity Structure: Promoter ${g.promoterHoldingPct ?? '—'}%, Public Tradable ${g.publicHoldingPct ?? '—'}%, Locked ${g.lockedHoldingPct ?? 0}%`;
        valuationAndHoldingsDigest.push(
          `${ownershipSummary}${
            g.topBrokers1Y.length ? `; Top 1Y brokers ${g.topBrokers1Y.map((b) => `${b.brokerId} (${b.unitsLabel})`).join(', ')}` : ''
          }${g.mutualFundHoldingLabel ? `; Mutual Fund ${g.mutualFundHoldingLabel}` : ''}.`
        );
        if (g.managementHead || g.shareRegistrar) {
          valuationAndHoldingsDigest.push(
            `Corporate Registrar & Leadership: Management Head ${g.managementHead || '—'}; Share Registrar ${g.shareRegistrar || '—'}${g.website ? ` (${g.website})` : ''}.`
          );
        }
      }
    }

    const tailwinds: string[] = [];
    const riskFlags: string[] = [];
    const upcomingCatalysts: string[] = [];

    if (shareSansar?.dividends.length) {
      const d = shareSansar.dividends[0];
      tailwinds.push(
        `Dividend track record: FY ${d.fiscalYear || 'Latest'} declared ${d.totalDividendPct ?? '—'}% total (${d.bonusSharePct ?? 0}% bonus, ${d.cashDividendPct ?? 0}% cash)${d.bookCloseDate ? ` · Book Close ${d.bookCloseDate}` : ''}.`
      );
    }

    for (const txt of allTexts) {
      const clean = txt.replace(/\s+/g, ' ').trim();
      const lower = clean.toLowerCase();
      if (
        (lower.includes('award') || lower.includes('iso') || lower.includes('launch') || lower.includes('profit') || lower.includes('reinstated') || lower.includes('clearance')) &&
        !/decline|drop|fell|loss|arrest/i.test(lower) &&
        tailwinds.length < 6
      ) {
        tailwinds.push(clean.slice(0, 220));
      }
      if (
        /lock[-\s]?in|ownership ratio|selling\s+\d+|arrest|cib|declin|drop|loss|negative|auction|dilution|penalty|notice/i.test(
          lower
        ) &&
        riskFlags.length < 6
      ) {
        riskFlags.push(clean.slice(0, 220));
      }
      if (
        /agm|book close|campaign|revival|right share|bonus|upcoming|effective until|till /i.test(lower) &&
        upcomingCatalysts.length < 5
      ) {
        upcomingCatalysts.push(clean.slice(0, 200));
      }
    }

    if (shareSansar?.agms.length) {
      const a = shareSansar.agms[0];
      upcomingCatalysts.unshift(
        `AGM Disclosure: ${a.agmLabel}${a.meetingDate ? ` on ${a.meetingDate}` : ''}${a.bookCloseDate ? ` (Book Close ${a.bookCloseDate})` : ''}.`
      );
    }

    const ratingMatch = allTexts
      .join(' ')
      .match(/(\[?ICRA\s*NP[^\]]*\]?\s*[A-Z]{1,4}[+-]?|CARE-NP\s*[A-Z]{1,4}[+-]?)/i);
    const ratingMention = ratingMatch ? ratingMatch[1].trim() : null;

    let regulatoryStanding: RegulatoryStanding = 'Clean';
    if (riskFlags.some((r) => /arrest|penalty|enforcement|default|insolvenc/i.test(r))) {
      regulatoryStanding = 'Alert';
    } else if (riskFlags.some((r) => /lock[-\s]?in|ownership ratio|cib|auction|declin/i.test(r))) {
      regulatoryStanding = 'Watch';
    } else if (tailwinds.length >= 2) {
      regulatoryStanding = 'Positive';
    }

    const digestParts = [
      `${companyName} (${symbol})${shareSansar?.sector || nepseAlpha?.sector ? ` [${shareSansar?.sector || nepseAlpha?.sector}]` : ''}:`,
      nepseAlpha?.epsTtm !== null && nepseAlpha?.epsTtm !== undefined
        ? `EPS TTM Rs ${nepseAlpha.epsTtm} (Reported Rs ${nepseAlpha.epsReported ?? '—'} ${nepseAlpha.epsReportedPeriod || ''}), P/E ${nepseAlpha.peRatioTtm ?? '—'}x, P/B ${nepseAlpha.pbRatio ?? '—'}x, ROE ${nepseAlpha.roeTtmPct ?? '—'}%.`
        : null,
      shareSansar
        ? `Archived ${shareSansar.counts.news} ShareSansar news, ${shareSansar.counts.events} events, ${shareSansar.counts.announcements} announcements, ${shareSansar.counts.dividends} dividend records, ${shareSansar.counts.agms} AGMs${nepseAlpha?.announcements.length ? `, and ${nepseAlpha.announcements.length} NepseAlpha alerts` : ''}.`
        : null,
      nepseAlpha?.generalInfo
        ? `Holdings stand at ${nepseAlpha.generalInfo.promoterHoldingPct ?? '—'}% Promoter / ${nepseAlpha.generalInfo.publicHoldingPct ?? '—'}% Public (Top brokers: ${nepseAlpha.generalInfo.topBrokers1Y.map((b) => `${b.brokerId} ${b.unitsLabel}`).join(', ') || '—'}; MF: ${nepseAlpha.generalInfo.mutualFundHoldingLabel || '—'}).`
        : null,
    ].filter(Boolean);

    const keyDisclosuresSummary = [
      quarterlyTakeaways[0],
      tailwinds[0],
      riskFlags[0],
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 750);

    const contentSeed = JSON.stringify({
      symbol,
      naFetched: nepseAlpha?.fetchedAt || null,
      ssLatest: shareSansar?.news[0]?.title || null,
      naLatest: nepseAlpha?.quarterlyPerformance[nepseAlpha.quarterlyPerformance.length - 1]?.period || null,
      eventsCount: shareSansar?.counts.events || 0,
      announcementsCount: (shareSansar?.counts.announcements || 0) + (nepseAlpha?.announcements.length || 0),
    });

    const sourceAttribution: DistilledCompanyIntelligence['sourceAttribution'] = [];
    if (nepseAlpha && nepseAlpha.sourceMode !== 'cloudflare_blocked') {
      sourceAttribution.push({ source: 'NepseAlpha', url: nepseAlpha.infoUrl, mode: nepseAlpha.sourceMode });
    }
    if (shareSansar) {
      sourceAttribution.push({ source: 'ShareSansar', url: shareSansar.sourceUrl, mode: 'direct_ajax' });
    }

    return {
      symbol,
      companyName,
      generatedAt: new Date().toISOString(),
      model: 'deterministic-parser',
      aiDistilled: false,
      contentHash: sha256(contentSeed),
      executiveDigest: digestParts.join(' '),
      quarterlyTakeaways: Array.from(new Set(quarterlyTakeaways)).slice(0, 6),
      valuationAndHoldingsDigest: Array.from(new Set(valuationAndHoldingsDigest)).slice(0, 5),
      tailwinds: Array.from(new Set(tailwinds)).slice(0, 6),
      riskFlags: Array.from(new Set(riskFlags)).slice(0, 6),
      upcomingCatalysts: Array.from(new Set(upcomingCatalysts)).slice(0, 6),
      regulatoryStanding,
      ratingMention,
      keyDisclosuresSummary: keyDisclosuresSummary || digestParts.join(' '),
      sourceAttribution,
    };
  }

  private async maybeUpgradeWithGemini(
    base: DistilledCompanyIntelligence,
    shareSansar: ShareSansarCompanyFeedSnapshot | null,
    nepseAlpha: NepseAlphaIntelSnapshot | null,
    existingDistilled: DistilledCompanyIntelligence | null,
    force: boolean
  ): Promise<{ distilled: DistilledCompanyIntelligence; warning: string | null }> {
    if (
      !force &&
      existingDistilled &&
      existingDistilled.aiDistilled &&
      existingDistilled.contentHash === base.contentHash
    ) {
      return {
        distilled: {
          ...existingDistilled,
          valuationAndHoldingsDigest:
            base.valuationAndHoldingsDigest.length > 0
              ? base.valuationAndHoldingsDigest
              : existingDistilled.valuationAndHoldingsDigest || [],
          sourceAttribution: base.sourceAttribution,
        },
        warning: null,
      };
    }

    const ai = getAiClient();
    if (!ai) {
      return { distilled: base, warning: null };
    }

    const corpusLines: string[] = [];
    if (nepseAlpha && nepseAlpha.sourceMode !== 'cloudflare_blocked') {
      corpusLines.push(`NEPSEALPHA OVERVIEW: ${nepseAlpha.summary || ''}`);
      if (nepseAlpha.generalInfo) {
        corpusLines.push(`HOLDINGS/GOVERNANCE: ${JSON.stringify(nepseAlpha.generalInfo)}`);
      }
      if (nepseAlpha.quarterlyPerformance.length) {
        corpusLines.push(
          `NEPSEALPHA 8Q TREND: ${JSON.stringify(nepseAlpha.quarterlyPerformance.slice(-4))}`
        );
      }
      for (const a of nepseAlpha.announcements.slice(0, 5)) {
        corpusLines.push(`NA ANNOUNCEMENT [${a.publishedDate}]: ${a.title} — ${a.bodyText?.slice(0, 400) || ''}`);
      }
    }
    if (shareSansar) {
      for (const n of shareSansar.news.slice(0, 10)) {
        corpusLines.push(`SS NEWS [${n.publishedDate}]: ${n.title} — ${n.bodyText?.slice(0, 500) || ''}`);
      }
      for (const e of shareSansar.events.slice(0, 10)) {
        corpusLines.push(`SS EVENT [${e.publishedDate}]: ${e.title} — ${e.bodyText?.slice(0, 350) || ''}`);
      }
      for (const a of shareSansar.announcements.slice(0, 10)) {
        corpusLines.push(`SS ANNOUNCEMENT [${a.publishedDate}]: ${a.title} — ${a.bodyText?.slice(0, 350) || ''}`);
      }
      if (shareSansar.dividends.length) corpusLines.push(`DIVIDENDS: ${JSON.stringify(shareSansar.dividends.slice(0, 5))}`);
      if (shareSansar.agms.length) corpusLines.push(`AGMS: ${JSON.stringify(shareSansar.agms.slice(0, 4))}`);
      if (shareSansar.rightShares.length) corpusLines.push(`RIGHT SHARES: ${JSON.stringify(shareSansar.rightShares)}`);
      if (shareSansar.auctions.length) corpusLines.push(`AUCTIONS: ${JSON.stringify(shareSansar.auctions)}`);
    }

    const prompt = `Distill this verified ShareSansar & NepseAlpha corporate intelligence archive for NEPSE ticker ${base.symbol} (${base.companyName}) into structured investment analysis JSON.

STRICT FACTUALITY: Rely ONLY on facts explicitly present in the archive below. Do not invent numbers, dates, or ratings.

ARCHIVE:
${corpusLines.join('\n').slice(0, 22000)}

Return ONLY valid JSON:
{
  "executiveDigest": "3-4 concise sentences synthesizing latest profitability trend, dividends/capital structure, shareholding/broker flow, governance, and catalysts.",
  "quarterlyTakeaways": ["3-5 concrete quarterly/annual performance points with figures & dates"],
  "tailwinds": ["3-5 bullish fundamental/business tailwinds"],
  "riskFlags": ["2-5 concrete risks: lock-in expiry, promoter sales, profit dips, governance, dilution"],
  "upcomingCatalysts": ["2-4 upcoming triggers/AGM/book close/business initiatives"],
  "regulatoryStanding": "Clean" | "Positive" | "Watch" | "Alert",
  "ratingMention": "Exact ICRA/CARE rating string if present, else null",
  "keyDisclosuresSummary": "2-sentence tight summary of key corporate disclosures"
}`;

    try {
      let modelUsed = 'gemini-4-hydrogen';
      let response: GenerateContentResponse;
      try {
        response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: prompt,
        });
      } catch (innerErr) {
        const msg = innerErr instanceof Error ? innerErr.message : String(innerErr);
        if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('NOT_FOUND')) {
          modelUsed = 'gemini-3.1-flash-lite';
          response = await ai.models.generateContent({
            model: 'gemini-3.1-flash-lite',
            contents: prompt,
          });
        } else {
          throw innerErr;
        }
      }

      const parsed = parseJsonObjectSafe(response.text || '');
      if (!parsed || typeof parsed.executiveDigest !== 'string') {
        return { distilled: base, warning: 'Gemini returned unstructured distillation; kept deterministic digest.' };
      }

      const standingRaw = String(parsed.regulatoryStanding || base.regulatoryStanding);
      const regulatoryStanding: RegulatoryStanding =
        standingRaw === 'Positive' || standingRaw === 'Watch' || standingRaw === 'Alert' || standingRaw === 'Clean'
          ? standingRaw
          : base.regulatoryStanding;

      return {
        distilled: {
          ...base,
          generatedAt: new Date().toISOString(),
          model: modelUsed,
          aiDistilled: true,
          executiveDigest: parsed.executiveDigest.trim(),
          quarterlyTakeaways: Array.isArray(parsed.quarterlyTakeaways)
            ? parsed.quarterlyTakeaways.map(String).slice(0, 6)
            : base.quarterlyTakeaways,
          tailwinds: Array.isArray(parsed.tailwinds)
            ? parsed.tailwinds.map(String).slice(0, 6)
            : base.tailwinds,
          riskFlags: Array.isArray(parsed.riskFlags)
            ? parsed.riskFlags.map(String).slice(0, 6)
            : base.riskFlags,
          upcomingCatalysts: Array.isArray(parsed.upcomingCatalysts)
            ? parsed.upcomingCatalysts.map(String).slice(0, 6)
            : base.upcomingCatalysts,
          regulatoryStanding,
          ratingMention: typeof parsed.ratingMention === 'string' ? parsed.ratingMention : base.ratingMention,
          keyDisclosuresSummary:
            typeof parsed.keyDisclosuresSummary === 'string'
              ? parsed.keyDisclosuresSummary.trim()
              : base.keyDisclosuresSummary,
          sourceAttribution: [
            ...base.sourceAttribution,
            { source: 'Gemini', url: 'https://ai.google.dev', mode: modelUsed },
          ],
        },
        warning: null,
      };
    } catch (err) {
      return {
        distilled: base,
        warning: `AI synthesis fell back to deterministic distillation: ${
          err instanceof Error ? err.message.slice(0, 160) : 'quota/network'
        }`,
      };
    }
  }

  private renderNepseAlphaText(snap: NepseAlphaIntelSnapshot): string {
    const lines: string[] = [
      `NepseAlpha Intelligence — ${snap.symbol}${snap.companyName ? ` (${snap.companyName})` : ''}`,
      `Source: ${snap.infoUrl}`,
      `Mode: ${snap.sourceMode} | FetchedAt: ${snap.fetchedAt}`,
      '',
    ];
    if (snap.summary) lines.push(`SUMMARY: ${snap.summary}`, '');
    if (snap.generalInfo) {
      lines.push(
        'GENERAL INFORMATION & HOLDINGS:',
        `- Share Registrar: ${snap.generalInfo.shareRegistrar || '—'}`,
        `- Management Head: ${snap.generalInfo.managementHead || '—'}`,
        `- Website: ${snap.generalInfo.website || '—'} | Email: ${snap.generalInfo.email || '—'}`,
        `- Promoter Holding: ${snap.generalInfo.promoterHoldingPct ?? '—'}% (${snap.generalInfo.promoterShares ?? '—'})`,
        `- Public Holding: ${snap.generalInfo.publicHoldingPct ?? '—'}% (${snap.generalInfo.publicShares ?? '—'})`,
        `- Locked Holding: ${snap.generalInfo.lockedHoldingPct ?? 0}% (${snap.generalInfo.lockedShares ?? 0})`,
        `- Top Brokers (1Y): ${snap.generalInfo.topBrokers1Y.map((b) => `${b.brokerId} ${b.unitsLabel}`).join(', ') || '—'}`,
        `- Mutual Fund Holding: ${snap.generalInfo.mutualFundHoldingLabel || '—'}`,
        ''
      );
    }
    if (snap.quarterlySignals.length > 0) {
      lines.push('QUARTERLY SIGNALS:', ...snap.quarterlySignals.map((s) => `- ${s}`), '');
    }
    if (snap.valuationAndTechnicalNotes.length > 0) {
      lines.push('VALUATION & TECHNICAL:', ...snap.valuationAndTechnicalNotes.map((s) => `- ${s}`), '');
    }
    if (snap.announcements.length > 0) {
      lines.push(
        'NEPSEALPHA ANNOUNCEMENTS:',
        ...snap.announcements.map((a) => `- [${a.publishedDate || 'Recent'}] ${a.title} (${a.url})`),
        ''
      );
    }
    if (snap.warning) lines.push(`Warning: ${snap.warning}`);
    return lines.join('\n');
  }

  private renderShareSansarText(
    feed: ShareSansarCompanyFeedSnapshot,
    distilled: DistilledCompanyIntelligence
  ): { feedText: string; distilledText: string } {
    const feedLines: string[] = [
      `ShareSansar Deep Feed — ${feed.symbol} (${feed.companyName})`,
      `Sector: ${feed.sector} | Source: ${feed.sourceUrl} | ScrapedAt: ${feed.lastScrapedAt}`,
      `Counts: News=${feed.counts.news}, Events=${feed.counts.events}, Announcements=${feed.counts.announcements}, Dividends=${feed.counts.dividends}, AGMs=${feed.counts.agms}, Rights=${feed.counts.rightShares}, Auctions=${feed.counts.auctions}`,
      '',
      'DIVIDENDS:',
      ...feed.dividends.map(
        (d) =>
          `- FY ${d.fiscalYear || '—'}: Bonus ${d.bonusSharePct ?? 0}% + Cash ${d.cashDividendPct ?? 0}% = ${d.totalDividendPct ?? 0}% | Book Close ${d.bookCloseDate || '—'}`
      ),
      '',
      'RECENT NEWS & EVENTS:',
      ...[...feed.news.slice(0, 15), ...feed.events.slice(0, 15), ...feed.announcements.slice(0, 15)].map(
        (item) =>
          `- [${item.category.toUpperCase()} ${item.publishedDate || 'Recent'}] ${item.title}${
            item.bodyText ? `\n  ${item.bodyText.slice(0, 400)}` : ''
          }`
      ),
    ];

    const distLines: string[] = [
      `Distilled Intelligence — ${distilled.symbol} (${distilled.companyName})`,
      `Model: ${distilled.model} (aiDistilled=${distilled.aiDistilled}) | Standing: ${distilled.regulatoryStanding}`,
      '',
      `EXECUTIVE DIGEST:\n${distilled.executiveDigest}`,
      '',
      'QUARTERLY TAKEAWAYS:',
      ...distilled.quarterlyTakeaways.map((t) => `- ${t}`),
      '',
      'VALUATION & HOLDINGS:',
      ...distilled.valuationAndHoldingsDigest.map((v) => `- ${v}`),
      '',
      'TAILWINDS:',
      ...distilled.tailwinds.map((t) => `- ${t}`),
      '',
      'RISK FLAGS:',
      ...distilled.riskFlags.map((r) => `- ${r}`),
      '',
      'UPCOMING CATALYSTS:',
      ...distilled.upcomingCatalysts.map((c) => `- ${c}`),
    ];

    return { feedText: feedLines.join('\n'), distilledText: distLines.join('\n') };
  }

  public syncArchiveToKb(
    symbolInput: string,
    store: MarketStore,
    kb: RegulatoryKnowledgeBase,
    shareSansar: ShareSansarCompanyFeedSnapshot | null,
    nepseAlpha: NepseAlphaIntelSnapshot | null,
    distilled: DistilledCompanyIntelligence | null
  ): void {
    const symbol = symbolInput.trim().toUpperCase();
    kb.initIfNeeded();
    const companyName =
      shareSansar?.companyName || nepseAlpha?.companyName || symbol;
    const sector = shareSansar?.sector || nepseAlpha?.sector || getNepseSector(symbol, companyName);
    const { sectorGroup } = classifySectorGroup(symbol, companyName, sector);
    const nowIso = new Date().toISOString();

    // 1. Upsert ShareSansar Dividends, AGMs & Right Shares as verified CorporateActionRecords
    for (const d of shareSansar?.dividends ?? []) {
      const fy = d.fiscalYear;
      const headline = [
        fy ? `FY ${fy}` : null,
        d.bonusSharePct ? `${d.bonusSharePct}% Bonus` : null,
        d.cashDividendPct ? `${d.cashDividendPct}% Cash` : null,
        d.bookCloseDate ? `Book Close ${d.bookCloseDate}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      if (!headline) continue;
      const action: CorporateActionRecord = {
        id: sha256(`CA|${symbol}|${fy || ''}|Dividend|${d.bookCloseDate || d.announcementDate || ''}`).slice(0, 16),
        symbol,
        companyName,
        fiscalYear: fy,
        actionType: 'Dividend',
        bonusPct: d.bonusSharePct,
        cashPct: d.cashDividendPct,
        rightRatioPct: null,
        bookClosureDate: d.bookCloseDate,
        exDate: d.bookCloseDate,
        agmDate: null,
        status: d.bonusListingDate || d.distributionDate ? 'Completed' : d.bookCloseDate ? 'Book Closed' : 'Proposed',
        headline,
        sourceLabel: 'ShareSansar Archive',
        sourceUrl: shareSansar?.sourceUrl || null,
        retrievedAt: nowIso,
        method: 'Portal Feed',
      };
      kb.upsertCorporateAction(action);
    }

    for (const a of shareSansar?.agms ?? []) {
      const fyMatch = (a.agenda || a.agmLabel).match(/\b(20\d{2}\/\d{2,4})\b/);
      const action: CorporateActionRecord = {
        id: sha256(`CA|${symbol}|${fyMatch?.[1] || ''}|AGM|${a.meetingDate || a.agmLabel}`).slice(0, 16),
        symbol,
        companyName,
        fiscalYear: fyMatch ? fyMatch[1] : null,
        actionType: 'AGM',
        bonusPct: null,
        cashPct: null,
        rightRatioPct: null,
        bookClosureDate: a.bookCloseDate,
        exDate: a.bookCloseDate,
        agmDate: a.meetingDate,
        status: a.meetingDate && a.meetingDate < nowIso.slice(0, 10) ? 'Completed' : 'Proposed',
        headline: `${a.agmLabel}${a.meetingDate ? ` (${a.meetingDate})` : ''}${a.agenda ? ` · ${a.agenda.slice(0, 110)}` : ''}`,
        sourceLabel: 'ShareSansar Archive',
        sourceUrl: shareSansar?.sourceUrl || null,
        retrievedAt: nowIso,
        method: 'Portal Feed',
      };
      kb.upsertCorporateAction(action);
    }

    for (const rs of shareSansar?.rightShares ?? []) {
      let ratioPct: number | null = null;
      const colon = rs.ratio?.match(/(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/);
      if (colon && Number(colon[1]) > 0) {
        ratioPct = Math.round((Number(colon[2]) / Number(colon[1])) * 10000) / 100;
      }
      const action: CorporateActionRecord = {
        id: sha256(`CA|${symbol}|Right|${rs.openingDate || rs.ratio || ''}`).slice(0, 16),
        symbol,
        companyName,
        fiscalYear: null,
        actionType: 'Right Share',
        bonusPct: null,
        cashPct: null,
        rightRatioPct: ratioPct,
        bookClosureDate: rs.finalDate,
        exDate: rs.finalDate,
        agmDate: null,
        status: rs.listingDate ? 'Completed' : 'Proposed',
        headline: `Right Share ${rs.ratio || `${ratioPct ?? ''}%`} (${rs.totalUnits ? `${rs.totalUnits.toLocaleString()} units` : ''})`,
        sourceLabel: 'ShareSansar Archive',
        sourceUrl: shareSansar?.sourceUrl || null,
        retrievedAt: nowIso,
        method: 'Portal Feed',
      };
      kb.upsertCorporateAction(action);
    }

    // 2. Detect any lock-in expiry disclosures in ShareSansar events/news
    for (const ev of [...(shareSansar?.events ?? []), ...(shareSansar?.news ?? [])]) {
      if (!/lock[-\s]?in|unlock/i.test(`${ev.title} ${ev.bodyText || ''}`)) continue;
      const unlockDate = ev.publishedDate;
      if (!unlockDate) continue;
      const lockEv: LockInEventRecord = {
        id: sha256(`LOCK|${symbol}|${unlockDate}|${ev.title.slice(0, 24)}`).slice(0, 16),
        symbol,
        companyName,
        shareholderCategory: /promoter/i.test(ev.title)
          ? 'Promoter'
          : /employee/i.test(ev.title)
            ? 'Employee'
            : /local/i.test(ev.title)
              ? 'Local Affected'
              : 'Mixed',
        unlockDate,
        lockedShares: nepseAlpha?.generalInfo?.lockedShares ?? null,
        pctOfTotalShares: nepseAlpha?.generalInfo?.lockedHoldingPct ?? null,
        headline: ev.title,
        sourceLabel: 'ShareSansar Archive',
        sourceUrl: ev.url || shareSansar?.sourceUrl || null,
        retrievedAt: nowIso,
        method: 'Portal Feed',
      };
      kb.upsertLockInEvent(lockEv);
    }

    // 3. Upsert Knowledge Base company dossier via public helper or direct mutation
    const existing = kb.getCompanyEntry(symbol);
    const creditRating: CompanyCreditRatingInfo = existing?.creditRating || {
      agency: null,
      ratingGrade: distilled?.ratingMention || null,
      outlook: 'Not Rated',
      ratingAction: null,
      rationale: null,
      lastRatedDate: null,
    };

    const citations = [...(existing?.citations ?? [])];
    if (nepseAlpha && nepseAlpha.sourceMode !== 'cloudflare_blocked') {
      if (!citations.some((c) => c.uri === nepseAlpha.infoUrl)) {
        citations.unshift({ title: `NepseAlpha ${symbol} Profile`, uri: nepseAlpha.infoUrl, agency: 'NEPSE' });
      }
    }
    if (shareSansar && !citations.some((c) => c.uri === shareSansar.sourceUrl)) {
      citations.unshift({ title: `ShareSansar ${symbol} Feed`, uri: shareSansar.sourceUrl, agency: 'NEPSE' });
    }

    const combinedTailwinds = Array.from(
      new Set([...(distilled?.tailwinds ?? []), ...(existing?.tailwinds ?? [])])
    ).slice(0, 8);
    const combinedRisks = Array.from(
      new Set([...(distilled?.riskFlags ?? []), ...(existing?.riskFlags ?? [])])
    ).slice(0, 8);

    // Update Notice + Company KB through KB store state
    const naHoldingsLine = nepseAlpha?.generalInfo
      ? nepseAlpha.generalInfo.allSharesPublicUnlocked
        ? `Ownership 100% Public Free-Float (Lock-in completed${nepseAlpha.generalInfo.lockInEndDate ? ` ${nepseAlpha.generalInfo.lockInEndDate}` : ''}); Top Brokers ${nepseAlpha.generalInfo.topBrokers1Y.map((b) => `${b.brokerId} ${b.unitsLabel}`).join(', ') || '—'}.`
        : `Ownership ${nepseAlpha.generalInfo.promoterHoldingPct ?? '—'}% Promoter / ${nepseAlpha.generalInfo.publicHoldingPct ?? '—'}% Public; Top Brokers ${nepseAlpha.generalInfo.topBrokers1Y.map((b) => `${b.brokerId} ${b.unitsLabel}`).join(', ') || '—'}.`
      : null;

    kb.upsertNotice({
      id: sha256(`INTEL|${symbol}`).slice(0, 16),
      agency: 'NEPSE',
      title: `${symbol} Distilled Intelligence (NepseAlpha + ShareSansar)`,
      publishedDate: nowIso.slice(0, 10),
      summary: distilled?.executiveDigest || naHoldingsLine || `${symbol} company intelligence archived.`,
      url: shareSansar?.sourceUrl || nepseAlpha?.infoUrl || null,
      symbols: [symbol],
      sectorGroups: [sectorGroup],
      impact:
        distilled?.regulatoryStanding === 'Alert'
          ? 'Negative'
          : distilled?.regulatoryStanding === 'Positive'
            ? 'Positive'
            : 'Neutral',
      ratingGrade: creditRating.ratingGrade,
      ratingOutlook: creditRating.outlook,
      retrievedAt: nowIso,
      method: 'Direct Scrape',
    });

    const latestPrices = store.getDates();
    void latestPrices;
    kb.updateCompanyEntryDirect({
      symbol,
      companyName,
      sector,
      sectorGroup,
      updatedAt: nowIso,
      dataStatus: 'Live',
      creditRating,
      regulatoryStanding: distilled?.regulatoryStanding || existing?.regulatoryStanding || 'Clean',
      nrbAssessment: existing?.nrbAssessment ?? null,
      niaAssessment: existing?.niaAssessment ?? null,
      sebonStatus: existing?.sebonStatus ?? null,
      nepseDisclosures:
        distilled?.keyDisclosuresSummary || distilled?.executiveDigest || existing?.nepseDisclosures || null,
      cdscStatus:
        naHoldingsLine ||
        existing?.cdscStatus ||
        null,
      lockInOverhangFlag:
        existing?.lockInOverhangFlag ||
        combinedRisks.some((r) => /lock[-\s]?in|unlock|overhang/i.test(r)),
      tailwinds: combinedTailwinds,
      riskFlags: combinedRisks,
      citations: citations.slice(0, 10),
    });
  }

  public rebuildCumulativeIndex(): CompanyIntelSummaryResponse {
    this.ensureDirs();
    const manifest = this.loadManifest();
    const cursor = this.loadCursor();

    let allDbRows = this.repo.listAllCompanyIntel();
    if (allDbRows.length === 0) {
      const symbolDirs = new Set<string>();
      for (const subDir of [this.shareSansarDir, this.nepseAlphaDir]) {
        if (!fs.existsSync(subDir)) continue;
        for (const entry of fs.readdirSync(subDir, { withFileTypes: true })) {
          if (entry.isDirectory() && !entry.name.startsWith('_') && isValidSymbol(entry.name)) {
            symbolDirs.add(entry.name.toUpperCase());
          }
        }
      }
      for (const sym of Array.from(symbolDirs).sort()) {
        this.getArchivedCompanyIntel(sym); // lazily imports from disk into SQLite
      }
      allDbRows = this.repo.listAllCompanyIntel();
    }

    const entries: CompanyIntelIndexEntry[] = [];
    for (const row of allDbRows) {
      const sym = row.symbol;
      const ss = row.shareSansar as ShareSansarCompanyFeedSnapshot | null;
      const na = row.nepseAlpha as NepseAlphaIntelSnapshot | null;
      const dist = row.distilled as DistilledCompanyIntelligence | null;
      if (!ss && !na && !dist) continue;

      entries.push({
        symbol: sym,
        companyName: ss?.companyName || na?.companyName || dist?.companyName || sym,
        sector: ss?.sector || na?.sector || getNepseSector(sym),
        lastScrapedAt:
          cursor.lastScrapedBySymbol[sym] ||
          dist?.generatedAt ||
          na?.fetchedAt ||
          ss?.lastScrapedAt ||
          row.updatedAt ||
          new Date().toISOString(),
        nepseAlphaMode: na?.sourceMode || 'none',
        nepseAlphaFetchedAt: na?.fetchedAt || null,
        shareSansarScrapedAt: ss?.lastScrapedAt || null,
        aiDistilled: Boolean(dist?.aiDistilled),
        regulatoryStanding: dist?.regulatoryStanding || 'Unknown',
        promoterPct: na?.generalInfo?.promoterHoldingPct ?? null,
        publicPct: na?.generalInfo?.publicHoldingPct ?? null,
        lockedPct: na?.generalInfo?.lockedHoldingPct ?? null,
        topBrokersSummary:
          na?.generalInfo?.topBrokers1Y.map((b) => `${b.brokerId} ${b.unitsLabel}`).join(', ') || null,
        mutualFundHolding: na?.generalInfo?.mutualFundHoldingLabel || null,
        epsTtm: na?.epsTtm ?? null,
        epsReported: na?.epsReported ?? null,
        peTtm: na?.peRatioTtm ?? null,
        peAvg3to5Yr: na?.peAvg3to5Yr ?? null,
        pbRatio: na?.pbRatio ?? null,
        pbAvg3to5Yr: na?.pbAvg3to5Yr ?? null,
        roeTtmPct: na?.roeTtmPct ?? null,
        newsCount: ss?.counts.news ?? 0,
        eventsCount: ss?.counts.events ?? 0,
        announcementsCount: ss?.counts.announcements ?? 0,
        dividendsCount: ss?.counts.dividends ?? 0,
        agmsCount: ss?.counts.agms ?? 0,
        nepseAlphaAnnouncementsCount: na?.announcements.length ?? 0,
        executiveDigest: dist?.executiveDigest || na?.summary || null,
      });
    }

    const summary: CompanyIntelSummaryResponse = {
      generatedAt: new Date().toISOString(),
      lastRunDate: cursor.lastRunDate,
      totalArchivedCompanies: entries.length,
      nepseAlphaBypassedCount: entries.filter(
        (e) => e.nepseAlphaMode !== 'none' && e.nepseAlphaMode !== 'cloudflare_blocked'
      ).length,
      aiDistilledCount: entries.filter((e) => e.aiDistilled).length,
      manifestCount: Object.keys(manifest).length,
      companies: entries,
    };

    this.repo.setArchiveMisc('company_intel_index', summary);
    fs.writeFileSync(this.indexJsonPath, JSON.stringify(summary, null, 2), 'utf8');
    const csvHeader = [
      'symbol',
      'companyName',
      'sector',
      'nepseAlphaMode',
      'epsTtm',
      'peTtm',
      'peAvg3to5Yr',
      'pbRatio',
      'roeTtmPct',
      'promoterPct',
      'publicPct',
      'topBrokers',
      'mutualFundHolding',
      'newsCount',
      'dividendsCount',
      'agmsCount',
      'regulatoryStanding',
      'lastScrapedAt',
    ];
    const csvRows = [
      csvHeader.join(','),
      ...entries.map((e) =>
        [
          e.symbol,
          e.companyName,
          e.sector,
          e.nepseAlphaMode,
          e.epsTtm,
          e.peTtm,
          e.peAvg3to5Yr,
          e.pbRatio,
          e.roeTtmPct,
          e.promoterPct,
          e.publicPct,
          e.topBrokersSummary,
          e.mutualFundHolding,
          e.newsCount,
          e.dividendsCount,
          e.agmsCount,
          e.regulatoryStanding,
          e.lastScrapedAt,
        ]
          .map(csvCell)
          .join(',')
      ),
    ];
    fs.writeFileSync(this.indexCsvPath, csvRows.join('\n') + '\n', 'utf8');
    return summary;
  }

  public getArchivedSummary(): CompanyIntelSummaryResponse {
    const fromDb = this.repo.getArchiveMisc<CompanyIntelSummaryResponse>('company_intel_index');
    if (fromDb && Array.isArray(fromDb.companies)) {
      return fromDb;
    }
    if (fs.existsSync(this.indexJsonPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.indexJsonPath, 'utf8')) as CompanyIntelSummaryResponse;
        this.repo.setArchiveMisc('company_intel_index', parsed);
        return parsed;
      } catch {
        // rebuild
      }
    }
    return this.rebuildCumulativeIndex();
  }

  public getArchivedCompanyIntel(symbolInput: string): CompanyIntelDetailResponse {
    const symbol = symbolInput.trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      return { symbol, archived: false, shareSansar: null, nepseAlpha: null, distilled: null };
    }

    const fromDb = this.repo.getCompanyIntel(symbol);
    if (fromDb && (fromDb.shareSansar || fromDb.nepseAlpha || fromDb.distilled)) {
      return {
        symbol,
        archived: true,
        shareSansar: (fromDb.shareSansar as ShareSansarCompanyFeedSnapshot) ?? null,
        nepseAlpha: (fromDb.nepseAlpha as NepseAlphaIntelSnapshot) ?? null,
        distilled: (fromDb.distilled as DistilledCompanyIntelligence) ?? null,
      };
    }

    const ssFeedPath = path.resolve(this.shareSansarDir, symbol, 'company-feed.json');
    const ssDistPath = path.resolve(this.shareSansarDir, symbol, 'company-news.distilled.json');
    const naPath = path.resolve(this.nepseAlphaDir, symbol, 'nepsealpha-intel.json');

    let shareSansar: ShareSansarCompanyFeedSnapshot | null = null;
    let nepseAlpha: NepseAlphaIntelSnapshot | null = null;
    let distilled: DistilledCompanyIntelligence | null = null;

    if (fs.existsSync(ssFeedPath)) {
      try {
        shareSansar = JSON.parse(fs.readFileSync(ssFeedPath, 'utf8')) as ShareSansarCompanyFeedSnapshot;
      } catch {
        shareSansar = null;
      }
    }
    if (fs.existsSync(naPath)) {
      try {
        nepseAlpha = JSON.parse(fs.readFileSync(naPath, 'utf8')) as NepseAlphaIntelSnapshot;
      } catch {
        nepseAlpha = null;
      }
    }
    if (fs.existsSync(ssDistPath)) {
      try {
        distilled = JSON.parse(fs.readFileSync(ssDistPath, 'utf8')) as DistilledCompanyIntelligence;
      } catch {
        distilled = null;
      }
    }

    if (shareSansar || nepseAlpha || distilled) {
      this.repo.upsertCompanyIntel(symbol, {
        shareSansar: shareSansar ?? undefined,
        nepseAlpha: nepseAlpha ?? undefined,
        distilled: distilled ?? undefined,
      });
    }

    return {
      symbol,
      archived: Boolean(shareSansar || nepseAlpha || distilled),
      shareSansar,
      nepseAlpha,
      distilled,
    };
  }

  public async scrapeArchiveAndDistillSymbol(params: {
    symbol: string;
    store: MarketStore;
    vault: FundamentalVault;
    kb: RegulatoryKnowledgeBase;
    force?: boolean;
    includeQuarterlyFinancials?: boolean;
    skipNepseAlpha?: boolean;
  }): Promise<{
    detail: CompanyIntelDetailResponse;
    warnings: string[];
    quarterlyUpdated: boolean;
  }> {
    const symbol = params.symbol.trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      throw new Error(`Invalid symbol: ${params.symbol}`);
    }
    this.ensureDirs(symbol);
    const warnings: string[] = [];

    const existing = this.getArchivedCompanyIntel(symbol);
    const todayNpt = getNepalDateStr();
    const existingCursor = this.loadCursor();
    const lastScrapedIso = existingCursor.lastScrapedBySymbol[symbol];
    const alreadyScrapedToday =
      typeof lastScrapedIso === 'string' &&
      !Number.isNaN(Date.parse(lastScrapedIso)) &&
      getNepalDateStr(new Date(lastScrapedIso)) === todayNpt;
    if (
      !params.force &&
      alreadyScrapedToday &&
      existing.archived &&
      existing.shareSansar &&
      (params.skipNepseAlpha || (existing.nepseAlpha && existing.nepseAlpha.sourceMode !== 'cloudflare_blocked'))
    ) {
      return {
        detail: existing,
        warnings: [`Already archived today (${todayNpt}); serving permanent local archive.`],
        quarterlyUpdated: false,
      };
    }

    const fallbackNepseAlpha: NepseAlphaIntelSnapshot = existing.nepseAlpha ?? {
      symbol,
      companyName: symbol,
      searchUrl: `https://www.nepsealpha.com/search?q=${symbol}`,
      infoUrl: `https://www.nepsealpha.com/stocks/${symbol}/info`,
      fetchedAt: new Date().toISOString(),
      sourceMode: 'cloudflare_blocked',
      sector: getNepseSector(symbol),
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
      citations: [],
      warning: 'Skipped during ShareSansar-only harvest.',
    };

    const [naRes, ssRes] = await Promise.all([
      params.skipNepseAlpha ? Promise.resolve(fallbackNepseAlpha) : this.fetchNepseAlphaCompanyIntel(symbol),
      this.fetchShareSansarCompanyFeed(symbol).catch((err) => {
        warnings.push(`ShareSansar feed error for ${symbol}: ${err instanceof Error ? err.message : 'failed'}`);
        return null;
      }),
    ]);

    const nepseAlpha = naRes;
    if (nepseAlpha.warning && nepseAlpha.sourceMode === 'cloudflare_blocked') {
      warnings.push(nepseAlpha.warning);
    }
    const shareSansar = ssRes?.feed ?? existing.shareSansar;
    const articlesCache = ssRes?.articlesCache ?? {};

    // Deterministic + optional Gemini synthesis
    const det = this.distillDeterministic(symbol, shareSansar, nepseAlpha);
    const { distilled, warning: aiWarn } = await this.maybeUpgradeWithGemini(
      det,
      shareSansar,
      nepseAlpha,
      existing.distilled,
      Boolean(params.force)
    );
    if (aiWarn) warnings.push(aiWarn);

    // Optionally refresh quarterly financial ledger into data/financial/ & FundamentalVault
    let quarterlyUpdated = false;
    if (params.includeQuarterlyFinancials !== false) {
      try {
        const existingFin = getSavedFinancials(this.dataDir, symbol);
        const ageMs = existingFin?.scrapedAt
          ? Date.now() - Date.parse(existingFin.scrapedAt)
          : Infinity;
        if (!existingFin || params.force || ageMs > 5 * 86_400_000) {
          const snap = await scrapeCompanyFinancials(this.dataDir, symbol);
          for (const rec of normalizeShareSansarSnapshot(snap)) {
            params.vault.upsertStatementRecord(rec, [
              { title: `${symbol} ShareSansar Financials`, uri: snap.sourceUrl, category: 'NEPSE Portal' },
            ]);
          }
          params.vault.writeConsolidatedQuarterlyCsv();
          quarterlyUpdated = true;
        }
      } catch (err) {
        warnings.push(
          `Quarterly financial refresh skipped for ${symbol}: ${err instanceof Error ? err.message : 'failed'}`
        );
      }
    }

    // Write files to data/knowledge-archive/
    const naDir = path.resolve(this.nepseAlphaDir, symbol);
    const ssDir = path.resolve(this.shareSansarDir, symbol);
    const naJsonRel = `data/knowledge-archive/nepsealpha-raw/${symbol}/nepsealpha-intel.json`;
    const naTxtRel = `data/knowledge-archive/nepsealpha-raw/${symbol}/nepsealpha-intel.txt`;
    const ssFeedRel = `data/knowledge-archive/sharesansar-raw/${symbol}/company-feed.json`;
    const ssTxtRel = `data/knowledge-archive/sharesansar-raw/${symbol}/company-feed.txt`;
    const ssArtRel = `data/knowledge-archive/sharesansar-raw/${symbol}/company-articles.json`;
    const ssDistRel = `data/knowledge-archive/sharesansar-raw/${symbol}/company-news.distilled.json`;
    const ssDistTxtRel = `data/knowledge-archive/sharesansar-raw/${symbol}/company-news.distilled.txt`;

    const naJsonStr = JSON.stringify(nepseAlpha, null, 2);
    const naTxtStr = this.renderNepseAlphaText(nepseAlpha);
    fs.writeFileSync(path.resolve(naDir, 'nepsealpha-intel.json'), naJsonStr, 'utf8');
    fs.writeFileSync(path.resolve(naDir, 'nepsealpha-intel.txt'), naTxtStr, 'utf8');

    const manifest = this.loadManifest();
    const nowIso = new Date().toISOString();
    manifest[`${symbol}:nepsealpha-intel`] = {
      docId: `${symbol}:nepsealpha-intel`,
      symbol,
      companyName: distilled.companyName,
      fiscalYear: shareSansar?.dividends[0]?.fiscalYear ?? null,
      docType: 'nepsealpha_intel',
      title: `${symbol} NepseAlpha Deep Profile (${nepseAlpha.sourceMode}, ${nepseAlpha.quarterlyPerformance.length}Q Matrix, ${nepseAlpha.announcements.length} Alerts)`,
      sourceUrl: nepseAlpha.infoUrl,
      savedFilePath: naJsonRel,
      textFilePath: naTxtRel,
      sha256: sha256(naJsonStr),
      byteSize: Buffer.byteLength(naJsonStr, 'utf8'),
      textLength: naTxtStr.length,
      immutable: false,
      archivedAt: nowIso,
      aiDistilled: nepseAlpha.sourceMode === 'gemini_grounded',
      modelUsed: nepseAlpha.sourceMode,
      summarySnippet: (nepseAlpha.summary || distilled.executiveDigest).slice(0, 240),
    };

    if (shareSansar) {
      const ssFeedStr = JSON.stringify(shareSansar, null, 2);
      const ssDistStr = JSON.stringify(distilled, null, 2);
      const rendered = this.renderShareSansarText(shareSansar, distilled);

      fs.writeFileSync(path.resolve(ssDir, 'company-feed.json'), ssFeedStr, 'utf8');
      fs.writeFileSync(path.resolve(ssDir, 'company-feed.txt'), rendered.feedText, 'utf8');
      fs.writeFileSync(
        path.resolve(ssDir, 'company-articles.json'),
        JSON.stringify(articlesCache, null, 2),
        'utf8'
      );
      fs.writeFileSync(path.resolve(ssDir, 'company-news.distilled.json'), ssDistStr, 'utf8');
      fs.writeFileSync(path.resolve(ssDir, 'company-news.distilled.txt'), rendered.distilledText, 'utf8');
      void ssArtRel;
      void ssDistTxtRel;

      this.repo.upsertCompanyIntel(symbol, {
        nepseAlpha,
        shareSansar,
        articlesCache,
        distilled,
      });

      manifest[`${symbol}:sharesansar-company-feed`] = {
        docId: `${symbol}:sharesansar-company-feed`,
        symbol,
        companyName: shareSansar.companyName,
        fiscalYear: shareSansar.dividends[0]?.fiscalYear ?? null,
        docType: 'sharesansar_news',
        title: `${symbol} ShareSansar Full Feed (${shareSansar.counts.news} News, ${shareSansar.counts.events} Events, ${shareSansar.counts.announcements} Announcements, ${shareSansar.counts.dividends} Div, ${shareSansar.counts.agms} AGM)`,
        sourceUrl: shareSansar.sourceUrl,
        savedFilePath: ssFeedRel,
        textFilePath: ssTxtRel,
        distilledFilePath: ssDistRel,
        sha256: sha256(ssFeedStr),
        byteSize: Buffer.byteLength(ssFeedStr, 'utf8'),
        textLength: rendered.feedText.length,
        immutable: false,
        archivedAt: nowIso,
        aiDistilled: distilled.aiDistilled,
        modelUsed: distilled.model,
        summarySnippet: distilled.executiveDigest.slice(0, 240),
      };
    } else {
      this.repo.upsertCompanyIntel(symbol, {
        nepseAlpha,
        distilled,
      });
    }

    this.saveManifest(manifest);

    // Update daily cursor
    const cursor = this.loadCursor();
    cursor.lastRunDate = nowIso.slice(0, 10);
    cursor.lastScrapedBySymbol[symbol] = nowIso;
    this.saveCursor(cursor);

    // Sync into RegulatoryKnowledgeBase & cumulative index
    this.syncArchiveToKb(symbol, params.store, params.kb, shareSansar, nepseAlpha, distilled);
    this.rebuildCumulativeIndex();

    return {
      detail: {
        symbol,
        archived: true,
        shareSansar,
        nepseAlpha,
        distilled,
      },
      warnings,
      quarterlyUpdated,
    };
  }

  public async crawlDailyBatch(params: {
    store: MarketStore;
    vault: FundamentalVault;
    kb: RegulatoryKnowledgeBase;
    limit?: number;
    symbols?: string[];
    equityOnly?: boolean;
    force?: boolean;
  }): Promise<{
    processedSymbols: string[];
    nepseAlphaBypassedSymbols: string[];
    quarterlyUpdatedSymbols: string[];
    warnings: string[];
    summary: CompanyIntelSummaryResponse;
  }> {
    this.ensureDirs();
    const limit = Math.max(1, Math.min(40, params.limit ?? 8));
    const cursor = this.loadCursor();
    const dates = params.store.getDates();
    const latest = dates[dates.length - 1];
    const eqOnly = params.equityOnly !== false;

    const turnoverRank = new Map<string, number>();
    if (latest) {
      for (const r of params.store.getDayPrices(latest, eqOnly)) {
        turnoverRank.set(r.symbol.toUpperCase(), r.turnover);
      }
    }

    let pool: string[];
    if (params.symbols && params.symbols.length > 0) {
      pool = Array.from(
        new Set(params.symbols.map((s) => s.trim().toUpperCase()).filter(isValidSymbol))
      );
    } else {
      const marketSyms = latest
        ? params.store.getDayPrices(latest, eqOnly).map((r) => r.symbol.toUpperCase())
        : [];
      const vaultSyms = params.vault.getAllLedgers().map((l) => l.symbol.toUpperCase());
      const allSyms = Array.from(new Set([...marketSyms, ...vaultSyms])).filter(isValidSymbol);

      // Prioritize: (1) previously cloudflare_blocked NepseAlpha, (2) never archived, (3) oldest scraped, (4) highest turnover
      const nowMs = Date.now();
      const staleCutoffMs = nowMs - 20 * 60 * 60 * 1000;
      pool = allSyms
        .filter((sym) => {
          if (params.force) return true;
          const prevNa = this.getArchivedCompanyIntel(sym).nepseAlpha;
          if (prevNa?.sourceMode === 'cloudflare_blocked') return true;
          const lastIso = cursor.lastScrapedBySymbol[sym];
          if (!lastIso) return true;
          const ts = Date.parse(lastIso);
          return !Number.isFinite(ts) || ts < staleCutoffMs;
        })
        .sort((a, b) => {
          const aNa = this.getArchivedCompanyIntel(a).nepseAlpha;
          const bNa = this.getArchivedCompanyIntel(b).nepseAlpha;
          const aBlocked = aNa?.sourceMode === 'cloudflare_blocked' ? 0 : aNa ? 2 : 1;
          const bBlocked = bNa?.sourceMode === 'cloudflare_blocked' ? 0 : bNa ? 2 : 1;
          if (aBlocked !== bBlocked) return aBlocked - bBlocked;

          const aTs = cursor.lastScrapedBySymbol[a] ? Date.parse(cursor.lastScrapedBySymbol[a]) : 0;
          const bTs = cursor.lastScrapedBySymbol[b] ? Date.parse(cursor.lastScrapedBySymbol[b]) : 0;
          if (aTs !== bTs) return aTs - bTs;

          return (turnoverRank.get(b) ?? 0) - (turnoverRank.get(a) ?? 0);
        });
    }

    const targets = pool.slice(0, limit);
    const processedSymbols: string[] = [];
    const nepseAlphaBypassedSymbols: string[] = [];
    const quarterlyUpdatedSymbols: string[] = [];
    const warnings: string[] = [];

    for (const sym of targets) {
      try {
        const res = await this.scrapeArchiveAndDistillSymbol({
          symbol: sym,
          store: params.store,
          vault: params.vault,
          kb: params.kb,
          force: params.force,
          includeQuarterlyFinancials: true,
        });
        processedSymbols.push(sym);
        if (
          res.detail.nepseAlpha &&
          res.detail.nepseAlpha.sourceMode !== 'cloudflare_blocked'
        ) {
          nepseAlphaBypassedSymbols.push(sym);
        }
        if (res.quarterlyUpdated) {
          quarterlyUpdatedSymbols.push(sym);
        }
        warnings.push(...res.warnings);
      } catch (err) {
        warnings.push(`${sym}: ${err instanceof Error ? err.message : 'crawl failed'}`);
      }
      // Polite pause between companies to avoid Jina / ShareSansar rate limits
      await new Promise((r) => setTimeout(r, 750));
    }

    const summary = this.rebuildCumulativeIndex();
    return {
      processedSymbols,
      nepseAlphaBypassedSymbols,
      quarterlyUpdatedSymbols,
      warnings: Array.from(new Set(warnings)),
      summary,
    };
  }
}
