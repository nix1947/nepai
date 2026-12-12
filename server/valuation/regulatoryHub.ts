import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import * as cheerio from 'cheerio';
import type {
  CompanyFundamentalDetailResponse,
  QuarterlyStatementRecord,
  SectorGroup,
} from '../../src/types/fundamental.ts';
import type {
  CompanyRegulatoryProfile,
  RegulatoryAgencyId,
  RegulatoryEvidenceItem,
  RegulatoryIndexEntry,
} from '../../src/types/valuation.ts';
import { KnowledgeBaseManager, sanitizeSymbol } from './knowledgeBase.ts';
import { fetchExternalReportSafely, validatePublicHttpUrl } from './reportPipeline.ts';

const PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const PORTAL_CACHE_TTL_MS = 30 * 60 * 1000;

export const AGENCY_ALLOWLIST_DOMAINS = [
  'icranepal.com',
  'careratingsnepal.com',
  'nrb.org.np',
  'nia.gov.np',
  'sebon.gov.np',
  'nepalstock.com.np',
  'cdsc.com.np',
  'sharesansar.com',
] as const;

export const AGENCY_METADATA: Record<
  RegulatoryAgencyId,
  { name: string; baseUrl: string; listingUrls: string[] }
> = {
  ICRA_NEPAL: {
    name: 'ICRA Nepal',
    baseUrl: 'https://www.icranepal.com',
    listingUrls: [
      'https://www.icranepal.com/recent-rating-actions/',
      'https://www.icranepal.com/ratings/',
      'https://www.icranepal.com/',
    ],
  },
  CARE_NEPAL: {
    name: 'CARE Ratings Nepal',
    baseUrl: 'https://careratingsnepal.com',
    listingUrls: [
      'https://careratingsnepal.com/press-release/',
      'https://careratingsnepal.com/rating-list/',
      'https://careratingsnepal.com/',
    ],
  },
  NRB: {
    name: 'Nepal Rastra Bank',
    baseUrl: 'https://www.nrb.org.np',
    listingUrls: [
      'https://www.nrb.org.np/category/monthly-statistics/',
      'https://www.nrb.org.np/bfr/',
      'https://www.nrb.org.np/',
    ],
  },
  NIA: {
    name: 'Nepal Insurance Authority',
    baseUrl: 'https://nia.gov.np',
    listingUrls: [
      'https://nia.gov.np/en/',
      'https://nia.gov.np/',
    ],
  },
  SEBON: {
    name: 'Securities Board of Nepal (SEBON)',
    baseUrl: 'https://www.sebon.gov.np',
    listingUrls: [
      'https://www.sebon.gov.np/notices',
      'https://www.sebon.gov.np/',
    ],
  },
  NEPSE: {
    name: 'Nepal Stock Exchange (NEPSE)',
    baseUrl: 'https://www.nepalstock.com.np',
    listingUrls: [
      'https://www.nepalstock.com.np/news',
      'https://www.nepalstock.com.np/',
    ],
  },
  CDSC: {
    name: 'CDS and Clearing Limited (CDSC)',
    baseUrl: 'https://cdsc.com.np',
    listingUrls: [
      'https://cdsc.com.np/',
      'https://cdsc.com.np/notices',
    ],
  },
};

export interface ParsedAgencyRow {
  agency: RegulatoryAgencyId;
  title: string;
  summary: string;
  ratingGrade?: string | null;
  ratingOutlook?: string | null;
  instrument?: string | null;
  publishedDate: string | null;
  sourceUrl: string | null;
  sentiment: 'positive' | 'negative' | 'neutral';
}

interface CachedAgencyFeed {
  agency: RegulatoryAgencyId;
  fetchedAt: string;
  url: string;
  status: 'ok' | 'unavailable';
  rows: ParsedAgencyRow[];
  note?: string;
}

export function getApplicableAgencies(sectorGroup: SectorGroup): RegulatoryAgencyId[] {
  if (sectorGroup === 'Banking' || sectorGroup === 'Microfinance') {
    return ['NRB', 'ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC'];
  }
  if (sectorGroup === 'Insurance') {
    return ['NIA', 'ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC'];
  }
  return ['ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC'];
}

export function isAllowlistedAgencyHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  return AGENCY_ALLOWLIST_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

export async function validateAllowlistedAgencyUrl(rawUrl: string): Promise<URL> {
  const parsed = await validatePublicHttpUrl(rawUrl);
  if (!isAllowlistedAgencyHost(parsed.hostname)) {
    throw new Error(
      `Host "${parsed.hostname}" is not in the official Nepal regulatory & exchange allowlist.`
    );
  }
  return parsed;
}

function resolveHref(href: string | undefined, baseUrl: string): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('javascript:')) return null;
  try {
    const resolved = new URL(trimmed, baseUrl).toString();
    const parsed = new URL(resolved);
    if (isAllowlistedAgencyHost(parsed.hostname)) return resolved;
    return null;
  } catch {
    return null;
  }
}

function cleanText(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function extractDateFromText(text: string): string | null {
  const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const slash = text.match(/\b(20\d{2}\/\d{2}\/\d{2})\b/);
  if (slash) return slash[1].replace(/\//g, '-');
  const dmy = text.match(/\b(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+20\d{2})\b/i);
  if (dmy) return dmy[1];
  const mdy = text.match(/\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+20\d{2})\b/i);
  if (mdy) return mdy[1];
  return null;
}

export function extractCreditRatingFromText(text: string): {
  grade: string | null;
  outlook: string | null;
} {
  const normalized = cleanText(text);
  // Match ICRA Nepal or CARE-NP rating notations cleanly
  const icraMatch = normalized.match(
    /(\[?ICRANP(?:-IR)?\]?\s*(?:AAA|AA[+-]?|A[+-]?|BBB[+-]?|BB[+-]?|B[+-]?|C[+-]?|D|A[1-4][+-]?|L(?:AAA|AA[+-]?|A[+-]?|BBB[+-]?|BB[+-]?|B[+-]?|C|D)))/i
  );
  const careMatch = normalized.match(
    /(CARE-NP\s*(?:AAA|AA[+-]?|A[+-]?|BBB[+-]?|BB[+-]?|B[+-]?|C[+-]?|D|A[1-4][+-]?)(?:\s*\(Is\))?)/i
  );
  const grade = icraMatch ? icraMatch[1].trim() : careMatch ? careMatch[1].trim() : null;

  let outlook: string | null = null;
  if (/\bpositive\b/i.test(normalized)) outlook = 'Positive';
  else if (/\bnegative\b/i.test(normalized)) outlook = 'Negative';
  else if (/\bwatch\b/i.test(normalized)) outlook = 'Watch';
  else if (/\bstable\b/i.test(normalized)) outlook = 'Stable';

  return { grade, outlook };
}

export function classifyRatingTier(
  grade: string | null
): CompanyRegulatoryProfile['ratingTier'] {
  if (!grade) return 'Unrated';
  const upper = grade.toUpperCase();
  if (/(?:^|\s|\]|-)L?(?:AAA|AA[+-]?)(?:\b|$|\()/.test(upper) || /\bA1\+?\b/.test(upper)) {
    return 'High Grade';
  }
  if (/(?:^|\s|\]|-)L?(?:A[+-]?|BBB[+-]?)(?:\b|$|\()/.test(upper) || /\bA[23]\+?\b/.test(upper)) {
    return 'Investment Grade';
  }
  return 'Moderate / Speculative';
}

function detectComplianceSentiment(text: string): 'positive' | 'negative' | 'neutral' {
  const low = text.toLowerCase();
  if (
    low.includes('fine') ||
    low.includes('penalty') ||
    low.includes('suspend') ||
    low.includes('warning') ||
    low.includes('show cause') ||
    low.includes('downgrad') ||
    low.includes('negative') ||
    low.includes('default') ||
    low.includes('non-compliance')
  ) {
    return 'negative';
  }
  if (
    low.includes('approv') ||
    low.includes('upgrad') ||
    low.includes('reaffirm') ||
    low.includes('stable') ||
    low.includes('positive') ||
    low.includes('listed') ||
    low.includes('dividend') ||
    low.includes('bonus')
  ) {
    return 'positive';
  }
  return 'neutral';
}

export function parseIcraNepalHtml(
  html: string,
  sourceUrl = AGENCY_METADATA.ICRA_NEPAL.baseUrl
): ParsedAgencyRow[] {
  const $ = cheerio.load(html);
  const rows: ParsedAgencyRow[] = [];
  const seen = new Set<string>();

  $('table tr').each((_, tr) => {
    const cells = $(tr)
      .find('td, th')
      .map((__, td) => cleanText($(td).text()))
      .get()
      .filter(Boolean);
    if (cells.length < 2) return;
    const joined = cells.join(' | ');
    if (/^(s\.?n\.?|company|entity|issuer)\s*\|/i.test(joined) && !/icranp/i.test(joined)) return;
    const { grade, outlook } = extractCreditRatingFromText(joined);
    if (!grade && cells.length < 3) return;
    const link = resolveHref($(tr).find('a').first().attr('href'), sourceUrl) || sourceUrl;
    const date = extractDateFromText(joined);
    const key = joined.toLowerCase().slice(0, 120);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({
      agency: 'ICRA_NEPAL',
      title: cells[0],
      summary: joined,
      ratingGrade: grade,
      ratingOutlook: outlook,
      instrument: cells.length >= 3 ? cells[1] : null,
      publishedDate: date,
      sourceUrl: link,
      sentiment:
        outlook === 'Negative' ? 'negative' : grade ? 'positive' : detectComplianceSentiment(joined),
    });
  });

  if (rows.length === 0) {
    $('article, .post, .rating-item, li, .card').each((_, el) => {
      const text = cleanText($(el).text());
      if (text.length < 18 || text.length > 500) return;
      if (!/icranp|rating|issuer|debenture|reaffirm|assign/i.test(text)) return;
      const { grade, outlook } = extractCreditRatingFromText(text);
      const link = resolveHref($(el).find('a').first().attr('href'), sourceUrl) || sourceUrl;
      const key = text.toLowerCase().slice(0, 120);
      if (seen.has(key)) return;
      seen.add(key);
      rows.push({
        agency: 'ICRA_NEPAL',
        title: cleanText($(el).find('h1,h2,h3,h4,a').first().text()) || text.slice(0, 90),
        summary: text,
        ratingGrade: grade,
        ratingOutlook: outlook,
        instrument: null,
        publishedDate: extractDateFromText(text),
        sourceUrl: link,
        sentiment: outlook === 'Negative' ? 'negative' : grade ? 'positive' : 'neutral',
      });
    });
  }

  return rows.slice(0, 200);
}

export function parseCareNepalHtml(
  html: string,
  sourceUrl = AGENCY_METADATA.CARE_NEPAL.baseUrl
): ParsedAgencyRow[] {
  const $ = cheerio.load(html);
  const rows: ParsedAgencyRow[] = [];
  const seen = new Set<string>();

  $('table tr').each((_, tr) => {
    const cells = $(tr)
      .find('td, th')
      .map((__, td) => cleanText($(td).text()))
      .get()
      .filter(Boolean);
    if (cells.length < 2) return;
    const joined = cells.join(' | ');
    if (/^(s\.?n\.?|company|entity|issuer)\s*\|/i.test(joined) && !/care-np/i.test(joined)) return;
    const { grade, outlook } = extractCreditRatingFromText(joined);
    if (!grade && cells.length < 3) return;
    const link = resolveHref($(tr).find('a').first().attr('href'), sourceUrl) || sourceUrl;
    const key = joined.toLowerCase().slice(0, 120);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({
      agency: 'CARE_NEPAL',
      title: cells[0],
      summary: joined,
      ratingGrade: grade,
      ratingOutlook: outlook,
      instrument: cells.length >= 3 ? cells[1] : null,
      publishedDate: extractDateFromText(joined),
      sourceUrl: link,
      sentiment:
        outlook === 'Negative' ? 'negative' : grade ? 'positive' : detectComplianceSentiment(joined),
    });
  });

  $('article, .post, li, .press-release, .entry-title, a').each((_, el) => {
    const text = cleanText($(el).text());
    if (text.length < 15 || text.length > 420) return;
    if (!/care-np|rating|assign|reaffirm|limited|bank|hydropower|insurance/i.test(text)) return;
    const { grade, outlook } = extractCreditRatingFromText(text);
    const href = $(el).is('a') ? $(el).attr('href') : $(el).find('a').first().attr('href');
    const link = resolveHref(href, sourceUrl) || sourceUrl;
    const key = text.toLowerCase().slice(0, 120);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({
      agency: 'CARE_NEPAL',
      title: text.slice(0, 110),
      summary: text,
      ratingGrade: grade,
      ratingOutlook: outlook,
      instrument: null,
      publishedDate: extractDateFromText(text),
      sourceUrl: link,
      sentiment: outlook === 'Negative' ? 'negative' : grade ? 'positive' : 'neutral',
    });
  });

  return rows.slice(0, 200);
}

function parseGenericRegulatoryPortal(
  html: string,
  agency: RegulatoryAgencyId,
  sourceUrl: string,
  keywords: RegExp
): ParsedAgencyRow[] {
  const $ = cheerio.load(html);
  const rows: ParsedAgencyRow[] = [];
  const seen = new Set<string>();

  $('table tr').each((_, tr) => {
    const cells = $(tr)
      .find('td')
      .map((__, td) => cleanText($(td).text()))
      .get()
      .filter(Boolean);
    if (cells.length === 0) return;
    const joined = cells.join(' | ');
    if (joined.length < 10) return;
    const link = resolveHref($(tr).find('a').first().attr('href'), sourceUrl) || sourceUrl;
    const key = joined.toLowerCase().slice(0, 120);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({
      agency,
      title: cells[0].slice(0, 120),
      summary: joined,
      publishedDate: extractDateFromText(joined),
      sourceUrl: link,
      sentiment: detectComplianceSentiment(joined),
    });
  });

  $('a, article, li').each((_, el) => {
    const text = cleanText($(el).text());
    if (text.length < 14 || text.length > 380) return;
    if (!keywords.test(text)) return;
    const href = $(el).is('a') ? $(el).attr('href') : $(el).find('a').first().attr('href');
    const link = resolveHref(href, sourceUrl) || sourceUrl;
    const key = text.toLowerCase().slice(0, 120);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({
      agency,
      title: text.slice(0, 120),
      summary: text,
      publishedDate: extractDateFromText(text),
      sourceUrl: link,
      sentiment: detectComplianceSentiment(text),
    });
  });

  return rows.slice(0, 200);
}

export function parseNrbPortalHtml(
  html: string,
  sourceUrl = AGENCY_METADATA.NRB.baseUrl
): ParsedAgencyRow[] {
  return parseGenericRegulatoryPortal(
    html,
    'NRB',
    sourceUrl,
    /bank|financial institution|supervision|monthly|indicators|car|npl|cd ratio|dividend|merger|directive/i
  );
}

export function parseNiaPortalHtml(
  html: string,
  sourceUrl = AGENCY_METADATA.NIA.baseUrl
): ParsedAgencyRow[] {
  return parseGenericRegulatoryPortal(
    html,
    'NIA',
    sourceUrl,
    /insurance|reinsurance|solvency|premium|quarterly|capital|directive|life|non-life/i
  );
}

export function parseSebonPortalHtml(
  html: string,
  sourceUrl = AGENCY_METADATA.SEBON.baseUrl
): ParsedAgencyRow[] {
  return parseGenericRegulatoryPortal(
    html,
    'SEBON',
    sourceUrl,
    /ipo|right share|debenture|mutual fund|pipeline|approv|notice|compliance|fpo|public issue|limited/i
  );
}

export function parseNepsePortalHtml(
  html: string,
  sourceUrl = AGENCY_METADATA.NEPSE.baseUrl
): ParsedAgencyRow[] {
  return parseGenericRegulatoryPortal(
    html,
    'NEPSE',
    sourceUrl,
    /dividend|agm|book closure|bonus|right|listing|disclosure|financial|trading|limited/i
  );
}

export function parseCdscPortalHtml(
  html: string,
  sourceUrl = AGENCY_METADATA.CDSC.baseUrl
): ParsedAgencyRow[] {
  return parseGenericRegulatoryPortal(
    html,
    'CDSC',
    sourceUrl,
    /demat|lock-in|lock in|isin|bonus|right|pledge|share|meroshare|cdsc|limited/i
  );
}

export function parseShareSansarAnnouncementsHtml(
  html: string,
  symbol: string,
  sourceUrl: string
): ParsedAgencyRow[] {
  const $ = cheerio.load(html);
  const rows: ParsedAgencyRow[] = [];
  const seen = new Set<string>();
  const sym = sanitizeSymbol(symbol);

  $('a, table tr, .news-list li, .announcement-list li').each((_, el) => {
    const text = cleanText($(el).text());
    if (text.length < 18 || text.length > 420) return;
    if (
      !/icra|care-np|rating|agm|book closure|dividend|bonus|right share|sebon|nrb|beema|nia|cdsc|lock-in|debenture/i.test(
        text
      )
    ) {
      return;
    }
    const href = $(el).is('a') ? $(el).attr('href') : $(el).find('a').first().attr('href');
    const link = resolveHref(href, sourceUrl) || sourceUrl;
    const { grade, outlook } = extractCreditRatingFromText(text);
    const agency: RegulatoryAgencyId = /icra/i.test(text)
      ? 'ICRA_NEPAL'
      : /care/i.test(text)
        ? 'CARE_NEPAL'
        : /sebon/i.test(text)
          ? 'SEBON'
          : /cdsc|lock-in|isin/i.test(text)
            ? 'CDSC'
            : /nrb|rastra bank/i.test(text)
              ? 'NRB'
              : /beema|insurance authority|nia/i.test(text)
                ? 'NIA'
                : 'NEPSE';

    const key = `${agency}:${text.toLowerCase().slice(0, 100)}`;
    if (seen.has(key)) return;
    seen.add(key);

    rows.push({
      agency,
      title: `${sym} · ${text.slice(0, 95)}`,
      summary: text,
      ratingGrade: grade,
      ratingOutlook: outlook,
      publishedDate: extractDateFromText(text),
      sourceUrl: link,
      sentiment:
        outlook === 'Negative' ? 'negative' : grade ? 'positive' : detectComplianceSentiment(text),
    });
  });

  return rows.slice(0, 20);
}

function buildCompanyMatchTokens(symbol: string, companyName: string): {
  exactSymbolRegex: RegExp;
  distinctTokens: string[];
  cleanFullName: string;
} {
  const stopWords = new Set([
    'limited',
    'ltd',
    'nepal',
    'bank',
    'development',
    'finance',
    'hydropower',
    'hydro',
    'power',
    'insurance',
    'life',
    'microfinance',
    'laghubitta',
    'bittiya',
    'sanstha',
    'company',
    'co',
    'pvt',
    'private',
    'public',
    'group',
    'holdings',
    'the',
    'and',
  ]);
  const cleanFullName = companyName
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const distinctTokens = cleanFullName
    .split(' ')
    .filter((w) => w.length >= 4 && !stopWords.has(w));

  return {
    exactSymbolRegex: new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'),
    distinctTokens: Array.from(new Set(distinctTokens)),
    cleanFullName,
  };
}

function rowMatchesCompany(row: ParsedAgencyRow, symbol: string, companyName: string): boolean {
  const haystack = `${row.title} ${row.summary}`.toLowerCase();
  const { exactSymbolRegex, distinctTokens, cleanFullName } = buildCompanyMatchTokens(
    symbol,
    companyName
  );
  if (exactSymbolRegex.test(`${row.title} ${row.summary}`)) return true;
  if (cleanFullName.length >= 8 && haystack.includes(cleanFullName.replace(/\blimited\b/g, '').trim())) {
    return true;
  }
  if (distinctTokens.length >= 2) {
    const matchedCount = distinctTokens.filter((tok) => haystack.includes(tok)).length;
    if (matchedCount >= 2) return true;
  }
  if (distinctTokens.length === 1 && distinctTokens[0].length >= 6) {
    return new RegExp(`\\b${distinctTokens[0]}\\b`, 'i').test(haystack);
  }
  return false;
}

function findRawLineNumeric(rec: QuarterlyStatementRecord | undefined, patterns: string[]): number | null {
  if (!rec) return null;
  for (const item of rec.rawLineItems || []) {
    const low = item.particulars.toLowerCase();
    if (patterns.some((p) => low.includes(p)) && item.numericValue !== null) {
      return item.numericValue;
    }
  }
  return null;
}

function buildStatementRegulatoryDisclosures(
  detail: CompanyFundamentalDetailResponse
): {
  evidence: RegulatoryEvidenceItem[];
  nrbMetrics?: CompanyRegulatoryProfile['nrbMetrics'];
  niaMetrics?: CompanyRegulatoryProfile['niaMetrics'];
} {
  const sym = detail.summary.symbol;
  const sg = detail.summary.sectorGroup;
  const latest = detail.statements[0];
  if (!latest) return { evidence: [] };
  const m = latest.metrics;
  const pubDate = latest.publicationDate || latest.collectionDate.slice(0, 10) || null;
  const evidence: RegulatoryEvidenceItem[] = [];

  if (sg === 'Banking' || sg === 'Microfinance') {
    const cdRatioPct = findRawLineNumeric(latest, ['cd ratio', 'credit to deposit', 'ccd ratio']);
    const costOfFundsPct = findRawLineNumeric(latest, ['cost of fund']);
    const baseRatePct = findRawLineNumeric(latest, ['base rate']);
    const carPct = m.carPct.value;
    const nplPct = m.nplPct.value;

    const parts: string[] = [];
    if (carPct !== null) parts.push(`CAR ${carPct.toFixed(2)}%`);
    if (nplPct !== null) parts.push(`NPL ${nplPct.toFixed(2)}%`);
    if (cdRatioPct !== null) parts.push(`CD Ratio ${cdRatioPct.toFixed(2)}%`);
    if (costOfFundsPct !== null) parts.push(`Cost of Funds ${costOfFundsPct.toFixed(2)}%`);
    if (baseRatePct !== null) parts.push(`Base Rate ${baseRatePct.toFixed(2)}%`);

    if (parts.length > 0) {
      const strongBuffer = (carPct ?? 0) >= 12.0 && (nplPct ?? 99) <= 3.5;
      const weakBuffer = (carPct !== null && carPct < 10.5) || (nplPct !== null && nplPct >= 5.0);
      evidence.push({
        id: `${sym}:nrb-statement-ratios:${latest.periodLabel}`,
        agency: 'NRB',
        agencyName: 'Nepal Rastra Bank',
        title: `NRB Prudential Ratios (${latest.periodLabel})`,
        category: 'BFI Supervision',
        summary: `Disclosed regulatory prudential indicators: ${parts.join(' · ')}.`,
        metricLabel: 'CAR / NPL',
        metricValue: `${carPct !== null ? carPct.toFixed(2) + '%' : 'N/A'} / ${nplPct !== null ? nplPct.toFixed(2) + '%' : 'N/A'}`,
        publishedDate: pubDate,
        sourceUrl: latest.sourceUrl || 'https://www.nrb.org.np/',
        sourceType: 'Financial Statement Disclosure',
        sentiment: weakBuffer ? 'negative' : strongBuffer ? 'positive' : 'neutral',
      });
    }

    return {
      evidence,
      nrbMetrics: {
        carPct,
        nplPct,
        cdRatioPct,
        costOfFundsPct,
        baseRatePct,
      },
    };
  }

  if (sg === 'Insurance') {
    const solvencyRatio = findRawLineNumeric(latest, ['solvency ratio', 'solvency']);
    const claimRatioPct = findRawLineNumeric(latest, ['claim ratio', 'loss ratio']);
    const netEarnedPremiumNpr = m.revenue.value;
    const paidUpCapitalNpr = m.shareCapital.value;

    const parts: string[] = [];
    if (solvencyRatio !== null) parts.push(`Solvency Ratio ${solvencyRatio.toFixed(2)}x`);
    if (netEarnedPremiumNpr !== null) {
      parts.push(`Net Earned Premium Rs ${(netEarnedPremiumNpr / 1e7).toFixed(2)} Cr`);
    }
    if (claimRatioPct !== null) parts.push(`Claim Ratio ${claimRatioPct.toFixed(1)}%`);
    if (paidUpCapitalNpr !== null) {
      parts.push(`Paid-Up Capital Rs ${(paidUpCapitalNpr / 1e7).toFixed(2)} Cr`);
    }

    if (parts.length > 0) {
      evidence.push({
        id: `${sym}:nia-statement-ratios:${latest.periodLabel}`,
        agency: 'NIA',
        agencyName: 'Nepal Insurance Authority',
        title: `NIA Solvency & Underwriting Disclosures (${latest.periodLabel})`,
        category: 'Insurance Solvency',
        summary: `Disclosed regulatory insurance metrics: ${parts.join(' · ')}.`,
        metricLabel: solvencyRatio !== null ? 'Solvency Ratio' : 'Net Premium',
        metricValue:
          solvencyRatio !== null
            ? `${solvencyRatio.toFixed(2)}x`
            : netEarnedPremiumNpr !== null
              ? `Rs ${(netEarnedPremiumNpr / 1e7).toFixed(1)} Cr`
              : null,
        publishedDate: pubDate,
        sourceUrl: latest.sourceUrl || 'https://nia.gov.np/',
        sourceType: 'Financial Statement Disclosure',
        sentiment:
          solvencyRatio !== null
            ? solvencyRatio >= 1.5
              ? 'positive'
              : 'negative'
            : (m.roePct.value ?? 0) >= 12
              ? 'positive'
              : 'neutral',
      });
    }

    return {
      evidence,
      niaMetrics: {
        solvencyRatio,
        netEarnedPremiumNpr,
        claimRatioPct,
        paidUpCapitalNpr,
      },
    };
  }

  return { evidence };
}

export function computeRegulatoryScore(profile: {
  ratingTier: CompanyRegulatoryProfile['ratingTier'];
  ratingOutlook: string | null;
  nrbMetrics?: CompanyRegulatoryProfile['nrbMetrics'];
  niaMetrics?: CompanyRegulatoryProfile['niaMetrics'];
  coveredAgencies: RegulatoryAgencyId[];
  complianceFlagsCount: number;
  evidenceCount: number;
}): number | null {
  if (profile.evidenceCount === 0) return null;

  let score = 50;
  if (profile.ratingTier === 'High Grade') score += 24;
  else if (profile.ratingTier === 'Investment Grade') score += 14;
  else if (profile.ratingTier === 'Moderate / Speculative') score -= 8;

  if (profile.ratingOutlook === 'Positive') score += 4;
  else if (profile.ratingOutlook === 'Negative') score -= 8;
  else if (profile.ratingOutlook === 'Watch') score -= 5;

  if (profile.nrbMetrics) {
    const { carPct, nplPct } = profile.nrbMetrics;
    if (carPct !== null) {
      if (carPct >= 13.0) score += 10;
      else if (carPct >= 11.5) score += 5;
      else if (carPct < 10.5) score -= 18;
    }
    if (nplPct !== null) {
      if (nplPct <= 2.0) score += 10;
      else if (nplPct <= 3.5) score += 5;
      else if (nplPct >= 5.0) score -= 15;
    }
  }

  if (profile.niaMetrics?.solvencyRatio !== null && profile.niaMetrics?.solvencyRatio !== undefined) {
    const sol = profile.niaMetrics.solvencyRatio;
    if (sol >= 2.0) score += 14;
    else if (sol >= 1.5) score += 8;
    else if (sol < 1.3) score -= 15;
  }

  score += Math.min(10, profile.coveredAgencies.length * 2);
  score -= profile.complianceFlagsCount * 18;

  return Math.max(5, Math.min(100, Math.round(score)));
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function writeTextAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

export class RegulatoryIntelligenceHub {
  private readonly kb: KnowledgeBaseManager;
  private readonly portalCache = new Map<RegulatoryAgencyId, CachedAgencyFeed>();
  private readonly portalCachePath: string;
  private readonly indexPath: string;

  constructor(kb: KnowledgeBaseManager) {
    this.kb = kb;
    this.portalCachePath = path.join(kb.indexDir, 'agency_portal_cache.json');
    this.indexPath = path.join(kb.indexDir, 'regulatory_ratings_index.json');
    this.hydratePortalCache();
  }

  private hydratePortalCache(): void {
    const fromDb = this.kb.repo.getRegistryState<Record<string, CachedAgencyFeed>>('regulatory_portal_cache');
    const raw = fromDb ?? readJsonSafe<Record<string, CachedAgencyFeed>>(this.portalCachePath);
    if (!raw) return;
    if (!fromDb) {
      this.kb.repo.setRegistryState('regulatory_portal_cache', raw);
    }
    for (const [key, val] of Object.entries(raw)) {
      if (val && typeof val === 'object' && Array.isArray(val.rows)) {
        this.portalCache.set(key as RegulatoryAgencyId, val);
      }
    }
  }

  private persistPortalCache(): void {
    const obj: Record<string, CachedAgencyFeed> = {};
    for (const [k, v] of this.portalCache.entries()) {
      obj[k] = v;
    }
    this.kb.repo.setRegistryState('regulatory_portal_cache', obj);
    writeJsonAtomic(this.portalCachePath, obj);
  }

  public getRegulatoryIndex(): RegulatoryIndexEntry[] {
    const fromDb = this.kb.repo.getRegistryState<RegulatoryIndexEntry[]>('regulatory_ratings_index');
    if (Array.isArray(fromDb)) return fromDb;
    const disk = readJsonSafe<RegulatoryIndexEntry[]>(this.indexPath) ?? [];
    if (disk.length > 0) this.kb.repo.setRegistryState('regulatory_ratings_index', disk);
    return disk;
  }

  public getCompanyRegulatoryProfile(symbolInput: string): CompanyRegulatoryProfile | null {
    const sym = sanitizeSymbol(symbolInput);
    const fromDb = this.kb.repo.getRegistryState<CompanyRegulatoryProfile>(`regulatory_profile:${sym}`);
    if (fromDb) return fromDb;
    const p = this.kb.safeSubPath(sym, 'REGULATORY/regulatory_profile.json');
    const disk = readJsonSafe<CompanyRegulatoryProfile>(p);
    if (disk) this.kb.repo.setRegistryState(`regulatory_profile:${sym}`, disk);
    return disk;
  }

  public saveCompanyRegulatoryProfile(profile: CompanyRegulatoryProfile): void {
    const sym = sanitizeSymbol(profile.symbol);
    this.kb.repo.setRegistryState(`regulatory_profile:${sym}`, profile);
    // Write strictly into financial/<SYMBOL>/REGULATORY/ — never touches FY_* folders
    const jsonPath = this.kb.safeSubPath(sym, 'REGULATORY/regulatory_profile.json');
    const mdPath = this.kb.safeSubPath(sym, 'REGULATORY/regulatory_summary.md');
    writeJsonAtomic(jsonPath, profile);

    const mdLines = [
      `# ${sym} (${profile.companyName}) — Multi-Agency Regulatory & Credit Profile`,
      `- Sector: ${profile.sector} (${profile.sectorGroup})`,
      `- Credit Rating: ${profile.ratingGrade || 'Unrated'} ${profile.ratingOutlook ? `(${profile.ratingOutlook})` : ''} ${profile.ratingAgency ? `via ${AGENCY_METADATA[profile.ratingAgency].name}` : ''}`,
      `- Regulatory Standing Score: ${profile.regulatoryScore !== null ? `${profile.regulatoryScore}/100` : 'Unverified'}`,
      `- Applicable Agencies: ${profile.applicableAgencies.join(', ')}`,
      `- Covered Agencies: ${profile.coveredAgencies.join(', ') || 'None yet'}`,
      `- Last Checked: ${profile.lastFetchedAt}`,
      '',
      `## Headline`,
      profile.headline,
      '',
      `## Verified Evidence (${profile.evidence.length})`,
      ...profile.evidence.map(
        (ev) =>
          `- **[${ev.agencyName}] ${ev.title}** (${ev.sourceType}${ev.publishedDate ? ` · ${ev.publishedDate}` : ''}): ${ev.summary}${ev.sourceUrl ? ` — [Source](${ev.sourceUrl})` : ''}`
      ),
    ];
    writeTextAtomic(mdPath, mdLines.join('\n'));

    const idx = this.getRegulatoryIndex().filter((e) => e.symbol !== sym);
    const nextEntry: RegulatoryIndexEntry = {
      symbol: sym,
      companyName: profile.companyName,
      sector: profile.sector,
      sectorGroup: profile.sectorGroup,
      ratingGrade: profile.ratingGrade,
      ratingAgency: profile.ratingAgency,
      ratingOutlook: profile.ratingOutlook,
      ratingTier: profile.ratingTier,
      applicableAgencies: profile.applicableAgencies,
      coveredAgencies: profile.coveredAgencies,
      regulatoryScore: profile.regulatoryScore,
      complianceFlagsCount: profile.complianceFlagsCount,
      headline: profile.headline,
      lastFetchedAt: profile.lastFetchedAt,
    };
    idx.push(nextEntry);
    idx.sort((a, b) => (b.regulatoryScore ?? -1) - (a.regulatoryScore ?? -1));
    this.kb.repo.setRegistryState('regulatory_ratings_index', idx);
    writeJsonAtomic(this.indexPath, idx);
  }

  private async fetchAgencyFeed(
    agency: RegulatoryAgencyId,
    forceRefresh = false
  ): Promise<CachedAgencyFeed> {
    const cached = this.portalCache.get(agency);
    if (
      !forceRefresh &&
      cached &&
      Date.now() - new Date(cached.fetchedAt).getTime() < PORTAL_CACHE_TTL_MS
    ) {
      return cached;
    }

    const meta = AGENCY_METADATA[agency];
    const combinedRows: ParsedAgencyRow[] = [];
    let successUrl: string | null = null;
    let lastErr = '';

    for (const candidateUrl of meta.listingUrls) {
      try {
        await validateAllowlistedAgencyUrl(candidateUrl);
        const fetched = await fetchExternalReportSafely(candidateUrl);
        await validateAllowlistedAgencyUrl(fetched.finalUrl);
        const html = fetched.buffer.toString('utf8');
        let parsed: ParsedAgencyRow[] = [];
        switch (agency) {
          case 'ICRA_NEPAL':
            parsed = parseIcraNepalHtml(html, fetched.finalUrl);
            break;
          case 'CARE_NEPAL':
            parsed = parseCareNepalHtml(html, fetched.finalUrl);
            break;
          case 'NRB':
            parsed = parseNrbPortalHtml(html, fetched.finalUrl);
            break;
          case 'NIA':
            parsed = parseNiaPortalHtml(html, fetched.finalUrl);
            break;
          case 'SEBON':
            parsed = parseSebonPortalHtml(html, fetched.finalUrl);
            break;
          case 'NEPSE':
            parsed = parseNepsePortalHtml(html, fetched.finalUrl);
            break;
          case 'CDSC':
            parsed = parseCdscPortalHtml(html, fetched.finalUrl);
            break;
        }
        successUrl = fetched.finalUrl;
        if (parsed.length > 0) {
          combinedRows.push(...parsed);
          break;
        }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    const feed: CachedAgencyFeed = {
      agency,
      fetchedAt: new Date().toISOString(),
      url: successUrl || meta.baseUrl,
      status: successUrl ? 'ok' : 'unavailable',
      rows: combinedRows,
      note: successUrl ? `Parsed ${combinedRows.length} portal items` : lastErr || 'Portal unreachable',
    };
    this.portalCache.set(agency, feed);
    this.persistPortalCache();
    return feed;
  }

  private async enrichWithGeminiSearch(params: {
    symbol: string;
    companyName: string;
    sector: string;
    sectorGroup: SectorGroup;
    applicableAgencies: RegulatoryAgencyId[];
  }): Promise<RegulatoryEvidenceItem[]> {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) return [];

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });

    const agencyPromptList = params.applicableAgencies
      .map((a) => `${a} (${AGENCY_METADATA[a].baseUrl})`)
      .join(', ');

    const prompt = `Search official Nepal regulatory and credit-rating portals for NEPSE listed company ${params.symbol} (${params.companyName}, Sector: ${params.sector}).
Focus strictly on: ${agencyPromptList}.
Find ONLY verified facts from official press releases or regulatory filings:
1. Latest ICRA Nepal ([ICRANP-IR] / [ICRANP]) or CARE Ratings Nepal (CARE-NP) issuer/instrument rating, outlook, and publication date.
2. Any verified NRB (for Banks/MFIs) or Nepal Insurance Authority / NIA (for Insurance) supervisory compliance, capital/solvency status, or SEBON IPO/right-share/debenture pipeline, NEPSE/CDSC lock-in or demat disclosures.
STRICT RULE: Do NOT fabricate ratings, dates, or URLs. If no verified credit rating or notice is found, return an empty array.

Return ONLY valid JSON:
{
  "items": [
    {
      "agency": "ICRA_NEPAL" | "CARE_NEPAL" | "NRB" | "NIA" | "SEBON" | "NEPSE" | "CDSC",
      "title": "...",
      "summary": "...",
      "ratingGrade": "string or null",
      "ratingOutlook": "Positive|Stable|Negative|Watch|null",
      "instrument": "string or null",
      "publishedDate": "YYYY-MM-DD or null",
      "sourceUrl": "https://... or null",
      "sentiment": "positive" | "negative" | "neutral"
    }
  ]
}`;

    for (const model of [PRIMARY_MODEL, FALLBACK_MODEL]) {
      try {
        const resp = await ai.models.generateContent({
          model,
          contents: prompt,
          config: { tools: [{ googleSearch: {} }] },
        });
        const raw = (resp.text || '').trim();
        const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
        const jsonStr = fenced ? fenced[1].trim() : raw;
        const first = jsonStr.indexOf('{');
        const last = jsonStr.lastIndexOf('}');
        if (first === -1 || last <= first) continue;
        const parsed = JSON.parse(jsonStr.slice(first, last + 1)) as {
          items?: Array<Record<string, unknown>>;
        };
        if (!Array.isArray(parsed.items)) return [];

        const out: RegulatoryEvidenceItem[] = [];
        for (let i = 0; i < parsed.items.length; i++) {
          const it = parsed.items[i];
          const agencyRaw = String(it.agency || '') as RegulatoryAgencyId;
          if (!AGENCY_METADATA[agencyRaw]) continue;
          const title = cleanText(String(it.title || ''));
          const summary = cleanText(String(it.summary || ''));
          if (!title || !summary) continue;

          let safeUrl: string | null = null;
          if (typeof it.sourceUrl === 'string' && it.sourceUrl.trim()) {
            try {
              const u = await validateAllowlistedAgencyUrl(it.sourceUrl);
              safeUrl = u.toString();
            } catch {
              safeUrl = null;
            }
          }

          const sentRaw = String(it.sentiment || 'neutral').toLowerCase();
          out.push({
            id: `${params.symbol}:gemini-reg:${agencyRaw}:${i}`,
            agency: agencyRaw,
            agencyName: AGENCY_METADATA[agencyRaw].name,
            title,
            category:
              agencyRaw === 'ICRA_NEPAL' || agencyRaw === 'CARE_NEPAL'
                ? 'Credit Rating'
                : agencyRaw === 'NRB'
                  ? 'BFI Supervision'
                  : agencyRaw === 'NIA'
                    ? 'Insurance Solvency'
                    : agencyRaw === 'SEBON'
                      ? 'Capital Market / SEBON'
                      : agencyRaw === 'CDSC'
                        ? 'Depository / Lock-in'
                        : 'Exchange Disclosure',
            summary,
            ratingGrade: typeof it.ratingGrade === 'string' && it.ratingGrade.trim() ? it.ratingGrade.trim() : null,
            ratingOutlook: typeof it.ratingOutlook === 'string' && it.ratingOutlook.trim() ? it.ratingOutlook.trim() : null,
            instrument: typeof it.instrument === 'string' && it.instrument.trim() ? it.instrument.trim() : null,
            publishedDate: typeof it.publishedDate === 'string' && it.publishedDate.trim() ? it.publishedDate.trim() : null,
            sourceUrl: safeUrl,
            sourceType: 'Gemini Search Grounded',
            sentiment:
              sentRaw === 'positive' || sentRaw === 'negative' ? sentRaw : 'neutral',
          });
        }
        return out;
      } catch {
        // try fallback model
      }
    }
    return [];
  }

  public async fetchCompanyRegulatoryProfile(params: {
    detail: CompanyFundamentalDetailResponse;
    forceRefresh?: boolean;
    useGemini?: boolean;
  }): Promise<CompanyRegulatoryProfile> {
    const { detail, forceRefresh = false, useGemini = true } = params;
    const sym = sanitizeSymbol(detail.summary.symbol);
    const companyName = detail.summary.companyName;
    const sector = detail.summary.sector;
    const sectorGroup = detail.summary.sectorGroup;
    const applicableAgencies = getApplicableAgencies(sectorGroup);

    const evidence: RegulatoryEvidenceItem[] = [];
    const sourcesChecked: CompanyRegulatoryProfile['sourcesChecked'] = [];

    // 1. Seed verified regulatory metrics from KB financial statements (NRB for BFIs / NIA for Insurance)
    const stmtDisclosures = buildStatementRegulatoryDisclosures(detail);
    evidence.push(...stmtDisclosures.evidence);
    for (const ev of stmtDisclosures.evidence) {
      sourcesChecked.push({
        agency: ev.agency,
        url: ev.sourceUrl || AGENCY_METADATA[ev.agency].baseUrl,
        status: 'derived',
        note: 'Verified from ShareSansar quarterly regulatory ratios disclosure',
      });
    }

    // 2. Fetch official agency portals (parallel across applicable agencies, cached 30m)
    const portalFeeds = await Promise.all(
      applicableAgencies.map((ag) => this.fetchAgencyFeed(ag, forceRefresh))
    );

    for (const feed of portalFeeds) {
      const matched = feed.rows.filter((r) => rowMatchesCompany(r, sym, companyName));
      sourcesChecked.push({
        agency: feed.agency,
        url: feed.url,
        status:
          feed.status === 'unavailable'
            ? 'unavailable'
            : matched.length > 0
              ? 'ok'
              : 'no_match',
        note: feed.note,
      });
      for (let i = 0; i < matched.length; i++) {
        const row = matched[i];
        evidence.push({
          id: `${sym}:${feed.agency}:portal:${i}`,
          agency: feed.agency,
          agencyName: AGENCY_METADATA[feed.agency].name,
          title: row.title,
          category:
            feed.agency === 'ICRA_NEPAL' || feed.agency === 'CARE_NEPAL'
              ? 'Credit Rating'
              : feed.agency === 'NRB'
                ? 'BFI Supervision'
                : feed.agency === 'NIA'
                  ? 'Insurance Solvency'
                  : feed.agency === 'SEBON'
                    ? 'Capital Market / SEBON'
                    : feed.agency === 'CDSC'
                      ? 'Depository / Lock-in'
                      : 'Exchange Disclosure',
          summary: row.summary,
          ratingGrade: row.ratingGrade ?? null,
          ratingOutlook: row.ratingOutlook ?? null,
          instrument: row.instrument ?? null,
          publishedDate: row.publishedDate,
          sourceUrl: row.sourceUrl,
          sourceType: 'Official Portal Scrape',
          sentiment: row.sentiment,
        });
      }
    }

    // 3. Check ShareSansar company page for credit rating / AGM / SEBON / CDSC announcements
    const ssUrl = `https://www.sharesansar.com/company/${sym.toLowerCase()}`;
    try {
      await validateAllowlistedAgencyUrl(ssUrl);
      const ssResp = await fetchExternalReportSafely(ssUrl);
      const ssRows = parseShareSansarAnnouncementsHtml(
        ssResp.buffer.toString('utf8'),
        sym,
        ssResp.finalUrl
      );
      for (let i = 0; i < ssRows.length; i++) {
        const row = ssRows[i];
        evidence.push({
          id: `${sym}:ss-feed:${i}`,
          agency: row.agency,
          agencyName: AGENCY_METADATA[row.agency].name,
          title: row.title,
          category:
            row.agency === 'ICRA_NEPAL' || row.agency === 'CARE_NEPAL'
              ? 'Credit Rating'
              : row.agency === 'SEBON'
                ? 'Capital Market / SEBON'
                : row.agency === 'CDSC'
                  ? 'Depository / Lock-in'
                  : 'Exchange Disclosure',
          summary: row.summary,
          ratingGrade: row.ratingGrade ?? null,
          ratingOutlook: row.ratingOutlook ?? null,
          publishedDate: row.publishedDate,
          sourceUrl: row.sourceUrl,
          sourceType: 'ShareSansar Exchange Feed',
          sentiment: row.sentiment,
        });
      }
    } catch {
      // non-fatal
    }

    // 4. Optional Gemini Google Search Grounding if no credit rating found yet & key present
    const hasCreditRating = evidence.some((e) => Boolean(e.ratingGrade));
    if (useGemini && !hasCreditRating && (process.env.GEMINI_API_KEY || '').trim()) {
      const geminiItems = await this.enrichWithGeminiSearch({
        symbol: sym,
        companyName,
        sector,
        sectorGroup,
        applicableAgencies,
      });
      evidence.push(...geminiItems);
    }

    // Deduplicate evidence by agency + title
    const deduped: RegulatoryEvidenceItem[] = [];
    const seenEv = new Set<string>();
    for (const ev of evidence) {
      const key = `${ev.agency}:${ev.title.toLowerCase().slice(0, 80)}`;
      if (seenEv.has(key)) continue;
      seenEv.add(key);
      deduped.push(ev);
    }

    const ratingItem = deduped.find((e) => Boolean(e.ratingGrade));
    const ratingGrade = ratingItem?.ratingGrade ?? null;
    const ratingAgency =
      ratingItem && (ratingItem.agency === 'ICRA_NEPAL' || ratingItem.agency === 'CARE_NEPAL')
        ? ratingItem.agency
        : null;
    const ratingOutlook = ratingItem?.ratingOutlook ?? null;
    const ratingTier = classifyRatingTier(ratingGrade);
    const coveredAgencies = Array.from(new Set(deduped.map((e) => e.agency)));
    const complianceFlagsCount = deduped.filter((e) => e.sentiment === 'negative').length;

    const regulatoryScore = computeRegulatoryScore({
      ratingTier,
      ratingOutlook,
      nrbMetrics: stmtDisclosures.nrbMetrics,
      niaMetrics: stmtDisclosures.niaMetrics,
      coveredAgencies,
      complianceFlagsCount,
      evidenceCount: deduped.length,
    });

    const headlineParts: string[] = [];
    if (ratingGrade) {
      headlineParts.push(`${ratingGrade}${ratingOutlook ? ` (${ratingOutlook})` : ''}`);
    }
    if (stmtDisclosures.nrbMetrics) {
      const { carPct, nplPct } = stmtDisclosures.nrbMetrics;
      if (carPct !== null) headlineParts.push(`CAR ${carPct.toFixed(1)}%`);
      if (nplPct !== null) headlineParts.push(`NPL ${nplPct.toFixed(2)}%`);
    }
    if (stmtDisclosures.niaMetrics?.solvencyRatio !== null && stmtDisclosures.niaMetrics?.solvencyRatio !== undefined) {
      headlineParts.push(`Solvency ${stmtDisclosures.niaMetrics.solvencyRatio.toFixed(2)}x`);
    }
    if (headlineParts.length === 0) {
      headlineParts.push(
        deduped.length > 0
          ? `${deduped.length} regulatory disclosure(s) across ${coveredAgencies.length} agency feed(s)`
          : 'No live agency notices matched; run scan with Gemini search or check official portals.'
      );
    }

    const profile: CompanyRegulatoryProfile = {
      symbol: sym,
      companyName,
      sector,
      sectorGroup,
      applicableAgencies,
      coveredAgencies,
      ratingGrade,
      ratingAgency,
      ratingOutlook,
      ratingTier,
      nrbMetrics: stmtDisclosures.nrbMetrics,
      niaMetrics: stmtDisclosures.niaMetrics,
      regulatoryScore,
      complianceFlagsCount,
      headline: headlineParts.join(' · '),
      evidence: deduped,
      lastFetchedAt: new Date().toISOString(),
      sourcesChecked,
    };

    this.saveCompanyRegulatoryProfile(profile);
    return profile;
  }

  /**
   * Builds a baseline regulatory profile synchronously from verified KB statement disclosures
   * + any previously cached `REGULATORY/regulatory_profile.json` on disk without making network calls.
   */
  public getOrSeedSyncProfile(detail: CompanyFundamentalDetailResponse): CompanyRegulatoryProfile {
    const sym = sanitizeSymbol(detail.summary.symbol);
    const existing = this.getCompanyRegulatoryProfile(sym);
    const stmtDisclosures = buildStatementRegulatoryDisclosures(detail);
    if (existing) {
      return existing;
    }

    const applicableAgencies = getApplicableAgencies(detail.summary.sectorGroup);
    const evidence = stmtDisclosures.evidence;
    const coveredAgencies = Array.from(new Set(evidence.map((e) => e.agency)));
    const complianceFlagsCount = evidence.filter((e) => e.sentiment === 'negative').length;
    const regulatoryScore = computeRegulatoryScore({
      ratingTier: 'Unrated',
      ratingOutlook: null,
      nrbMetrics: stmtDisclosures.nrbMetrics,
      niaMetrics: stmtDisclosures.niaMetrics,
      coveredAgencies,
      complianceFlagsCount,
      evidenceCount: evidence.length,
    });

    const headlineParts: string[] = [];
    if (stmtDisclosures.nrbMetrics?.carPct !== null && stmtDisclosures.nrbMetrics?.carPct !== undefined) {
      headlineParts.push(`NRB CAR ${stmtDisclosures.nrbMetrics.carPct.toFixed(1)}%`);
    }
    if (stmtDisclosures.nrbMetrics?.nplPct !== null && stmtDisclosures.nrbMetrics?.nplPct !== undefined) {
      headlineParts.push(`NPL ${stmtDisclosures.nrbMetrics.nplPct.toFixed(2)}%`);
    }
    if (stmtDisclosures.niaMetrics?.solvencyRatio !== null && stmtDisclosures.niaMetrics?.solvencyRatio !== undefined) {
      headlineParts.push(`NIA Solvency ${stmtDisclosures.niaMetrics.solvencyRatio.toFixed(2)}x`);
    }

    return {
      symbol: sym,
      companyName: detail.summary.companyName,
      sector: detail.summary.sector,
      sectorGroup: detail.summary.sectorGroup,
      applicableAgencies,
      coveredAgencies,
      ratingGrade: null,
      ratingAgency: null,
      ratingOutlook: null,
      ratingTier: 'Unrated',
      nrbMetrics: stmtDisclosures.nrbMetrics,
      niaMetrics: stmtDisclosures.niaMetrics,
      regulatoryScore,
      complianceFlagsCount,
      headline:
        headlineParts.length > 0
          ? headlineParts.join(' · ')
          : 'Awaiting live ICRA/CARE/SEBON/NEPSE/CDSC agency scan',
      evidence,
      lastFetchedAt: new Date().toISOString(),
      sourcesChecked: [],
    };
  }

  public async batchHarvestCohort(params: {
    details: CompanyFundamentalDetailResponse[];
    forceRefresh?: boolean;
    useGemini?: boolean;
  }): Promise<CompanyRegulatoryProfile[]> {
    const out: CompanyRegulatoryProfile[] = [];
    for (const detail of params.details) {
      const profile = await this.fetchCompanyRegulatoryProfile({
        detail,
        forceRefresh: params.forceRefresh,
        useGemini: params.useGemini,
      });
      out.push(profile);
    }
    return out;
  }
}
