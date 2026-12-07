import type { RegulatoryAgency, SectorGroup } from './fundamental';

export type RegulatorSourceId = 'cdsc' | 'nrb' | 'nia' | 'sebon';

export type RegulatoryCategory15 =
  | 'Monetary Policy'
  | 'Banking Directives'
  | 'Insurance Directives'
  | 'Capital Adequacy & Solvency'
  | 'Provisioning & NPL Rules'
  | 'Liquidity & CD Ratio'
  | 'Listing & Public Issue'
  | 'Margin Trading & Broker Rules'
  | 'Demat / CDSC / Settlement'
  | 'Reporting & Disclosure'
  | 'Corporate Governance'
  | 'Enforcement & Penalty'
  | 'Dividend / Bonus / Capital Action'
  | 'Taxation & Macro Policy'
  | 'Other Notice';

export type RegulatoryUpdateStatus =
  | 'New Regulation'
  | 'Amendment'
  | 'Clarification'
  | 'Draft Proposal'
  | 'Consultation'
  | 'Public Notice'
  | 'Enforcement'
  | 'Operational'
  | 'Statistical / Research Report';

export type RegulatoryDirectionBias =
  | 'Opportunity / Tailwind'
  | 'Risk / Tightening'
  | 'Mixed / Structural Shift'
  | 'Operational / Neutral';

export interface RegulatoryDocumentScores {
  riskScore: number; // 0-100 (higher = greater regulatory/financial tightening or penalty risk)
  opportunityScore: number; // 0-100 (higher = stronger sector/stock tailwind or relief)
  marketImpactScore: number; // 0-100 (overall market relevance & magnitude)
  complianceSeverityScore: number; // 0-100
  urgencyScore: number; // 0-100
  credibilityScore: number; // 0-100
  directionBias: RegulatoryDirectionBias;
  rationale: string[];
}

export interface RegulatoryChangeDiff {
  hasRevision: boolean;
  previousVersion: string | null;
  currentVersion: string;
  previousCollectedAt: string | null;
  diffSummary: string;
  changedNumericLimits: string[];
  deadlineChanges: string[];
  previousExcerpt: string | null;
  newExcerpt: string | null;
}

export interface RegulatoryDeadlineItem {
  id: string;
  docId: string;
  sourceId: RegulatorSourceId;
  agencyName: string;
  documentTitle: string;
  deadlineDateAd: string;
  deadlineDateBs: string | null;
  daysRemaining: number;
  urgency: 'Critical (<=14d)' | 'Upcoming (<=45d)' | 'Scheduled' | 'Elapsed';
  actionRequired: string;
  affectedSectorGroups: SectorGroup[];
  affectedSymbols: string[];
  sourceUrl: string;
  evidenceSnippet: string;
}

export interface AffectedSectorMapping {
  sectorGroup: SectorGroup;
  impactDirection: 'Positive' | 'Negative' | 'Mixed' | 'Neutral';
  sensitivityScore: number; // 0-100
  mechanism: string;
}

export interface AffectedCompanyMapping {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  matchBasis: 'Direct Mention' | 'Sector & Metric Sensitivity';
  impactDirection: 'Positive' | 'Negative' | 'Mixed' | 'Neutral';
  impactScore: number; // 0-100
  reason: string;
}

export interface DistilledRegulatoryDocument {
  docId: string;
  sourceId: RegulatorSourceId;
  agencyCode: RegulatoryAgency;
  agencyName: string;
  subCategory: string;
  category: RegulatoryCategory15;
  status: RegulatoryUpdateStatus;
  title: string;
  englishTitle: string;
  publishedDateAd: string | null;
  publishedDateBs: string | null;
  dateSource: string;
  discoveredAt: string;
  lastUpdatedAt: string;
  latestVersion: string;
  versionCount: number;
  contentSha256: string;
  language: 'en' | 'ne' | 'bilingual' | 'mixed' | 'unknown';
  detailUrl: string;
  documentUrls: string[];
  extractionMethod: string;
  ocrApplied: boolean;
  tlsVerifyMode: string;
  aiDistilled: boolean;
  aiModel: string | null;
  executiveSummary: string;
  keyRulesAndChanges: string[];
  englishTranslation: string;
  nepaliOriginalText: string;
  rawExtractedExcerpt: string;
  scores: RegulatoryDocumentScores;
  changeDiff: RegulatoryChangeDiff;
  deadlines: RegulatoryDeadlineItem[];
  affectedSectors: AffectedSectorMapping[];
  affectedCompanies: AffectedCompanyMapping[];
  impactedSymbolsCount: number;
  actionableTakeaways: string[];
}

export interface EventOpportunityEntity {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  bucket: 'Beneficiary' | 'Risk Exposure' | 'Neutral' | 'Investigation Needed';
  convictionScore: number; // 0-100
  ltp: number | null;
  pe: number | null;
  pb: number | null;
  roePct: number | null;
  carPct: number | null;
  nplPct: number | null;
  marginOfSafetyPct: number | null;
  evidenceSummary: string;
}

export interface EventToOpportunityCase {
  docId: string;
  sourceId: RegulatorSourceId;
  agencyName: string;
  title: string;
  category: RegulatoryCategory15;
  publishedDateAd: string | null;
  marketImpactScore: number;
  transmissionThesis: string;
  beneficiaries: EventOpportunityEntity[];
  riskExposures: EventOpportunityEntity[];
  needsInvestigation: EventOpportunityEntity[];
  neutralPeersCount: number;
}

export interface EventImpactHorizonMetric {
  horizonDays: 1 | 5 | 10 | 20 | 60;
  status: 'Completed' | 'Horizon Pending';
  endDate: string | null;
  affectedSectorAvgReturnPct: number | null;
  marketAvgReturnPct: number | null;
  excessReturnPct: number | null;
  topMentionedStockReturnPct: number | null;
  turnoverSpikeMult: number | null;
}

export interface EventImpactStudy {
  docId: string;
  sourceId: RegulatorSourceId;
  agencyName: string;
  title: string;
  category: RegulatoryCategory15;
  publishedDateAd: string;
  publishedDateBs: string | null;
  eventTradingSession: string | null;
  targetSectorGroups: SectorGroup[];
  targetSymbols: string[];
  marketImpactScore: number;
  directionBias: RegulatoryDirectionBias;
  horizons: EventImpactHorizonMetric[];
  reactionVerdict:
    | 'Confirmed Positive Reaction'
    | 'Confirmed Negative Reaction'
    | 'Muted / Absorbed'
    | 'Pending Post-Event Sessions';
}

export interface RegulatoryDailyReportSummary {
  reportDate: string;
  generatedAt: string;
  headline: string;
  noMaterialChange: boolean;
  newCount: number;
  updatedCount: number;
  newDocIds: string[];
  updatedDocIds: string[];
  sourceStats: Record<
    string,
    {
      discovered: number;
      new: number;
      updated: number;
      unchanged: number;
      failed: number;
      errors: string[];
    }
  >;
  tlsNotes: string[];
  markdownSummary: string;
}

export interface RegulatoryRunHistoryItem {
  report_date: string;
  started_at: string;
  finished_at: string;
  sources: string[];
  new_count: number;
  updated_count: number;
  unchanged_count: number;
  failed_count: number;
  total_archived_documents: number;
  tls_notes?: string[];
  daily_report_md?: string;
}

export interface CompanyRegulatoryProfileV4 {
  symbol: string;
  companyName: string;
  sectorGroup: SectorGroup;
  regulatoryFundamentalRiskScore: number; // 0-100 (higher = greater regulatory/compliance headwind)
  regulatoryOpportunityScore: number; // 0-100 (higher = stronger regulatory tailwind)
  regulatoryEarningsImpactScore: number; // -50 to +50 signed expected earnings impact
  complianceRiskScore: number; // 0-100
  sectorPolicySupportScore: number; // 0-100
  activeRegulatoryAlertCount: number;
  pendingRegulatoryChangeCount: number;
  positiveRegulatoryCatalystsCount: number;
  upcomingComplianceDeadline: string | null;
  regulatorySummary: string;
  linkedDocumentIds: string[];
  topAlerts: Array<{
    docId: string;
    sourceId: RegulatorSourceId;
    title: string;
    category: RegulatoryCategory15;
    riskScore: number;
    opportunityScore: number;
    publishedDateAd: string | null;
    matchBasis: 'Direct Mention' | 'Sector & Metric Sensitivity';
  }>;
}

export interface RegulatoryOverviewResponse {
  generatedAt: string;
  archiveExists: boolean;
  geminiConfigured: boolean;
  totalDocuments: number;
  bySource: Record<RegulatorSourceId, number>;
  byCategory: Record<RegulatoryCategory15, number>;
  latestDailyReport: RegulatoryDailyReportSummary | null;
  dailyReports: RegulatoryDailyReportSummary[];
  runHistory: RegulatoryRunHistoryItem[];
  highRiskCount: number;
  highOpportunityCount: number;
  upcomingDeadlinesCount: number;
  amendedDocsCount: number;
  documents: DistilledRegulatoryDocument[];
  opportunities: EventToOpportunityCase[];
  eventImpacts: EventImpactStudy[];
  deadlines: RegulatoryDeadlineItem[];
}

export type RegulatoryScreenerFilterKey =
  | 'all'
  | 'high_reg_risk'
  | 'high_reg_opportunity'
  | 'recent_30d'
  | 'pending_changes'
  | 'compliance_deadline'
  | 'nrb_affected'
  | 'nia_affected'
  | 'sebon_affected'
  | 'cdsc_affected'
  | 'beneficiary'
  | 'risk_exposed'
  | 'active_alerts';

export type RegulatoryScreenerSortKey =
  | 'regRiskDesc'
  | 'regOpportunityDesc'
  | 'regEarningsImpactDesc'
  | 'regComplianceRiskDesc'
  | 'regPolicySupportDesc';
