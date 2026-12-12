import dns from 'dns/promises';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import * as cheerio from 'cheerio';
import type {
  CompanyFundamentalDetailResponse,
  ScreenedCompanyRow,
} from '../../src/types/fundamental.ts';
import type {
  AnnualReportIntelligenceRecord,
  ComprehensiveValuationResult,
  FindingSentiment,
  ForensicRedFlagItem,
  ForensicRiskLevel,
  GemScreeningResponse,
  IntelligenceFindingItem,
  PostFyMonitorEntry,
  PostFyMonitorResponse,
  RegulatoryAgencyId,
  ReportDocumentType,
  ReportRegistryEntry,
  ReportSourceCategory,
  SeverityLevel,
  SourceReferenceEntry,
  ValuationAssumptionsConfig,
  ValuationImpactAssessmentItem,
  ValuationWorkspaceResponse,
  WhatChangedMyMindItem,
} from '../../src/types/valuation.ts';
import type { MarketStore } from '../marketStore.ts';
import { FundamentalVault } from '../fundamental/fundamentalVault.ts';
import {
  buildSectorPeerBenchmark,
  evaluateScreenerUniverse,
} from '../fundamental/investorScoringEngine.ts';
import { getActiveNepalFiscalQuarter } from '../fundamental/nepalCalendar.ts';
import { loadAllFundamentalAudits } from '../riskEngine.ts';
import {
  buildScreeningIndexEntry,
  computeInvestmentIntelligenceScores,
  detectForensicRedFlags,
  synthesizeBaselineIntelligence,
} from './forensicAndScoring.ts';
import {
  fySlugFromFiscalYear,
  KnowledgeBaseManager,
  sanitizeSymbol,
  sha256Hex,
} from './knowledgeBase.ts';
import { buildPerformanceHistory, computeComprehensiveValuation } from './valuationModels.ts';

const PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024; // 15 MB safety cap

function getAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to run live Gemini report analysis or search discovery.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isDisallowedIp(ip: string): boolean {
  if (!net.isIP(ip)) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast/reserved
    return false;
  }
  // IPv6 checks
  const low = ip.toLowerCase();
  if (
    low === '::' ||
    low === '::1' ||
    low.startsWith('fe80:') ||
    low.startsWith('fc') ||
    low.startsWith('fd') ||
    low.startsWith('::ffff:127.') ||
    low.startsWith('::ffff:10.') ||
    low.startsWith('::ffff:169.254.') ||
    low.startsWith('::ffff:192.168.')
  ) {
    return true;
  }
  return false;
}

/**
 * Validates that a user-supplied URL is a safe public HTTP/HTTPS endpoint (SSRF protection).
 */
export async function validatePublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid report URL syntax.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are permitted.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are not permitted.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Private or internal hostnames are blocked.');
  }

  if (net.isIP(host)) {
    if (isDisallowedIp(host)) {
      throw new Error('Private, loopback, or link-local IP addresses are blocked.');
    }
    return parsed;
  }

  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0) {
    throw new Error(`DNS lookup failed for ${host}.`);
  }
  for (const rec of records) {
    if (isDisallowedIp(rec.address)) {
      throw new Error(`Resolved address for ${host} is in a blocked private/metadata range.`);
    }
  }
  return parsed;
}

export async function fetchExternalReportSafely(rawUrl: string): Promise<{
  finalUrl: string;
  contentType: string;
  buffer: Buffer;
}> {
  let currentUrl = (await validatePublicHttpUrl(rawUrl)).toString();

  for (let hop = 0; hop < 4; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const resp = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'NEPSE-Valuation-Research-Agent/1.0',
          Accept: 'application/pdf,text/html,application/json,text/plain,*/*',
        },
      });

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) throw new Error('Redirect response missing Location header.');
        const nextUrl = new URL(loc, currentUrl).toString();
        currentUrl = (await validatePublicHttpUrl(nextUrl)).toString();
        continue;
      }

      if (!resp.ok) {
        throw new Error(`Source returned HTTP ${resp.status}.`);
      }

      const contentLen = Number(resp.headers.get('content-length') || '0');
      if (contentLen > MAX_DOWNLOAD_BYTES) {
        throw new Error(`Remote file exceeds 15 MB limit (${(contentLen / 1e6).toFixed(1)} MB).`);
      }

      const reader = resp.body?.getReader();
      if (!reader) {
        const ab = await resp.arrayBuffer();
        const buf = Buffer.from(ab);
        if (buf.byteLength > MAX_DOWNLOAD_BYTES) {
          throw new Error('Downloaded payload exceeds 15 MB limit.');
        }
        return {
          finalUrl: currentUrl,
          contentType: resp.headers.get('content-type') || 'application/octet-stream',
          buffer: buf,
        };
      }

      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_DOWNLOAD_BYTES) {
            throw new Error('Downloaded payload exceeds 15 MB size cap.');
          }
          chunks.push(value);
        }
      }
      return {
        finalUrl: currentUrl,
        contentType: resp.headers.get('content-type') || 'application/octet-stream',
        buffer: Buffer.concat(chunks),
      };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Too many HTTP redirects while fetching report.');
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const tryParse = (s: string): Record<string, unknown> | null => {
    try {
      const p = JSON.parse(s);
      return p && typeof p === 'object' && !Array.isArray(p)
        ? (p as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  const direct = tryParse(candidate);
  if (direct) return direct;
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first !== -1 && last > first) {
    return tryParse(candidate.slice(first, last + 1));
  }
  return null;
}

async function generateWithGeminiFallback(params: {
  contents: unknown;
  useSearch?: boolean;
}): Promise<{ response: GenerateContentResponse; model: string; searchGrounded: boolean }> {
  const ai = getAiClient();
  const attempts: Array<{ model: string; useSearch: boolean }> = params.useSearch
    ? [
        { model: PRIMARY_MODEL, useSearch: true },
        { model: FALLBACK_MODEL, useSearch: true },
        { model: FALLBACK_MODEL, useSearch: false },
      ]
    : [
        { model: PRIMARY_MODEL, useSearch: false },
        { model: FALLBACK_MODEL, useSearch: false },
      ];

  let lastErr: unknown = null;
  for (const att of attempts) {
    try {
      // Do NOT pass temperature/topP/topK to gemini-4-hydrogen
      const response = await ai.models.generateContent({
        model: att.model,
        contents: params.contents as never,
        config: att.useSearch ? { tools: [{ googleSearch: {} }] } : undefined,
      });
      return { response, model: att.model, searchGrounded: att.useSearch };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function normalizeFindingArray(
  raw: unknown,
  category: IntelligenceFindingItem['category'],
  symbol: string,
  fy: string,
  defaultSource: string
): IntelligenceFindingItem[] {
  if (!Array.isArray(raw)) return [];
  const today = new Date().toISOString().slice(0, 10);
  return raw
    .map((item, idx): IntelligenceFindingItem | null => {
      const o = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
      if (!o || !o.title || !o.shortExplanation) return null;
      const sentRaw = String(o.sentiment || 'neutral').toLowerCase();
      const sentiment: FindingSentiment =
        sentRaw === 'positive' || sentRaw === 'negative' ? sentRaw : 'neutral';
      const sevRaw = String(o.severity || 'medium').toLowerCase();
      const severity: SeverityLevel =
        sevRaw === 'low' || sevRaw === 'high' || sevRaw === 'critical' ? sevRaw : 'medium';
      const confRaw = String(o.confidence || 'medium').toLowerCase();
      const confidence =
        confRaw === 'high' || confRaw === 'low' ? confRaw : 'medium';
      return {
        id: `${symbol}:${category}:${idx}:${Date.now().toString(36)}`,
        title: String(o.title).trim(),
        category,
        sentiment,
        severity,
        shortExplanation: String(o.shortExplanation).trim(),
        whyInvestorsCare: String(o.whyInvestorsCare || o.financialImpact || 'Impacts earnings durability or capital allocation.').trim(),
        fiscalYear: String(o.fiscalYear || fy).trim(),
        reportingPeriod: String(o.reportingPeriod || fy).trim(),
        sourceReport: String(o.sourceReport || defaultSource).trim(),
        pageOrSection: String(o.pageOrSection || 'Report Disclosure').trim(),
        supportingEvidence: String(o.supportingEvidence || o.shortExplanation).trim(),
        financialImpact: String(o.financialImpact || 'See supporting evidence').trim(),
        valuationImpact: String(o.valuationImpact || 'Qualitative context; no auto-override applied').trim(),
        confidence,
        dateIdentified: String(o.dateIdentified || today).trim(),
        factType:
          o.factType === 'Reported Fact' ||
          o.factType === 'Calculated Figure' ||
          o.factType === 'Management Claim'
            ? o.factType
            : 'AI Interpretation',
        isNewVsPriorYear: Boolean(o.isNewVsPriorYear),
      };
    })
    .filter((x): x is IntelligenceFindingItem => x !== null);
}

function normalizeRedFlagArray(
  raw: unknown,
  symbol: string,
  fy: string,
  defaultSource: string
): ForensicRedFlagItem[] {
  if (!Array.isArray(raw)) return [];
  const today = new Date().toISOString().slice(0, 10);
  return raw
    .map((item, idx): ForensicRedFlagItem | null => {
      const o = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
      if (!o || !o.title || !o.shortExplanation) return null;
      const rRaw = String(o.riskLevel || 'Medium');
      const riskLevel: ForensicRiskLevel =
        rRaw === 'Low' || rRaw === 'High' || rRaw === 'Critical' ? rRaw : 'Medium';
      const confRaw = String(o.confidence || 'medium').toLowerCase();
      return {
        id: `${symbol}:ai-rf:${idx}:${Date.now().toString(36)}`,
        title: String(o.title).trim(),
        flagType:
          typeof o.flagType === 'string' && o.flagType.trim()
            ? (o.flagType as ForensicRedFlagItem['flagType'])
            : 'Internal Control / Disclosure Gap',
        riskLevel,
        shortExplanation: String(o.shortExplanation).trim(),
        supportingEvidence: String(o.supportingEvidence || o.shortExplanation).trim(),
        financialImplications: String(o.financialImplications || 'Requires conservative risk adjustment and footnote review.').trim(),
        fiscalYear: String(o.fiscalYear || fy).trim(),
        reportingPeriod: String(o.reportingPeriod || fy).trim(),
        sourceReport: String(o.sourceReport || defaultSource).trim(),
        pageOrSection: String(o.pageOrSection || 'Notes to Accounts').trim(),
        confidence: confRaw === 'high' || confRaw === 'low' ? confRaw : 'medium',
        dateIdentified: String(o.dateIdentified || today).trim(),
        verificationDisclaimer:
          'Disclosure or quantitative signal flagged for verification against audited financial notes; not an allegation of misconduct.',
      };
    })
    .filter((x): x is ForensicRedFlagItem => x !== null);
}

function normalizeWhatChangedMyMind(
  raw: unknown,
  symbol: string,
  fy: string,
  defaultSource: string
): WhatChangedMyMindItem[] {
  if (!Array.isArray(raw)) return [];
  const today = new Date().toISOString().slice(0, 10);
  return raw
    .map((item, idx): WhatChangedMyMindItem | null => {
      const o = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
      if (!o || !o.topic || !o.newDiscovery) return null;
      const impRaw = String(o.thesisImpact || 'Mixed / Reassess');
      const thesisImpact: WhatChangedMyMindItem['thesisImpact'] =
        impRaw === 'Strengthens' || impRaw === 'Weakens' ? impRaw : 'Mixed / Reassess';
      return {
        id: `${symbol}:wcmm:${idx}:${Date.now().toString(36)}`,
        topic: String(o.topic).trim(),
        previousBelief: String(o.previousBelief || 'Prior FY baseline view').trim(),
        newDiscovery: String(o.newDiscovery).trim(),
        whyItMatters: String(o.whyItMatters || 'Materially shifts thesis assumptions.').trim(),
        thesisImpact,
        intrinsicValueImpact: String(o.intrinsicValueImpact || 'Monitor margin & capital impact').trim(),
        fiscalYear: String(o.fiscalYear || fy).trim(),
        sourceReport: String(o.sourceReport || defaultSource).trim(),
        pageOrSection: String(o.pageOrSection || 'Annual Report').trim(),
        confidence:
          o.confidence === 'high' || o.confidence === 'low' ? o.confidence : 'medium',
        dateIdentified: String(o.dateIdentified || today).trim(),
      };
    })
    .filter((x): x is WhatChangedMyMindItem => x !== null);
}

function mergeDeterministicAndAiRedFlags(
  detFlags: ForensicRedFlagItem[],
  aiFlags: ForensicRedFlagItem[]
): ForensicRedFlagItem[] {
  const seen = new Set(detFlags.map((f) => f.title.toLowerCase()));
  const out = [...detFlags];
  for (const af of aiFlags) {
    if (!seen.has(af.title.toLowerCase())) {
      out.push(af);
      seen.add(af.title.toLowerCase());
    }
  }
  const order: Record<ForensicRiskLevel, number> = {
    Critical: 0,
    High: 1,
    Medium: 2,
    Low: 3,
  };
  return out.sort((a, b) => order[a.riskLevel] - order[b.riskLevel]);
}

export function buildValuationWorkspace(params: {
  symbol: string;
  store: MarketStore;
  vault: FundamentalVault;
  kb: KnowledgeBaseManager;
  benchmarkFdRatePct?: number;
  assumptionsOverride?: Partial<ValuationAssumptionsConfig>;
}): ValuationWorkspaceResponse {
  const {
    symbol,
    store,
    vault,
    kb,
    benchmarkFdRatePct = 6.5,
    assumptionsOverride,
  } = params;
  const sym = sanitizeSymbol(symbol);
  const { detail, metadata } = kb.ensureCompanyKnowledgeBase(
    sym,
    store,
    vault,
    benchmarkFdRatePct
  );

  const universe = evaluateScreenerUniverse(store, vault, {
    equityOnly: true,
    benchmarkFdRatePct,
  });
  const sectorRows = universe.rows.filter((r) => r.sector === detail.summary.sector);
  const valuation = computeComprehensiveValuation({
    store,
    detail,
    sectorRows,
    benchmarkFdRatePct,
    assumptionsOverride,
  });

  const audits = loadAllFundamentalAudits(store);
  const audit = audits[sym] ?? null;
  const persistedIntel = kb.getCompanyIntelligence(sym);
  const detFlags = detectForensicRedFlags(detail.statements, detail.summary.market, audit);
  const mergedFlags = persistedIntel
    ? mergeDeterministicAndAiRedFlags(detFlags, persistedIntel.redFlags)
    : detFlags;

  const scores = computeInvestmentIntelligenceScores({
    detail,
    valuation,
    redFlags: mergedFlags,
    audit,
    hasAnnualReportCoverage: Boolean(persistedIntel?.modelUsed || audit?.searchGrounded),
  });

  const intelligence = synthesizeBaselineIntelligence({
    detail,
    valuation,
    redFlags: mergedFlags,
    scores,
    audit,
    existingIntel: persistedIntel
      ? { ...persistedIntel, redFlags: mergedFlags }
      : null,
  });

  const perf = buildPerformanceHistory(detail.statements);
  const latest = detail.statements[0];
  const shares = latest?.metrics.outstandingShares.value ?? null;
  const marketCapNpr =
    shares !== null && valuation.currentMarketPrice !== null
      ? Math.round(shares * valuation.currentMarketPrice)
      : null;

  return {
    symbol: sym,
    companyName: detail.summary.companyName,
    sector: detail.summary.sector,
    sectorGroup: detail.summary.sectorGroup,
    latestAvailableFy: metadata.latestAvailableFy ?? latest?.fiscalYear ?? null,
    latestMarketPrice: valuation.currentMarketPrice,
    marketCapNpr,
    latestReportPublicationDate:
      metadata.latestPublicationDate ?? latest?.publicationDate ?? null,
    lastAgmDate: metadata.lastAgmDate,
    lastAnalysisUpdate: metadata.lastAnalysisUpdate,
    metadata,
    marketOverlay: detail.summary.market,
    growth: detail.growth,
    performanceHistory: perf.rows,
    trendDirectionSummary: perf.trendSummary,
    valuation,
    valuationHistory: kb.getCompanyValuationHistory(sym),
    sectorBenchmark: buildSectorPeerBenchmark(universe.rows, sym),
    intelligence,
    scores,
    reports: kb.getCompanyReports(sym),
    kbFiles: kb.listCompanyFiles(sym),
    statements: detail.statements,
  };
}

export function getGemScreeningResponse(
  store: MarketStore,
  vault: FundamentalVault,
  kb: KnowledgeBaseManager,
  benchmarkFdRatePct = 6.5
): GemScreeningResponse {
  let items = kb.getScreeningIndex();
  if (items.length === 0 || items.some((i) => i.gemConvictionScore === undefined)) {
    kb.rebuildIndexes(store, vault, { seedTopN: 25, benchmarkFdRatePct });
    items = kb.getScreeningIndex();
  }
  const sectors = Array.from(new Set(items.map((i) => i.sector))).sort();
  const agencyStats: Record<RegulatoryAgencyId, number> = {
    ICRA_NEPAL: 0,
    CARE_NEPAL: 0,
    NRB: 0,
    NIA: 0,
    SEBON: 0,
    NEPSE: 0,
    CDSC: 0,
  };
  let regulatoryCoverageCount = 0;
  let ratedCompaniesCount = 0;
  let strengthenedThesisCount = 0;

  for (const item of items) {
    if (item.regulatorySummary && item.regulatorySummary.coveredAgencies.length > 0) {
      regulatoryCoverageCount++;
      for (const ag of item.regulatorySummary.coveredAgencies) {
        if (ag in agencyStats) agencyStats[ag]++;
      }
    }
    if (item.regulatorySummary?.ratingGrade) {
      ratedCompaniesCount++;
    }
    if ((item.whatChangedMyMindSummary?.strengthensCount ?? 0) > 0) {
      strengthenedThesisCount++;
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    totalIndexed: items.length,
    gemsCount: items.filter((i) => i.isUndervaluedGem).length,
    valueTrapsCount: items.filter((i) => i.isValueTrapCandidate).length,
    sectors,
    items,
    regulatoryCoverageCount,
    ratedCompaniesCount,
    strengthenedThesisCount,
    agencyStats,
  };
}

function buildGeminiIntelPrompt(params: {
  symbol: string;
  companyName: string;
  sector: string;
  fiscalYear: string;
  periodLabel: string;
  priorSummary: string;
  statementContext: string;
  documentText?: string;
}): string {
  return `You are a senior institutional equity research & forensic accounting analyst specializing in Nepal Stock Exchange (NEPSE) companies.
Analyze "${params.symbol}" (${params.companyName}, Sector: ${params.sector}) for Fiscal Year ${params.fiscalYear} (${params.periodLabel}).

STRICT EVIDENCE & ANTI-FABRICATION RULES:
- Distinguish clearly between Verified Reported Facts, Calculated Figures, Management Claims, and AI Interpretations.
- NEVER fabricate numbers, segment figures, dates, or claims. If not verifiable, explicitly omit or state "Unavailable".
- Frame any red flags cautiously as signals for verification against audited footnotes — NEVER accuse anyone of fraud.
- Separate Report Publication Date from AGM Date accurately.

Existing Knowledge Base Context (prior FY / statements):
${params.priorSummary}

Normalized Statement Snapshot:
${params.statementContext}

${params.documentText ? `Extracted Document Text / Notes:\n${params.documentText.slice(0, 28000)}\n` : ''}

Return ONLY valid JSON (no prose outside JSON) matching this schema:
{
  "officialWebsiteUrl": "https://... or null",
  "investorRelationsUrl": "https://... or null",
  "publicationDate": "YYYY-MM-DD or null",
  "agmDate": "YYYY-MM-DD or null",
  "moatTrajectory": "Improving" | "Stable" | "Deteriorating" | "Insufficient Data",
  "businessNarrative": "Markdown multi-paragraph business model, segment mix, and competitive moat summary.",
  "managementNarrative": "Markdown management capital allocation, guidance vs delivery, and track record.",
  "governanceNarrative": "Markdown board/auditor/related-party/compliance disclosures.",
  "majorSurprises": [
    { "title": "...", "sentiment": "positive"|"negative"|"neutral", "severity": "low"|"medium"|"high"|"critical", "shortExplanation": "...", "whyInvestorsCare": "...", "sourceReport": "...", "pageOrSection": "...", "supportingEvidence": "...", "financialImpact": "...", "valuationImpact": "...", "confidence": "high"|"medium"|"low", "factType": "Reported Fact"|"Calculated Figure"|"Management Claim"|"AI Interpretation", "isNewVsPriorYear": true }
  ],
  "hiddenOpportunities": [ { "title": "...", "sentiment": "positive", "severity": "medium"|"high", "shortExplanation": "...", "whyInvestorsCare": "...", "sourceReport": "...", "pageOrSection": "...", "supportingEvidence": "...", "financialImpact": "...", "valuationImpact": "...", "confidence": "high"|"medium"|"low", "factType": "Reported Fact"|"AI Interpretation" } ],
  "criticalInformation": [ { "title": "...", "sentiment": "neutral"|"negative"|"positive", "severity": "high"|"medium", "shortExplanation": "...", "whyInvestorsCare": "...", "sourceReport": "...", "pageOrSection": "...", "supportingEvidence": "...", "financialImpact": "...", "valuationImpact": "...", "confidence": "high"|"medium"|"low", "factType": "Reported Fact" } ],
  "redFlags": [ { "title": "...", "flagType": "Cash Conversion Divergence"|"Receivables / Working Capital"|"Inventory Anomaly"|"Related-Party Transactions"|"Auditor / Governance Churn"|"Accounting Policy / Capitalization"|"Exceptional Income Dependence"|"Contingent Liabilities / Litigation"|"Leverage & Coverage Stress"|"Promoter Pledging / Encumbrance"|"Loss-Making Subsidiaries"|"Asset Quality / Credit Risk"|"Internal Control / Disclosure Gap", "riskLevel": "Low"|"Medium"|"High"|"Critical", "shortExplanation": "...", "supportingEvidence": "...", "financialImplications": "...", "sourceReport": "...", "pageOrSection": "...", "confidence": "high"|"medium"|"low" } ],
  "managementInsights": [ { "title": "...", "sentiment": "positive"|"neutral"|"negative", "severity": "medium", "shortExplanation": "...", "whyInvestorsCare": "...", "sourceReport": "...", "pageOrSection": "...", "supportingEvidence": "...", "financialImpact": "...", "valuationImpact": "...", "confidence": "medium", "factType": "Management Claim"|"AI Interpretation" } ],
  "competitiveAdvantages": [ { "title": "...", "sentiment": "positive"|"neutral", "severity": "medium"|"high", "shortExplanation": "...", "whyInvestorsCare": "...", "sourceReport": "...", "pageOrSection": "...", "supportingEvidence": "...", "financialImpact": "...", "valuationImpact": "...", "confidence": "high"|"medium", "factType": "Reported Fact"|"AI Interpretation" } ],
  "yoyChanges": [ { "title": "...", "sentiment": "positive"|"negative"|"neutral", "severity": "medium", "shortExplanation": "...", "whyInvestorsCare": "...", "sourceReport": "...", "pageOrSection": "...", "supportingEvidence": "...", "financialImpact": "...", "valuationImpact": "...", "confidence": "high", "factType": "Reported Fact" } ],
  "whatChangedMyMind": [
    { "topic": "...", "previousBelief": "...", "newDiscovery": "...", "whyItMatters": "...", "thesisImpact": "Strengthens"|"Weakens"|"Mixed / Reassess", "intrinsicValueImpact": "...", "sourceReport": "...", "pageOrSection": "...", "confidence": "high"|"medium"|"low" }
  ],
  "whatMarketMightBeMissing": {
    "mostOverlooked": "...",
    "biggestUpsideCatalyst": "...",
    "biggestHiddenRisk": "...",
    "multibaggerPath": "...",
    "permanentImpairmentRisk": "...",
    "pricedInAssessment": "...",
    "thesisInvalidationEvidence": "..."
  }
}`;
}

export async function runInitialCompanyResearch(params: {
  symbol: string;
  store: MarketStore;
  vault: FundamentalVault;
  kb: KnowledgeBaseManager;
  benchmarkFdRatePct?: number;
}): Promise<ValuationWorkspaceResponse> {
  const { symbol, store, vault, kb, benchmarkFdRatePct = 6.5 } = params;
  const sym = sanitizeSymbol(symbol);
  const { detail, valuation } = kb.ensureCompanyKnowledgeBase(
    sym,
    store,
    vault,
    benchmarkFdRatePct
  );
  const latest = detail.statements[0];
  const fy = latest?.fiscalYear || 'Latest';
  const prevMeta = kb.getCompanyMetadata(sym);
  const priorIntel = kb.getCompanyIntelligence(sym);

  const statementCtx = detail.statements
    .slice(0, 6)
    .map(
      (s) =>
        `${s.periodLabel}: EPS ${s.metrics.eps.value ?? 'N/A'}, NetProfit Rs ${s.metrics.netProfit.value ? (s.metrics.netProfit.value / 1e7).toFixed(2) + 'Cr' : 'N/A'}, ROE ${s.metrics.roePct.value ?? 'N/A'}%, BVPS ${s.metrics.bvps.value ?? 'N/A'}, NPL ${s.metrics.nplPct.value ?? 'N/A'}%`
    )
    .join('\n');

  const prompt = buildGeminiIntelPrompt({
    symbol: sym,
    companyName: detail.summary.companyName,
    sector: detail.summary.sector,
    fiscalYear: fy,
    periodLabel: latest?.periodLabel || fy,
    priorSummary: priorIntel
      ? `Previous verdict: ${priorIntel.verdict}. Rationale: ${priorIntel.verdictRationale}`
      : 'Initial deep fundamental research run.',
    statementContext: statementCtx,
  });

  const { response, model, searchGrounded } = await generateWithGeminiFallback({
    contents: `Use Google Search to retrieve official investor relations pages, latest annual/quarterly disclosures, AGM announcements, auditor notes, and governance updates for Nepal Stock Exchange company ${sym} (${detail.summary.companyName}).\n\n${prompt}`,
    useSearch: true,
  });

  const rawText = (response.text || '').trim();
  const parsed = extractJsonObject(rawText);
  if (!parsed) {
    throw new Error('Gemini returned unstructured research output; could not parse JSON.');
  }

  const defaultSource = searchGrounded
    ? `Google Search Grounded Filings (${fy})`
    : `Gemini Analytical Review (${fy})`;

  const detFlags = detectForensicRedFlags(detail.statements, detail.summary.market);
  const aiFlags = normalizeRedFlagArray(parsed.redFlags, sym, fy, defaultSource);
  const combinedFlags = mergeDeterministicAndAiRedFlags(detFlags, aiFlags);

  const prelimScores = computeInvestmentIntelligenceScores({
    detail,
    valuation,
    redFlags: combinedFlags,
    hasAnnualReportCoverage: true,
  });

  const majorSurprises = normalizeFindingArray(parsed.majorSurprises, 'major_surprise', sym, fy, defaultSource);
  const hiddenOpportunities = normalizeFindingArray(parsed.hiddenOpportunities, 'hidden_opportunity', sym, fy, defaultSource);
  const criticalInformation = normalizeFindingArray(parsed.criticalInformation, 'critical_info', sym, fy, defaultSource);
  const managementInsights = normalizeFindingArray(parsed.managementInsights, 'management_insight', sym, fy, defaultSource);
  const competitiveAdvantages = normalizeFindingArray(parsed.competitiveAdvantages, 'competitive_advantage', sym, fy, defaultSource);
  const yoyChanges = normalizeFindingArray(parsed.yoyChanges, 'yoy_change', sym, fy, defaultSource);
  const whatChangedMyMind = normalizeWhatChangedMyMind(parsed.whatChangedMyMind, sym, fy, defaultSource);

  const wmmRaw = (parsed.whatMarketMightBeMissing || {}) as Record<string, unknown>;
  const synthetic = synthesizeBaselineIntelligence({
    detail,
    valuation,
    redFlags: combinedFlags,
    scores: prelimScores,
  });

  const valuationImpacts: ValuationImpactAssessmentItem[] = [
    ...majorSurprises.slice(0, 2),
    ...hiddenOpportunities.slice(0, 2),
    ...criticalInformation.slice(0, 1),
  ].map((f) => ({
    findingId: f.id,
    findingTitle: f.title,
    whatWasDiscovered: f.shortExplanation,
    whereFound: `${f.sourceReport} · ${f.pageOrSection}`,
    whyImportant: f.whyInvestorsCare,
    sentiment: f.sentiment,
    recurrence: f.isNewVsPriorYear ? 'New' : 'Recurring',
    potentialFinancialImpact: f.financialImpact,
    affectedDrivers: ['Revenue', 'Margins'],
    changesIntrinsicValue: f.factType === 'Reported Fact',
    affectsMarginOfSafety: true,
    monitorNext: `Verify in next ${sym} quarterly/annual report.`,
    speculativeNote: f.factType === 'AI Interpretation' ? 'Speculative interpretation; not auto-applied to DCF.' : 'Grounded in disclosed filings.',
  }));

  const fullIntel: AnnualReportIntelligenceRecord = {
    ...synthetic,
    latestFiscalYear: fy,
    generatedAt: new Date().toISOString(),
    modelUsed: model,
    searchGrounded,
    majorSurprises: majorSurprises.length > 0 ? majorSurprises : synthetic.majorSurprises,
    hiddenOpportunities: hiddenOpportunities.length > 0 ? hiddenOpportunities : synthetic.hiddenOpportunities,
    criticalInformation: criticalInformation.length > 0 ? criticalInformation : synthetic.criticalInformation,
    redFlags: combinedFlags,
    managementInsights: managementInsights.length > 0 ? managementInsights : synthetic.managementInsights,
    competitiveAdvantages: competitiveAdvantages.length > 0 ? competitiveAdvantages : synthetic.competitiveAdvantages,
    moatTrajectory:
      parsed.moatTrajectory === 'Improving' ||
      parsed.moatTrajectory === 'Stable' ||
      parsed.moatTrajectory === 'Deteriorating'
        ? parsed.moatTrajectory
        : synthetic.moatTrajectory,
    yoyChanges: yoyChanges.length > 0 ? yoyChanges : synthetic.yoyChanges,
    whatChangedMyMind: whatChangedMyMind.length > 0 ? whatChangedMyMind : synthetic.whatChangedMyMind,
    valuationImpacts: valuationImpacts.length > 0 ? valuationImpacts : synthetic.valuationImpacts,
    whatMarketMightBeMissing: {
      mostOverlooked: String(wmmRaw.mostOverlooked || synthetic.whatMarketMightBeMissing.mostOverlooked),
      biggestUpsideCatalyst: String(wmmRaw.biggestUpsideCatalyst || synthetic.whatMarketMightBeMissing.biggestUpsideCatalyst),
      biggestHiddenRisk: String(wmmRaw.biggestHiddenRisk || synthetic.whatMarketMightBeMissing.biggestHiddenRisk),
      multibaggerPath: String(wmmRaw.multibaggerPath || synthetic.whatMarketMightBeMissing.multibaggerPath),
      permanentImpairmentRisk: String(wmmRaw.permanentImpairmentRisk || synthetic.whatMarketMightBeMissing.permanentImpairmentRisk),
      pricedInAssessment: String(wmmRaw.pricedInAssessment || synthetic.whatMarketMightBeMissing.pricedInAssessment),
      thesisInvalidationEvidence: String(wmmRaw.thesisInvalidationEvidence || synthetic.whatMarketMightBeMissing.thesisInvalidationEvidence),
    },
  };

  const pubDate =
    typeof parsed.publicationDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.publicationDate)
      ? parsed.publicationDate
      : prevMeta?.latestPublicationDate ?? latest?.publicationDate ?? null;
  const agmDate =
    typeof parsed.agmDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.agmDate)
      ? parsed.agmDate
      : prevMeta?.lastAgmDate ?? null;

  const perf = buildPerformanceHistory(detail.statements);
  const fyRecs = detail.statements.filter((s) => s.fiscalYear === fy);

  kb.writeCompanyDistillation({
    symbol: sym,
    companyName: detail.summary.companyName,
    sector: detail.summary.sector,
    sectorGroup: detail.summary.sectorGroup,
    fiscalYear: fy,
    recordsForFy: fyRecs.length > 0 ? fyRecs : detail.statements.slice(0, 2),
    performanceRows: perf.rows,
    valuation,
    intelligence: fullIntel,
    sourceReferences: [
      {
        reportId: `${sym}:${fySlugFromFiscalYear(fy)}:GEMINI_SEARCH`,
        title: `${sym} Search-Grounded Annual & Filing Intelligence`,
        documentType: 'Annual Report',
        fiscalYear: fy,
        reportingPeriod: latest?.periodLabel || fy,
        publicationDate: pubDate,
        sourceUrl: typeof parsed.investorRelationsUrl === 'string' ? parsed.investorRelationsUrl : null,
        sourceCategory: 'Google Search Discovery',
        pageOrSection: 'IR & Exchange Filings',
        contentHash: sha256Hex(`${sym}:${fy}:${rawText.slice(0, 200)}`),
        retrievedAt: new Date().toISOString(),
        archivePath: null,
        statementBasis: 'Standalone',
        currencyUnit: 'NPR',
      },
    ],
    publicationDate: pubDate,
    agmDate,
    officialWebsiteUrl: typeof parsed.officialWebsiteUrl === 'string' ? parsed.officialWebsiteUrl : null,
    investorRelationsUrl: typeof parsed.investorRelationsUrl === 'string' ? parsed.investorRelationsUrl : null,
    overwriteCurrentFy: true,
    eventType: 'Gemini Research Update',
    eventSummary: `Completed search-grounded intelligence discovery for ${fy} (${model}).`,
    businessNarrative: typeof parsed.businessNarrative === 'string' ? parsed.businessNarrative : undefined,
    managementNarrative: typeof parsed.managementNarrative === 'string' ? parsed.managementNarrative : undefined,
    governanceNarrative: typeof parsed.governanceNarrative === 'string' ? parsed.governanceNarrative : undefined,
  });

  kb.updateValuationSnapshotScore(sym, fy, prelimScores.overallScore, fullIntel.verdict, valuation);
  kb.rebuildIndexes(store, vault, { seedTopN: 0, benchmarkFdRatePct });

  return buildValuationWorkspace({ symbol: sym, store, vault, kb, benchmarkFdRatePct });
}

export async function ingestAndAnalyzeReport(params: {
  symbol: string;
  fiscalYear: string;
  documentType: ReportDocumentType;
  sourceCategory: ReportSourceCategory;
  sourceUrl?: string | null;
  publicationDate?: string | null;
  agmDate?: string | null;
  fileName?: string | null;
  fileBase64Pdf?: string | null;
  rawText?: string | null;
  force?: boolean;
  store: MarketStore;
  vault: FundamentalVault;
  kb: KnowledgeBaseManager;
  benchmarkFdRatePct?: number;
}): Promise<{
  skippedDuplicate: boolean;
  reportEntry: ReportRegistryEntry;
  workspace: ValuationWorkspaceResponse;
}> {
  const { kb } = params;
  const sym = sanitizeSymbol(params.symbol);
  const benchmarkFdRatePct = params.benchmarkFdRatePct ?? 6.5;
  const { detail, valuation, metadata } = kb.ensureCompanyKnowledgeBase(
    sym,
    params.store,
    params.vault,
    benchmarkFdRatePct
  );

  let payloadBuffer: Buffer | null = null;
  let contentType = 'text/plain';
  let extractedText = (params.rawText || '').trim();
  let resolvedUrl = params.sourceUrl ? params.sourceUrl.trim() : null;
  let fileFormat: ReportRegistryEntry['fileFormat'] = 'text';

  if (params.fileBase64Pdf) {
    const cleanB64 = params.fileBase64Pdf.replace(/^data:application\/pdf;base64,/, '').trim();
    payloadBuffer = Buffer.from(cleanB64, 'base64');
    if (payloadBuffer.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error('Uploaded PDF exceeds 15 MB limit.');
    }
    contentType = 'application/pdf';
    fileFormat = 'pdf';
  } else if (resolvedUrl) {
    const fetched = await fetchExternalReportSafely(resolvedUrl);
    resolvedUrl = fetched.finalUrl;
    contentType = fetched.contentType.toLowerCase();
    payloadBuffer = fetched.buffer;
    if (contentType.includes('pdf') || resolvedUrl.toLowerCase().endsWith('.pdf')) {
      fileFormat = 'pdf';
    } else if (contentType.includes('html')) {
      fileFormat = 'html';
      const $ = cheerio.load(payloadBuffer.toString('utf8'));
      $('script,style,nav,footer').remove();
      extractedText = $('body').text().replace(/\s+/g, ' ').trim();
    } else {
      fileFormat = contentType.includes('json') ? 'json' : 'text';
      extractedText = payloadBuffer.toString('utf8');
    }
  } else if (!extractedText) {
    throw new Error('Provide a public report URL, a PDF file, or pasted report text to analyze.');
  }

  const hashInput = payloadBuffer ?? Buffer.from(extractedText, 'utf8');
  const contentHash = sha256Hex(hashInput);

  if (!params.force && metadata.processedReportHashes.includes(contentHash)) {
    const existingReg = kb
      .getCompanyReports(sym)
      .find((r) => r.contentHash === contentHash) ?? {
      reportId: `${sym}:${contentHash.slice(0, 10)}`,
      symbol: sym,
      companyName: detail.summary.companyName,
      documentType: params.documentType,
      fiscalYear: params.fiscalYear,
      reportingPeriod: params.fiscalYear,
      publicationDate: params.publicationDate ?? null,
      collectedAt: new Date().toISOString(),
      sourceUrl: resolvedUrl,
      sourceCategory: params.sourceCategory,
      contentHash,
      fileFormat,
      status: 'Processed',
      archivePath: null,
    };
    return {
      skippedDuplicate: true,
      reportEntry: existingReg,
      workspace: buildValuationWorkspace({
        symbol: sym,
        store: params.store,
        vault: params.vault,
        kb,
        benchmarkFdRatePct,
      }),
    };
  }

  const priorIntel = kb.getCompanyIntelligence(sym);
  const fy = params.fiscalYear.trim() || detail.statements[0]?.fiscalYear || 'Latest';
  const sourceLabel = `${params.documentType} (${fy}${params.fileName ? ` · ${params.fileName}` : ''})`;

  const statementCtx = detail.statements
    .slice(0, 4)
    .map(
      (s) =>
        `${s.periodLabel}: EPS ${s.metrics.eps.value ?? 'N/A'}, NetProfit Rs ${s.metrics.netProfit.value ? (s.metrics.netProfit.value / 1e7).toFixed(2) + 'Cr' : 'N/A'}, ROE ${s.metrics.roePct.value ?? 'N/A'}%`
    )
    .join('\n');

  const promptText = buildGeminiIntelPrompt({
    symbol: sym,
    companyName: detail.summary.companyName,
    sector: detail.summary.sector,
    fiscalYear: fy,
    periodLabel: `${fy} ${params.documentType}`,
    priorSummary: priorIntel
      ? `Previous FY ${priorIntel.latestFiscalYear} Verdict: ${priorIntel.verdict}. Rationale: ${priorIntel.verdictRationale}. Prior Key Red Flags: ${priorIntel.redFlags.map((r) => r.title).join('; ') || 'None'}`
      : 'First report analysis in knowledge base.',
    statementContext: statementCtx,
    documentText: fileFormat === 'pdf' ? undefined : extractedText,
  });

  const contentsPayload =
    fileFormat === 'pdf' && payloadBuffer
      ? [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: payloadBuffer.toString('base64'),
            },
          },
          promptText,
        ]
      : promptText;

  const { response, model, searchGrounded } = await generateWithGeminiFallback({
    contents: contentsPayload,
    useSearch: false,
  });

  const rawOut = (response.text || '').trim();
  const parsed = extractJsonObject(rawOut);
  if (!parsed) {
    throw new Error('Gemini could not structure JSON intelligence from this report.');
  }

  const detFlags = detectForensicRedFlags(detail.statements, detail.summary.market);
  const aiFlags = normalizeRedFlagArray(parsed.redFlags, sym, fy, sourceLabel);
  const combinedFlags = mergeDeterministicAndAiRedFlags(detFlags, aiFlags);

  const prelimScores = computeInvestmentIntelligenceScores({
    detail,
    valuation,
    redFlags: combinedFlags,
    hasAnnualReportCoverage: true,
  });

  const majorSurprises = normalizeFindingArray(parsed.majorSurprises, 'major_surprise', sym, fy, sourceLabel);
  const hiddenOpportunities = normalizeFindingArray(parsed.hiddenOpportunities, 'hidden_opportunity', sym, fy, sourceLabel);
  const criticalInformation = normalizeFindingArray(parsed.criticalInformation, 'critical_info', sym, fy, sourceLabel);
  const managementInsights = normalizeFindingArray(parsed.managementInsights, 'management_insight', sym, fy, sourceLabel);
  const competitiveAdvantages = normalizeFindingArray(parsed.competitiveAdvantages, 'competitive_advantage', sym, fy, sourceLabel);
  const yoyChanges = normalizeFindingArray(parsed.yoyChanges, 'yoy_change', sym, fy, sourceLabel);
  const whatChangedMyMind = normalizeWhatChangedMyMind(parsed.whatChangedMyMind, sym, fy, sourceLabel);

  const synthetic = synthesizeBaselineIntelligence({
    detail,
    valuation,
    redFlags: combinedFlags,
    scores: prelimScores,
  });

  const wmmRaw = (parsed.whatMarketMightBeMissing || {}) as Record<string, unknown>;
  const fullIntel: AnnualReportIntelligenceRecord = {
    ...synthetic,
    latestFiscalYear: fy,
    generatedAt: new Date().toISOString(),
    modelUsed: model,
    searchGrounded,
    majorSurprises: majorSurprises.length > 0 ? majorSurprises : synthetic.majorSurprises,
    hiddenOpportunities: hiddenOpportunities.length > 0 ? hiddenOpportunities : synthetic.hiddenOpportunities,
    criticalInformation: criticalInformation.length > 0 ? criticalInformation : synthetic.criticalInformation,
    redFlags: combinedFlags,
    managementInsights: managementInsights.length > 0 ? managementInsights : synthetic.managementInsights,
    competitiveAdvantages: competitiveAdvantages.length > 0 ? competitiveAdvantages : synthetic.competitiveAdvantages,
    moatTrajectory:
      parsed.moatTrajectory === 'Improving' ||
      parsed.moatTrajectory === 'Stable' ||
      parsed.moatTrajectory === 'Deteriorating'
        ? parsed.moatTrajectory
        : synthetic.moatTrajectory,
    yoyChanges: yoyChanges.length > 0 ? yoyChanges : synthetic.yoyChanges,
    whatChangedMyMind: whatChangedMyMind.length > 0 ? whatChangedMyMind : synthetic.whatChangedMyMind,
    whatMarketMightBeMissing: {
      mostOverlooked: String(wmmRaw.mostOverlooked || synthetic.whatMarketMightBeMissing.mostOverlooked),
      biggestUpsideCatalyst: String(wmmRaw.biggestUpsideCatalyst || synthetic.whatMarketMightBeMissing.biggestUpsideCatalyst),
      biggestHiddenRisk: String(wmmRaw.biggestHiddenRisk || synthetic.whatMarketMightBeMissing.biggestHiddenRisk),
      multibaggerPath: String(wmmRaw.multibaggerPath || synthetic.whatMarketMightBeMissing.multibaggerPath),
      permanentImpairmentRisk: String(wmmRaw.permanentImpairmentRisk || synthetic.whatMarketMightBeMissing.permanentImpairmentRisk),
      pricedInAssessment: String(wmmRaw.pricedInAssessment || synthetic.whatMarketMightBeMissing.pricedInAssessment),
      thesisInvalidationEvidence: String(wmmRaw.thesisInvalidationEvidence || synthetic.whatMarketMightBeMissing.thesisInvalidationEvidence),
    },
  };

  // Archive reference (store small extracted text locally if helpful, keep raw PDFs out of git via manifest)
  const reportId = `${sym}:${fySlugFromFiscalYear(fy)}:${contentHash.slice(0, 10)}`;
  const pubDate =
    params.publicationDate ||
    (typeof parsed.publicationDate === 'string' ? parsed.publicationDate : null);
  const agmDate =
    params.agmDate ||
    (typeof parsed.agmDate === 'string' ? parsed.agmDate : null);

  const reportEntry: ReportRegistryEntry = {
    reportId,
    symbol: sym,
    companyName: detail.summary.companyName,
    documentType: params.documentType,
    fiscalYear: fy,
    reportingPeriod: `${fy} ${params.documentType}`,
    publicationDate: pubDate,
    collectedAt: new Date().toISOString(),
    sourceUrl: resolvedUrl,
    sourceCategory: params.sourceCategory,
    contentHash,
    fileFormat,
    status: 'Processed',
    archivePath: resolvedUrl || `archive/manifest:${reportId}`,
  };

  kb.appendReportToRegistry(reportEntry, {
    reportId,
    symbol: sym,
    fiscalYear: fy,
    documentType: params.documentType,
    fileName: params.fileName || `${sym}_${fySlugFromFiscalYear(fy)}.${fileFormat}`,
    contentHash,
    sourceUrl: resolvedUrl,
    storedLocally: false,
    localRelativePath: null,
    recordedAt: reportEntry.collectedAt,
  });

  const perf = buildPerformanceHistory(detail.statements);
  const fyRecs = detail.statements.filter((s) => s.fiscalYear === fy);

  // Overwrite ONLY the target FY directory (never earlier FY folders!)
  kb.writeCompanyDistillation({
    symbol: sym,
    companyName: detail.summary.companyName,
    sector: detail.summary.sector,
    sectorGroup: detail.summary.sectorGroup,
    fiscalYear: fy,
    recordsForFy: fyRecs.length > 0 ? fyRecs : detail.statements.slice(0, 1),
    performanceRows: perf.rows,
    valuation,
    intelligence: fullIntel,
    sourceReferences: [
      {
        reportId,
        title: sourceLabel,
        documentType: params.documentType,
        fiscalYear: fy,
        reportingPeriod: `${fy} ${params.documentType}`,
        publicationDate: pubDate,
        sourceUrl: resolvedUrl,
        sourceCategory: params.sourceCategory,
        pageOrSection: 'Full Document OCR / Text Extraction',
        contentHash,
        retrievedAt: reportEntry.collectedAt,
        archivePath: reportEntry.archivePath,
        statementBasis: 'Standalone',
        currencyUnit: 'NPR',
      },
    ],
    publicationDate: pubDate,
    agmDate,
    overwriteCurrentFy: true,
    eventType: 'New Report Processed',
    eventSummary: `Ingested & analyzed ${sourceLabel} (${model}).`,
    reportHash: contentHash,
    businessNarrative: typeof parsed.businessNarrative === 'string' ? parsed.businessNarrative : undefined,
    managementNarrative: typeof parsed.managementNarrative === 'string' ? parsed.managementNarrative : undefined,
    governanceNarrative: typeof parsed.governanceNarrative === 'string' ? parsed.governanceNarrative : undefined,
  });

  kb.updateValuationSnapshotScore(sym, fy, prelimScores.overallScore, fullIntel.verdict, valuation);
  kb.rebuildIndexes(params.store, params.vault, { seedTopN: 0, benchmarkFdRatePct });

  return {
    skippedDuplicate: false,
    reportEntry,
    workspace: buildValuationWorkspace({
      symbol: sym,
      store: params.store,
      vault: params.vault,
      kb,
      benchmarkFdRatePct,
    }),
  };
}

export class PostFyResearchMonitor {
  private readonly kb: KnowledgeBaseManager;
  private readonly statePath: string;
  private running = false;
  private lastRunAt: string | null = null;
  private recentLogs: PostFyMonitorResponse['recentLogs'] = [];

  constructor(kb: KnowledgeBaseManager) {
    this.kb = kb;
    this.statePath = path.join(kb.indexDir, 'post_fy_monitor_state.json');
    this.loadState();
  }

  private loadState(): void {
    try {
      const fromDb = this.kb.repo.getRegistryState<{
        lastRunAt?: string | null;
        recentLogs?: PostFyMonitorResponse['recentLogs'];
      }>('post_fy_monitor_state');
      if (fromDb) {
        this.lastRunAt = fromDb.lastRunAt ?? null;
        this.recentLogs = Array.isArray(fromDb.recentLogs) ? fromDb.recentLogs : [];
        return;
      }
      if (!fs.existsSync(this.statePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as {
        lastRunAt?: string | null;
        recentLogs?: PostFyMonitorResponse['recentLogs'];
      };
      this.lastRunAt = parsed.lastRunAt ?? null;
      this.recentLogs = Array.isArray(parsed.recentLogs) ? parsed.recentLogs : [];
      this.kb.repo.setRegistryState('post_fy_monitor_state', {
        lastRunAt: this.lastRunAt,
        recentLogs: this.recentLogs.slice(0, 60),
      });
    } catch {
      // ignore
    }
  }

  private saveState(): void {
    try {
      const payload = { lastRunAt: this.lastRunAt, recentLogs: this.recentLogs.slice(0, 60) };
      this.kb.repo.setRegistryState('post_fy_monitor_state', payload);
      fs.writeFileSync(
        this.statePath,
        JSON.stringify(payload, null, 2),
        'utf8'
      );
    } catch {
      // ignore
    }
  }

  public getStatus(store: MarketStore, vault: FundamentalVault): PostFyMonitorResponse {
    let entries: PostFyMonitorEntry[] =
      this.kb.repo.getRegistryState<PostFyMonitorEntry[]>('post_fy_monitor_entries') ?? [];
    if (entries.length === 0) {
      const entriesPath = path.join(this.kb.indexDir, 'post_fy_monitor_entries.json');
      if (fs.existsSync(entriesPath)) {
        try {
          entries = JSON.parse(fs.readFileSync(entriesPath, 'utf8')) as PostFyMonitorEntry[];
          if (entries.length > 0) this.kb.repo.setRegistryState('post_fy_monitor_entries', entries);
        } catch {
          entries = [];
        }
      } else {
        this.kb.rebuildIndexes(store, vault, { seedTopN: 20 });
        entries =
          this.kb.repo.getRegistryState<PostFyMonitorEntry[]>('post_fy_monitor_entries') ??
          (fs.existsSync(entriesPath)
            ? (JSON.parse(fs.readFileSync(entriesPath, 'utf8')) as PostFyMonitorEntry[])
            : []);
      }
    }

    const active = getActiveNepalFiscalQuarter();
    return {
      activeNepalFy: active.fiscalYear,
      activeQuarter: active.quarter,
      lastRunAt: this.lastRunAt,
      running: this.running,
      summary: {
        totalTracked: entries.length,
        upToDate: entries.filter((e) => e.status === 'Up to Date').length,
        annualDue: entries.filter((e) => e.status === 'Annual Report Due').length,
        quarterlyDue: entries.filter((e) => e.status === 'Quarterly Due').length,
        errors: entries.filter((e) => e.status === 'Error').length,
      },
      entries,
      recentLogs: this.recentLogs,
    };
  }

  public async runCycle(params: {
    store: MarketStore;
    vault: FundamentalVault;
    symbols?: string[];
    runGeminiForDue?: boolean;
    limit?: number;
    benchmarkFdRatePct?: number;
  }): Promise<PostFyMonitorResponse> {
    if (this.running) {
      return this.getStatus(params.store, params.vault);
    }
    this.running = true;
    try {
      const limit = Math.max(1, Math.min(15, params.limit ?? 5));
      const benchmarkFdRatePct = params.benchmarkFdRatePct ?? 6.5;

      // Always rebuild structural KB indexes first from latest Vault/ShareSansar records
      this.kb.rebuildIndexes(params.store, params.vault, { seedTopN: 25, benchmarkFdRatePct });

      const status = this.getStatus(params.store, params.vault);
      const targets = params.symbols?.length
        ? params.symbols.map((s) => sanitizeSymbol(s))
        : status.entries
            .filter((e) => e.status === 'Annual Report Due' || e.status === 'Quarterly Due')
            .slice(0, limit)
            .map((e) => e.symbol);

      if (params.runGeminiForDue && (process.env.GEMINI_API_KEY || '').trim()) {
        for (const sym of targets) {
          try {
            await runInitialCompanyResearch({
              symbol: sym,
              store: params.store,
              vault: params.vault,
              kb: this.kb,
              benchmarkFdRatePct,
            });
            this.recentLogs.unshift({
              timestamp: new Date().toISOString(),
              symbol: sym,
              action: 'Post-FY Gemini Research',
              status: 'success',
              message: `Updated ${sym} intelligence & distilled KB.`,
            });
          } catch (err) {
            this.recentLogs.unshift({
              timestamp: new Date().toISOString(),
              symbol: sym,
              action: 'Post-FY Gemini Research',
              status: 'error',
              message: err instanceof Error ? err.message : 'Research failed',
            });
          }
        }
      } else {
        for (const sym of targets.slice(0, limit)) {
          try {
            this.kb.ensureCompanyKnowledgeBase(sym, params.store, params.vault, benchmarkFdRatePct);
            this.recentLogs.unshift({
              timestamp: new Date().toISOString(),
              symbol: sym,
              action: 'KB Sync & Verification',
              status: 'success',
              message: `Verified & distilled ${sym} statements into financial/${sym}/.`,
            });
          } catch (err) {
            this.recentLogs.unshift({
              timestamp: new Date().toISOString(),
              symbol: sym,
              action: 'KB Sync & Verification',
              status: 'error',
              message: err instanceof Error ? err.message : 'Sync failed',
            });
          }
        }
      }

      this.lastRunAt = new Date().toISOString();
      this.saveState();
      return this.getStatus(params.store, params.vault);
    } finally {
      this.running = false;
    }
  }
}
