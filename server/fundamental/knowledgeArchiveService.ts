import { GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import * as cheerio from 'cheerio';
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import dns from 'node:dns/promises';
import path from 'path';
import type {
  AnnualReportAiFyDistillation,
  ArchiveDocumentType,
  KnowledgeArchiveDocument,
  KnowledgeArchiveStatusResponse,
  LivePolicyIntelItem,
  LivePolicyIntelResponse,
  SectorGroup,
  ShareSansarArchiveScrapeResponse,
} from '../../src/types/fundamental.ts';
import type { MarketStore } from '../marketStore.ts';
import { getAppDb } from '../db/bootstrap.ts';
import { FundamentalsRepository } from '../db/repositories/fundamentalsRepository.ts';
import { scrapeHistoricalQuartersFromShareSansar } from '../financialScraper.ts';
import { getNepseSector } from '../sectors.ts';
import {
  FundamentalVault,
  ingestShareSansarHistoricalBackfill,
  loadDeepDiveCacheForVault,
  saveDeepDiveCacheForVault,
} from './fundamentalVault.ts';
import {
  classifySectorGroup,
  getNepalFiscalYearCalendarContext,
  normalizeFiscalYear,
} from './nepalCalendar.ts';
import { getNepalDateStr, RegulatoryKnowledgeBase } from './regulatoryKnowledgeBase.ts';
import {
  listSavedCompanyFeedSummaries,
  runDailyCompanyIntelCrawl,
} from './shareSansarCompanyFeed.ts';

const PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const LIVE_POLICY_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_HTML_BYTES = 5 * 1024 * 1024;

const ALLOWLISTED_EXACT_HOSTS = new Set([
  'sharesansar.com',
  'www.sharesansar.com',
  'nepalstock.com',
  'www.nepalstock.com',
  'nepalstock.com.np',
  'www.nepalstock.com.np',
  'sebon.gov.np',
  'www.sebon.gov.np',
  'nrb.org.np',
  'www.nrb.org.np',
  'nia.gov.np',
  'www.nia.gov.np',
  'icranepal.com',
  'www.icranepal.com',
  'careratingsnepal.com',
  'www.careratingsnepal.com',
  'infomericsnepal.com',
  'www.infomericsnepal.com',
  'cdsc.com.np',
  'www.cdsc.com.np',
  'mof.gov.np',
  'www.mof.gov.np',
  'nepsealpha.com',
  'www.nepsealpha.com',
]);

const ALLOWLISTED_SUFFIXES = [
  '.sharesansar.com',
  '.nepsealpha.com',
  '.nepalstock.com',
  '.nepalstock.com.np',
  '.gov.np',
  '.org.np',
  '.com.np',
  '.icranepal.com',
  '.careratingsnepal.com',
  '.infomericsnepal.com',
];

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ipVersion === 6) {
    const lower = host.toLowerCase();
    if (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    ) {
      return true;
    }
  }
  return false;
}

export function validateArchiveHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL provided for archive ingestion.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are permitted.');
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrBlockedHost(host)) {
    throw new Error(`Private or loopback host "${host}" is blocked.`);
  }
  const allowed =
    ALLOWLISTED_EXACT_HOSTS.has(host) ||
    ALLOWLISTED_SUFFIXES.some((suffix) => host.endsWith(suffix));
  if (!allowed) {
    throw new Error(
      `Host "${host}" is outside the Nepal market/regulator archive allowlist (sharesansar.com, nepalstock.com, icranepal.com, careratingsnepal.com, infomericsnepal.com, *.gov.np, *.com.np, *.org.np).`
    );
  }
  return parsed.toString();
}

export function safeArchiveResolve(archiveRoot: string, ...segments: string[]): string {
  const rootResolved = path.resolve(archiveRoot);
  for (const seg of segments) {
    if (!seg || seg.includes('\0')) {
      throw new Error('Invalid archive path segment.');
    }
  }
  const candidate = path.resolve(rootResolved, ...segments);
  if (candidate !== rootResolved && !candidate.startsWith(rootResolved + path.sep)) {
    throw new Error('Archive path traversal outside knowledge-archive root is blocked.');
  }
  return candidate;
}

export async function validateOfficialDiscoveredUrl(
  rawUrl: string,
  skipDnsCheck = false
): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid discovered report URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isPrivateOrBlockedHost(host)) {
    throw new Error(`Private or loopback host "${host}" is blocked.`);
  }
  if (!skipDnsCheck && net.isIP(host) === 0) {
    try {
      const records = await dns.lookup(host, { all: true });
      if (!records || records.length === 0) {
        throw new Error(`Hostname "${host}" did not resolve.`);
      }
      for (const rec of records) {
        if (isPrivateOrBlockedHost(rec.address)) {
          throw new Error(`Resolved address "${rec.address}" for "${host}" is private/blocked.`);
        }
      }
    } catch (err) {
      if (err instanceof Error && /blocked|resolve/i.test(err.message)) {
        throw err;
      }
      throw new Error(`DNS validation failed for "${host}".`);
    }
  }
  return parsed.toString();
}

function getArchiveRoot(dataDir: string): string {
  return path.resolve(dataDir, 'knowledge-archive');
}

function getManifestPath(dataDir: string): string {
  return safeArchiveResolve(getArchiveRoot(dataDir), 'manifest.json');
}

function getLiveIntelCachePath(dataDir: string): string {
  return path.resolve(dataDir, 'financial', 'vault', 'live-policy-intel.json');
}

function loadManifest(dataDir: string): Record<string, KnowledgeArchiveDocument> {
  const repo = new FundamentalsRepository(getAppDb(dataDir));
  const dbRows = repo.listKnowledgeArchiveManifest();
  if (dbRows.length > 0) {
    const out: Record<string, KnowledgeArchiveDocument> = {};
    for (const r of dbRows) {
      out[r.docId] = {
        ...(r.payload as unknown as KnowledgeArchiveDocument),
        docId: r.docId,
        symbol: r.symbol,
        docType: r.docType as ArchiveDocumentType,
        title: r.title,
        sourceUrl: r.sourceUrl ?? '',
        sha256: r.sha256 ?? '',
        archivedAt: r.archivedAt,
      };
    }
    return out;
  }
  try {
    const p = getManifestPath(dataDir);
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

function saveManifest(dataDir: string, manifest: Record<string, KnowledgeArchiveDocument>): void {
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
  const root = getArchiveRoot(dataDir);
  if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(getManifestPath(dataDir), JSON.stringify(manifest, null, 2), 'utf8');
}

function sha256Hex(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function sha1Short(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 10);
}

function sanitizeSymbol(symbol: string): string {
  const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9._-]/g, '');
  if (!clean) throw new Error('Valid ticker symbol is required.');
  return clean;
}

function sanitizeSlug(raw: string, fallback = 'document'): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return s || fallback;
}

function inferFiscalYearFromText(text: string): string | null {
  const m = text.match(/\b(20[789]\d\s*[/-]\s*(?:20)?[789]\d)\b/);
  if (m) {
    return normalizeFiscalYear(m[1].replace(/\s+/g, ''));
  }
  const fyShort = text.match(/\bFY\s*(20[789]\d)\b/i);
  if (fyShort) {
    const y = Number(fyShort[1]);
    return `${y}/${String((y + 1) % 100).padStart(2, '0')}`;
  }
  return null;
}

export async function extractPdfTextSafe(buffer: Buffer): Promise<string> {
  if (!buffer || buffer.length === 0) return '';
  let parser: { getText: () => Promise<{ text?: string }>; destroy: () => Promise<void> } | null = null;
  try {
    const { PDFParse } = await import('pdf-parse');
    parser = new PDFParse({ data: buffer });
    const textResult = await parser.getText();
    return (textResult?.text || '').replace(/\s+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  } catch {
    return '';
  } finally {
    if (parser) {
      await parser.destroy().catch(() => {});
    }
  }
}

function loadDeepDiveCache(vault: FundamentalVault): Record<string, AnnualReportAiFyDistillation | unknown> {
  return loadDeepDiveCacheForVault(vault);
}

function saveDeepDiveCache(
  vault: FundamentalVault,
  cache: Record<string, AnnualReportAiFyDistillation | unknown>
): void {
  saveDeepDiveCacheForVault(vault, cache);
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

function strArr(v: unknown, limit = 6): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => (typeof x === 'string' ? x.trim() : ''))
    .filter(Boolean)
    .slice(0, limit);
}

function strOrFallback(v: unknown, fallback: string): string {
  return typeof v === 'string' && v.trim() ? v.trim() : fallback;
}

function buildLocalTextDistillation(params: {
  symbol: string;
  companyName: string;
  sector: string;
  fiscalYear: string;
  sourceLabel: string;
  sourceUrl: string | null;
  textContent: string;
}): AnnualReportAiFyDistillation {
  const { symbol, companyName, sector, fiscalYear, sourceLabel, sourceUrl, textContent } = params;
  const sentences = textContent
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 20 && s.length <= 320);

  const pick = (re: RegExp, fallback: string[]): string[] => {
    const hits = sentences.filter((s) => re.test(s)).slice(0, 4);
    return hits.length > 0 ? hits : fallback;
  };

  return {
    symbol,
    fiscalYear,
    generatedAt: new Date().toISOString(),
    model: 'offline-archive-parser',
    cached: false,
    reportBasisLabel: `FY ${fiscalYear} Archived ShareSansar Document (${sourceLabel})`,
    executiveSummary:
      sentences.slice(0, 3).join(' ') ||
      `Permanent historical archive snapshot for ${symbol} (${companyName}, FY ${fiscalYear}) distilled locally from ${sourceLabel}.`,
    managementQualityNotes: pick(/\b(board|management|governance|auditor|director|agm|compliance)\b/i, [
      `Archived locally from ${sourceLabel} for FY ${fiscalYear} governance verification.`,
    ]),
    growthHighlights: pick(/\b(revenue|profit|eps|growth|deposit|loan|premium|assets|net worth|capacity)\b/i, [
      `Financial performance metrics archived locally for FY ${fiscalYear}.`,
    ]),
    businessOpportunities: pick(/\b(opportunit|expansion|digital|capacity|branch|project|market|hydropower|portfolio)\b/i, [
      `Operational positioning in ${sector} documented in archived file.`,
    ]),
    keyRisks: pick(/\b(risk|npl|provision|claim|interest|regulatory|challenge|pressure|debt)\b/i, [
      `Monitor credit, margin, and regulatory notes inside the locally archived FY ${fiscalYear} report.`,
    ]),
    weaknesses: pick(/\b(weakness|decline|decrease|loss|shortfall|constraint|cost)\b/i, [
      `Cost and margin trends preserved inside local archive text.`,
    ]),
    uncertainties: pick(/\b(uncertain|outlook|guidance|policy|nrb|sebon|tariff|hydrology)\b/i, [
      `Subject to prevailing NRB/SEBON/Nepal Government policy shifts tracked in Live Intel.`,
    ]),
    upcomingBusinessPlans: pick(/\b(plan|capex|pipeline|invest|upcoming|strategy|target|project)\b/i, [
      `FY ${fiscalYear} strategic initiatives archived offline for comparison.`,
    ]),
    businessDirection:
      sentences.find((s) => /\b(vision|mission|long-term|strategy|direction|focus)\b/i.test(s)) ||
      `Archived FY ${fiscalYear} strategic record for ${symbol} in ${sector}.`,
    strategicComparisonVsPriorFy: [
      `Permanent local snapshot (${sourceLabel}) locked for multi-year FY ${fiscalYear} comparison.`,
    ],
    auditorAndGovernanceNotes: pick(/\b(audit|opinion|qualified|compliance|sebon|nrb)\b/i, [
      `Stored permanently on disk with SHA-256 verification.`,
    ]),
    dividendAndBonusDeclared: pick(/\b(dividend|bonus|cash|right share|book clos|agm)\b/i, [
      `Check dividend/AGM resolutions archived in ${sourceLabel}.`,
    ]),
    citations: sourceUrl ? [{ title: `${symbol} FY ${fiscalYear} Archive`, uri: sourceUrl }] : [],
  };
}

async function distillFromLocalArchiveOnly(params: {
  symbol: string;
  companyName: string;
  sector: string;
  fiscalYear: string;
  sourceLabel: string;
  sourceUrl: string | null;
  pdfBuffer?: Buffer | null;
  extractedText: string;
}): Promise<{ distillation: AnnualReportAiFyDistillation; aiDistilled: boolean; modelUsed: string }> {
  const ai = getAiClient();
  if (!ai || (!params.extractedText && !params.pdfBuffer)) {
    const local = buildLocalTextDistillation({
      ...params,
      textContent: params.extractedText,
    });
    return { distillation: local, aiDistilled: false, modelUsed: local.model };
  }

  const prompt = `You are distilling a PERMANENTLY ARCHIVED historical financial document from local storage for NEPSE company ${params.symbol} (${params.companyName}, sector: ${params.sector}) covering Fiscal Year ${params.fiscalYear}.
IMPORTANT: Distill STRICTLY from the attached archived local document/text below. Do NOT search the internet or speculate outside the archived filing.

Respond strictly with ONE valid JSON object matching this exact schema:
{
  "reportBasisLabel": "FY ${params.fiscalYear} Permanent Archive (${params.sourceLabel})",
  "executiveSummary": "3-sentence structured synthesis of FY ${params.fiscalYear} performance, balance-sheet quality, and disclosures",
  "managementQualityNotes": ["3-4 points assessing governance, board disclosures, auditor opinion, and execution"],
  "growthHighlights": ["3-4 points on revenue, profit, EPS, asset, or capacity figures in the filing"],
  "businessOpportunities": ["2-4 points on expansion, new markets, or competitive positioning mentioned"],
  "keyRisks": ["2-4 points covering credit, liquidity, operational, or regulatory risks disclosed"],
  "weaknesses": ["2-3 points on margin pressure or operational bottlenecks disclosed"],
  "uncertainties": ["2-3 points on unresolved contingencies or macro sensitivities"],
  "upcomingBusinessPlans": ["2-4 points on CapEx, branch expansion, pipelines, or capital plans"],
  "businessDirection": "2-sentence summary of long-term strategic focus from the archived document",
  "strategicComparisonVsPriorFy": ["2-3 key YoY changes observed in the archived document"],
  "auditorAndGovernanceNotes": ["2-3 points on audit observations, NRB/NIA/SEBON compliance, or contingent items"],
  "dividendAndBonusDeclared": ["1-3 points on bonus share, cash dividend, or AGM resolutions"]
}`;

  const canAttachPdfInline =
    params.pdfBuffer &&
    params.pdfBuffer.length > 0 &&
    params.pdfBuffer.length <= 12 * 1024 * 1024 &&
    params.extractedText.length < 4000;

  const contents: unknown = canAttachPdfInline
    ? [
        { text: prompt },
        {
          inlineData: {
            mimeType: 'application/pdf',
            data: params.pdfBuffer!.toString('base64'),
          },
        },
      ]
    : `${prompt}\n\n--- LOCAL ARCHIVED DOCUMENT TEXT (${params.sourceLabel}) ---\n${params.extractedText.slice(0, 50000)}`;

  const runCall = async (model: string): Promise<GenerateContentResponse> => {
    // Intentionally NO googleSearch tool here: historical archived files are distilled offline from local content only.
    return ai.models.generateContent({
      model,
      contents: contents as Parameters<typeof ai.models.generateContent>[0]['contents'],
    });
  };

  let usedModel = PRIMARY_MODEL;
  try {
    let response: GenerateContentResponse;
    try {
      response = await runCall(PRIMARY_MODEL);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('NOT_FOUND')) {
        usedModel = FALLBACK_MODEL;
        response = await runCall(FALLBACK_MODEL);
      } else {
        throw err;
      }
    }

    const parsed = parseJsonObjectSafe(response.text ?? '');
    if (parsed) {
      const distillation: AnnualReportAiFyDistillation = {
        symbol: params.symbol,
        fiscalYear: params.fiscalYear,
        generatedAt: new Date().toISOString(),
        model: usedModel,
        cached: false,
        reportBasisLabel: strOrFallback(
          parsed.reportBasisLabel,
          `FY ${params.fiscalYear} Permanent Archive (${params.sourceLabel})`
        ),
        executiveSummary: strOrFallback(
          parsed.executiveSummary,
          `Distilled FY ${params.fiscalYear} permanent archive document for ${params.symbol}.`
        ),
        managementQualityNotes: strArr(parsed.managementQualityNotes, 5),
        growthHighlights: strArr(parsed.growthHighlights, 5),
        businessOpportunities: strArr(parsed.businessOpportunities, 5),
        keyRisks: strArr(parsed.keyRisks, 5),
        weaknesses: strArr(parsed.weaknesses, 5),
        uncertainties: strArr(parsed.uncertainties, 5),
        upcomingBusinessPlans: strArr(parsed.upcomingBusinessPlans, 5),
        businessDirection: strOrFallback(
          parsed.businessDirection,
          `Strategic archive synthesis for ${params.symbol} FY ${params.fiscalYear}.`
        ),
        strategicComparisonVsPriorFy: strArr(parsed.strategicComparisonVsPriorFy, 5),
        auditorAndGovernanceNotes: strArr(parsed.auditorAndGovernanceNotes, 4),
        dividendAndBonusDeclared: strArr(parsed.dividendAndBonusDeclared, 4),
        citations: params.sourceUrl
          ? [{ title: `${params.symbol} Archived Filing`, uri: params.sourceUrl }]
          : [],
      };
      return { distillation, aiDistilled: true, modelUsed: usedModel };
    }
  } catch {
    // Fall back gracefully to local extractive distillation
  }

  const fallback = buildLocalTextDistillation({
    ...params,
    textContent: params.extractedText,
  });
  return { distillation: fallback, aiDistilled: false, modelUsed: fallback.model };
}

function resolveCompanyMeta(
  store: MarketStore,
  vault: FundamentalVault,
  symbol: string
): { companyName: string; sector: string; sectorGroup: SectorGroup } {
  const dates = store.getDates();
  const latest = dates[dates.length - 1];
  const priceRow = latest ? store.getDayPrices(latest, false).find((r) => r.symbol === symbol) : null;
  const ledger = vault.getCompanyLedger(symbol);
  const companyName = priceRow?.name || ledger?.companyName || symbol;
  const sector = ledger?.sector || getNepseSector(symbol, companyName);
  const { sectorGroup } = classifySectorGroup(sector, companyName);
  return { companyName, sector, sectorGroup };
}

export function getKnowledgeArchiveStatus(
  dataDir: string,
  symbol?: string
): KnowledgeArchiveStatusResponse {
  const root = getArchiveRoot(dataDir);
  const manifest = loadManifest(dataDir);
  const filterSym = symbol ? symbol.trim().toUpperCase() : null;
  const docs = Object.values(manifest)
    .filter((d) => (!filterSym ? true : d.symbol === filterSym))
    .sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));

  let immutableAnnualReports = 0;
  let rawHtmlSnapshots = 0;
  let pastNewsItems = 0;
  let distilledDocuments = 0;
  let totalBytes = 0;
  const symSet = new Set<string>();

  for (const d of docs) {
    symSet.add(d.symbol);
    totalBytes += d.byteSize || 0;
    if (d.docType === 'annual_report_pdf' || d.docType === 'uploaded_report') {
      immutableAnnualReports++;
    } else if (d.docType === 'sharesansar_html') {
      rawHtmlSnapshots++;
    } else if (d.docType === 'sharesansar_news' || d.docType === 'nepsealpha_intel') {
      pastNewsItems++;
    }
    if (d.aiDistilled) distilledDocuments++;
  }

  const allFeeds = listSavedCompanyFeedSummaries(dataDir);
  const companyNewsFeeds = filterSym
    ? allFeeds.filter((f) => f.symbol === filterSym)
    : allFeeds;

  return {
    archiveRootDir: path.relative(process.cwd(), root) || 'data/knowledge-archive',
    totalDocuments: docs.length,
    immutableAnnualReports,
    rawHtmlSnapshots,
    pastNewsItems,
    distilledDocuments,
    totalBytes,
    symbolCount: symSet.size,
    documents: docs,
    companyNewsFeeds,
  };
}

interface CandidatePdfLink {
  url: string;
  title: string;
  fiscalYear: string | null;
}

interface ExtractedNewsItem {
  date: string;
  title: string;
  url: string | null;
}

function extractShareSansarCandidatesAndNews(
  html: string,
  pageUrl: string,
  symbol: string
): {
  plainText: string;
  pdfLinks: CandidatePdfLink[];
  pastNews: ExtractedNewsItem[];
} {
  const $ = cheerio.load(html);
  const pdfLinks: CandidatePdfLink[] = [];
  const seenPdfUrls = new Set<string>();
  const pastNews: ExtractedNewsItem[] = [];
  const seenNewsTitles = new Set<string>();

  $('a[href]').each((_idx, el) => {
    const hrefRaw = ($(el).attr('href') || '').trim();
    if (!hrefRaw || hrefRaw.startsWith('#') || hrefRaw.startsWith('javascript:')) return;
    let absUrl: string;
    try {
      absUrl = new URL(hrefRaw, pageUrl).toString();
      absUrl = validateArchiveHttpUrl(absUrl);
    } catch {
      return;
    }

    const linkText = $(el).text().replace(/\s+/g, ' ').trim();
    const rowContext = $(el).closest('tr, li, div').text().replace(/\s+/g, ' ').trim();
    const combined = `${linkText} ${absUrl} ${rowContext}`.toLowerCase();

    const looksLikePdf =
      /\.pdf(?:$|[?#])/i.test(absUrl) ||
      (/annual\s*report|financial\s*report|audit(?:ed)?\s*report|quarterly\s*report|agm\s*booklet|prospectus/.test(
        combined
      ) &&
        /download|pdf|file|upload|media|report|storage/.test(combined));

    if (looksLikePdf && !seenPdfUrls.has(absUrl)) {
      seenPdfUrls.add(absUrl);
      const title = linkText || `${symbol} Annual / Financial Report PDF`;
      const fy = inferFiscalYearFromText(`${linkText} ${absUrl} ${rowContext}`);
      pdfLinks.push({ url: absUrl, title: title.slice(0, 140), fiscalYear: fy });
    }

    const looksLikeAnnouncement =
      /\/announcement\/|\/newsdetail\/|\/news\/|dividend|agm|book close|financial|report|rating/.test(
        combined
      ) &&
      linkText.length >= 16 &&
      linkText.length <= 220;

    if (looksLikeAnnouncement && !seenNewsTitles.has(linkText.toLowerCase())) {
      seenNewsTitles.add(linkText.toLowerCase());
      const dateMatch = rowContext.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
      pastNews.push({
        date: dateMatch ? dateMatch[1] : getNepalDateStr(),
        title: linkText,
        url: absUrl,
      });
    }
  });

  $('script, style, noscript, iframe, svg').remove();
  const plainText = $('body').text().replace(/\s+/g, ' ').trim();

  return {
    plainText,
    pdfLinks,
    pastNews: pastNews.slice(0, 30),
  };
}

async function fetchWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs = 15000,
  accept = 'text/html,application/xhtml+xml,application/pdf,*/*;q=0.8'
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: accept,
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithRedirectGuard(
  initialUrl: string,
  fetchImpl: typeof fetch,
  skipDnsCheck: boolean,
  timeoutMs = 18000,
  accept = 'application/pdf,text/html,application/xhtml+xml,*/*;q=0.8'
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = await validateOfficialDiscoveredUrl(initialUrl, skipDnsCheck);
  for (let hop = 0; hop < 4; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(currentUrl, {
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Accept: accept,
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return { response: res, finalUrl: currentUrl };
      const nextRaw = new URL(loc, currentUrl).toString();
      currentUrl = await validateOfficialDiscoveredUrl(nextRaw, skipDnsCheck);
      continue;
    }
    return { response: res, finalUrl: currentUrl };
  }
  throw new Error('Too many redirects while fetching annual report document.');
}

function buildFiscalYearPatterns(fiscalYear: string): string[] {
  const norm = normalizeFiscalYear(fiscalYear);
  const patterns = new Set<string>([norm.toLowerCase()]);
  const m = norm.match(/^(\d{4})\/(\d{2})$/);
  if (m) {
    const bsStart = Number(m[1]);
    const bsEnd2 = m[2];
    const bsShort = String(bsStart % 100).padStart(2, '0');
    patterns.add(`${bsStart}-${bsEnd2}`);
    patterns.add(`${bsStart}/${bsEnd2}`);
    patterns.add(`${bsStart}_${bsEnd2}`);
    patterns.add(`${bsStart}${bsEnd2}`);
    patterns.add(`${bsShort}/${bsEnd2}`);
    patterns.add(`${bsShort}-${bsEnd2}`);
    patterns.add(`${bsStart}`);
    const adStart = bsStart - 57;
    const adEnd2 = String((adStart + 1) % 100).padStart(2, '0');
    patterns.add(`${adStart}/${adEnd2}`);
    patterns.add(`${adStart}-${adEnd2}`);
    patterns.add(`${adStart}-${adStart + 1}`);
  }
  return Array.from(patterns);
}

function scoreAnnualReportUrlMatch(
  url: string,
  title: string,
  targetFy: string,
  companyName: string,
  symbol: string
): number {
  const hay = `${url} ${title}`.toLowerCase();
  let score = 0;
  if (/\.pdf(?:$|[?#])/i.test(url)) score += 30;
  const fyPatterns = buildFiscalYearPatterns(targetFy);
  if (fyPatterns.some((p) => hay.includes(p))) score += 45;
  if (/annual[\s_-]*report|audited[\s_-]*financial|agm[\s_-]*report/.test(hay)) score += 25;
  if (/q1|q2|q3|first quarter|second quarter|third quarter|interim/.test(hay)) score -= 25;
  if (/\.com\.np|\.org\.np|\.gov\.np/.test(url.toLowerCase())) score += 10;
  if (/sharesansar\.com/.test(url.toLowerCase())) score += 4;
  const compTokens = companyName
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !['bank', 'limited', 'nepal', 'hydropower', 'insurance'].includes(t));
  if (compTokens.some((tok) => url.toLowerCase().includes(tok)) || url.toLowerCase().includes(symbol.toLowerCase())) {
    score += 18;
  }
  return score;
}

export function findLockedAnnualArchiveForFy(
  dataDir: string,
  symbol: string,
  fiscalYear: string
): KnowledgeArchiveDocument | null {
  const cleanSym = sanitizeSymbol(symbol);
  const normFy = normalizeFiscalYear(fiscalYear);
  const archiveRoot = getArchiveRoot(dataDir);
  const manifest = loadManifest(dataDir);
  const matches = Object.values(manifest)
    .filter(
      (d) =>
        d.symbol === cleanSym &&
        d.immutable === true &&
        d.fiscalYear !== null &&
        normalizeFiscalYear(d.fiscalYear) === normFy &&
        (d.docType === 'annual_report_pdf' || d.docType === 'uploaded_report')
    )
    .sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));

  for (const doc of matches) {
    const absPath = path.resolve(process.cwd(), doc.savedFilePath);
    if (
      (absPath === archiveRoot || absPath.startsWith(archiveRoot + path.sep)) &&
      fs.existsSync(absPath)
    ) {
      return doc;
    }
  }
  return null;
}

function readLockedArchivePayload(
  dataDir: string,
  doc: KnowledgeArchiveDocument
): { pdfBuffer: Buffer | null; extractedText: string; absSavedPath: string } {
  const archiveRoot = getArchiveRoot(dataDir);
  const absSavedPath = path.resolve(process.cwd(), doc.savedFilePath);
  if (!absSavedPath.startsWith(archiveRoot + path.sep)) {
    throw new Error('Locked archive path is outside knowledge-archive directory.');
  }
  const rawBuf = fs.existsSync(absSavedPath) ? fs.readFileSync(absSavedPath) : null;
  const isPdf =
    absSavedPath.toLowerCase().endsWith('.pdf') ||
    (rawBuf !== null && rawBuf.subarray(0, 5).toString('ascii') === '%PDF-');

  let extractedText = '';
  if (doc.textFilePath) {
    const absTextPath = path.resolve(process.cwd(), doc.textFilePath);
    if (absTextPath.startsWith(archiveRoot + path.sep) && fs.existsSync(absTextPath)) {
      extractedText = fs.readFileSync(absTextPath, 'utf8');
    }
  }
  if (!extractedText && !isPdf && rawBuf) {
    extractedText = rawBuf.toString('utf8');
  }
  return {
    pdfBuffer: isPdf ? rawBuf : null,
    extractedText,
    absSavedPath,
  };
}

export async function registerLockedUploadedArchive(params: {
  dataDir: string;
  symbol: string;
  companyName: string;
  fiscalYear: string;
  sourceLabel: string;
  sourceUrl: string | null;
  buffer: Buffer | null;
  extractedText: string;
  isPdf: boolean;
  distillation: AnnualReportAiFyDistillation;
  aiDistilled: boolean;
}): Promise<KnowledgeArchiveDocument> {
  const cleanSym = sanitizeSymbol(params.symbol);
  const normFy = normalizeFiscalYear(params.fiscalYear);
  const archiveRoot = getArchiveRoot(params.dataDir);
  const pdfSymDir = safeArchiveResolve(archiveRoot, 'annual-reports', cleanSym);
  fs.mkdirSync(pdfSymDir, { recursive: true });

  const urlHash = sha1Short(params.sourceUrl || `${cleanSym}:${normFy}:${params.sourceLabel}`);
  const safeFySlug = sanitizeSlug(normFy, 'report');
  const titleSlug = sanitizeSlug(params.sourceLabel, 'annual-report');
  const baseName = `${cleanSym}_${safeFySlug}_${titleSlug}_${urlHash}`;
  const ext = params.isPdf ? 'pdf' : 'txt';

  const savedAbs = safeArchiveResolve(pdfSymDir, `${baseName}.${ext}`);
  const txtAbs = safeArchiveResolve(pdfSymDir, `${baseName}.txt`);
  const distAbs = safeArchiveResolve(pdfSymDir, `${baseName}.distilled.json`);

  let textContent = params.extractedText;
  if (params.isPdf && params.buffer && !textContent) {
    textContent = await extractPdfTextSafe(params.buffer);
  }
  const fileBuf = params.buffer ?? Buffer.from(textContent || '', 'utf8');
  fs.writeFileSync(savedAbs, fileBuf);
  fs.writeFileSync(txtAbs, textContent || '', 'utf8');
  fs.writeFileSync(distAbs, JSON.stringify(params.distillation, null, 2), 'utf8');

  const manifest = loadManifest(params.dataDir);
  const docId = `${cleanSym}:${normFy}:${urlHash}`;
  const doc: KnowledgeArchiveDocument = {
    docId,
    symbol: cleanSym,
    companyName: params.companyName,
    fiscalYear: normFy,
    docType: params.isPdf ? 'annual_report_pdf' : 'uploaded_report',
    title: `${cleanSym} FY ${normFy} (${params.sourceLabel})`,
    sourceUrl: params.sourceUrl,
    savedFilePath: path.relative(process.cwd(), savedAbs),
    textFilePath: path.relative(process.cwd(), txtAbs),
    distilledFilePath: path.relative(process.cwd(), distAbs),
    sha256: sha256Hex(fileBuf),
    byteSize: fileBuf.byteLength,
    textLength: (textContent || '').length,
    immutable: true,
    archivedAt: new Date().toISOString(),
    aiDistilled: params.aiDistilled,
    modelUsed: params.distillation.model,
    summarySnippet: params.distillation.executiveSummary.slice(0, 260),
  };
  manifest[docId] = doc;
  saveManifest(params.dataDir, manifest);
  return doc;
}

export async function discoverAndArchiveOfficialAnnualReport(
  store: MarketStore,
  vault: FundamentalVault,
  kb: RegulatoryKnowledgeBase,
  options: {
    symbol: string;
    fiscalYear: string;
    forceDistill?: boolean;
    dataDir?: string;
    fetchImpl?: typeof fetch;
    aiClientOverride?: GoogleGenAI | null;
  }
): Promise<{
  distillation: AnnualReportAiFyDistillation | null;
  downloadedNewFile: boolean;
  lockedReused: boolean;
  discoveredWebsiteUrl: string | null;
  archiveDoc: KnowledgeArchiveDocument | null;
}> {
  vault.initIfNeeded();
  kb.initIfNeeded();

  const symbol = sanitizeSymbol(options.symbol);
  const targetFy = normalizeFiscalYear(options.fiscalYear);
  const forceDistill = Boolean(options.forceDistill);
  const dataDir = options.dataDir
    ? path.resolve(options.dataDir)
    : path.resolve(vault.vaultDir, '..', '..');
  const fetchImpl = options.fetchImpl ?? fetch;
  const skipDnsCheck = Boolean(options.fetchImpl);
  const { companyName, sector, sectorGroup } = resolveCompanyMeta(store, vault, symbol);

  // 1. ARCHIVE LOCK CHECK FIRST: if already present & locked on disk, NEVER re-download!
  const lockedDoc = findLockedAnnualArchiveForFy(dataDir, symbol, targetFy);
  if (lockedDoc) {
    const cache = loadDeepDiveCache(vault);
    const cacheKey = `${symbol}:${targetFy}`;
    const cachedDist = cache[cacheKey] as AnnualReportAiFyDistillation | undefined;

    if (!forceDistill && cachedDist && typeof cachedDist.executiveSummary === 'string') {
      kb.recordAnnualReportIngestion({
        symbol,
        companyName,
        sector,
        sectorGroup,
        fiscalYear: targetFy,
        sourceLabel: `Locked Archive (${lockedDoc.title})`,
        sourceUrl: lockedDoc.sourceUrl,
        summary: cachedDist.executiveSummary,
        tailwinds: [
          ...(cachedDist.growthHighlights || []).slice(0, 2),
          ...(cachedDist.upcomingBusinessPlans || []).slice(0, 1),
        ],
        riskFlags: (cachedDist.keyRisks || []).slice(0, 2),
        dividends: cachedDist.dividendAndBonusDeclared || [],
      });
      return {
        distillation: {
          ...cachedDist,
          cached: true,
          archiveStatus: 'locked_reused',
          archiveLocked: true,
          archivedFilePath: lockedDoc.savedFilePath,
          discoveredWebsiteUrl: lockedDoc.sourceUrl,
          kbUpdated: true,
        },
        downloadedNewFile: false,
        lockedReused: true,
        discoveredWebsiteUrl: lockedDoc.sourceUrl,
        archiveDoc: lockedDoc,
      };
    }

    // Re-distill strictly from the locked local PDF/text file without hitting the internet
    const payload = readLockedArchivePayload(dataDir, lockedDoc);
    let extractedText = payload.extractedText;
    if (!extractedText && payload.pdfBuffer) {
      extractedText = await extractPdfTextSafe(payload.pdfBuffer);
      if (extractedText && lockedDoc.textFilePath) {
        const archiveRoot = getArchiveRoot(dataDir);
        const absTxt = path.resolve(process.cwd(), lockedDoc.textFilePath);
        if (absTxt.startsWith(archiveRoot + path.sep)) {
          fs.writeFileSync(absTxt, extractedText, 'utf8');
        }
      }
    }

    const dist = await distillFromLocalArchiveOnly({
      symbol,
      companyName,
      sector,
      fiscalYear: targetFy,
      sourceLabel: `Locked Archive · ${lockedDoc.title}`,
      sourceUrl: lockedDoc.sourceUrl,
      pdfBuffer: payload.pdfBuffer,
      extractedText,
    });

    const enrichedDist: AnnualReportAiFyDistillation = {
      ...dist.distillation,
      cached: false,
      archiveStatus: 'locked_reused',
      archiveLocked: true,
      archivedFilePath: lockedDoc.savedFilePath,
      discoveredWebsiteUrl: lockedDoc.sourceUrl,
      kbUpdated: true,
    };

    const archiveRoot = getArchiveRoot(dataDir);
    const pdfSymDir = safeArchiveResolve(archiveRoot, 'annual-reports', symbol);
    fs.mkdirSync(pdfSymDir, { recursive: true });
    const distAbs = lockedDoc.distilledFilePath
      ? path.resolve(process.cwd(), lockedDoc.distilledFilePath)
      : safeArchiveResolve(pdfSymDir, `${symbol}_${sanitizeSlug(targetFy)}_locked.distilled.json`);
    if (distAbs.startsWith(archiveRoot + path.sep)) {
      fs.writeFileSync(distAbs, JSON.stringify(enrichedDist, null, 2), 'utf8');
    }

    const manifest = loadManifest(dataDir);
    manifest[lockedDoc.docId] = {
      ...lockedDoc,
      immutable: true,
      aiDistilled: dist.aiDistilled || lockedDoc.aiDistilled,
      modelUsed: dist.modelUsed,
      distilledFilePath: path.relative(process.cwd(), distAbs),
      summarySnippet: enrichedDist.executiveSummary.slice(0, 260),
    };
    saveManifest(dataDir, manifest);

    cache[cacheKey] = enrichedDist;
    saveDeepDiveCache(vault, cache);
    kb.recordAnnualReportIngestion({
      symbol,
      companyName,
      sector,
      sectorGroup,
      fiscalYear: targetFy,
      sourceLabel: `Locked Archive (${lockedDoc.title})`,
      sourceUrl: lockedDoc.sourceUrl,
      summary: enrichedDist.executiveSummary,
      tailwinds: [
        ...enrichedDist.growthHighlights.slice(0, 2),
        ...enrichedDist.upcomingBusinessPlans.slice(0, 1),
      ],
      riskFlags: enrichedDist.keyRisks.slice(0, 2),
      dividends: enrichedDist.dividendAndBonusDeclared,
    });

    return {
      distillation: enrichedDist,
      downloadedNewFile: false,
      lockedReused: true,
      discoveredWebsiteUrl: lockedDoc.sourceUrl,
      archiveDoc: manifest[lockedDoc.docId],
    };
  }

  // 2. NOT IN ARCHIVE YET -> Discover official company website PDF via Google Search + Gemini
  const ai = options.aiClientOverride !== undefined ? options.aiClientOverride : getAiClient();
  const candidateUrls: Array<{ url: string; title: string }> = [];
  let discoveredWebsiteUrl: string | null = null;

  if (ai) {
    const fyPatterns = buildFiscalYearPatterns(targetFy).slice(0, 5).join(', ');
    const discoveryPrompt = `Locate the OFFICIAL CORPORATE WEBSITE and direct Annual Report PDF link for Nepal NEPSE-listed company:
- Symbol: ${symbol}
- Company Name: ${companyName}
- Sector: ${sector}
- Target Fiscal Year: FY ${targetFy} (also written as ${fyPatterns})

Search the company's official website (for example Investor Relations / Financial Reports / Annual Reports / Downloads page on its official .com.np or corporate domain) first, and secondary filings on ShareSansar or NEPSE if needed.
Respond strictly with ONE valid JSON object:
{
  "officialWebsite": "https://... or null",
  "reportPageUrl": "https://... (Investor Relations or Annual Report listing page URL) or null",
  "candidatePdfUrls": [
    { "url": "https://...direct-or-report-link...", "title": "FY ${targetFy} Annual Report PDF", "fiscalYear": "${targetFy}" }
  ]
}`;

    const runDiscovery = async (model: string): Promise<GenerateContentResponse> =>
      ai.models.generateContent({
        model,
        contents: discoveryPrompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });

    try {
      let resp: GenerateContentResponse;
      try {
        resp = await runDiscovery(PRIMARY_MODEL);
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('NOT_FOUND')) {
          resp = await runDiscovery(FALLBACK_MODEL);
        } else {
          throw err;
        }
      }

      const parsed = parseJsonObjectSafe(resp.text ?? '');
      if (parsed) {
        if (typeof parsed.officialWebsite === 'string' && parsed.officialWebsite.trim()) {
          discoveredWebsiteUrl = parsed.officialWebsite.trim();
        }
        if (typeof parsed.reportPageUrl === 'string' && parsed.reportPageUrl.trim()) {
          candidateUrls.push({
            url: parsed.reportPageUrl.trim(),
            title: `${companyName} Official Annual Reports Page`,
          });
        }
        if (Array.isArray(parsed.candidatePdfUrls)) {
          for (const item of parsed.candidatePdfUrls) {
            if (item && typeof item === 'object') {
              const rec = item as Record<string, unknown>;
              if (typeof rec.url === 'string' && rec.url.trim()) {
                candidateUrls.push({
                  url: rec.url.trim(),
                  title:
                    typeof rec.title === 'string' && rec.title.trim()
                      ? rec.title.trim()
                      : `${symbol} FY ${targetFy} Annual Report`,
                });
              }
            }
          }
        }
      }

      const chunks = resp.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      for (const ch of chunks) {
        const uri = ch?.web?.uri;
        const title = ch?.web?.title || `${symbol} Search Result`;
        if (uri) {
          candidateUrls.push({ url: uri, title });
        }
      }
    } catch {
      // Fall through to ShareSansar company fallback page check below
    }
  }

  // Add ShareSansar company page as secondary discovery fallback
  candidateUrls.push({
    url: `https://www.sharesansar.com/company/${symbol.toLowerCase()}`,
    title: `${symbol} ShareSansar Company Disclosures`,
  });

  // Deduplicate & rank candidates: direct PDF links matching FY first, then official company pages
  const seenCandidateUrls = new Set<string>();
  const uniqueCandidates = candidateUrls
    .filter((c) => {
      if (!c.url || seenCandidateUrls.has(c.url)) return false;
      seenCandidateUrls.add(c.url);
      return true;
    })
    .sort(
      (a, b) =>
        scoreAnnualReportUrlMatch(b.url, b.title, targetFy, companyName, symbol) -
        scoreAnnualReportUrlMatch(a.url, a.title, targetFy, companyName, symbol)
    );

  // Build ordered PDF link queue by inspecting direct links and crawling up to 3 company report pages
  const pdfDownloadQueue: Array<{ url: string; title: string; originPage: string | null }> = [];
  const seenPdfTargets = new Set<string>();
  let crawledPages = 0;

  for (const cand of uniqueCandidates.slice(0, 8)) {
    const isLikelyPdf = /\.pdf(?:$|[?#])/i.test(cand.url);
    if (isLikelyPdf) {
      if (!seenPdfTargets.has(cand.url)) {
        seenPdfTargets.add(cand.url);
        pdfDownloadQueue.push({ url: cand.url, title: cand.title, originPage: discoveredWebsiteUrl });
      }
      continue;
    }

    if (crawledPages >= 3) continue;
    crawledPages++;
    try {
      const { response: pageRes, finalUrl } = await fetchWithRedirectGuard(
        cand.url,
        fetchImpl,
        skipDnsCheck,
        14000,
        'application/pdf,text/html,application/xhtml+xml,*/*;q=0.8'
      );
      if (!pageRes.ok) continue;
      const contentType = (pageRes.headers.get('content-type') || '').toLowerCase();
      const buf = Buffer.from(await pageRes.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > MAX_PDF_BYTES) continue;

      // Some corporate download endpoints return PDF bytes even without ".pdf" in the URL
      if (contentType.includes('pdf') || buf.subarray(0, 5).toString('ascii') === '%PDF-') {
        const archiveRoot = getArchiveRoot(dataDir);
        const pdfSymDir = safeArchiveResolve(archiveRoot, 'annual-reports', symbol);
        fs.mkdirSync(pdfSymDir, { recursive: true });
        return await saveDownloadedOfficialPdfAndDistill({
          dataDir,
          vault,
          kb,
          symbol,
          companyName,
          sector,
          sectorGroup,
          targetFy,
          pdfBuf: buf,
          pdfUrl: finalUrl,
          discoveredWebsiteUrl: discoveredWebsiteUrl || finalUrl,
          title: cand.title,
        });
      }

      if (buf.byteLength <= MAX_HTML_BYTES) {
        const html = buf.toString('utf8');
        const $ = cheerio.load(html);
        if (!discoveredWebsiteUrl && !/sharesansar\.com/i.test(finalUrl)) {
          discoveredWebsiteUrl = finalUrl;
        }
        $('a[href]').each((_idx, el) => {
          const href = ($(el).attr('href') || '').trim();
          if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
          let abs: string;
          try {
            abs = new URL(href, finalUrl).toString();
          } catch {
            return;
          }
          const linkText = $(el).text().replace(/\s+/g, ' ').trim();
          const rowContext = $(el).closest('tr, li, div').text().replace(/\s+/g, ' ').trim();
          const combined = `${linkText} ${abs} ${rowContext}`.toLowerCase();
          const looksPdf =
            /\.pdf(?:$|[?#])/i.test(abs) ||
            (/annual\s*report|financial\s*report|audit(?:ed)?\s*report/.test(combined) &&
              /download|pdf|file|upload|media|report|storage/.test(combined));
          if (looksPdf && !seenPdfTargets.has(abs)) {
            seenPdfTargets.add(abs);
            pdfDownloadQueue.push({
              url: abs,
              title: linkText || `${symbol} FY ${targetFy} Official Annual Report`,
              originPage: finalUrl,
            });
          }
        });
      }
    } catch {
      // Ignore unreachable candidate page and try next
    }
  }

  // Rank discovered PDF URLs so the exact FY (e.g. 2081/82) official report PDF is downloaded first
  pdfDownloadQueue.sort(
    (a, b) =>
      scoreAnnualReportUrlMatch(b.url, b.title, targetFy, companyName, symbol) -
      scoreAnnualReportUrlMatch(a.url, a.title, targetFy, companyName, symbol)
  );

  for (const pdfItem of pdfDownloadQueue.slice(0, 5)) {
    try {
      const { response: pdfRes, finalUrl } = await fetchWithRedirectGuard(
        pdfItem.url,
        fetchImpl,
        skipDnsCheck,
        22000,
        'application/pdf,*/*;q=0.8'
      );
      if (!pdfRes.ok) continue;
      const arrBuf = await pdfRes.arrayBuffer();
      if (arrBuf.byteLength === 0 || arrBuf.byteLength > MAX_PDF_BYTES) continue;
      const pdfBuf = Buffer.from(arrBuf);
      const contentType = (pdfRes.headers.get('content-type') || '').toLowerCase();
      const isActualPdf =
        contentType.includes('pdf') || pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-';
      if (!isActualPdf) continue;

      return await saveDownloadedOfficialPdfAndDistill({
        dataDir,
        vault,
        kb,
        symbol,
        companyName,
        sector,
        sectorGroup,
        targetFy,
        pdfBuf,
        pdfUrl: finalUrl,
        discoveredWebsiteUrl: pdfItem.originPage || discoveredWebsiteUrl || finalUrl,
        title: pdfItem.title,
      });
    } catch {
      // Try next discovered PDF URL
    }
  }

  return {
    distillation: null,
    downloadedNewFile: false,
    lockedReused: false,
    discoveredWebsiteUrl,
    archiveDoc: null,
  };
}

async function saveDownloadedOfficialPdfAndDistill(params: {
  dataDir: string;
  vault: FundamentalVault;
  kb: RegulatoryKnowledgeBase;
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  targetFy: string;
  pdfBuf: Buffer;
  pdfUrl: string;
  discoveredWebsiteUrl: string | null;
  title: string;
}): Promise<{
  distillation: AnnualReportAiFyDistillation;
  downloadedNewFile: boolean;
  lockedReused: boolean;
  discoveredWebsiteUrl: string | null;
  archiveDoc: KnowledgeArchiveDocument;
}> {
  const {
    dataDir,
    vault,
    kb,
    symbol,
    companyName,
    sector,
    sectorGroup,
    targetFy,
    pdfBuf,
    pdfUrl,
    discoveredWebsiteUrl,
    title,
  } = params;

  const archiveRoot = getArchiveRoot(dataDir);
  const pdfSymDir = safeArchiveResolve(archiveRoot, 'annual-reports', symbol);
  fs.mkdirSync(pdfSymDir, { recursive: true });

  const urlHash = sha1Short(pdfUrl);
  const safeFySlug = sanitizeSlug(targetFy, 'report');
  const titleSlug = sanitizeSlug(title, 'official-annual-report');
  const baseName = `${symbol}_${safeFySlug}_${titleSlug}_${urlHash}`;

  const pdfAbsPath = safeArchiveResolve(pdfSymDir, `${baseName}.pdf`);
  const txtAbsPath = safeArchiveResolve(pdfSymDir, `${baseName}.txt`);
  const distAbsPath = safeArchiveResolve(pdfSymDir, `${baseName}.distilled.json`);

  fs.writeFileSync(pdfAbsPath, pdfBuf);
  const pdfText = await extractPdfTextSafe(pdfBuf);
  fs.writeFileSync(txtAbsPath, pdfText, 'utf8');

  const dist = await distillFromLocalArchiveOnly({
    symbol,
    companyName,
    sector,
    fiscalYear: targetFy,
    sourceLabel: `Official Website PDF (${title})`,
    sourceUrl: pdfUrl,
    pdfBuffer: pdfBuf,
    extractedText: pdfText,
  });

  const savedFilePath = path.relative(process.cwd(), pdfAbsPath);
  const textFilePath = path.relative(process.cwd(), txtAbsPath);
  const distilledFilePath = path.relative(process.cwd(), distAbsPath);

  const enrichedDist: AnnualReportAiFyDistillation = {
    ...dist.distillation,
    cached: false,
    archiveStatus: 'downloaded_and_locked',
    archiveLocked: true,
    archivedFilePath: savedFilePath,
    discoveredWebsiteUrl: discoveredWebsiteUrl || pdfUrl,
    kbUpdated: true,
  };

  fs.writeFileSync(distAbsPath, JSON.stringify(enrichedDist, null, 2), 'utf8');

  const manifest = loadManifest(dataDir);
  const docId = `${symbol}:${targetFy}:${urlHash}`;
  const doc: KnowledgeArchiveDocument = {
    docId,
    symbol,
    companyName,
    fiscalYear: targetFy,
    docType: 'annual_report_pdf',
    title: title || `${symbol} FY ${targetFy} Official Website Annual Report`,
    sourceUrl: pdfUrl,
    savedFilePath,
    textFilePath,
    distilledFilePath,
    sha256: sha256Hex(pdfBuf),
    byteSize: pdfBuf.byteLength,
    textLength: pdfText.length,
    immutable: true,
    archivedAt: new Date().toISOString(),
    aiDistilled: dist.aiDistilled,
    modelUsed: dist.modelUsed,
    summarySnippet: enrichedDist.executiveSummary.slice(0, 260),
  };
  manifest[docId] = doc;
  saveManifest(dataDir, manifest);

  const cache = loadDeepDiveCache(vault);
  cache[`${symbol}:${targetFy}`] = enrichedDist;
  saveDeepDiveCache(vault, cache);

  kb.recordAnnualReportIngestion({
    symbol,
    companyName,
    sector,
    sectorGroup,
    fiscalYear: targetFy,
    sourceLabel: `Official Website Archive (${title})`,
    sourceUrl: pdfUrl,
    summary: enrichedDist.executiveSummary,
    tailwinds: [
      ...enrichedDist.growthHighlights.slice(0, 2),
      ...enrichedDist.upcomingBusinessPlans.slice(0, 1),
    ],
    riskFlags: enrichedDist.keyRisks.slice(0, 2),
    dividends: enrichedDist.dividendAndBonusDeclared,
  });

  return {
    distillation: enrichedDist,
    downloadedNewFile: true,
    lockedReused: false,
    discoveredWebsiteUrl: discoveredWebsiteUrl || pdfUrl,
    archiveDoc: doc,
  };
}

export async function scrapeAndArchiveShareSansar(
  store: MarketStore,
  vault: FundamentalVault,
  kb: RegulatoryKnowledgeBase,
  options: {
    symbol: string;
    downloadPdfs?: boolean;
    distillWithAi?: boolean;
    backfillQuarters?: boolean;
    maxPdfs?: number;
    dataDir?: string;
    fetchImpl?: typeof fetch;
  }
): Promise<ShareSansarArchiveScrapeResponse> {
  vault.initIfNeeded();
  kb.initIfNeeded();

  const symbol = sanitizeSymbol(options.symbol);
  const downloadPdfs = options.downloadPdfs !== false;
  const distillWithAi = options.distillWithAi !== false;
  const maxPdfs = Math.max(1, Math.min(8, options.maxPdfs ?? 4));
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : path.resolve(vault.vaultDir, '..', '..');
  const fetchImpl = options.fetchImpl ?? fetch;

  const { companyName, sector, sectorGroup } = resolveCompanyMeta(store, vault, symbol);
  const archiveRoot = getArchiveRoot(dataDir);
  const rawSymDir = safeArchiveResolve(archiveRoot, 'sharesansar-raw', symbol);
  const pdfSymDir = safeArchiveResolve(archiveRoot, 'annual-reports', symbol);
  fs.mkdirSync(rawSymDir, { recursive: true });
  fs.mkdirSync(pdfSymDir, { recursive: true });

  const manifest = loadManifest(dataDir);
  const errors: string[] = [];
  const touchedDocs: KnowledgeArchiveDocument[] = [];
  const cal = getNepalFiscalYearCalendarContext();

  const companyUrl = validateArchiveHttpUrl(
    `https://www.sharesansar.com/company/${symbol.toLowerCase()}`
  );

  let companyPageSaved = false;
  let rawHtmlPath: string | null = null;
  let rawTextPath: string | null = null;
  let discoveredPdfCount = 0;
  let newlyDownloadedCount = 0;
  let skippedImmutableCount = 0;
  let distilledCount = 0;

  let htmlContent = '';
  let plainText = '';
  let candidatePdfs: CandidatePdfLink[] = [];
  let extractedNews: ExtractedNewsItem[] = [];

  try {
    const res = await fetchWithTimeout(companyUrl, fetchImpl, 16000);
    if (!res.ok) {
      throw new Error(`ShareSansar company page returned HTTP ${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_HTML_BYTES) {
      throw new Error('ShareSansar HTML response exceeded 5 MB limit.');
    }
    htmlContent = buf.toString('utf8');
    const parsed = extractShareSansarCandidatesAndNews(htmlContent, companyUrl, symbol);
    plainText = parsed.plainText;
    candidatePdfs = parsed.pdfLinks;
    extractedNews = parsed.pastNews;

    const htmlAbsPath = safeArchiveResolve(rawSymDir, 'company-overview.html');
    const txtAbsPath = safeArchiveResolve(rawSymDir, 'company-overview.txt');
    const htmlSha = sha256Hex(htmlContent);
    const htmlDocId = `${symbol}:sharesansar-overview-html`;
    const existingHtmlDoc = manifest[htmlDocId];

    if (
      !existingHtmlDoc ||
      existingHtmlDoc.sha256 !== htmlSha ||
      !fs.existsSync(htmlAbsPath)
    ) {
      fs.writeFileSync(htmlAbsPath, htmlContent, 'utf8');
      fs.writeFileSync(txtAbsPath, plainText, 'utf8');
    }

    rawHtmlPath = path.relative(process.cwd(), htmlAbsPath);
    rawTextPath = path.relative(process.cwd(), txtAbsPath);
    companyPageSaved = true;

    const overviewDoc: KnowledgeArchiveDocument = {
      docId: htmlDocId,
      symbol,
      companyName,
      fiscalYear: null,
      docType: 'sharesansar_html',
      title: `${symbol} ShareSansar Company Profile & Disclosures`,
      sourceUrl: companyUrl,
      savedFilePath: rawHtmlPath,
      textFilePath: rawTextPath,
      distilledFilePath: existingHtmlDoc?.distilledFilePath ?? null,
      sha256: htmlSha,
      byteSize: Buffer.byteLength(htmlContent, 'utf8'),
      textLength: plainText.length,
      immutable: false, // live overview snapshot refreshes only if SHA changes
      archivedAt: new Date().toISOString(),
      aiDistilled: existingHtmlDoc?.aiDistilled ?? false,
      modelUsed: existingHtmlDoc?.modelUsed ?? null,
      summarySnippet: plainText.slice(0, 260) || null,
    };
    manifest[htmlDocId] = overviewDoc;
    touchedDocs.push(overviewDoc);
  } catch (err) {
    errors.push(
      err instanceof Error ? err.message : `Failed to scrape ShareSansar page for ${symbol}`
    );
  }

  // Also check ShareSansar announcements page for additional PDF/past-news links referencing this symbol
  try {
    const annUrl = validateArchiveHttpUrl('https://www.sharesansar.com/announcement');
    const annRes = await fetchWithTimeout(annUrl, fetchImpl, 12000);
    if (annRes.ok) {
      const annHtml = await annRes.text();
      const $ = cheerio.load(annHtml);
      const symRe = new RegExp(`\\b${symbol}\\b`, 'i');
      $('a[href]').each((_i, el) => {
        const href = ($(el).attr('href') || '').trim();
        const title = $(el).text().replace(/\s+/g, ' ').trim();
        const rowTxt = $(el).closest('tr, li, div').text().replace(/\s+/g, ' ').trim();
        if (!symRe.test(`${title} ${rowTxt}`)) return;
        let absUrl: string;
        try {
          absUrl = validateArchiveHttpUrl(new URL(href, annUrl).toString());
        } catch {
          return;
        }
        if (/\.pdf(?:$|[?#])/i.test(absUrl)) {
          if (!candidatePdfs.some((p) => p.url === absUrl)) {
            candidatePdfs.push({
              url: absUrl,
              title: title || `${symbol} Announcement PDF`,
              fiscalYear: inferFiscalYearFromText(`${title} ${rowTxt}`),
            });
          }
        } else if (title.length >= 15 && !extractedNews.some((n) => n.title === title)) {
          const dateMatch = rowTxt.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
          extractedNews.push({
            date: dateMatch ? dateMatch[1] : getNepalDateStr(),
            title,
            url: absUrl,
          });
        }
      });
    }
  } catch {
    // Announcement supplement is best-effort
  }

  // Save immutable past-news archive file if any announcements were extracted
  if (extractedNews.length > 0) {
    const newsJsonAbs = safeArchiveResolve(rawSymDir, 'past-news.json');
    const newsTxtAbs = safeArchiveResolve(rawSymDir, 'past-news.txt');
    let mergedNews: ExtractedNewsItem[] = extractedNews;
    if (fs.existsSync(newsJsonAbs)) {
      try {
        const prev = JSON.parse(fs.readFileSync(newsJsonAbs, 'utf8'));
        if (Array.isArray(prev)) {
          const seen = new Set(prev.map((x: ExtractedNewsItem) => x.title));
          mergedNews = [
            ...prev,
            ...extractedNews.filter((item) => !seen.has(item.title)),
          ].slice(0, 120);
        }
      } catch {
        // ignore corrupt prior file
      }
    }
    const newsJsonText = JSON.stringify(mergedNews, null, 2);
    const newsPlainText = mergedNews
      .map((n) => `[${n.date}] ${n.title}${n.url ? ` (${n.url})` : ''}`)
      .join('\n');
    fs.writeFileSync(newsJsonAbs, newsJsonText, 'utf8');
    fs.writeFileSync(newsTxtAbs, newsPlainText, 'utf8');

    const newsDocId = `${symbol}:sharesansar-past-news`;
    const newsDoc: KnowledgeArchiveDocument = {
      docId: newsDocId,
      symbol,
      companyName,
      fiscalYear: null,
      docType: 'sharesansar_news' as ArchiveDocumentType,
      title: `${symbol} ShareSansar Historical Announcements & Past News (${mergedNews.length} items)`,
      sourceUrl: companyUrl,
      savedFilePath: path.relative(process.cwd(), newsJsonAbs),
      textFilePath: path.relative(process.cwd(), newsTxtAbs),
      distilledFilePath: null,
      sha256: sha256Hex(newsJsonText),
      byteSize: Buffer.byteLength(newsJsonText, 'utf8'),
      textLength: newsPlainText.length,
      immutable: true,
      archivedAt: new Date().toISOString(),
      aiDistilled: false,
      modelUsed: null,
      summarySnippet: mergedNews.slice(0, 3).map((n) => n.title).join(' · ').slice(0, 260),
    };
    manifest[newsDocId] = newsDoc;
    touchedDocs.push(newsDoc);
  }

  discoveredPdfCount = candidatePdfs.length;

  // Archive PDFs permanently & never re-download immutable documents already saved on disk
  if (downloadPdfs && candidatePdfs.length > 0) {
    const cache = loadDeepDiveCache(vault);

    for (const candidate of candidatePdfs.slice(0, maxPdfs)) {
      const targetFy = candidate.fiscalYear || cal.previousCompletedFy;
      const urlHash = sha1Short(candidate.url);
      const docId = `${symbol}:${targetFy}:${urlHash}`;
      const existingDoc = manifest[docId];

      // Check permanent immutability guarantee: skip network download if already archived!
      if (existingDoc && existingDoc.immutable) {
        const existingAbs = path.resolve(process.cwd(), existingDoc.savedFilePath);
        if (fs.existsSync(existingAbs)) {
          skippedImmutableCount++;
          touchedDocs.push(existingDoc);
          continue;
        }
      }

      try {
        const safePdfUrl = validateArchiveHttpUrl(candidate.url);
        const pdfRes = await fetchWithTimeout(
          safePdfUrl,
          fetchImpl,
          20000,
          'application/pdf,*/*;q=0.8'
        );
        if (!pdfRes.ok) {
          errors.push(`PDF ${candidate.title}: HTTP ${pdfRes.status}`);
          continue;
        }
        const arrBuf = await pdfRes.arrayBuffer();
        if (arrBuf.byteLength === 0 || arrBuf.byteLength > MAX_PDF_BYTES) {
          errors.push(`PDF ${candidate.title}: invalid or exceeds 20 MB limit.`);
          continue;
        }
        const pdfBuf = Buffer.from(arrBuf);
        const contentType = (pdfRes.headers.get('content-type') || '').toLowerCase();
        const isActualPdf =
          contentType.includes('pdf') || pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-';

        if (!isActualPdf) {
          // Sometimes links lead to an attachment wrapper HTML page; skip non-PDF binaries
          errors.push(`Skipped non-PDF response at ${safePdfUrl}`);
          continue;
        }

        const safeFySlug = sanitizeSlug(targetFy, 'report');
        const titleSlug = sanitizeSlug(candidate.title, 'annual-report');
        const baseName = `${symbol}_${safeFySlug}_${titleSlug}_${urlHash}`;
        const pdfAbsPath = safeArchiveResolve(pdfSymDir, `${baseName}.pdf`);
        const txtAbsPath = safeArchiveResolve(pdfSymDir, `${baseName}.txt`);
        const distilledAbsPath = safeArchiveResolve(pdfSymDir, `${baseName}.distilled.json`);

        fs.writeFileSync(pdfAbsPath, pdfBuf);
        const pdfText = await extractPdfTextSafe(pdfBuf);
        fs.writeFileSync(txtAbsPath, pdfText, 'utf8');
        newlyDownloadedCount++;

        let distilledPathRel: string | null = null;
        let aiDistilled = false;
        let modelUsed: string | null = null;
        let summarySnippet: string | null = pdfText.slice(0, 260) || null;

        if (distillWithAi || pdfText.length > 80) {
          const dist = await distillFromLocalArchiveOnly({
            symbol,
            companyName,
            sector,
            fiscalYear: targetFy,
            sourceLabel: candidate.title,
            sourceUrl: safePdfUrl,
            pdfBuffer: pdfBuf,
            extractedText: pdfText || plainText,
          });
          fs.writeFileSync(distilledAbsPath, JSON.stringify(dist.distillation, null, 2), 'utf8');
          distilledPathRel = path.relative(process.cwd(), distilledAbsPath);
          aiDistilled = dist.aiDistilled;
          modelUsed = dist.modelUsed;
          summarySnippet = dist.distillation.executiveSummary.slice(0, 260);
          distilledCount++;

          // Populate vault FY distillation cache & regulatory KB directly from permanent archive
          cache[`${symbol}:${targetFy}`] = dist.distillation;
          kb.recordAnnualReportIngestion({
            symbol,
            companyName,
            sector,
            sectorGroup,
            fiscalYear: targetFy,
            sourceLabel: `Permanent Archive (${candidate.title})`,
            sourceUrl: safePdfUrl,
            summary: dist.distillation.executiveSummary,
            tailwinds: [
              ...dist.distillation.growthHighlights.slice(0, 2),
              ...dist.distillation.upcomingBusinessPlans.slice(0, 1),
            ],
            riskFlags: dist.distillation.keyRisks.slice(0, 2),
            dividends: dist.distillation.dividendAndBonusDeclared,
          });
        }

        const pdfDoc: KnowledgeArchiveDocument = {
          docId,
          symbol,
          companyName,
          fiscalYear: targetFy,
          docType: 'annual_report_pdf',
          title: candidate.title,
          sourceUrl: safePdfUrl,
          savedFilePath: path.relative(process.cwd(), pdfAbsPath),
          textFilePath: path.relative(process.cwd(), txtAbsPath),
          distilledFilePath: distilledPathRel,
          sha256: sha256Hex(pdfBuf),
          byteSize: pdfBuf.byteLength,
          textLength: pdfText.length,
          immutable: true,
          archivedAt: new Date().toISOString(),
          aiDistilled,
          modelUsed,
          summarySnippet,
        };
        manifest[docId] = pdfDoc;
        touchedDocs.push(pdfDoc);
      } catch (err) {
        errors.push(
          `PDF ${candidate.title}: ${err instanceof Error ? err.message : 'download failed'}`
        );
      }
    }

    if (distilledCount > 0) {
      saveDeepDiveCache(vault, cache);
    }
  }

  // Also distill directly from scraped ShareSansar HTML/text if no PDF existed on the page and requested
  if (distillWithAi && newlyDownloadedCount === 0 && plainText.length > 200) {
    const htmlDocId = `${symbol}:sharesansar-overview-html`;
    const existing = manifest[htmlDocId];
    if (existing && !existing.aiDistilled) {
      const targetFy = cal.previousCompletedFy;
      const distAbs = safeArchiveResolve(rawSymDir, 'company-overview.distilled.json');
      const dist = await distillFromLocalArchiveOnly({
        symbol,
        companyName,
        sector,
        fiscalYear: targetFy,
        sourceLabel: 'ShareSansar Company Overview',
        sourceUrl: companyUrl,
        extractedText: plainText,
      });
      fs.writeFileSync(distAbs, JSON.stringify(dist.distillation, null, 2), 'utf8');
      existing.distilledFilePath = path.relative(process.cwd(), distAbs);
      existing.aiDistilled = dist.aiDistilled;
      existing.modelUsed = dist.modelUsed;
      existing.summarySnippet = dist.distillation.executiveSummary.slice(0, 260);
      manifest[htmlDocId] = existing;
      distilledCount++;

      kb.recordAnnualReportIngestion({
        symbol,
        companyName,
        sector,
        sectorGroup,
        fiscalYear: targetFy,
        sourceLabel: 'ShareSansar Permanent Snapshot',
        sourceUrl: companyUrl,
        summary: dist.distillation.executiveSummary,
        tailwinds: dist.distillation.growthHighlights.slice(0, 2),
        riskFlags: dist.distillation.keyRisks.slice(0, 2),
      });
    }
  }

  let backfilledPeriodsCount = 0;
  let quartersBackfilled: string[] = [];
  const shouldBackfillQuarters =
    options.backfillQuarters !== undefined ? options.backfillQuarters : !options.fetchImpl;
  if (shouldBackfillQuarters) {
    try {
      const backfill = await scrapeHistoricalQuartersFromShareSansar(dataDir, symbol, {
        maxNewsArticles: 10,
      });
      if (backfill.errors.length > 0) {
        errors.push(...backfill.errors);
      }
      const ingestRes = ingestShareSansarHistoricalBackfill(vault, backfill);
      backfilledPeriodsCount = ingestRes.upsertedPeriods.length;
      quartersBackfilled = ingestRes.upsertedPeriods;

      if (backfill.articleSnapshots.length > 0 || backfill.announcementNotices.length > 0) {
        const histAbs = safeArchiveResolve(rawSymDir, 'historical-quarters.json');
        fs.writeFileSync(
          histAbs,
          JSON.stringify(
            {
              symbol,
              scrapedAt: new Date().toISOString(),
              newsArticlesScanned: backfill.newsArticlesScanned,
              newsTablesParsed: backfill.newsTablesParsed,
              announcementNotices: backfill.announcementNotices,
              periodsInSnapshot: backfill.mergedSnapshot?.periods ?? [],
            },
            null,
            2
          ),
          'utf8'
        );
      }
    } catch (histErr) {
      errors.push(
        `Historical quarters backfill: ${histErr instanceof Error ? histErr.message : 'failed'}`
      );
    }
  }

  saveManifest(dataDir, manifest);

  let companyNewsItemsCount = 0;
  let companyNewsNewItems = 0;
  let nepseAlphaStatus: ShareSansarArchiveScrapeResponse['nepseAlphaStatus'] = 'not_attempted';

  if (!options.fetchImpl) {
    try {
      const feedCrawl = await runDailyCompanyIntelCrawl(store, vault, kb, {
        symbol,
        dataDir,
        fetchArticles: true,
        includeNepseAlpha: true,
        distillWithAi,
        force: false,
      });
      const symRes = feedCrawl.results[0];
      if (symRes) {
        companyNewsItemsCount =
          symRes.counts.news +
          symRes.counts.events +
          symRes.counts.announcements +
          symRes.counts.dividends +
          symRes.counts.agms +
          symRes.counts.rightShares +
          symRes.counts.auctions;
        companyNewsNewItems = symRes.newItemsCount;
        nepseAlphaStatus = symRes.nepseAlphaStatus;
        for (const q of symRes.quarterlyPeriodsUpserted) {
          if (!quartersBackfilled.includes(q)) {
            quartersBackfilled.push(q);
            backfilledPeriodsCount++;
          }
        }
        if (symRes.errors.length > 0) {
          errors.push(...symRes.errors);
        }
      }
    } catch (feedErr) {
      errors.push(
        `Company news/NepseAlpha feed crawl: ${feedErr instanceof Error ? feedErr.message : 'failed'}`
      );
    }
  }

  return {
    symbol,
    companyName,
    scrapedAt: new Date().toISOString(),
    companyPageSaved,
    rawHtmlPath,
    rawTextPath,
    discoveredPdfCount,
    newlyDownloadedCount,
    skippedImmutableCount,
    distilledCount,
    backfilledPeriodsCount,
    quartersBackfilled,
    companyNewsItemsCount,
    companyNewsNewItems,
    nepseAlphaStatus,
    errors,
    documents: touchedDocs,
  };
}

interface LivePolicyCacheMap {
  [scopeKey: string]: LivePolicyIntelResponse;
}

function loadLivePolicyCache(dataDir: string): LivePolicyCacheMap {
  const repo = new FundamentalsRepository(getAppDb(dataDir));
  const fromDb = repo.getArchiveMisc<LivePolicyCacheMap>('live_policy_intel');
  if (fromDb && typeof fromDb === 'object' && !Array.isArray(fromDb)) {
    return fromDb;
  }
  try {
    const p = getLiveIntelCachePath(dataDir);
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      repo.setArchiveMisc('live_policy_intel', parsed);
      return parsed as LivePolicyCacheMap;
    }
    return {};
  } catch {
    return {};
  }
}

function saveLivePolicyCache(dataDir: string, cache: LivePolicyCacheMap): void {
  try {
    const repo = new FundamentalsRepository(getAppDb(dataDir));
    repo.setArchiveMisc('live_policy_intel', cache);
    const p = getLiveIntelCachePath(dataDir);
    const dir = path.dirname(p);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(p, JSON.stringify(cache, null, 2), 'utf8');
  } catch {
    // ignore disk cache error
  }
}

export function getCachedLivePolicyIntel(
  dataDir: string,
  symbol?: string
): LivePolicyIntelResponse {
  const cleanSym = symbol ? sanitizeSymbol(symbol) : null;
  const key = cleanSym || 'MARKET';
  const cache = loadLivePolicyCache(dataDir);
  const hit = cache[key];
  if (hit) {
    return { ...hit, cached: true };
  }
  return {
    generatedAt: new Date().toISOString(),
    scope: 'present_and_future_only',
    symbol: cleanSym,
    cached: true,
    geminiGrounded: false,
    items: [],
    citations: [],
    warning: cleanSym
      ? `No cached live present/future policy & rating feed yet for ${cleanSym}. Click Refresh Live Intel.`
      : 'No cached live present/future market policy feed yet. Click Refresh Live Intel.',
  };
}

export async function fetchLivePresentFutureIntel(
  store: MarketStore,
  vault: FundamentalVault,
  dataDir: string,
  options?: {
    symbol?: string;
    force?: boolean;
  }
): Promise<LivePolicyIntelResponse> {
  const cleanSym = options?.symbol ? sanitizeSymbol(options.symbol) : null;
  const scopeKey = cleanSym || 'MARKET';
  const force = Boolean(options?.force);

  const cache = loadLivePolicyCache(dataDir);
  const existing = cache[scopeKey];
  if (!force && existing) {
    const ageMs = Date.now() - Date.parse(existing.generatedAt);
    if (!Number.isNaN(ageMs) && ageMs < LIVE_POLICY_TTL_MS) {
      return { ...existing, cached: true };
    }
  }

  const ai = getAiClient();
  const todayIso = getNepalDateStr();

  if (!ai) {
    const fallback: LivePolicyIntelResponse = {
      generatedAt: new Date().toISOString(),
      scope: 'present_and_future_only',
      symbol: cleanSym,
      cached: false,
      geminiGrounded: false,
      items: existing?.items ?? [],
      citations: existing?.citations ?? [],
      warning:
        'GEMINI_API_KEY is not configured; add it in Settings > Secrets to pull live present & upcoming Rating Agency, Regulatory, and Government decisions.',
    };
    return fallback;
  }

  const meta = cleanSym ? resolveCompanyMeta(store, vault, cleanSym) : null;
  const targetDesc = cleanSym
    ? `NEPSE listed company ${cleanSym} (${meta?.companyName || cleanSym}, sector: ${meta?.sector || 'Equity'}) and its direct regulatory/macro environment in Nepal`
    : 'NEPSE stock market, banks, hydropower, insurance, and listed equities across Nepal';

  const prompt = `Search strictly for PRESENT and UPCOMING (2025–2026+, as of ${todayIso}) developments affecting ${targetDesc}.
DO NOT summarize old historical annual reports or past years' news — focus ONLY on current and forward-looking catalysts across these 4 categories:
1. Rating Agency: Latest ICRA Nepal ([ICRANP-IR]), CARE Ratings Nepal (CARE-NP), and Infomerics Credit Rating Nepal (IRN) rating actions, upgrades, downgrades, or outlook watches.
2. Regulatory Decision: Latest Nepal Rastra Bank (NRB) monetary/interest/CRR/loan-loss directives, Nepal Insurance Authority (NIA) solvency/paid-up rules, SEBON IPO/right-share/margin rules, NEPSE/CDSC lock-in or trading circulars.
3. Government Decision: Latest Government of Nepal / Ministry of Finance (MoF) budget tax changes, Electricity Regulatory Commission / NEA PPA tariffs, or fiscal/infrastructure policy decisions.
4. Present & Upcoming News: Current AGM schedules, upcoming dividend/book closure dates, pending right shares, or newly announced projects.

Respond strictly with ONE valid JSON object matching this exact schema:
{
  "items": [
    {
      "category": "Rating Agency" | "Regulatory Decision" | "Government Decision" | "Present & Upcoming News",
      "authority": "e.g. ICRA Nepal, CARE Ratings Nepal, Infomerics Nepal, NRB, SEBON, NIA, MoF Nepal",
      "publishedDate": "YYYY-MM-DD",
      "title": "Concise 8-14 word headline",
      "impact": "Positive" | "Neutral" | "Negative" | "Mixed",
      "summary": "2-sentence concrete present/forward investor takeaway",
      "affectedSymbols": ["SYMBOL1"],
      "url": "https://... or null"
    }
  ]
}`;

  const runCall = async (model: string): Promise<GenerateContentResponse> => {
    return ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });
  };

  let response: GenerateContentResponse;
  try {
    response = await runCall(PRIMARY_MODEL);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('NOT_FOUND')) {
      response = await runCall(FALLBACK_MODEL);
    } else {
      throw err;
    }
  }

  const parsed = parseJsonObjectSafe(response.text ?? '');
  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const citations: Array<{ title: string; uri: string }> = [];
  const seenUris = new Set<string>();
  for (const ch of chunks) {
    const uri = ch?.web?.uri;
    const title = ch?.web?.title || uri;
    if (uri && title && !seenUris.has(uri)) {
      seenUris.add(uri);
      citations.push({ title, uri });
    }
  }

  const rawItems = Array.isArray(parsed?.items) ? parsed!.items : [];
  const items: LivePolicyIntelItem[] = [];
  for (let i = 0; i < rawItems.length && items.length < 12; i++) {
    const r = rawItems[i];
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const catRaw = String(rec.category || '').trim();
    const category: LivePolicyIntelItem['category'] =
      catRaw === 'Rating Agency' ||
      catRaw === 'Regulatory Decision' ||
      catRaw === 'Government Decision'
        ? catRaw
        : 'Present & Upcoming News';
    const impRaw = String(rec.impact || '').trim();
    const impact: LivePolicyIntelItem['impact'] =
      impRaw === 'Positive' || impRaw === 'Negative' || impRaw === 'Mixed' ? impRaw : 'Neutral';

    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const summary = typeof rec.summary === 'string' ? rec.summary.trim() : '';
    if (!title || !summary) continue;

    let safeItemUrl: string | null = null;
    if (typeof rec.url === 'string' && rec.url.trim()) {
      try {
        const u = new URL(rec.url.trim());
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          safeItemUrl = u.toString();
        }
      } catch {
        safeItemUrl = null;
      }
    }

    const syms = Array.isArray(rec.affectedSymbols)
      ? rec.affectedSymbols
          .map((s) => String(s || '').trim().toUpperCase())
          .filter((s) => /^[A-Z0-9._-]{2,12}$/.test(s))
      : cleanSym
        ? [cleanSym]
        : [];

    items.push({
      id: `${scopeKey}_${sha1Short(`${title}|${rec.authority || ''}`)}`,
      category,
      authority: strOrFallback(rec.authority, 'Market Authority'),
      publishedDate: strOrFallback(rec.publishedDate, todayIso),
      title,
      impact,
      summary,
      affectedSymbols: syms.length > 0 ? syms : cleanSym ? [cleanSym] : [],
      url: safeItemUrl,
    });
  }

  const result: LivePolicyIntelResponse = {
    generatedAt: new Date().toISOString(),
    scope: 'present_and_future_only',
    symbol: cleanSym,
    cached: false,
    geminiGrounded: true,
    items,
    citations: citations.slice(0, 10),
    warning: items.length === 0 ? 'Gemini search returned no structured items for this query.' : null,
  };

  cache[scopeKey] = result;
  saveLivePolicyCache(dataDir, cache);
  return result;
}
