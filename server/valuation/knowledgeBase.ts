import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  CompanyFundamentalDetailResponse,
  QuarterCode,
  QuarterlyStatementRecord,
  SectorGroup,
} from '../../src/types/fundamental.ts';
import type { StockResearchResponse } from '../../src/types/market.ts';
import type {
  AnnualReportIntelligenceRecord,
  AutomationAlertItem,
  AutomationNotificationSettings,
  CompanyRegulatoryProfile,
  CompanyRegistryEntry,
  ComprehensiveValuationResult,
  DiscoveryQueueEntry,
  FailedDistillationJob,
  FinancialPerformanceRow,
  FyFinancialStatements,
  FyFinancialSummary,
  FySourceReferences,
  FyValuationInputs,
  KnowledgeBaseCompanyMetadata,
  KnowledgeBaseFileItem,
  PipelineExecutionStatus,
  PostFyMonitorEntry,
  ReportDocumentType,
  ReportRegistryEntry,
  ReportSourceCategory,
  ScreeningIndexEntry,
  SourceReferenceEntry,
  ValuationHistorySnapshot,
  ValuationResearchVerdict,
  VersionHistoryEntry,
} from '../../src/types/valuation.ts';
import type { MarketStore } from '../marketStore.ts';
import { getAppDb } from '../db/bootstrap.ts';
import { KnowledgeValuationRepository } from '../db/repositories/knowledgeValuationRepository.ts';
import { resolveDataDirForProjectRoot } from '../db/sqliteAdapter.ts';
import { FundamentalVault } from '../fundamental/fundamentalVault.ts';
import { evaluateScreenerUniverse } from '../fundamental/investorScoringEngine.ts';
import { getActiveNepalFiscalQuarter } from '../fundamental/nepalCalendar.ts';
import { loadAllFundamentalAudits } from '../riskEngine.ts';
import {
  buildScreeningIndexEntry,
  computeInvestmentIntelligenceScores,
  detectForensicRedFlags,
  synthesizeBaselineIntelligence,
} from './forensicAndScoring.ts';
import { buildPerformanceHistory, computeComprehensiveValuation } from './valuationModels.ts';

export function fySlugFromFiscalYear(fy: string): string {
  const clean = fy.trim().replace(/[^0-9A-Za-z/_-]/g, '').replace(/\//g, '_');
  return clean || 'Latest';
}

export function sanitizeSymbol(symbolInput: string): string {
  const clean = symbolInput.trim().toUpperCase();
  if (!/^[A-Z0-9._-]{1,20}$/.test(clean)) {
    throw new Error(`Invalid stock symbol: ${symbolInput}`);
  }
  return clean;
}

export function sha256Hex(content: Buffer | string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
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

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function isFinancialSectorGroup(g: SectorGroup): boolean {
  return g === 'Banking' || g === 'Microfinance' || g === 'Insurance';
}

function extractLineVal(rec: QuarterlyStatementRecord, patterns: string[]): number | null {
  for (const item of rec.rawLineItems || []) {
    const low = item.particulars.toLowerCase();
    if (patterns.some((p) => low.includes(p)) && item.numericValue !== null) {
      return item.numericValue;
    }
  }
  return null;
}

export interface ArchiveManifestEntry {
  reportId: string;
  symbol: string;
  fiscalYear: string;
  documentType: ReportDocumentType;
  fileName: string;
  contentHash: string;
  sourceUrl: string | null;
  storedLocally: boolean;
  localRelativePath: string | null;
  recordedAt: string;
}

export interface FyKnowledgeDistillationInput {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  fiscalYear: string;
  recordsForFy: QuarterlyStatementRecord[];
  performanceRows: FinancialPerformanceRow[];
  valuation: ComprehensiveValuationResult;
  intelligence: AnnualReportIntelligenceRecord;
  sourceReferences: SourceReferenceEntry[];
  publicationDate: string | null;
  agmDate: string | null;
  officialWebsiteUrl?: string | null;
  investorRelationsUrl?: string | null;
  overwriteCurrentFy?: boolean;
  eventType?: VersionHistoryEntry['eventType'];
  eventSummary?: string;
  reportHash?: string | null;
  statementsOverride?: Partial<FyFinancialStatements>;
  businessNarrative?: string;
  managementNarrative?: string;
  governanceNarrative?: string;
}

/**
 * Manages the structured `financial/` knowledge base with strict path confinement
 * and non-destructive FY-level history preservation.
 */
export class KnowledgeBaseManager {
  public readonly rootDir: string;
  public readonly indexDir: string;
  public readonly archiveDir: string;
  public readonly stagingDir: string;
  public readonly dataDir: string;
  public readonly repo: KnowledgeValuationRepository;

  constructor(projectRoot: string) {
    const customDir = (process.env.NEPSE_FINANCIAL_DIR || '').trim();
    this.rootDir = customDir
      ? path.resolve(customDir)
      : path.resolve(projectRoot, 'financial');
    this.indexDir = path.resolve(this.rootDir, 'index');
    this.archiveDir = path.resolve(this.rootDir, 'archive');
    this.stagingDir = path.resolve(this.rootDir, 'staging');
    const envData = (process.env.NEPSE_DATA || '').trim();
    this.dataDir = envData
      ? path.resolve(envData)
      : resolveDataDirForProjectRoot(projectRoot);
    this.repo = new KnowledgeValuationRepository(getAppDb(this.dataDir));
    this.ensureRootDirs();
  }

  private ensureRootDirs(): void {
    for (const d of [this.rootDir, this.indexDir, this.archiveDir, this.stagingDir]) {
      if (!fs.existsSync(d)) {
        try {
          fs.mkdirSync(d, { recursive: true });
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code !== 'EROFS' && code !== 'EACCES' && code !== 'EPERM' && code !== 'EIO') {
            throw err;
          }
        }
      }
    }
  }

  public safeSymbolDir(symbolInput: string): string {
    const sym = sanitizeSymbol(symbolInput);
    const resolved = path.resolve(this.rootDir, sym);
    if (!resolved.startsWith(this.rootDir + path.sep)) {
      throw new Error('Unsafe symbol directory path');
    }
    return resolved;
  }

  public safeSubPath(symbolInput: string, relPath: string): string {
    const symDir = this.safeSymbolDir(symbolInput);
    const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleaned || cleaned.includes('..')) {
      throw new Error('Path traversal denied');
    }
    const resolved = path.resolve(symDir, cleaned);
    if (!resolved.startsWith(symDir + path.sep)) {
      throw new Error('Path escaped symbol knowledge base boundary');
    }
    return resolved;
  }

  public safeFyDir(symbolInput: string, fy: string): string {
    const slug = fySlugFromFiscalYear(fy);
    return this.safeSubPath(symbolInput, `FY_${slug}`);
  }

  public hasCompanyKnowledgeBase(symbolInput: string): boolean {
    const sym = sanitizeSymbol(symbolInput);
    if (this.repo.hasCompanyMetadata(sym)) return true;
    const metaPath = this.safeSubPath(sym, 'metadata.json');
    return fs.existsSync(metaPath);
  }

  public getCompanyMetadata(symbolInput: string): KnowledgeBaseCompanyMetadata | null {
    try {
      const sym = sanitizeSymbol(symbolInput);
      const fromDb = this.repo.getCompanyMetadata(sym);
      if (fromDb) return fromDb;
      const disk = readJsonSafe<KnowledgeBaseCompanyMetadata>(
        this.safeSubPath(sym, 'metadata.json')
      );
      if (disk) {
        this.repo.upsertCompanyMetadata(disk);
      }
      return disk;
    } catch {
      return null;
    }
  }

  public getCompanyIntelligence(symbolInput: string): AnnualReportIntelligenceRecord | null {
    try {
      const sym = sanitizeSymbol(symbolInput);
      let parsed = this.repo.getRegistryState<{ intelligence?: AnnualReportIntelligenceRecord }>(
        `latest_verdict:${sym}`
      );
      if (!parsed) {
        const p = this.safeSubPath(sym, 'knowledge_base/latest_research_verdict.json');
        parsed = readJsonSafe<{ intelligence?: AnnualReportIntelligenceRecord }>(p);
        if (parsed) {
          this.repo.setRegistryState(`latest_verdict:${sym}`, parsed);
        }
      }
      const intel = parsed?.intelligence ?? null;
      if (!intel || typeof intel !== 'object') return null;
      // Validate required fields so corrupt/incomplete files never break ValuationView
      if (
        typeof intel.symbol !== 'string' ||
        typeof intel.verdict !== 'string' ||
        !Array.isArray(intel.redFlags) ||
        !Array.isArray(intel.whatChangedMyMind)
      ) {
        return null;
      }
      return intel;
    } catch {
      return null;
    }
  }

  public getCompanyValuationHistory(symbolInput: string): ValuationHistorySnapshot[] {
    try {
      const sym = sanitizeSymbol(symbolInput);
      const fromDb = this.repo.getValuationHistory(sym, 40);
      if (fromDb.length > 0) return fromDb;
      const p = this.safeSubPath(sym, 'knowledge_base/valuation_history.json');
      const disk = readJsonSafe<ValuationHistorySnapshot[]>(p) ?? [];
      if (disk.length > 0) {
        this.repo.db.transaction(() => {
          for (const snap of disk) {
            this.repo.upsertValuationSnapshot(sym, `${snap.date}:${snap.fiscalYear}`, snap);
          }
        });
      }
      return disk;
    } catch {
      return [];
    }
  }

  public getCompanyRegulatoryProfile(symbolInput: string): CompanyRegulatoryProfile | null {
    try {
      const p = this.safeSubPath(symbolInput, 'REGULATORY/regulatory_profile.json');
      return readJsonSafe<CompanyRegulatoryProfile>(p);
    } catch {
      return null;
    }
  }

  public readCompanyFile(symbolInput: string, relPath: string): {
    relativePath: string;
    kind: 'json' | 'markdown';
    content: string;
  } {
    const fullPath = this.safeSubPath(symbolInput, relPath);
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      throw new Error(`File not found in knowledge base: ${relPath}`);
    }
    const kind: 'json' | 'markdown' = fullPath.endsWith('.json') ? 'json' : 'markdown';
    return {
      relativePath: relPath.replace(/\\/g, '/').replace(/^\/+/, ''),
      kind,
      content: fs.readFileSync(fullPath, 'utf8'),
    };
  }

  public listCompanyFiles(symbolInput: string): KnowledgeBaseFileItem[] {
    let symDir: string;
    try {
      symDir = this.safeSymbolDir(symbolInput);
    } catch {
      return [];
    }
    if (!fs.existsSync(symDir)) return [];

    const out: KnowledgeBaseFileItem[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && (entry.name.endsWith('.json') || entry.name.endsWith('.md'))) {
          const st = fs.statSync(full);
          const rel = path.relative(symDir, full).replace(/\\/g, '/');
          out.push({
            relativePath: rel,
            name: entry.name,
            folder: rel.includes('/') ? rel.split('/').slice(0, -1).join('/') : 'root',
            kind: entry.name.endsWith('.json') ? 'json' : 'markdown',
            sizeBytes: st.size,
            updatedAt: st.mtime.toISOString(),
          });
        }
      }
    };
    walk(symDir);
    return out.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }

  public getCompanyReports(symbolInput: string): ReportRegistryEntry[] {
    const sym = sanitizeSymbol(symbolInput);
    const registry = this.getReportRegistry();
    return registry.filter((r) => r.symbol === sym);
  }

  public getReportRegistry(): ReportRegistryEntry[] {
    const fromDb = this.repo.getRegistryState<ReportRegistryEntry[]>('report_registry');
    if (Array.isArray(fromDb)) return fromDb;
    const disk = readJsonSafe<ReportRegistryEntry[]>(path.join(this.indexDir, 'report_registry.json')) ?? [];
    if (disk.length > 0) this.repo.setRegistryState('report_registry', disk);
    return disk;
  }

  public getCompanyRegistry(): CompanyRegistryEntry[] {
    const fromDb = this.repo.getRegistryState<CompanyRegistryEntry[]>('company_registry');
    if (Array.isArray(fromDb)) return fromDb;
    const disk = readJsonSafe<CompanyRegistryEntry[]>(path.join(this.indexDir, 'company_registry.json')) ?? [];
    if (disk.length > 0) this.repo.setRegistryState('company_registry', disk);
    return disk;
  }

  public getScreeningIndex(): ScreeningIndexEntry[] {
    const fromDb = this.repo.getRegistryState<ScreeningIndexEntry[]>('screening_index');
    if (Array.isArray(fromDb)) return fromDb;
    const disk = readJsonSafe<ScreeningIndexEntry[]>(path.join(this.indexDir, 'screening_index.json')) ?? [];
    if (disk.length > 0) this.repo.setRegistryState('screening_index', disk);
    return disk;
  }

  public appendReportToRegistry(entry: ReportRegistryEntry, archiveMeta?: ArchiveManifestEntry): boolean {
    const regPath = path.join(this.indexDir, 'report_registry.json');
    const existing = this.getReportRegistry();
    if (existing.some((r) => r.symbol === entry.symbol && r.contentHash === entry.contentHash)) {
      return false; // Duplicate already tracked
    }
    existing.unshift(entry);
    this.repo.setRegistryState('report_registry', existing);
    writeJsonAtomic(regPath, existing);

    if (archiveMeta) {
      const manifestPath = path.join(this.archiveDir, 'manifest.json');
      const manifest =
        this.repo.getRegistryState<ArchiveManifestEntry[]>('archive_manifest') ??
        readJsonSafe<ArchiveManifestEntry[]>(manifestPath) ??
        [];
      if (!manifest.some((m) => m.contentHash === archiveMeta.contentHash && m.symbol === archiveMeta.symbol)) {
        manifest.unshift(archiveMeta);
        this.repo.setRegistryState('archive_manifest', manifest);
        writeJsonAtomic(manifestPath, manifest);
      }
    }
    return true;
  }

  /**
   * Distills an FY directory + QUARTERLY JSONs + cumulative knowledge_base files.
   * CRITICAL IMMUTABILITY RULE: Historical `FY_*` folders are NEVER overwritten unless
   * `overwriteCurrentFy === true` AND the target FY is the explicitly analyzed FY.
   */
  public writeCompanyDistillation(input: FyKnowledgeDistillationInput): KnowledgeBaseCompanyMetadata {
    const sym = sanitizeSymbol(input.symbol);
    const symDir = this.safeSymbolDir(sym);
    const kbDir = this.safeSubPath(sym, 'knowledge_base');
    const qDir = this.safeSubPath(sym, 'QUARTERLY');
    for (const d of [symDir, kbDir, qDir]) {
      if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    }

    const existingMeta = this.getCompanyMetadata(sym);
    const fySlug = fySlugFromFiscalYear(input.fiscalYear);
    const fyFolderName = `FY_${fySlug}`;
    const fyDir = this.safeFyDir(sym, input.fiscalYear);
    const fyAlreadyExists = fs.existsSync(path.join(fyDir, 'financial_summary.json'));

    // 1. Write QUARTERLY snapshots (non-destructive if richer already exists)
    for (const rec of input.recordsForFy) {
      const qFile = path.join(qDir, `${rec.quarter}_${fySlugFromFiscalYear(rec.fiscalYear)}.json`);
      if (!fs.existsSync(qFile) || input.overwriteCurrentFy) {
        writeJsonAtomic(qFile, rec);
      }
    }

    // 2. Write FY directory ONLY if it does not yet exist OR explicitly targeting this FY
    const latestRec =
      [...input.recordsForFy].sort((a, b) => b.sortKey - a.sortKey)[0] ?? null;

    if ((!fyAlreadyExists || input.overwriteCurrentFy) && latestRec) {
      if (!fs.existsSync(fyDir)) fs.mkdirSync(fyDir, { recursive: true });

      const m = latestRec.metrics;
      const workingCap =
        m.currentAssets.value !== null && m.currentLiabilities.value !== null
          ? m.currentAssets.value - m.currentLiabilities.value
          : null;
      const opProf = m.operatingProfit.value ?? m.ebit.value;
      const ebitda = opProf !== null ? opProf + (m.depreciation.value ?? 0) : null;
      const intCov =
        opProf !== null && m.interestExpense.value !== null && m.interestExpense.value > 0
          ? Math.round((opProf / m.interestExpense.value) * 100) / 100
          : null;
      const assetTurn =
        m.revenue.value !== null && m.totalAssets.value !== null && m.totalAssets.value > 0
          ? Math.round((m.revenue.value / m.totalAssets.value) * 100) / 100
          : null;
      const opMargin =
        opProf !== null && m.revenue.value !== null && m.revenue.value > 0
          ? Math.round((opProf / m.revenue.value) * 10000) / 100
          : null;
      const contingentVal = extractLineVal(latestRec, ['contingent']);

      const fySummary: FyFinancialSummary = {
        symbol: sym,
        companyName: input.companyName,
        sector: input.sector,
        sectorGroup: input.sectorGroup,
        fiscalYear: input.fiscalYear,
        latestQuarterInFy: latestRec.quarter,
        statementBasis: input.sourceReferences[0]?.statementBasis ?? 'Standalone',
        currency: 'NPR',
        publicationDate: input.publicationDate || latestRec.publicationDate,
        agmDate: input.agmDate,
        lastUpdated: new Date().toISOString(),
        metrics: {
          revenueNpr: m.revenue.value,
          operatingProfitNpr: opProf,
          ebitdaNpr: ebitda,
          netProfitNpr: m.netProfit.value,
          epsNpr: m.eps.value,
          bvpsNpr: m.bvps.value,
          dividendPct: m.dividendYieldPct.value,
          dividendPayoutRatioPct: m.payoutRatioPct.value,
          totalAssetsNpr: m.totalAssets.value,
          totalLiabilitiesNpr: m.totalLiabilities.value,
          netWorthNpr: m.netWorth.value,
          totalDebtNpr: m.totalDebt.value,
          cashAndEquivalentsNpr: m.cashAndEquivalents.value,
          interestExpenseNpr: m.interestExpense.value,
          workingCapitalNpr: workingCap,
          operatingCashFlowNpr: m.operatingCashFlow.value,
          capexNpr: m.capex.value,
          freeCashFlowNpr: m.freeCashFlow.value,
          grossMarginPct: null,
          operatingMarginPct: opMargin,
          netMarginPct: m.netProfitMarginPct.value,
          roePct: m.roePct.value,
          roceOrRoicPct: m.roicPct.value,
          roaPct: m.roaPct.value,
          debtToEquity: m.debtToEquity.value,
          interestCoverage: intCov,
          assetTurnover: assetTurn,
          inventoryTurnover: null,
          receivablesTurnover: null,
          nplPct: m.nplPct.value,
          carPct: m.carPct.value,
          promoterHoldingPct: null,
          institutionalHoldingPct: null,
          contingentLiabilitiesNpr: contingentVal,
        },
        provenanceMap: {
          revenue: m.revenue.provenance,
          netProfit: m.netProfit.provenance,
          eps: m.eps.provenance,
          bvps: m.bvps.provenance,
          roe: m.roePct.provenance,
          roic: m.roicPct.provenance,
          debtToEquity: m.debtToEquity.provenance,
          ocf: m.operatingCashFlow.provenance,
          fcf: m.freeCashFlow.provenance,
        },
        notes: latestRec.validationNotes,
      };
      writeJsonAtomic(path.join(fyDir, 'financial_summary.json'), fySummary);

      const rawItems = latestRec.rawLineItems || [];
      const fyStatements: FyFinancialStatements = {
        symbol: sym,
        fiscalYear: input.fiscalYear,
        statementBasis: input.statementsOverride?.statementBasis ?? 'Standalone',
        currency: 'NPR',
        unitNote: 'Amounts normalized to NPR; raw ShareSansar portal cells preserve Rs in 000 where applicable.',
        periodsIncluded: input.recordsForFy.map((r) => r.periodLabel),
        incomeStatement:
          input.statementsOverride?.incomeStatement ??
          rawItems
            .filter((i) => i.tab.toLowerCase().includes('profit') || i.tab.toLowerCase().includes('loss'))
            .map((i) => ({
              particulars: i.particulars,
              valueNpr: i.numericValue,
              rawValue: i.rawValue,
              provenance: 'Reported',
              sourceRef: latestRec.dataSource,
            })),
        balanceSheet:
          input.statementsOverride?.balanceSheet ??
          rawItems
            .filter((i) => i.tab.toLowerCase().includes('balance'))
            .map((i) => ({
              particulars: i.particulars,
              valueNpr: i.numericValue,
              rawValue: i.rawValue,
              provenance: 'Reported',
              sourceRef: latestRec.dataSource,
            })),
        cashFlowAndRatios:
          input.statementsOverride?.cashFlowAndRatios ??
          rawItems
            .filter((i) => i.tab.toLowerCase().includes('ratio') || i.tab.toLowerCase().includes('other'))
            .map((i) => ({
              particulars: i.particulars,
              value: i.numericValue,
              unit: i.particulars.toLowerCase().includes('%') ? '%' : 'Reported',
              rawValue: i.rawValue,
              provenance: 'Reported',
              sourceRef: latestRec.dataSource,
            })),
        segments: input.statementsOverride?.segments ?? [],
        subsidiaries: input.statementsOverride?.subsidiaries ?? [],
      };
      writeJsonAtomic(path.join(fyDir, 'financial_statements.json'), fyStatements);

      const fyValuationInputs: FyValuationInputs = {
        symbol: sym,
        fiscalYear: input.fiscalYear,
        outstandingShares: m.outstandingShares.value,
        epsNpr: m.eps.value,
        bvpsNpr: m.bvps.value,
        fcfNpr: m.freeCashFlow.value,
        ocfNpr: m.operatingCashFlow.value,
        ebitdaNpr: ebitda,
        revenueNpr: m.revenue.value,
        netDebtNpr:
          m.totalDebt.value !== null || m.cashAndEquivalents.value !== null
            ? (m.totalDebt.value ?? 0) - (m.cashAndEquivalents.value ?? 0)
            : null,
        dividendPerShareNpr:
          m.payoutRatioPct.value !== null && m.eps.value !== null
            ? Math.round((m.eps.value * (m.payoutRatioPct.value / 100)) * 100) / 100
            : null,
        roePct: m.roePct.value,
        roicPct: m.roicPct.value,
        historicalCapexRatioPct:
          m.capex.value !== null && m.revenue.value !== null && m.revenue.value > 0
            ? Math.round((m.capex.value / m.revenue.value) * 10000) / 100
            : null,
      };
      writeJsonAtomic(path.join(fyDir, 'valuation_inputs.json'), fyValuationInputs);

      const fySourceRefs: FySourceReferences = {
        symbol: sym,
        fiscalYear: input.fiscalYear,
        references: input.sourceReferences,
      };
      writeJsonAtomic(path.join(fyDir, 'source_references.json'), fySourceRefs);

      writeTextAtomic(
        path.join(fyDir, 'business_analysis.md'),
        [
          `# ${sym} (${input.companyName}) — Business Analysis (${input.fiscalYear})`,
          `- Sector: ${input.sector} (${input.sectorGroup})`,
          `- Latest Period: ${latestRec.periodLabel}`,
          `- Moat Trajectory: ${input.intelligence.moatTrajectory}`,
          '',
          input.businessNarrative ||
            input.intelligence.competitiveAdvantages
              .map((c) => `### ${c.title}\n${c.shortExplanation}\n- Why it matters: ${c.whyInvestorsCare}`)
              .join('\n\n') ||
            'Awaiting detailed business segment narrative from full Annual Report PDF ingestion.',
        ].join('\n')
      );

      writeTextAtomic(
        path.join(fyDir, 'management_analysis.md'),
        [
          `# ${sym} — Management Analysis (${input.fiscalYear})`,
          '',
          input.managementNarrative ||
            input.intelligence.managementInsights
              .map((mi) => `### ${mi.title}\n${mi.shortExplanation}\n- Source: ${mi.sourceReport} (${mi.pageOrSection})`)
              .join('\n\n') ||
            'Management guidance vs. execution tracking will expand as Annual Reports / AGM disclosures are ingested.',
        ].join('\n')
      );

      writeTextAtomic(
        path.join(fyDir, 'governance_analysis.md'),
        [
          `# ${sym} — Corporate Governance & Compliance (${input.fiscalYear})`,
          '',
          input.governanceNarrative ||
            input.intelligence.redFlags
              .filter((r) => r.flagType.includes('Governance') || r.flagType.includes('Related-Party') || r.flagType.includes('Disclosure'))
              .map((r) => `- **[${r.riskLevel}] ${r.title}**: ${r.shortExplanation} (${r.sourceReport})`)
              .join('\n') ||
            'No governance or auditor anomalies flagged in currently ingested filings.',
        ].join('\n')
      );

      writeTextAtomic(
        path.join(fyDir, 'risk_analysis.md'),
        [
          `# ${sym} — Forensic & Financial Risk Analysis (${input.fiscalYear})`,
          '',
          input.intelligence.redFlags.length > 0
            ? input.intelligence.redFlags
                .map(
                  (r) =>
                    `### [${r.riskLevel}] ${r.title}\n- Type: ${r.flagType}\n- Explanation: ${r.shortExplanation}\n- Evidence: ${r.supportingEvidence}\n- Financial Impact: ${r.financialImplications}\n- Disclaimer: ${r.verificationDisclaimer}`
                )
                .join('\n\n')
            : 'No quantitative forensic red flags triggered on current statement set.',
        ].join('\n')
      );

      writeTextAtomic(
        path.join(fyDir, 'hidden_opportunities.md'),
        [
          `# ${sym} — Hidden Opportunities & Catalysts (${input.fiscalYear})`,
          '',
          input.intelligence.hiddenOpportunities.length > 0
            ? input.intelligence.hiddenOpportunities
                .map(
                  (o) =>
                    `### ${o.title} (${o.severity})\n${o.shortExplanation}\n- Evidence: ${o.supportingEvidence}\n- Valuation Impact: ${o.valuationImpact}`
                )
                .join('\n\n')
            : 'No standalone hidden opportunities extracted yet.',
        ].join('\n')
      );

      writeTextAtomic(
        path.join(fyDir, 'annual_report_intelligence.md'),
        [
          `# ${sym} — Annual Report Intelligence Digest (${input.fiscalYear})`,
          `Verdict: **${input.intelligence.verdict}**`,
          '',
          `## What Changed My Mind?`,
          ...input.intelligence.whatChangedMyMind.map(
            (w) => `- **${w.topic}** (${w.thesisImpact}): ${w.newDiscovery} *(Prior: ${w.previousBelief})*`
          ),
          '',
          `## Major Surprises`,
          ...(input.intelligence.majorSurprises.length > 0
            ? input.intelligence.majorSurprises.map((s) => `- **${s.title}**: ${s.shortExplanation}`)
            : ['- None detected for this period.']),
          '',
          `## What the Market Might Be Missing`,
          `- Overlooked: ${input.intelligence.whatMarketMightBeMissing.mostOverlooked}`,
          `- Upside Catalyst: ${input.intelligence.whatMarketMightBeMissing.biggestUpsideCatalyst}`,
          `- Hidden Risk: ${input.intelligence.whatMarketMightBeMissing.biggestHiddenRisk}`,
        ].join('\n')
      );
    }

    // 3. Update cumulative `knowledge_base/` files (always cumulative across all FYs)
    writeJsonAtomic(
      path.join(kbDir, 'cumulative_financial_history.json'),
      input.performanceRows
    );
    writeJsonAtomic(path.join(kbDir, 'financial_trend_analysis.json'), {
      symbol: sym,
      updatedAt: new Date().toISOString(),
      periodsTracked: input.performanceRows.length,
      latestFy: input.fiscalYear,
      moatTrajectory: input.intelligence.moatTrajectory,
      yoyChanges: input.intelligence.yoyChanges,
    });

    const prevValHist = this.getCompanyValuationHistory(sym);
    const today = new Date().toISOString().slice(0, 10);
    const nextSnap: ValuationHistorySnapshot = {
      date: today,
      fiscalYear: input.fiscalYear,
      marketPrice: input.valuation.currentMarketPrice,
      intrinsicValueBase: input.valuation.intrinsicValueBase,
      marginOfSafetyPct: input.valuation.marginOfSafetyPct,
      verdict: input.intelligence.verdict,
      overallScore: input.intelligence.valuationImpacts.length > 0 ? 0 : 0, // overwritten below if caller passes
    };
    const filteredHist = prevValHist.filter(
      (h) => !(h.date === today && h.fiscalYear === input.fiscalYear)
    );
    filteredHist.unshift(nextSnap);
    writeJsonAtomic(path.join(kbDir, 'valuation_history.json'), filteredHist.slice(0, 40));

    this.repo.upsertValuationSnapshot(sym, `${today}:${input.fiscalYear}`, nextSnap);

    const verdictPayload = {
      symbol: sym,
      updatedAt: new Date().toISOString(),
      verdict: input.intelligence.verdict,
      verdictRationale: input.intelligence.verdictRationale,
      intrinsicValueBase: input.valuation.intrinsicValueBase,
      marginOfSafetyPct: input.valuation.marginOfSafetyPct,
      intelligence: input.intelligence,
    };
    this.repo.setRegistryState(`latest_verdict:${sym}`, verdictPayload);
    writeJsonAtomic(path.join(kbDir, 'latest_research_verdict.json'), verdictPayload);

    writeTextAtomic(
      path.join(kbDir, 'cumulative_business_analysis.md'),
      `# ${sym} (${input.companyName}) — Cumulative Business & Moat Profile\n\n- Sector: ${input.sector}\n- Latest FY: ${input.fiscalYear}\n- Moat Trajectory: ${input.intelligence.moatTrajectory}\n\n${input.intelligence.competitiveAdvantages.map((c) => `- **${c.title}**: ${c.shortExplanation}`).join('\n') || 'Baseline quantitative business record compiled.'}\n`
    );
    writeTextAtomic(
      path.join(kbDir, 'management_track_record.md'),
      `# ${sym} — Cumulative Management Track Record\n\n${input.intelligence.managementInsights.map((m) => `- **${m.fiscalYear} | ${m.title}**: ${m.shortExplanation}`).join('\n') || 'Tracking management guidance vs execution across fiscal years.'}\n`
    );
    writeTextAtomic(
      path.join(kbDir, 'governance_history.md'),
      `# ${sym} — Cumulative Governance & Audit History\n\n${input.intelligence.criticalInformation.map((c) => `- **${c.fiscalYear} | ${c.title}**: ${c.shortExplanation}`).join('\n') || 'Governance timeline initialized.'}\n`
    );
    writeTextAtomic(
      path.join(kbDir, 'risk_history.md'),
      `# ${sym} — Cumulative Forensic & Risk Register\n\n${input.intelligence.redFlags.map((r) => `- **[${r.riskLevel}] ${r.fiscalYear} | ${r.title}**: ${r.shortExplanation}`).join('\n') || 'No elevated forensic flags recorded.'}\n`
    );
    writeTextAtomic(
      path.join(kbDir, 'opportunity_history.md'),
      `# ${sym} — Cumulative Opportunity Register\n\n${input.intelligence.hiddenOpportunities.map((o) => `- **${o.fiscalYear} | ${o.title}**: ${o.shortExplanation}`).join('\n') || 'Opportunity pipeline tracking active.'}\n`
    );
    writeTextAtomic(
      path.join(kbDir, 'investment_thesis.md'),
      [
        `# ${sym} (${input.companyName}) — Investment Thesis`,
        `- **Verdict**: ${input.intelligence.verdict}`,
        `- **Intrinsic Value (Bear / Base / Bull)**: Rs ${input.valuation.intrinsicValueBear ?? 'N/A'} / Rs ${input.valuation.intrinsicValueBase ?? 'N/A'} / Rs ${input.valuation.intrinsicValueBull ?? 'N/A'}`,
        `- **Current Market Price**: Rs ${input.valuation.currentMarketPrice ?? 'N/A'}`,
        `- **Margin of Safety**: ${input.valuation.marginOfSafetyPct !== null ? `${input.valuation.marginOfSafetyPct}%` : 'N/A'}`,
        '',
        `## Verdict Rationale`,
        input.intelligence.verdictRationale,
        '',
        `## What Changed My Mind?`,
        ...input.intelligence.whatChangedMyMind.map(
          (w) => `- **${w.topic}** [${w.thesisImpact}]: ${w.newDiscovery}`
        ),
        '',
        `## What the Market Might Be Missing`,
        `- **Overlooked**: ${input.intelligence.whatMarketMightBeMissing.mostOverlooked}`,
        `- **Catalyst**: ${input.intelligence.whatMarketMightBeMissing.biggestUpsideCatalyst}`,
        `- **Hidden Risk**: ${input.intelligence.whatMarketMightBeMissing.biggestHiddenRisk}`,
        `- **Thesis Invalidation**: ${input.intelligence.whatMarketMightBeMissing.thesisInvalidationEvidence}`,
      ].join('\n')
    );

    // 4. Update `metadata.json`
    const fyDirs = fs
      .readdirSync(symDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('FY_'))
      .map((d) => d.name)
      .sort()
      .reverse();
    const qFiles = fs
      .readdirSync(qDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();

    const prevHashes = existingMeta?.processedReportHashes ?? [];
    const nextHashes =
      input.reportHash && !prevHashes.includes(input.reportHash)
        ? [input.reportHash, ...prevHashes]
        : prevHashes;

    const prevHistory = existingMeta?.versionHistory ?? [];
    const nextVersion = (prevHistory[0]?.version ?? 0) + 1;
    const versionEntry: VersionHistoryEntry = {
      version: nextVersion,
      timestamp: new Date().toISOString(),
      fiscalYear: input.fiscalYear,
      eventType: input.eventType ?? (prevHistory.length === 0 ? 'Initial Distillation' : 'Manual Analysis'),
      summary:
        input.eventSummary ??
        `Distilled ${fyFolderName} knowledge base (${input.recordsForFy.length} period(s)).`,
      verdictAfter: input.intelligence.verdict,
      intrinsicValueAfter: input.valuation.intrinsicValueBase,
      reportHash: input.reportHash ?? null,
    };

    const updatedMeta: KnowledgeBaseCompanyMetadata = {
      symbol: sym,
      companyName: input.companyName,
      sector: input.sector,
      sectorGroup: input.sectorGroup,
      fiscalYearEndConvention: 'Ashad End (Mid-July, Nepal BS)',
      expectedAnnualReportMonths: 'Kartik – Poush (Oct – Jan)',
      latestAvailableFy: input.fiscalYear,
      latestQuarter: latestRec?.quarter ?? existingMeta?.latestQuarter ?? null,
      latestPublicationDate: input.publicationDate || existingMeta?.latestPublicationDate || null,
      lastAgmDate: input.agmDate || existingMeta?.lastAgmDate || null,
      lastAnalysisUpdate: new Date().toISOString(),
      officialWebsiteUrl: input.officialWebsiteUrl ?? existingMeta?.officialWebsiteUrl ?? null,
      investorRelationsUrl: input.investorRelationsUrl ?? existingMeta?.investorRelationsUrl ?? null,
      processedReportHashes: nextHashes,
      fyDirectories: fyDirs.includes(fyFolderName) ? fyDirs : [fyFolderName, ...fyDirs],
      quarterlyFiles: qFiles,
      versionHistory: [versionEntry, ...prevHistory].slice(0, 50),
    };
    writeJsonAtomic(path.join(symDir, 'metadata.json'), updatedMeta);
    this.repo.upsertCompanyMetadata(updatedMeta);

    return updatedMeta;
  }

  public updateValuationSnapshotScore(
    symbolInput: string,
    fiscalYear: string,
    overallScore: number,
    verdict: ValuationResearchVerdict,
    valuation: ComprehensiveValuationResult
  ): void {
    const sym = sanitizeSymbol(symbolInput);
    const p = this.safeSubPath(sym, 'knowledge_base/valuation_history.json');
    const hist = this.getCompanyValuationHistory(sym);
    const today = new Date().toISOString().slice(0, 10);
    const idx = hist.findIndex((h) => h.date === today && h.fiscalYear === fiscalYear);
    const snap: ValuationHistorySnapshot = {
      date: today,
      fiscalYear,
      marketPrice: valuation.currentMarketPrice,
      intrinsicValueBase: valuation.intrinsicValueBase,
      marginOfSafetyPct: valuation.marginOfSafetyPct,
      verdict,
      overallScore,
    };
    if (idx >= 0) hist[idx] = snap;
    else hist.unshift(snap);
    this.repo.upsertValuationSnapshot(sym, `${today}:${fiscalYear}`, snap);
    writeJsonAtomic(p, hist.slice(0, 40));
  }

  /**
   * Ensures a single company's `financial/<SYMBOL>/` KB exists on disk by distilling its
   * multi-FY ShareSansar + Vault + AI audit records cleanly without overwriting prior FYs.
   */
  public ensureCompanyKnowledgeBase(
    symbolInput: string,
    store: MarketStore,
    vault: FundamentalVault,
    benchmarkFdRatePct = 6.5
  ): {
    detail: CompanyFundamentalDetailResponse;
    valuation: ComprehensiveValuationResult;
    intelligence: AnnualReportIntelligenceRecord;
    metadata: KnowledgeBaseCompanyMetadata;
  } {
    const sym = sanitizeSymbol(symbolInput);
    vault.initIfNeeded();
    const universe = evaluateScreenerUniverse(store, vault, {
      equityOnly: true,
      benchmarkFdRatePct,
    });
    const detail = universe.bySymbol.get(sym);
    if (!detail) {
      throw new Error(`No fundamental ledger found for ${sym}`);
    }

    const sectorRows = universe.rows.filter((r) => r.sector === detail.summary.sector);
    const valuation = computeComprehensiveValuation({
      store,
      detail,
      sectorRows,
      benchmarkFdRatePct,
    });

    const audits = loadAllFundamentalAudits(store);
    const audit = audits[sym] ?? null;
    const redFlags = detectForensicRedFlags(detail.statements, detail.summary.market, audit);
    const existingIntel = this.getCompanyIntelligence(sym);

    // Pre-compute provisional scores & intelligence
    const provisionalScores = computeInvestmentIntelligenceScores({
      detail,
      valuation,
      redFlags,
      audit,
      hasAnnualReportCoverage: Boolean(existingIntel?.modelUsed || audit?.searchGrounded),
    });

    const intelligence = synthesizeBaselineIntelligence({
      detail,
      valuation,
      redFlags,
      scores: provisionalScores,
      audit,
      existingIntel,
    });

    const perf = buildPerformanceHistory(detail.statements);

    // Group statements by Fiscal Year so every available FY gets an immutable FY_* folder
    const byFy = new Map<string, QuarterlyStatementRecord[]>();
    for (const rec of detail.statements) {
      const arr = byFy.get(rec.fiscalYear) ?? [];
      arr.push(rec);
      byFy.set(rec.fiscalYear, arr);
    }

    const sortedFys = Array.from(byFy.keys()).sort();
    const latestFy = detail.statements[0]?.fiscalYear || sortedFys[sortedFys.length - 1] || 'Latest';

    let latestMeta: KnowledgeBaseCompanyMetadata | null = this.getCompanyMetadata(sym);
    if (!latestMeta) {
      for (const fy of sortedFys) {
        const recs = byFy.get(fy)!;
        const latestInFy = [...recs].sort((a, b) => b.sortKey - a.sortKey)[0];
        const refs: SourceReferenceEntry[] = [
          {
            reportId: `${sym}:${fySlugFromFiscalYear(fy)}:${latestInFy.quarter}`,
            title: `${sym} ${latestInFy.periodLabel} Statement`,
            documentType: latestInFy.quarter === 'Annual' || latestInFy.quarter === 'Q4' ? 'Annual Report' : 'Quarterly Report',
            fiscalYear: fy,
            reportingPeriod: latestInFy.periodLabel,
            publicationDate: latestInFy.publicationDate,
            sourceUrl: latestInFy.sourceUrl,
            sourceCategory: 'Financial Portal',
            pageOrSection: 'Quarterly / Financial Summary Tables',
            contentHash: sha256Hex(`${sym}:${fy}:${latestInFy.periodLabel}:${latestInFy.metrics.eps.value}`),
            retrievedAt: latestInFy.collectionDate,
            archivePath: null,
            statementBasis: 'Standalone',
            currencyUnit: 'NPR',
          },
        ];

        latestMeta = this.writeCompanyDistillation({
          symbol: sym,
          companyName: detail.summary.companyName,
          sector: detail.summary.sector,
          sectorGroup: detail.summary.sectorGroup,
          fiscalYear: fy,
          recordsForFy: recs,
          performanceRows: perf.rows,
          valuation,
          intelligence,
          sourceReferences: refs,
          publicationDate: latestInFy.publicationDate,
          agmDate: null,
          overwriteCurrentFy: false,
          eventType: 'Initial Distillation',
          eventSummary: `Seeded ${fy} knowledge base from verified Vault & ShareSansar records.`,
        });

        this.appendReportToRegistry({
          reportId: refs[0].reportId,
          symbol: sym,
          companyName: detail.summary.companyName,
          documentType: refs[0].documentType,
          fiscalYear: fy,
          reportingPeriod: latestInFy.periodLabel,
          publicationDate: latestInFy.publicationDate,
          collectedAt: latestInFy.collectionDate,
          sourceUrl: latestInFy.sourceUrl,
          sourceCategory: refs[0].sourceCategory,
          contentHash: refs[0].contentHash,
          fileFormat: 'json',
          status: latestInFy.validationStatus === 'CrossChecked' ? 'Verified' : 'Processed',
          archivePath: null,
        });
      }
    }

    if (!latestMeta) {
      // Edge fallback
      latestMeta = this.writeCompanyDistillation({
        symbol: sym,
        companyName: detail.summary.companyName,
        sector: detail.summary.sector,
        sectorGroup: detail.summary.sectorGroup,
        fiscalYear: latestFy,
        recordsForFy: detail.statements,
        performanceRows: perf.rows,
        valuation,
        intelligence,
        sourceReferences: [],
        publicationDate: detail.statements[0]?.publicationDate ?? null,
        agmDate: null,
      });
    }

    this.updateValuationSnapshotScore(
      sym,
      latestFy,
      provisionalScores.overallScore,
      intelligence.verdict,
      valuation
    );

    return {
      detail,
      valuation,
      intelligence,
      metadata: latestMeta,
    };
  }

  /**
   * Rebuilds `financial/index/company_registry.json`, `screening_index.json`, and seeds
   * initial company directories for priority / audited tickers if not yet distilled.
   */
  public rebuildIndexes(
    store: MarketStore,
    vault: FundamentalVault,
    options?: { seedTopN?: number; benchmarkFdRatePct?: number }
  ): {
    companyCount: number;
    screeningCount: number;
    reportCount: number;
    gemsCount: number;
    valueTrapsCount: number;
  } {
    vault.initIfNeeded();
    const benchmarkFdRatePct = options?.benchmarkFdRatePct ?? 6.5;
    const seedTopN = options?.seedTopN ?? 30;
    const universe = evaluateScreenerUniverse(store, vault, {
      equityOnly: true,
      benchmarkFdRatePct,
    });
    const audits = loadAllFundamentalAudits(store);

    const fundamentalRows = universe.rows.filter((r) => r.hasFundamentalData);
    // Seed top N by overall fundamental score + all symbols in audits
    const prioritySymbols = new Set<string>([
      ...fundamentalRows.slice(0, seedTopN).map((r) => r.symbol),
      ...Object.keys(audits).map((s) => s.toUpperCase()),
    ]);

    const companyRegistry: CompanyRegistryEntry[] = [];
    const screeningIndex: ScreeningIndexEntry[] = [];

    for (const row of fundamentalRows) {
      const detail = universe.bySymbol.get(row.symbol);
      if (!detail) continue;

      if (prioritySymbols.has(row.symbol) && !this.hasCompanyKnowledgeBase(row.symbol)) {
        try {
          this.ensureCompanyKnowledgeBase(row.symbol, store, vault, benchmarkFdRatePct);
        } catch {
          // ignore individual failure
        }
      }

      const sectorRows = fundamentalRows.filter((r) => r.sector === row.sector);
      const valuation = computeComprehensiveValuation({
        store,
        detail,
        sectorRows,
        benchmarkFdRatePct,
      });
      const audit = audits[row.symbol] ?? null;
      const existingIntel = this.getCompanyIntelligence(row.symbol);
      const redFlags = detectForensicRedFlags(detail.statements, row.market, audit);
      const scores = computeInvestmentIntelligenceScores({
        detail,
        valuation,
        redFlags,
        audit,
        hasAnnualReportCoverage: Boolean(existingIntel?.modelUsed || audit?.searchGrounded),
      });
      const intel = synthesizeBaselineIntelligence({
        detail,
        valuation,
        redFlags,
        scores,
        audit,
        existingIntel,
      });

      const meta = this.getCompanyMetadata(row.symbol);
      const regProfile = this.getCompanyRegulatoryProfile(row.symbol);
      const reports = this.getCompanyReports(row.symbol);

      companyRegistry.push({
        symbol: row.symbol,
        companyName: row.companyName,
        sector: row.sector,
        sectorGroup: row.sectorGroup,
        latestAvailableFy: detail.statements[0]?.fiscalYear ?? meta?.latestAvailableFy ?? null,
        latestQuarter: detail.statements[0]?.quarter ?? meta?.latestQuarter ?? null,
        latestPublicationDate:
          meta?.latestPublicationDate ?? detail.statements[0]?.publicationDate ?? null,
        lastAgmDate: meta?.lastAgmDate ?? null,
        lastAnalysisUpdate: meta?.lastAnalysisUpdate ?? new Date().toISOString(),
        fyCount: meta?.fyDirectories.length ?? new Set(detail.statements.map((s) => s.fiscalYear)).size,
        quarterlyCount: meta?.quarterlyFiles.length ?? detail.statements.length,
        reportsTracked: reports.length,
        hasAiIntelligence: Boolean(existingIntel?.modelUsed || audit?.searchGrounded),
        verdict: intel.verdict,
        overallIntelligenceScore: scores.overallScore,
      });

      screeningIndex.push(
        buildScreeningIndexEntry({
          row,
          detail,
          valuation,
          scores,
          intelligence: intel,
          metadata: meta,
          regulatoryProfile: regProfile,
        })
      );
    }

    screeningIndex.sort((a, b) => {
      if (a.isUndervaluedGem !== b.isUndervaluedGem) return a.isUndervaluedGem ? -1 : 1;
      return (b.gemConvictionScore ?? b.scores.overallScore) - (a.gemConvictionScore ?? a.scores.overallScore);
    });

    this.repo.setRegistryState('company_registry', companyRegistry);
    this.repo.setRegistryState('screening_index', screeningIndex);
    writeJsonAtomic(path.join(this.indexDir, 'company_registry.json'), companyRegistry);
    writeJsonAtomic(path.join(this.indexDir, 'screening_index.json'), screeningIndex);
    if (!fs.existsSync(path.join(this.indexDir, 'report_registry.json'))) {
      writeJsonAtomic(path.join(this.indexDir, 'report_registry.json'), []);
    }

    const active = getActiveNepalFiscalQuarter();
    const monitorEntries: PostFyMonitorEntry[] = companyRegistry.map((c) => {
      const fyMatch = c.latestAvailableFy !== active.fiscalYear;
      const status: PostFyMonitorEntry['status'] =
        c.reportsTracked === 0
          ? 'Annual Report Due'
          : fyMatch && c.latestQuarter !== 'Q4' && c.latestQuarter !== 'Annual'
            ? 'Quarterly Due'
            : 'Up to Date';
      return {
        symbol: c.symbol,
        companyName: c.companyName,
        sector: c.sector,
        fiscalYearEndConvention: 'Ashad End (Mid-July)',
        expectedPublicationWindow: 'Kartik – Poush (Oct – Jan)',
        latestAvailableFy: c.latestAvailableFy,
        latestPublicationDate: c.latestPublicationDate,
        lastAgmDate: c.lastAgmDate,
        status,
        lastCheckedAt: c.lastAnalysisUpdate,
        lastError: null,
      };
    });
    this.repo.setRegistryState('post_fy_monitor_entries', monitorEntries);
    writeJsonAtomic(path.join(this.indexDir, 'post_fy_monitor_entries.json'), monitorEntries);

    return {
      companyCount: companyRegistry.length,
      screeningCount: screeningIndex.length,
      reportCount: this.getReportRegistry().length,
      gemsCount: screeningIndex.filter((s) => s.isUndervaluedGem).length,
      valueTrapsCount: screeningIndex.filter((s) => s.isValueTrapCandidate).length,
    };
  }

  public getPipelineExecutionStatus(): PipelineExecutionStatus {
    const statusPath = path.join(this.stagingDir, 'execution_status.json');
    const queuePath = path.join(this.stagingDir, 'discovery_registry.json');
    const failedPath = path.join(this.stagingDir, 'failed_jobs.json');

    const rawStatus =
      this.repo.getRegistryState<Partial<PipelineExecutionStatus>>('execution_status') ??
      readJsonSafe<Partial<PipelineExecutionStatus>>(statusPath) ??
      {};
    const queue =
      this.repo.getRegistryState<DiscoveryQueueEntry[]>('discovery_registry') ??
      readJsonSafe<DiscoveryQueueEntry[]>(queuePath) ??
      [];
    const failedJobs =
      this.repo.getRegistryState<FailedDistillationJob[]>('failed_jobs') ??
      readJsonSafe<FailedDistillationJob[]>(failedPath) ??
      [];

    const queueSummary = {
      totalStaged: queue.length,
      pending: queue.filter((q) => q.processingStatus === 'pending').length,
      processed: queue.filter((q) => q.processingStatus === 'processed').length,
      failed: queue.filter((q) => q.processingStatus === 'failed').length,
      skippedDuplicates: queue.filter((q) => q.processingStatus === 'skipped_duplicate').length,
    };

    const defaultGathering: PipelineExecutionStatus['weeklyGathering'] = {
      runId: null,
      lastRunAt: null,
      timezone: 'Asia/Kathmandu',
      scheduleCronUtc: '0 20 * * 6',
      scheduleDescriptionNpt: 'Every Sunday at 2:00 AM NPT',
      status: 'idle',
      companiesScanned: 0,
      newReportsDiscovered: 0,
      documentsProcessed: 0,
      fyKnowledgeBasesUpdated: 0,
      newInsightsDiscovered: 0,
      newRisksIdentified: 0,
      valuationRecordsUpdated: 0,
      failedProcessingJobs: 0,
      summaryNotes: 'Awaiting first scheduled or manual weekly gathering run.',
    };

    const defaultDistillation: PipelineExecutionStatus['dailyDistillation'] = {
      runId: null,
      lastRunAt: null,
      timezone: 'Asia/Kathmandu',
      scheduleCronUtc: '15 17 * * *',
      scheduleDescriptionNpt: 'Every day at 11:00 PM NPT',
      status: 'idle',
      companiesScanned: 0,
      newReportsDiscovered: 0,
      documentsProcessed: 0,
      fyKnowledgeBasesUpdated: 0,
      newInsightsDiscovered: 0,
      newRisksIdentified: 0,
      valuationRecordsUpdated: 0,
      failedProcessingJobs: 0,
      skippedDuplicates: 0,
      summaryNotes: 'Awaiting first scheduled or manual daily distillation run.',
    };

    const notif: AutomationNotificationSettings = {
      notifyCriticalRisks: rawStatus.notificationSettings?.notifyCriticalRisks ?? true,
      notifyMajorDiscoveries: rawStatus.notificationSettings?.notifyMajorDiscoveries ?? true,
    };

    const allAlerts: AutomationAlertItem[] = Array.isArray(rawStatus.alerts) ? rawStatus.alerts : [];
    const filteredAlerts = allAlerts.filter((a) =>
      a.severity === 'critical_risk' ? notif.notifyCriticalRisks : notif.notifyMajorDiscoveries
    );

    return {
      timezone: 'Asia/Kathmandu',
      weeklyGathering: { ...defaultGathering, ...(rawStatus.weeklyGathering || {}) },
      dailyDistillation: { ...defaultDistillation, ...(rawStatus.dailyDistillation || {}) },
      queueSummary,
      notificationSettings: notif,
      alerts: filteredAlerts,
      recentQueueItems: queue.slice(0, 40),
      failedJobs: failedJobs.slice(0, 40),
      history: Array.isArray(rawStatus.history) ? rawStatus.history.slice(0, 30) : [],
    };
  }

  public acknowledgeAlert(alertId: string): PipelineExecutionStatus {
    const statusPath = path.join(this.stagingDir, 'execution_status.json');
    const rawStatus =
      this.repo.getRegistryState<Record<string, unknown>>('execution_status') ??
      readJsonSafe<Record<string, unknown>>(statusPath) ??
      {};
    const alerts = Array.isArray(rawStatus.alerts)
      ? (rawStatus.alerts as AutomationAlertItem[])
      : [];
    const updated = alerts.map((a) =>
      a.id === alertId ? { ...a, acknowledged: true } : a
    );
    const nextPayload = { ...rawStatus, alerts: updated };
    this.repo.setRegistryState('execution_status', nextPayload);
    writeJsonAtomic(statusPath, nextPayload);
    return this.getPipelineExecutionStatus();
  }

  public updateNotificationSettings(
    settings: Partial<AutomationNotificationSettings>
  ): PipelineExecutionStatus {
    const statusPath = path.join(this.stagingDir, 'execution_status.json');
    const rawStatus =
      this.repo.getRegistryState<Record<string, unknown>>('execution_status') ??
      readJsonSafe<Record<string, unknown>>(statusPath) ??
      {};
    const current = (rawStatus.notificationSettings || {}) as Partial<AutomationNotificationSettings>;
    const next: AutomationNotificationSettings = {
      notifyCriticalRisks:
        typeof settings.notifyCriticalRisks === 'boolean'
          ? settings.notifyCriticalRisks
          : current.notifyCriticalRisks ?? true,
      notifyMajorDiscoveries:
        typeof settings.notifyMajorDiscoveries === 'boolean'
          ? settings.notifyMajorDiscoveries
          : current.notifyMajorDiscoveries ?? true,
    };
    const nextPayload = { ...rawStatus, notificationSettings: next };
    this.repo.setRegistryState('execution_status', nextPayload);
    writeJsonAtomic(statusPath, nextPayload);
    return this.getPipelineExecutionStatus();
  }
}
