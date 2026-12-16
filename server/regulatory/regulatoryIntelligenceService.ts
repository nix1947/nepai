import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type { SectorGroup } from '../../src/types/fundamental.ts';
import type {
  CompanyRegulatoryProfileV4,
  DistilledRegulatoryDocument,
  EventImpactStudy,
  EventToOpportunityCase,
  RegulatorSourceId,
  RegulatoryCategory15,
  RegulatoryDailyReportSummary,
  RegulatoryDeadlineItem,
  RegulatoryOverviewResponse,
  RegulatoryRunHistoryItem,
} from '../../src/types/regulatory.ts';
import { getAppDb } from '../db/bootstrap.ts';
import { KnowledgeValuationRepository } from '../db/repositories/knowledgeValuationRepository.ts';
import { resolveDataDirForProjectRoot } from '../db/sqliteAdapter.ts';
import type { FundamentalVault } from '../fundamental/fundamentalVault.ts';
import type { RegulatoryKnowledgeBase } from '../fundamental/regulatoryKnowledgeBase.ts';
import type { MarketStore } from '../marketStore.ts';
import {
  buildCompanyFeatureSnapshots,
  buildCompanyRegulatoryProfiles,
  computeCausalEventImpactHistory,
  mapDocumentCompaniesAndOpportunities,
} from './companyImpactMapper.ts';
import {
  buildDistilledBaseDocument,
  distillDocumentWithGemini,
  type ArchivedRawRecord,
} from './regulatoryDistillerAndScorer.ts';

const execFileAsync = promisify(execFile);

interface PersistedDistilledCache {
  generatedAt: string;
  registryUpdatedAt: string | null;
  documentCount: number;
  documents: DistilledRegulatoryDocument[];
  opportunities: EventToOpportunityCase[];
}

export class RegulatoryIntelligenceService {
  public readonly archiveRoot: string;
  private readonly registryPath: string;
  private readonly runHistoryPath: string;
  private readonly distilledCachePath: string;
  private readonly projectRoot: string;
  public readonly repo: KnowledgeValuationRepository;
  private cachedPayload: PersistedDistilledCache | null = null;
  private cachedRegistrySig: string | null = null;
  private syncInFlight: Promise<unknown> | null = null;

  constructor(projectRoot: string) {
    this.projectRoot = projectRoot;
    this.archiveRoot = path.join(projectRoot, 'regulatory-archive');
    this.registryPath = path.join(this.archiveRoot, 'metadata', 'source-registry.json');
    this.runHistoryPath = path.join(this.archiveRoot, 'metadata', 'daily-run-history.json');
    this.distilledCachePath = path.join(this.archiveRoot, 'metadata', 'distilled-intelligence.json');
    this.repo = new KnowledgeValuationRepository(getAppDb(resolveDataDirForProjectRoot(projectRoot)));
  }

  private getRegistrySignature(): string {
    if (!fs.existsSync(this.registryPath)) return 'missing';
    try {
      const st = fs.statSync(this.registryPath);
      return `${st.size}:${Math.floor(st.mtimeMs)}`;
    } catch {
      return 'missing';
    }
  }

  private readSourceRegistry(): { updated_at: string | null; documents: Record<string, ArchivedRawRecord> } {
    if (!fs.existsSync(this.registryPath)) {
      return { updated_at: null, documents: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.registryPath, 'utf8'));
      return {
        updated_at: parsed.updated_at || null,
        documents: parsed.documents && typeof parsed.documents === 'object' ? parsed.documents : {},
      };
    } catch {
      return { updated_at: null, documents: {} };
    }
  }

  private readDiskCache(): PersistedDistilledCache | null {
    const fromDb = this.repo.getRegistryState<PersistedDistilledCache>('phase4_distilled_cache');
    if (fromDb && Array.isArray(fromDb.documents)) return fromDb;
    if (!fs.existsSync(this.distilledCachePath)) return null;
    try {
      const disk = JSON.parse(fs.readFileSync(this.distilledCachePath, 'utf8')) as PersistedDistilledCache;
      if (disk && Array.isArray(disk.documents)) {
        this.repo.setRegistryState('phase4_distilled_cache', disk);
      }
      return disk;
    } catch {
      return null;
    }
  }

  private writeDiskCache(payload: PersistedDistilledCache): void {
    this.repo.setRegistryState('phase4_distilled_cache', payload);
    this.repo.upsertRegulatoryArchiveDocs(
      payload.documents.map((doc) => ({
        docId: doc.docId,
        agencyCode: doc.agencyCode,
        publishedDateAd: doc.publishedDateAd ?? null,
        marketImpactScore: doc.scores?.marketImpactScore ?? null,
        title: doc.englishTitle || doc.title || doc.docId,
        payload: doc as unknown as Record<string, unknown>,
        updatedAt: doc.lastUpdatedAt || payload.generatedAt,
      }))
    );
    try {
      const dir = path.dirname(this.distilledCachePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.distilledCachePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.distilledCachePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EROFS' && code !== 'EACCES' && code !== 'EPERM' && code !== 'EIO') {
        throw err;
      }
    }
  }

  public syncDistilledIndex(params: {
    store: MarketStore;
    vault: FundamentalVault;
    kb?: RegulatoryKnowledgeBase | null;
    syncToKb?: boolean;
  }): PersistedDistilledCache {
    const reg = this.readSourceRegistry();
    const rawDocs = Object.values(reg.documents);
    const existingCache = this.cachedPayload || this.readDiskCache();
    const prevById = new Map<string, DistilledRegulatoryDocument>(
      (existingCache?.documents || []).map((d) => [d.docId, d])
    );

    const universe = buildCompanyFeatureSnapshots(params.store, params.vault);
    const distilledDocs: DistilledRegulatoryDocument[] = [];
    const opportunities: EventToOpportunityCase[] = [];

    for (const raw of rawDocs) {
      const prevDoc = prevById.get(raw.doc_id) ?? null;
      const baseDoc = buildDistilledBaseDocument(raw, this.archiveRoot, prevDoc);
      const { doc: mappedDoc, opportunityCase } = mapDocumentCompaniesAndOpportunities(baseDoc, universe);
      distilledDocs.push(mappedDoc);
      if (opportunityCase) {
        opportunities.push(opportunityCase);
      }
    }

    distilledDocs.sort((a, b) => {
      const da = a.publishedDateAd || '0000-00-00';
      const db = b.publishedDateAd || '0000-00-00';
      if (da !== db) return db.localeCompare(da);
      return (b.lastUpdatedAt || '').localeCompare(a.lastUpdatedAt || '');
    });

    opportunities.sort((a, b) => b.marketImpactScore - a.marketImpactScore);

    if (params.syncToKb && params.kb) {
      params.kb.initIfNeeded();
      for (const doc of distilledDocs.slice(0, 40)) {
        params.kb.upsertNotice({
          id: `phase4_${doc.docId}`,
          agency: doc.agencyCode,
          title: doc.englishTitle,
          publishedDate: doc.publishedDateAd || doc.lastUpdatedAt.slice(0, 10),
          summary: doc.executiveSummary.slice(0, 320),
          url: doc.detailUrl,
          symbols: doc.affectedCompanies.filter((c) => c.matchBasis === 'Direct Mention').map((c) => c.symbol).slice(0, 6),
          sectorGroups: doc.affectedSectors.map((s) => s.sectorGroup),
          impact:
            doc.scores.directionBias === 'Opportunity / Tailwind'
              ? 'Positive'
              : doc.scores.directionBias === 'Risk / Tightening'
                ? 'Negative'
                : doc.scores.directionBias === 'Mixed / Structural Shift'
                  ? 'Mixed'
                  : 'Neutral',
          ratingGrade: null,
          ratingOutlook: 'Not Rated',
          retrievedAt: doc.lastUpdatedAt,
          method: 'Direct Scrape',
        });
      }
    }

    const payload: PersistedDistilledCache = {
      generatedAt: new Date().toISOString(),
      registryUpdatedAt: reg.updated_at,
      documentCount: distilledDocs.length,
      documents: distilledDocs,
      opportunities,
    };

    this.cachedPayload = payload;
    this.cachedRegistrySig = this.getRegistrySignature();
    if (distilledDocs.length > 0 || fs.existsSync(this.registryPath)) {
      this.writeDiskCache(payload);
    }
    return payload;
  }

  public ensureFreshCache(store: MarketStore, vault: FundamentalVault, kb?: RegulatoryKnowledgeBase | null): PersistedDistilledCache {
    const sig = this.getRegistrySignature();
    if (this.cachedPayload && this.cachedRegistrySig === sig) {
      return this.cachedPayload;
    }
    const disk = this.readDiskCache();
    // On code-only main branch (no raw regulatory-archive/ on disk), return pre-populated SQLite cache cleanly
    if (!fs.existsSync(this.registryPath) && disk && Array.isArray(disk.documents) && disk.documents.length > 0) {
      this.cachedPayload = disk;
      this.cachedRegistrySig = sig;
      return disk;
    }
    const reg = this.readSourceRegistry();
    if (disk && disk.registryUpdatedAt === reg.updated_at && disk.documentCount === Object.keys(reg.documents).length) {
      this.cachedPayload = disk;
      this.cachedRegistrySig = sig;
      return disk;
    }
    return this.syncDistilledIndex({ store, vault, kb });
  }

  public getDailyReports(limit = 14): RegulatoryDailyReportSummary[] {
    const fromDb = this.repo.listRegulatoryDailyReports(limit);
    if (fromDb.length > 0) {
      return fromDb.map((r) => {
        const p = r.payload as Record<string, unknown>;
        return {
          reportDate: r.reportDate,
          generatedAt: r.generatedAt,
          headline: r.headline || String(p.headline || ''),
          noMaterialChange: Boolean(p.no_material_change ?? p.noMaterialChange),
          newCount: Number(p.new_count ?? p.newCount ?? 0),
          updatedCount: Number(p.updated_count ?? p.updatedCount ?? 0),
          newDocIds: Array.isArray(p.new_doc_ids) ? (p.new_doc_ids as string[]) : (Array.isArray(p.newDocIds) ? (p.newDocIds as string[]) : []),
          updatedDocIds: Array.isArray(p.updated_doc_ids) ? (p.updated_doc_ids as string[]) : (Array.isArray(p.updatedDocIds) ? (p.updatedDocIds as string[]) : []),
          sourceStats: (p.source_stats ?? p.sourceStats ?? {}) as RegulatoryDailyReportSummary['sourceStats'],
          tlsNotes: Array.isArray(p.tls_notes) ? (p.tls_notes as string[]) : (Array.isArray(p.tlsNotes) ? (p.tlsNotes as string[]) : []),
          markdownSummary: r.markdownContent || String(p.markdown_summary ?? p.markdownSummary ?? ''),
        };
      });
    }

    const reportsRoot = path.join(this.archiveRoot, 'daily-reports');
    if (!fs.existsSync(reportsRoot)) return [];
    const foundFiles: string[] = [];

    const walk = (dir: string, depth: number) => {
      if (depth > 3) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, depth + 1);
        else if (entry.isFile() && entry.name.endsWith('.json')) foundFiles.push(full);
      }
    };
    walk(reportsRoot, 0);

    const parsed: RegulatoryDailyReportSummary[] = [];
    for (const f of foundFiles) {
      try {
        const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
        const item: RegulatoryDailyReportSummary = {
          reportDate: raw.report_date,
          generatedAt: raw.generated_at,
          headline: raw.headline,
          noMaterialChange: Boolean(raw.no_material_change),
          newCount: raw.new_count || 0,
          updatedCount: raw.updated_count || 0,
          newDocIds: raw.new_doc_ids || [],
          updatedDocIds: raw.updated_doc_ids || [],
          sourceStats: raw.source_stats || {},
          tlsNotes: raw.tls_notes || [],
          markdownSummary: raw.markdown_summary || '',
        };
        parsed.push(item);
        this.repo.upsertRegulatoryDailyReport({
          reportDate: item.reportDate,
          generatedAt: item.generatedAt,
          headline: item.headline ?? null,
          markdownContent: item.markdownSummary ?? null,
          payload: raw as Record<string, unknown>,
        });
      } catch {
        // skip corrupt report
      }
    }

    return parsed.sort((a, b) => b.reportDate.localeCompare(a.reportDate)).slice(0, limit);
  }

  public getRunHistory(limit = 20): RegulatoryRunHistoryItem[] {
    const fromDb = this.repo.listRegulatoryRunHistory<RegulatoryRunHistoryItem>(limit);
    if (fromDb.length > 0) return fromDb;
    if (!fs.existsSync(this.runHistoryPath)) return [];
    try {
      const arr = JSON.parse(fs.readFileSync(this.runHistoryPath, 'utf8'));
      const list = Array.isArray(arr) ? (arr as RegulatoryRunHistoryItem[]) : [];
      if (list.length > 0) {
        this.repo.upsertRegulatoryRunHistory(
          list.map((item, idx) => ({
            runId: `run-${item.report_date || 'unknown'}-${idx}`,
            reportDate: item.report_date || new Date().toISOString().slice(0, 10),
            startedAt: item.started_at || new Date().toISOString(),
            payload: item,
          }))
        );
      }
      return list.slice(0, limit);
    } catch {
      return [];
    }
  }

  public getDeadlines(store: MarketStore, vault: FundamentalVault, kb?: RegulatoryKnowledgeBase | null): RegulatoryDeadlineItem[] {
    const cache = this.ensureFreshCache(store, vault, kb);
    const items: RegulatoryDeadlineItem[] = [];
    for (const doc of cache.documents) {
      items.push(...doc.deadlines);
    }
    return items.sort((a, b) => {
      const aFuture = a.daysRemaining >= 0 ? 0 : 1;
      const bFuture = b.daysRemaining >= 0 ? 0 : 1;
      if (aFuture !== bFuture) return aFuture - bFuture;
      return Math.abs(a.daysRemaining) - Math.abs(b.daysRemaining);
    });
  }

  public getEventImpactHistory(store: MarketStore, vault: FundamentalVault, kb?: RegulatoryKnowledgeBase | null): EventImpactStudy[] {
    const cache = this.ensureFreshCache(store, vault, kb);
    return computeCausalEventImpactHistory(cache.documents, store);
  }

  public getOverview(store: MarketStore, vault: FundamentalVault, kb?: RegulatoryKnowledgeBase | null): RegulatoryOverviewResponse {
    const cache = this.ensureFreshCache(store, vault, kb);
    const dailyReports = this.getDailyReports(14);
    const runHistory = this.getRunHistory(20);
    const deadlines = this.getDeadlines(store, vault, kb);
    const eventImpacts = computeCausalEventImpactHistory(cache.documents, store);

    const bySource: Record<RegulatorSourceId, number> = {
      cdsc: 0,
      nrb: 0,
      nia: 0,
      sebon: 0,
    };
    const byCategory = {} as Record<RegulatoryCategory15, number>;

    for (const doc of cache.documents) {
      if (bySource[doc.sourceId] !== undefined) bySource[doc.sourceId]++;
      byCategory[doc.category] = (byCategory[doc.category] || 0) + 1;
    }

    return {
      generatedAt: new Date().toISOString(),
      archiveExists: fs.existsSync(this.registryPath),
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      totalDocuments: cache.documents.length,
      bySource,
      byCategory,
      latestDailyReport: dailyReports[0] ?? null,
      dailyReports,
      runHistory,
      highRiskCount: cache.documents.filter((d) => d.scores.riskScore >= 55).length,
      highOpportunityCount: cache.documents.filter((d) => d.scores.opportunityScore >= 50).length,
      upcomingDeadlinesCount: deadlines.filter((d) => d.daysRemaining >= 0).length,
      amendedDocsCount: cache.documents.filter((d) => d.versionCount > 1 || d.status === 'Amendment').length,
      documents: cache.documents,
      opportunities: cache.opportunities,
      eventImpacts,
      deadlines,
    };
  }

  public queryDocuments(
    store: MarketStore,
    vault: FundamentalVault,
    filters: {
      source?: string;
      category?: string;
      sectorGroup?: string;
      symbol?: string;
      q?: string;
      minRisk?: number;
      minOpportunity?: number;
      onlyAmended?: boolean;
      dateFrom?: string;
      dateTo?: string;
    },
    kb?: RegulatoryKnowledgeBase | null
  ): DistilledRegulatoryDocument[] {
    const cache = this.ensureFreshCache(store, vault, kb);
    let list = cache.documents;
    if (filters.source && filters.source !== 'all') {
      list = list.filter((d) => d.sourceId === filters.source);
    }
    if (filters.category && filters.category !== 'all') {
      list = list.filter((d) => d.category === filters.category);
    }
    if (filters.sectorGroup && filters.sectorGroup !== 'All') {
      list = list.filter((d) =>
        d.affectedSectors.some((s) => s.sectorGroup === (filters.sectorGroup as SectorGroup))
      );
    }
    if (filters.symbol) {
      const sym = filters.symbol.trim().toUpperCase();
      list = list.filter((d) => d.affectedCompanies.some((c) => c.symbol === sym));
    }
    if (filters.q) {
      const q = filters.q.trim().toLowerCase();
      list = list.filter(
        (d) =>
          d.title.toLowerCase().includes(q) ||
          d.englishTitle.toLowerCase().includes(q) ||
          d.executiveSummary.toLowerCase().includes(q) ||
          d.category.toLowerCase().includes(q) ||
          d.affectedCompanies.some((c) => c.symbol.toLowerCase().includes(q))
      );
    }
    if (filters.minRisk !== undefined && Number.isFinite(filters.minRisk)) {
      list = list.filter((d) => d.scores.riskScore >= filters.minRisk!);
    }
    if (filters.minOpportunity !== undefined && Number.isFinite(filters.minOpportunity)) {
      list = list.filter((d) => d.scores.opportunityScore >= filters.minOpportunity!);
    }
    if (filters.onlyAmended) {
      list = list.filter((d) => d.versionCount > 1 || d.status === 'Amendment');
    }
    if (filters.dateFrom) {
      list = list.filter((d) => !d.publishedDateAd || d.publishedDateAd >= filters.dateFrom!);
    }
    if (filters.dateTo) {
      list = list.filter((d) => !d.publishedDateAd || d.publishedDateAd <= filters.dateTo!);
    }
    return list;
  }

  public getDocumentById(
    docId: string,
    store: MarketStore,
    vault: FundamentalVault,
    kb?: RegulatoryKnowledgeBase | null
  ): DistilledRegulatoryDocument | null {
    const cache = this.ensureFreshCache(store, vault, kb);
    return cache.documents.find((d) => d.docId === docId) ?? null;
  }

  public async distillDocumentAi(
    docId: string,
    store: MarketStore,
    vault: FundamentalVault,
    kb?: RegulatoryKnowledgeBase | null
  ): Promise<DistilledRegulatoryDocument | null> {
    const cache = this.ensureFreshCache(store, vault, kb);
    const idx = cache.documents.findIndex((d) => d.docId === docId);
    if (idx === -1) return null;
    const upgraded = await distillDocumentWithGemini(cache.documents[idx]);
    cache.documents[idx] = upgraded;
    this.cachedPayload = cache;
    this.writeDiskCache(cache);
    return upgraded;
  }

  public getCompanyProfileMap(
    store: MarketStore,
    vault: FundamentalVault,
    kb?: RegulatoryKnowledgeBase | null
  ): Map<string, CompanyRegulatoryProfileV4> {
    const cache = this.ensureFreshCache(store, vault, kb);
    const universe = buildCompanyFeatureSnapshots(store, vault);
    return buildCompanyRegulatoryProfiles({
      docs: cache.documents,
      universe,
      kb,
    });
  }

  public getCompanyProfile(
    symbol: string,
    store: MarketStore,
    vault: FundamentalVault,
    kb?: RegulatoryKnowledgeBase | null
  ): {
    profile: CompanyRegulatoryProfileV4 | null;
    documents: DistilledRegulatoryDocument[];
  } {
    const sym = symbol.trim().toUpperCase();
    const cache = this.ensureFreshCache(store, vault, kb);
    const map = this.getCompanyProfileMap(store, vault, kb);
    const profile = map.get(sym) ?? null;
    const linkedDocs = cache.documents.filter(
      (d) =>
        d.affectedCompanies.some((c) => c.symbol === sym) ||
        (profile !== null &&
          d.affectedSectors.some(
            (s) => s.sectorGroup === profile.sectorGroup && s.sensitivityScore >= 55
          ))
    );
    return { profile, documents: linkedDocs };
  }

  public async runLiveCollectionAndSync(params: {
    store: MarketStore;
    vault: FundamentalVault;
    kb?: RegulatoryKnowledgeBase | null;
    sources?: RegulatorSourceId[];
    maxDocs?: number;
  }): Promise<{
    collectorSummary: Record<string, unknown>;
    overview: RegulatoryOverviewResponse;
  }> {
    if (this.syncInFlight) {
      await this.syncInFlight;
      return {
        collectorSummary: { joinedInFlightSync: true },
        overview: this.getOverview(params.store, params.vault, params.kb),
      };
    }

    const allowedSources: RegulatorSourceId[] = ['cdsc', 'nrb', 'nia', 'sebon'];
    const cleanSources = (params.sources || allowedSources).filter((s) => allowedSources.includes(s));
    const maxDocs = Math.max(4, Math.min(40, Math.round(params.maxDocs ?? 16)));
    const scriptPath = path.join(this.projectRoot, 'scripts', 'collect_regulatory_intelligence.py');

    this.syncInFlight = (async () => {
      const { stdout } = await execFileAsync(
        'python3',
        [
          scriptPath,
          '--sources',
          (cleanSources.length > 0 ? cleanSources : allowedSources).join(','),
          '--max-docs',
          String(maxDocs),
          '--max-per-section',
          '3',
        ],
        {
          cwd: this.projectRoot,
          timeout: 120_000,
          maxBuffer: 4 * 1024 * 1024,
        }
      );
      this.cachedPayload = null;
      this.syncDistilledIndex({
        store: params.store,
        vault: params.vault,
        kb: params.kb,
        syncToKb: true,
      });
      try {
        return JSON.parse(stdout) as Record<string, unknown>;
      } catch {
        return { rawOutput: stdout.slice(0, 500) };
      }
    })();

    try {
      const collectorSummary = (await this.syncInFlight) as Record<string, unknown>;
      return {
        collectorSummary,
        overview: this.getOverview(params.store, params.vault, params.kb),
      };
    } finally {
      this.syncInFlight = null;
    }
  }
}
