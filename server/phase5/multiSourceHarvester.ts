import * as cheerio from 'cheerio';
import net from 'net';
import {
  scrapeCompanyFinancials,
} from '../financialScraper.ts';
import type { CompanyIntelService } from '../fundamental/companyIntelService.ts';
import {
  FundamentalVault,
  normalizeShareSansarSnapshot,
} from '../fundamental/fundamentalVault.ts';
import { parseNepalPeriodLabel } from '../fundamental/nepalCalendar.ts';
import type { RegulatoryKnowledgeBase } from '../fundamental/regulatoryKnowledgeBase.ts';
import type { MarketStore } from '../marketStore.ts';
import type {
  Phase5CollectionRun,
  Phase5CorporateActionRecord,
  Phase5DocumentCategory,
  Phase5FinancialStatement,
  Phase5SourcePortal,
} from '../../src/types/phase5.ts';
import {
  Phase5ArchiveStore,
  sha256Text,
} from './archiveStore.ts';
import { Phase5EntityResolver } from './entityResolver.ts';

const ALLOWED_PHASE5_HOSTS = new Set([
  'nepsealpha.com',
  'www.nepsealpha.com',
  'sharesansar.com',
  'www.sharesansar.com',
  'merolagani.com',
  'www.merolagani.com',
  'nepalstock.com.np',
  'www.nepalstock.com.np',
  'cdsc.com.np',
  'www.cdsc.com.np',
  'sebon.gov.np',
  'www.sebon.gov.np',
]);

const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

function isPrivateOrLocalIp(host: string): boolean {
  const lower = host.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  if (net.isIPv4(lower)) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  return false;
}

export function validateAllowedPhase5Url(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLocalIp(host) || !ALLOWED_PHASE5_HOSTS.has(host)) {
    throw new Error(`Blocked host outside NEPSE portal allowlist: ${host}`);
  }
  return parsed.toString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseLooseNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  let cleaned = raw.replace(/,/g, '').replace(/%/g, '').replace(/Rs\.?/gi, '').replace(/NPR/gi, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === '--' || /^n\/?a$/i.test(cleaned)) {
    return null;
  }
  if (/^\(\d+(?:\.\d+)?\)$/.test(cleaned)) {
    cleaned = `-${cleaned.slice(1, -1)}`;
  }
  const m = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function normalizeAdDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const iso = raw.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (iso) {
    const y = Number(iso[1]);
    if (y >= 2000 && y <= 2045) {
      return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    }
  }
  const d = new Date(raw.trim());
  if (!Number.isNaN(d.getTime()) && d.getUTCFullYear() >= 2000 && d.getUTCFullYear() <= 2045) {
    return d.toISOString().slice(0, 10);
  }
  return null;
}

export interface ParsedPortalDiscoveredLink {
  title: string;
  url: string;
  publishedDateAd: string | null;
  category: Phase5DocumentCategory;
  excerpt: string;
  detectedCompanyName: string | null;
  symbolHint: string | null;
}

export interface ParsedMeroLaganiCompanyPage {
  symbol: string;
  companyName: string | null;
  sector: string | null;
  ltp: number | null;
  eps: number | null;
  peRatio: number | null;
  pbRatio: number | null;
  bvps: number | null;
  roePct: number | null;
  sharesOutstanding: number | null;
  paidUpCapitalNpr: number | null;
  statementScope: 'Standalone' | 'Consolidated' | 'Unknown';
  periodLabel: string | null;
  financialRows: Array<{
    fiscalYear: string;
    quarter: Phase5FinancialStatement['quarter'];
    periodLabel: string;
    periodBasis: Phase5FinancialStatement['periodBasis'];
    metrics: Record<string, number | null>;
  }>;
  dividends: Array<{
    fiscalYear: string | null;
    bonusPct: number | null;
    cashPct: number | null;
    headline: string;
  }>;
  newsLinks: ParsedPortalDiscoveredLink[];
  attachmentUrls: string[];
}

export function parseMeroLaganiCompanyHtml(html: string, symbol: string): ParsedMeroLaganiCompanyPage {
  const $ = cheerio.load(html);
  const companyName =
    $('#ctl00_ContentPlaceHolder1_CompanyDetail1_lblCompanyName').text().trim() ||
    $('h1, .company-name').first().text().trim() ||
    null;

  const kv = new Map<string, string>();
  $('table tr').each((_, tr) => {
    const cells = $(tr).find('th, td');
    if (cells.length >= 2) {
      const k = $(cells[0]).text().replace(/\s+/g, ' ').trim().toLowerCase();
      const v = $(cells[1]).text().replace(/\s+/g, ' ').trim();
      if (k && v && k.length <= 90) {
        kv.set(k, v);
      }
    }
  });

  const pickKv = (patterns: RegExp[]): number | null => {
    for (const [k, v] of kv.entries()) {
      if (patterns.some((p) => p.test(k))) {
        const num = parseLooseNumber(v);
        if (num !== null) return num;
      }
    }
    return null;
  };
  const pickKvText = (patterns: RegExp[]): string | null => {
    for (const [k, v] of kv.entries()) {
      if (patterns.some((p) => p.test(k))) return v;
    }
    return null;
  };

  const fullText = $('body').text().replace(/\s+/g, ' ');
  const statementScope: ParsedMeroLaganiCompanyPage['statementScope'] = /consolidated/i.test(fullText)
    ? 'Consolidated'
    : /standalone/i.test(fullText)
      ? 'Standalone'
      : 'Unknown';

  const eps = pickKv([/\beps\b/, /earning per share/]);
  const bvps = pickKv([/book value/, /\bbvps\b/]);
  const peRatio = pickKv([/\bp\/?e\b/, /price.*earning/]);
  const pbRatio = pickKv([/\bp\/?b\b/, /price.*book/]);
  const roePct = pickKv([/\broe\b/, /return on equity/]);
  const ltp = pickKv([/market price/, /\bltp\b/, /last traded/]);
  const sharesOutstanding = pickKv([/shares outstanding/, /listed shares/]);
  const paidUpCapitalNpr = pickKv([/paid\s*up\s*capital/]);
  const sector = pickKvText([/^sector$/i, /sector/]);

  // Look for period-labeled financial report tables (multi-column headers with Q1..Q4 / Annual / FY)
  const financialRows: ParsedMeroLaganiCompanyPage['financialRows'] = [];
  const dividends: ParsedMeroLaganiCompanyPage['dividends'] = [];

  $('table').each((_, tbl) => {
    const headers = $(tbl)
      .find('thead th, tr:first-child th')
      .map((__, th) => $(th).text().replace(/\s+/g, ' ').trim())
      .get();
    if (headers.length < 2) return;

    const headerLower = headers.join(' | ').toLowerCase();
    // Dividend history table
    if (headerLower.includes('bonus') && (headerLower.includes('cash') || headerLower.includes('fiscal'))) {
      $(tbl)
        .find('tbody tr, tr:not(:first-child)')
        .each((__, tr) => {
          const cols = $(tr)
            .find('td')
            .map((___, td) => $(td).text().replace(/\s+/g, ' ').trim())
            .get();
          if (cols.length < 2) return;
          const fyIdx = headers.findIndex((h) => /fiscal|fy|year/i.test(h));
          const bonusIdx = headers.findIndex((h) => /bonus/i.test(h));
          const cashIdx = headers.findIndex((h) => /cash/i.test(h));
          const fy = fyIdx >= 0 ? cols[fyIdx] : cols[0];
          const bonusPct = bonusIdx >= 0 ? parseLooseNumber(cols[bonusIdx]) : null;
          const cashPct = cashIdx >= 0 ? parseLooseNumber(cols[cashIdx]) : null;
          if (bonusPct !== null || cashPct !== null) {
            dividends.push({
              fiscalYear: fy || null,
              bonusPct,
              cashPct,
              headline: `MeroLagani Dividend ${fy || ''}: Bonus ${bonusPct ?? 0}% + Cash ${cashPct ?? 0}%`.trim(),
            });
          }
        });
      return;
    }

    // Period table detection
    const periodCols: Array<{ idx: number; label: string; fiscalYear: string; quarter: Phase5FinancialStatement['quarter'] }> = [];
    headers.forEach((h, idx) => {
      if (idx === 0) return;
      const parsed = parseNepalPeriodLabel(h);
      if (parsed) {
        periodCols.push({
          idx,
          label: h,
          fiscalYear: parsed.fiscalYear,
          quarter: parsed.quarter,
        });
      }
    });

    if (periodCols.length > 0) {
      const perColMetrics = new Map<number, Record<string, number | null>>();
      for (const pc of periodCols) {
        perColMetrics.set(pc.idx, {});
      }
      $(tbl)
        .find('tbody tr, tr:not(:first-child)')
        .each((__, tr) => {
          const cols = $(tr)
            .find('td, th')
            .map((___, c) => $(c).text().replace(/\s+/g, ' ').trim())
            .get();
          if (cols.length < 2) return;
          const label = cols[0].toLowerCase();
          let metricKey: string | null = null;
          if (/\beps\b|earning per share/i.test(label)) metricKey = 'eps';
          else if (/net profit|profit after tax/i.test(label)) metricKey = 'netProfit';
          else if (/operating profit/i.test(label)) metricKey = 'operatingProfit';
          else if (/revenue|interest income|total income|net premium/i.test(label)) metricKey = 'revenue';
          else if (/book value|\bbvps\b/i.test(label)) metricKey = 'bvps';
          else if (/\broe\b|return on equity/i.test(label)) metricKey = 'roePct';
          else if (/\bnpl\b|non.?performing/i.test(label)) metricKey = 'nplPct';
          else if (/\bcar\b|capital adequacy/i.test(label)) metricKey = 'carPct';
          else if (/paid\s*up/i.test(label)) metricKey = 'shareCapital';
          else if (/reserve/i.test(label)) metricKey = 'reserves';

          if (!metricKey) return;
          for (const pc of periodCols) {
            const val = parseLooseNumber(cols[pc.idx]);
            // IMPORTANT: keep null when unavailable, never coerce missing to 0
            perColMetrics.get(pc.idx)![metricKey] = val;
          }
        });

      for (const pc of periodCols) {
        const m = perColMetrics.get(pc.idx)!;
        if (Object.values(m).some((v) => v !== null)) {
          const isYtd = /till|ytd|cumulative/i.test(pc.label);
          financialRows.push({
            fiscalYear: pc.fiscalYear,
            quarter: pc.quarter,
            periodLabel: pc.label,
            periodBasis: pc.quarter === 'Annual' ? 'Annual' : isYtd ? 'Cumulative YTD' : 'Standalone Quarter',
            metrics: m,
          });
        }
      }
    }
  });

  const newsLinks: ParsedPortalDiscoveredLink[] = [];
  const attachmentUrls: string[] = [];
  const seenUrls = new Set<string>();

  $('a[href]').each((_, a) => {
    const href = ($(a).attr('href') || '').trim();
    const text = $(a).text().replace(/\s+/g, ' ').trim();
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
    let abs: string;
    try {
      abs = new URL(href, 'https://merolagani.com/').toString();
      validateAllowedPhase5Url(abs);
    } catch {
      return;
    }
    if (seenUrls.has(abs)) return;
    seenUrls.add(abs);

    if (/\.(pdf|xlsx?|csv)(?:$|\?)/i.test(abs)) {
      attachmentUrls.push(abs);
      return;
    }
    if (/NewsDetail|AnnouncementDetail|CompanyDetail/i.test(abs) && text.length >= 12) {
      const parentText = $(a).closest('tr, li, div').text().replace(/\s+/g, ' ').trim();
      const lower = `${text} ${abs}`.toLowerCase();
      const cat: Phase5DocumentCategory = /dividend|bonus/i.test(lower)
        ? 'dividend'
        : /agm|sgm/i.test(lower)
          ? 'agm'
          : /right|ipo|fpo/i.test(lower)
            ? 'ipo_fpo'
            : /announcement/i.test(lower)
              ? 'announcement'
              : 'news';
      newsLinks.push({
        title: text,
        url: abs,
        publishedDateAd: normalizeAdDate(parentText),
        category: cat,
        excerpt: parentText.slice(0, 400),
        detectedCompanyName: companyName,
        symbolHint: symbol.toUpperCase(),
      });
    }
  });

  return {
    symbol: symbol.toUpperCase(),
    companyName,
    sector,
    ltp,
    eps,
    peRatio,
    pbRatio,
    bvps,
    roePct,
    sharesOutstanding,
    paidUpCapitalNpr,
    statementScope,
    periodLabel: financialRows[0]?.periodLabel || null,
    financialRows,
    dividends,
    newsLinks,
    attachmentUrls,
  };
}

export function parseShareSansarCategoryListHtml(
  html: string,
  baseUrl: string,
  portal: Phase5SourcePortal = 'sharesansar'
): {
  items: ParsedPortalDiscoveredLink[];
  hasNextPage: boolean;
  nextPageUrl: string | null;
} {
  const $ = cheerio.load(html);
  const items: ParsedPortalDiscoveredLink[] = [];
  const seen = new Set<string>();

  $('a[href]').each((_, a) => {
    const href = ($(a).attr('href') || '').trim();
    const title = $(a).text().replace(/\s+/g, ' ').trim();
    if (!href || href.startsWith('#') || title.length < 15) return;
    let abs: string;
    try {
      const parsedUrl = new URL(href, baseUrl);
      if (parsedUrl.hash) return;
      abs = parsedUrl.toString();
      validateAllowedPhase5Url(abs);
    } catch {
      return;
    }
    if (seen.has(abs)) return;
    if (!/\/(newsdetail|announcement|agm|dividend|ipo|fpo|right-share|debenture|company)/i.test(abs)) {
      return;
    }
    if (/page=\d+|login|register/i.test(abs)) return;
    seen.add(abs);

    const rowEl = $(a).closest('tr');
    const rowCompanyHref = rowEl.length ? (rowEl.find('a[href*="/company/"]').first().attr('href') || '') : '';
    const companyHrefMatch = (abs.includes('/company/') ? abs : rowCompanyHref).match(/\/company\/([A-Za-z0-9._-]{2,20})/i);
    const contextText = $(a).closest('tr, article, li, .featured-news-list, div').text().replace(/\s+/g, ' ').trim();
    const lower = `${title} ${abs}`.toLowerCase();
    const category: Phase5DocumentCategory = /annual\s+report|audit/i.test(lower)
      ? 'annual_report'
      : /q[1-4]|quarterly|financial\s+statement|unaudited/i.test(lower)
        ? 'quarterly_report'
        : /dividend|bonus/i.test(lower)
          ? 'dividend'
          : /\bagm\b|\bsgm\b|annual\s+general\s+meeting/i.test(lower)
            ? 'agm'
            : /right\s*share|book\s*clos/i.test(lower)
              ? 'corporate_action'
              : /\bipo\b|\bfpo\b|debenture|bond/i.test(lower)
                ? 'ipo_fpo'
                : /announcement/i.test(lower)
                  ? 'announcement'
                  : 'news';

    const tickerParen = title.match(/\(([A-Z][A-Z0-9]{1,12})\)/);
    items.push({
      title,
      url: abs,
      publishedDateAd: normalizeAdDate(contextText),
      category,
      excerpt: contextText.slice(0, 450),
      detectedCompanyName: null,
      symbolHint: tickerParen ? tickerParen[1] : companyHrefMatch ? companyHrefMatch[1].toUpperCase() : null,
    });
  });

  const nextAnchor = $('a[rel="next"], li.next a, a:contains("Next"), a:contains("›")').first();
  let nextPageUrl: string | null = null;
  if (nextAnchor.length) {
    const nextHref = (nextAnchor.attr('href') || '').trim();
    if (nextHref) {
      try {
        nextPageUrl = validateAllowedPhase5Url(new URL(nextHref, baseUrl).toString());
      } catch {
        nextPageUrl = null;
      }
    }
  }

  // Filter out self-links from other portals if mismatched
  const portalItems = items.filter((it) => {
    try {
      const h = new URL(it.url).hostname.toLowerCase();
      return h.includes(portal);
    } catch {
      return false;
    }
  });

  return {
    items: portalItems,
    hasNextPage: Boolean(nextPageUrl),
    nextPageUrl,
  };
}

export interface HarvestRunOptions {
  mode: 'backfill' | 'incremental' | 'targeted' | 'retry_failed';
  trigger: Phase5CollectionRun['trigger'];
  sources?: Phase5SourcePortal[];
  symbols?: string[];
  maxCompanies?: number;
  maxPagesPerSection?: number;
  downloadAttachments?: boolean;
  rateLimitMs?: number;
  maxRetries?: number;
  force?: boolean;
}

export class Phase5MultiSourceHarvester {
  private readonly archive: Phase5ArchiveStore;
  private readonly resolver: Phase5EntityResolver;
  private running = false;

  constructor(archive: Phase5ArchiveStore, resolver: Phase5EntityResolver) {
    this.archive = archive;
    this.resolver = resolver;
  }

  public isRunning(): boolean {
    return this.running;
  }

  private async politeFetch(
    rawUrl: string,
    opts: { maxRetries?: number; timeoutMs?: number; rateLimitMs?: number } = {}
  ): Promise<{ ok: boolean; status: number; text: string; buffer: Buffer | null; contentType: string; error?: string }> {
    const url = validateAllowedPhase5Url(rawUrl);
    const maxRetries = opts.maxRetries ?? 2;
    const timeoutMs = opts.timeoutMs ?? 12000;
    const rateLimitMs = opts.rateLimitMs ?? 350;

    let lastStatus = 0;
    let lastError = 'Unknown network error';

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        const backoff = Math.min(8000, Math.pow(2, attempt) * 750);
        await sleep(backoff);
      } else if (rateLimitMs > 0) {
        await sleep(rateLimitMs);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          signal: controller.signal,
        });
        clearTimeout(timer);
        lastStatus = res.status;

        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!res.ok) {
          lastError = `HTTP ${res.status}`;
          if (res.status === 404 || res.status === 410) {
            return { ok: false, status: res.status, text: '', buffer: null, contentType: ct, error: lastError };
          }
          if (res.status === 403 && /cloudflare|just a moment/i.test(await res.text().catch(() => ''))) {
            return {
              ok: false,
              status: 403,
              text: '',
              buffer: null,
              contentType: ct,
              error: 'Cloudflare / anti-bot challenge blocked direct access',
            };
          }
          continue;
        }

        if (ct.includes('pdf') || ct.includes('octet-stream')) {
          const arr = new Uint8Array(await res.arrayBuffer());
          return { ok: true, status: res.status, text: '', buffer: Buffer.from(arr), contentType: ct };
        }
        const text = await res.text();
        if (/just a moment|cf-browser-verification/i.test(text)) {
          return {
            ok: false,
            status: 403,
            text: '',
            buffer: null,
            contentType: ct,
            error: 'Cloudflare browser verification challenge encountered',
          };
        }
        return { ok: true, status: res.status, text, buffer: null, contentType: ct };
      } catch (err) {
        clearTimeout(timer);
        lastError = err instanceof Error ? err.message : 'Fetch error';
      }
    }

    return { ok: false, status: lastStatus, text: '', buffer: null, contentType: '', error: lastError };
  }

  private async ingestDiscoveredLinks(
    portal: Phase5SourcePortal,
    links: ParsedPortalDiscoveredLink[],
    run: Phase5CollectionRun
  ): Promise<{ archived: number; updated: number; unchanged: number; unmatched: number }> {
    let archived = 0;
    let updated = 0;
    let unchanged = 0;
    let unmatched = 0;

    for (const link of links) {
      run.documentsDiscovered++;
      const res = this.resolver.resolve({
        symbolHint: link.symbolHint,
        companyNameHint: link.detectedCompanyName,
        title: link.title,
        bodyText: link.excerpt,
        isFinancialStatement:
          link.category === 'financial_statement' ||
          link.category === 'annual_report' ||
          link.category === 'quarterly_report',
      });

      if (!res.matchedSymbol) {
        this.archive.enqueueUnmatched({
          sourcePortal: portal,
          category: link.category,
          sourceUrl: link.url,
          title: link.title,
          detectedCompanyName: link.detectedCompanyName,
          candidateSymbols: res.candidates,
          reason: res.reason,
          publishedDateAd: link.publishedDateAd,
          excerpt: link.excerpt,
        });
        unmatched++;
        run.unmatchedQueued++;
        continue;
      }

      const docRes = this.archive.upsertSourceDocumentWithVersioning({
        sourcePortal: portal,
        category: link.category,
        symbol: res.matchedSymbol,
        companyName: res.companyName,
        matchConfidence: res.confidence,
        matchStatus: 'matched',
        sourceUrl: link.url,
        title: link.title,
        publishedDateAd: link.publishedDateAd,
        rawContent: JSON.stringify(link),
        rawExtension: 'json',
        extractedText: `${link.title}\n${link.excerpt}`,
      });

      if (docRes.outcome === 'inserted') archived++;
      else if (docRes.outcome === 'updated_version') updated++;
      else unchanged++;

      const lower = link.title.toLowerCase();
      const bias: 'Positive' | 'Negative' | 'Neutral' | 'Mixed' = /profit\s+jump|surge|bonus|dividend|approved|commission|cod/i.test(lower)
        ? 'Positive'
        : /loss|decline|penalty|default|delay|suspend|fine/i.test(lower)
          ? 'Negative'
          : 'Neutral';

      this.archive.upsertNewsItem({
        docId: docRes.doc.docId,
        symbol: res.matchedSymbol,
        sourcePortal: portal,
        category: link.category,
        title: link.title,
        publishedDateAd: link.publishedDateAd,
        sourceUrl: link.url,
        summary: link.excerpt || link.title,
        provenance: link.category === 'announcement' ? 'Company Statement' : 'Third-Party Reporting',
        importanceScore:
          link.category === 'annual_report' || link.category === 'quarterly_report'
            ? 85
            : link.category === 'dividend' || link.category === 'agm' || link.category === 'ipo_fpo'
              ? 80
              : 60,
        sentimentBias: bias,
        tags: [link.category, portal],
        attachmentUrls: [],
        contentHash: docRes.doc.contentHash,
      });
    }

    return { archived, updated, unchanged, unmatched };
  }

  public async runHarvest(params: {
    store: MarketStore;
    vault: FundamentalVault;
    kb?: RegulatoryKnowledgeBase | null;
    companyIntel?: CompanyIntelService | null;
    options: HarvestRunOptions;
  }): Promise<Phase5CollectionRun> {
    if (this.running) {
      throw new Error('A Phase 5 collection run is already active.');
    }

    this.running = true;
    const { store, vault, kb, companyIntel, options } = params;
    const sources: Phase5SourcePortal[] =
      options.sources && options.sources.length > 0
        ? options.sources
        : ['sharesansar', 'merolagani', 'nepsealpha'];

    this.archive.init();
    this.resolver.refreshCatalog(store, vault);

    const run = this.archive.startCollectionRun(options.mode, options.trigger, sources);

    try {
      // Determine target symbols
      const catalog = this.resolver.getCatalog();
      const requestedSymbols =
        options.symbols && options.symbols.length > 0
          ? options.symbols.map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z0-9._-]{1,20}$/.test(s))
          : catalog
              .map((c) => c.symbol)
              .slice(0, options.maxCompanies ?? (options.mode === 'backfill' ? 25 : 10));

      const maxPages = options.maxPagesPerSection ?? (options.mode === 'backfill' ? 6 : 2);
      const rateLimitMs = options.rateLimitMs ?? 300;
      const maxRetries = options.maxRetries ?? 1;

      // 1. Always re-sync existing repository intelligence first so archive stays complete
      this.archive.hydrateFromExistingRepository({
        store,
        vault,
        kb,
        getCompanyIntel: companyIntel ? (sym) => companyIntel.getArchivedCompanyIntel(sym) : undefined,
      });

      // 2. Source 1: ShareSansar (Category pagination + existing CompanyIntel/FinancialScraper)
      if (sources.includes('sharesansar')) {
        let ssDiscovered = 0;
        let ssArchived = 0;
        let ssUpdated = 0;
        let ssFailures = 0;
        let ssLastError: string | null = null;
        try {
          const sections: Array<{ name: string; url: string }> = [
            { name: 'news', url: 'https://www.sharesansar.com/category/latest' },
            { name: 'announcements', url: 'https://www.sharesansar.com/category/announcement' },
            { name: 'agm', url: 'https://www.sharesansar.com/agm-list' },
            { name: 'dividend', url: 'https://www.sharesansar.com/proposed-dividend' },
          ];

          for (const sec of sections) {
            const cursor = options.mode === 'backfill' ? this.archive.getCursor('sharesansar', sec.name) : { lastPage: 0, lastUrl: null, completed: false };
            let nextUrl: string | null = cursor.lastUrl || sec.url;
            let pagesDone = 0;

            while (nextUrl && pagesDone < maxPages) {
              const resp = await this.politeFetch(nextUrl, { rateLimitMs, maxRetries });
              if (!resp.ok) {
                ssFailures++;
                ssLastError = resp.error || `HTTP ${resp.status}`;
                break;
              }

              const parsed = parseShareSansarCategoryListHtml(resp.text, nextUrl, 'sharesansar');
              ssDiscovered += parsed.items.length;
              const ingested = await this.ingestDiscoveredLinks('sharesansar', parsed.items, run);
              ssArchived += ingested.archived;
              ssUpdated += ingested.updated;
              run.documentsArchived += ingested.archived;
              run.documentsUpdated += ingested.updated;
              run.documentsSkippedUnchanged += ingested.unchanged;

              pagesDone++;
              const nextPageNum = cursor.lastPage + pagesDone;
              this.archive.saveCursor(
                'sharesansar',
                sec.name,
                nextPageNum,
                parsed.nextPageUrl,
                !parsed.hasNextPage
              );
              nextUrl = parsed.nextPageUrl;
            }
          }

          // Targeted / Incremental company financial & profile deep pulls via existing scrapers
          for (const sym of requestedSymbols) {
            try {
              if (companyIntel && kb) {
                await companyIntel.scrapeArchiveAndDistillSymbol({
                  symbol: sym,
                  store,
                  vault,
                  kb,
                  force: Boolean(options.force),
                  includeQuarterlyFinancials: true,
                  skipNepseAlpha: !sources.includes('nepsealpha'),
                });
              } else {
                const snap = await scrapeCompanyFinancials(this.archive.dataDir, sym);
                const records = normalizeShareSansarSnapshot(snap);
                for (const rec of records) {
                  vault.upsertStatementRecord(rec, [
                    {
                      title: `ShareSansar ${sym}`,
                      uri: snap.sourceUrl,
                      category: 'Financial Report',
                    },
                  ]);
                }
                const ledger = vault.getCompanyLedger(sym);
                if (ledger) {
                  this.archive.syncLedgerToArchive(ledger);
                }
              }
              ssDiscovered++;
            } catch (err) {
              ssFailures++;
              ssLastError = err instanceof Error ? err.message : `ShareSansar symbol ${sym} error`;
            }
          }

          if (companyIntel && requestedSymbols.length > 0) {
            const ssHydrated = this.archive.hydrateFromExistingRepository({
              store,
              vault,
              kb,
              getCompanyIntel: (sym) => companyIntel.getArchivedCompanyIntel(sym),
            });
            ssArchived += ssHydrated.newsSynced + ssHydrated.actionsSynced;
          }

          this.archive.updateSourceHealth({
            sourcePortal: 'sharesansar',
            success: ssFailures === 0 || ssDiscovered > 0,
            status: ssFailures > 0 && ssDiscovered === 0 ? 'Degraded' : 'Healthy',
            error: ssLastError,
          });
          run.sourceStats.sharesansar = {
            status: ssFailures > 0 ? (ssDiscovered > 0 ? 'partial' : 'error') : 'ok',
            discovered: ssDiscovered,
            archived: ssArchived,
            updated: ssUpdated,
            failures: ssFailures,
            errorMessage: ssLastError,
          };
        } catch (err) {
          ssFailures++;
          const msg = err instanceof Error ? err.message : 'ShareSansar collector failed';
          this.archive.updateSourceHealth({ sourcePortal: 'sharesansar', success: false, error: msg });
          run.sourceStats.sharesansar = {
            status: 'error',
            discovered: ssDiscovered,
            archived: ssArchived,
            updated: ssUpdated,
            failures: ssFailures,
            errorMessage: msg,
          };
        }
        run.failuresCount += ssFailures;
      }

      // 3. Source 2: MeroLagani (Company profiles, tables, dividends, news, announcements)
      if (sources.includes('merolagani')) {
        let mlDiscovered = 0;
        let mlArchived = 0;
        let mlUpdated = 0;
        let mlFailures = 0;
        let mlLastError: string | null = null;

        try {
          const listSections = [
            { name: 'news', url: 'https://merolagani.com/NewsList.aspx' },
            { name: 'announcements', url: 'https://merolagani.com/AnnouncementList.aspx' },
            { name: 'ipo', url: 'https://merolagani.com/Ipo.aspx?type=upcoming' },
          ];
          for (const sec of listSections) {
            const resp = await this.politeFetch(sec.url, { rateLimitMs, maxRetries });
            if (!resp.ok) {
              mlFailures++;
              mlLastError = resp.error || `HTTP ${resp.status}`;
              continue;
            }
            const parsed = parseShareSansarCategoryListHtml(resp.text, sec.url, 'merolagani');
            mlDiscovered += parsed.items.length;
            const ingested = await this.ingestDiscoveredLinks('merolagani', parsed.items, run);
            mlArchived += ingested.archived;
            mlUpdated += ingested.updated;
            run.documentsArchived += ingested.archived;
            run.documentsUpdated += ingested.updated;
            run.documentsSkippedUnchanged += ingested.unchanged;
          }

          for (const sym of requestedSymbols) {
            const url = `https://merolagani.com/CompanyDetail.aspx?symbol=${encodeURIComponent(sym)}`;
            const resp = await this.politeFetch(url, { rateLimitMs, maxRetries });
            if (!resp.ok) {
              mlFailures++;
              mlLastError = resp.error || `HTTP ${resp.status}`;
              continue;
            }
            mlDiscovered++;
            const parsed = parseMeroLaganiCompanyHtml(resp.text, sym);
            const docRes = this.archive.upsertSourceDocumentWithVersioning({
              sourcePortal: 'merolagani',
              category: 'company_profile',
              symbol: sym,
              companyName: parsed.companyName || sym,
              matchConfidence: 1.0,
              matchStatus: 'matched',
              sourceUrl: url,
              title: `${parsed.companyName || sym} (${sym}) — MeroLagani Profile & Financials`,
              publishedDateAd: new Date().toISOString().slice(0, 10),
              rawContent: resp.text,
              rawExtension: 'html',
              extractedText: `Company: ${parsed.companyName || sym} | Scope: ${parsed.statementScope} | EPS: ${parsed.eps ?? 'N/A'} | BVPS: ${parsed.bvps ?? 'N/A'} | ROE: ${parsed.roePct ?? 'N/A'}%`,
              extractedTablesJson: {
                financialRows: parsed.financialRows,
                dividends: parsed.dividends,
              },
              attachmentUrls: parsed.attachmentUrls,
            });
            if (docRes.outcome === 'inserted') {
              mlArchived++;
              run.documentsArchived++;
            } else if (docRes.outcome === 'updated_version') {
              mlUpdated++;
              run.documentsUpdated++;
            } else {
              run.documentsSkippedUnchanged++;
            }

            for (const fRow of parsed.financialRows) {
              this.archive.upsertFinancialStatement({
                symbol: sym,
                sourcePortal: 'merolagani',
                fiscalYear: fRow.fiscalYear,
                quarter: fRow.quarter,
                periodLabel: fRow.periodLabel,
                statementScope: parsed.statementScope,
                periodBasis: fRow.periodBasis,
                extractionMethod: 'Reported',
                restated: false,
                publicationDate: new Date().toISOString().slice(0, 10),
                sourceUrl: url,
                contentHash: sha256Text(JSON.stringify(fRow)),
                metricsJson: fRow.metrics,
                notes: [`Extracted from MeroLagani CompanyDetail (${parsed.statementScope})`],
              });
            }

            for (const div of parsed.dividends) {
              const act: Omit<Phase5CorporateActionRecord, 'actionId' | 'recordedAt'> = {
                symbol: sym,
                sourcePortal: 'merolagani',
                actionType: (div.bonusPct ?? 0) > 0 && !(div.cashPct ?? 0) ? 'Bonus Share' : 'Dividend',
                fiscalYear: div.fiscalYear,
                announcedDateAd: null,
                bookClosureDateAd: null,
                meetingDateAd: null,
                bonusPct: div.bonusPct,
                cashPct: div.cashPct,
                rightRatioPct: null,
                issueUnits: null,
                headline: div.headline,
                sourceUrl: url,
                provenance: 'Confirmed Fact',
                contentHash: sha256Text(JSON.stringify(div)),
              };
              this.archive.upsertCorporateAction(act);
            }

            const ingestedLinks = await this.ingestDiscoveredLinks('merolagani', parsed.newsLinks, run);
            mlArchived += ingestedLinks.archived;
            mlUpdated += ingestedLinks.updated;
            run.documentsArchived += ingestedLinks.archived;
            run.documentsUpdated += ingestedLinks.updated;
            run.documentsSkippedUnchanged += ingestedLinks.unchanged;
          }

          this.archive.updateSourceHealth({
            sourcePortal: 'merolagani',
            success: mlFailures === 0 || mlDiscovered > 0,
            status: mlFailures > 0 && mlDiscovered === 0 ? 'Degraded' : 'Healthy',
            error: mlLastError,
          });
          run.sourceStats.merolagani = {
            status: mlFailures > 0 ? (mlDiscovered > 0 ? 'partial' : 'error') : 'ok',
            discovered: mlDiscovered,
            archived: mlArchived,
            updated: mlUpdated,
            failures: mlFailures,
            errorMessage: mlLastError,
          };
        } catch (err) {
          mlFailures++;
          const msg = err instanceof Error ? err.message : 'MeroLagani collector failed';
          this.archive.updateSourceHealth({ sourcePortal: 'merolagani', success: false, error: msg });
          run.sourceStats.merolagani = {
            status: 'error',
            discovered: mlDiscovered,
            archived: mlArchived,
            updated: mlUpdated,
            failures: mlFailures,
            errorMessage: msg,
          };
        }
        run.failuresCount += mlFailures;
      }

      // 4. Source 3: NepseAlpha (Company pages + archived CompanyIntel hydration + announcements)
      if (sources.includes('nepsealpha')) {
        let naDiscovered = 0;
        let naArchived = 0;
        let naUpdated = 0;
        let naFailures = 0;
        let naLastError: string | null = null;
        let naBlocked = false;

        try {
          for (const sym of requestedSymbols) {
            const url = `https://www.nepsealpha.com/stocks/${encodeURIComponent(sym)}/info`;
            const resp = await this.politeFetch(url, { rateLimitMs, maxRetries });
            if (!resp.ok) {
              naFailures++;
              naLastError = resp.error || `HTTP ${resp.status}`;
              if (resp.status === 403) naBlocked = true;
              continue;
            }
            naDiscovered++;
            const $ = cheerio.load(resp.text);
            const title = $('title').text().trim() || `${sym} — NepseAlpha`;
            const textBody = $('body').text().replace(/\s+/g, ' ').trim().slice(0, 12000);
            const docRes = this.archive.upsertSourceDocumentWithVersioning({
              sourcePortal: 'nepsealpha',
              category: 'company_profile',
              symbol: sym,
              companyName: sym,
              matchConfidence: 1.0,
              matchStatus: 'matched',
              sourceUrl: url,
              title,
              publishedDateAd: new Date().toISOString().slice(0, 10),
              rawContent: resp.text,
              rawExtension: 'html',
              extractedText: textBody,
            });
            if (docRes.outcome === 'inserted') {
              naArchived++;
              run.documentsArchived++;
            } else if (docRes.outcome === 'updated_version') {
              naUpdated++;
              run.documentsUpdated++;
            } else {
              run.documentsSkippedUnchanged++;
            }
          }

          // Re-sync existing NepseAlpha JSON snapshots already bypassed via Jina/hybrid
          const postHydrate = this.archive.hydrateFromExistingRepository({
            store,
            vault,
            kb,
            getCompanyIntel: companyIntel ? (sym) => companyIntel.getArchivedCompanyIntel(sym) : undefined,
          });
          naDiscovered += postHydrate.newsSynced;

          this.archive.updateSourceHealth({
            sourcePortal: 'nepsealpha',
            success: !naBlocked && (naFailures === 0 || naDiscovered > 0),
            status: naBlocked ? 'Blocked' : naFailures > 0 && naDiscovered === 0 ? 'Degraded' : 'Healthy',
            httpStatus: naBlocked ? 403 : 200,
            error: naLastError,
          });
          run.sourceStats.nepsealpha = {
            status: naBlocked ? 'blocked' : naFailures > 0 ? 'partial' : 'ok',
            discovered: naDiscovered,
            archived: naArchived,
            updated: naUpdated,
            failures: naFailures,
            errorMessage: naLastError,
          };
        } catch (err) {
          naFailures++;
          const msg = err instanceof Error ? err.message : 'NepseAlpha collector failed';
          this.archive.updateSourceHealth({ sourcePortal: 'nepsealpha', success: false, error: msg });
          run.sourceStats.nepsealpha = {
            status: 'error',
            discovered: naDiscovered,
            archived: naArchived,
            updated: naUpdated,
            failures: naFailures,
            errorMessage: msg,
          };
        }
        run.failuresCount += naFailures;
      }

      const sourceValues = Object.values(run.sourceStats);
      const allErrored =
        sourceValues.length > 0 && sourceValues.every((s) => s?.status === 'error' || s?.status === 'blocked');
      run.status = allErrored ? 'partial' : run.failuresCount > 0 ? 'partial' : 'completed';
      run.finishedAt = new Date().toISOString();
      this.archive.finishCollectionRun(run);
      return run;
    } finally {
      this.running = false;
    }
  }
}
