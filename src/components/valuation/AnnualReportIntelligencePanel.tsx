import React, { useState } from 'react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  Eye,
  Flame,
  Layers,
  ShieldAlert,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type {
  AnnualReportIntelligenceRecord,
  ForensicRedFlagItem,
  ForensicRiskLevel,
  IntelligenceFindingItem,
} from '../../types/valuation';

interface AnnualReportIntelligencePanelProps {
  intelligence: AnnualReportIntelligenceRecord;
}

type SectionFilter =
  | 'all'
  | 'wcmm'
  | 'red_flags'
  | 'surprises_opps'
  | 'mgmt_moat'
  | 'valuation_impact';

function riskLevelTone(level: ForensicRiskLevel): string {
  switch (level) {
    case 'Critical':
      return 'text-red-700 dark:text-red-300 border-red-300 dark:border-red-800 bg-red-50/70 dark:bg-red-950/30';
    case 'High':
      return 'text-orange-700 dark:text-orange-300 border-orange-300 dark:border-orange-800 bg-orange-50/70 dark:bg-orange-950/25';
    case 'Medium':
      return 'text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/20';
    default:
      return 'text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900';
  }
}

function sentimentTone(sent: IntelligenceFindingItem['sentiment']): string {
  if (sent === 'positive') return 'text-emerald-700 dark:text-emerald-400';
  if (sent === 'negative') return 'text-red-600 dark:text-red-400';
  return 'text-slate-600 dark:text-slate-300';
}

const FindingListSection: React.FC<{
  title: string;
  subtitle: string;
  items: IntelligenceFindingItem[];
  emptyMessage: string;
}> = ({ title, subtitle, items, emptyMessage }) => (
  <section className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
    <div>
      <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h4>
      <p className="text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
    </div>
    {items.length === 0 ? (
      <p className="text-xs text-slate-500 dark:text-slate-400 py-2">{emptyMessage}</p>
    ) : (
      <div className="divide-y divide-slate-100 dark:divide-slate-800">
        {items.map((item) => (
          <div key={item.id} className="py-3 first:pt-1 last:pb-1 space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`text-xs font-semibold ${sentimentTone(item.sentiment)}`}>
                  {item.title}
                </span>
                {item.isNewVsPriorYear && (
                  <span className="text-[11px] font-mono text-blue-600 dark:text-blue-400">
                    New vs Prior FY
                  </span>
                )}
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                {item.severity.toUpperCase()} · {item.sentiment.toUpperCase()} · {item.factType}
              </div>
            </div>
            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              {item.shortExplanation}
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400">
              <div>
                <span className="font-medium text-slate-700 dark:text-slate-300">Why it matters:</span>{' '}
                {item.whyInvestorsCare}
              </div>
              <div>
                <span className="font-medium text-slate-700 dark:text-slate-300">Financial / Valuation impact:</span>{' '}
                {item.financialImpact} ({item.valuationImpact})
              </div>
            </div>
            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Period: {item.fiscalYear} ({item.reportingPeriod}) · Source: {item.sourceReport} · {item.pageOrSection} · Confidence: {item.confidence} · Identified: {item.dateIdentified}
            </div>
          </div>
        ))}
      </div>
    )}
  </section>
);

const RedFlagsSection: React.FC<{ flags: ForensicRedFlagItem[] }> = ({ flags }) => (
  <section className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400" />
          <span>4. Forensic Accounting Checks, Red Flags &amp; Risks</span>
        </h4>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Quantitative anomaly &amp; disclosure checks sorted by materiality. Signals require verification against audited notes—never unverified claims.
        </p>
      </div>
      <span className="text-xs font-mono text-slate-600 dark:text-slate-300">
        {flags.length} flag(s) detected
      </span>
    </div>

    {flags.length === 0 ? (
      <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400 py-2">
        <CheckCircle2 className="w-4 h-4" />
        <span>No quantitative or disclosed forensic red flags triggered across currently loaded statements.</span>
      </div>
    ) : (
      <div className="space-y-2.5">
        {flags.map((flag) => (
          <div
            key={flag.id}
            className={`border rounded-md p-3 space-y-1.5 ${riskLevelTone(flag.riskLevel)}`}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="text-xs font-semibold">
                [{flag.riskLevel}] {flag.title}
              </div>
              <div className="text-[11px] font-mono">
                {flag.flagType} · Confidence: {flag.confidence}
              </div>
            </div>
            <p className="text-xs leading-relaxed">{flag.shortExplanation}</p>
            <div className="text-[11px] opacity-90">
              <span className="font-medium">Evidence:</span> {flag.supportingEvidence} ·{' '}
              <span className="font-medium">Implications:</span> {flag.financialImplications}
            </div>
            <div className="text-[11px] font-mono opacity-80">
              {flag.fiscalYear} ({flag.reportingPeriod}) · {flag.sourceReport} · {flag.pageOrSection} · Identified: {flag.dateIdentified}
            </div>
            <div className="text-[11px] italic opacity-80">
              Verification Note: {flag.verificationDisclaimer}
            </div>
          </div>
        ))}
      </div>
    )}
  </section>
);

export const AnnualReportIntelligencePanel: React.FC<AnnualReportIntelligencePanelProps> = ({
  intelligence,
}) => {
  const [filter, setFilter] = useState<SectionFilter>('all');

  const tabs: Array<{ id: SectionFilter; label: string }> = [
    { id: 'all', label: 'All 10 Intelligence Sections' },
    { id: 'wcmm', label: 'What Changed My Mind?' },
    { id: 'red_flags', label: `Red Flags (${intelligence.redFlags.length})` },
    { id: 'surprises_opps', label: 'Surprises & Opportunities' },
    { id: 'mgmt_moat', label: 'Management, Moat & YoY' },
    { id: 'valuation_impact', label: 'Valuation Impact & Missing' },
  ];

  const show = (section: SectionFilter) => filter === 'all' || filter === section;

  return (
    <div className="space-y-5">
      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setFilter(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                filter === t.id
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
          FY {intelligence.latestFiscalYear} · {intelligence.modelUsed || 'Deterministic Engine'} ·{' '}
          {intelligence.searchGrounded ? 'Search Grounded' : 'Local Verified Statements'}
        </div>
      </div>

      {/* 8. Prominent Dedicated Section: What Changed My Mind? */}
      {show('wcmm') && (
        <section className="border border-blue-200 dark:border-blue-900 rounded-md bg-blue-50/30 dark:bg-blue-950/20 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Brain className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>What Changed My Mind? — Top Thesis-Shifting Discoveries</span>
              </h4>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Highlights the highest-signal surprises comparing recent disclosures against prior FY baselines.
              </p>
            </div>
            <span className="text-xs font-mono text-blue-700 dark:text-blue-300">
              {intelligence.whatChangedMyMind.length} discovery item(s)
            </span>
          </div>

          <div className="divide-y divide-blue-100 dark:divide-blue-900/50">
            {intelligence.whatChangedMyMind.map((item) => (
              <div key={item.id} className="py-3 first:pt-1 last:pb-1 space-y-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {item.topic}
                  </span>
                  <span
                    className={`text-xs font-mono font-semibold ${
                      item.thesisImpact === 'Strengthens'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : item.thesisImpact === 'Weakens'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    Thesis: {item.thesisImpact} · Confidence: {item.confidence}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="text-slate-600 dark:text-slate-400">
                    <span className="font-medium text-slate-700 dark:text-slate-300">Prior View:</span>{' '}
                    {item.previousBelief}
                  </div>
                  <div className="text-slate-800 dark:text-slate-200">
                    <span className="font-medium text-slate-900 dark:text-slate-100">New Discovery:</span>{' '}
                    {item.newDiscovery}
                  </div>
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Why it matters:</span>{' '}
                  {item.whyItMatters} · <span className="font-medium">Intrinsic Value Impact:</span>{' '}
                  {item.intrinsicValueImpact}
                </div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {item.fiscalYear} · {item.sourceReport} · {item.pageOrSection} · {item.dateIdentified}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 1, 2, 3 */}
      {show('surprises_opps') && (
        <div className="space-y-4">
          <FindingListSection
            title="1. Major Surprises"
            subtitle="Positive or negative inflections in earnings, cash flow, margins, dividend decisions, or guidance."
            items={intelligence.majorSurprises}
            emptyMessage="No extraordinary quantitative or filing surprises detected in the current snapshot."
          />
          <FindingListSection
            title="2. Hidden Opportunities"
            subtitle="Underappreciated catalysts, valuation discounts, subsidiary/capacity expansions, and balance-sheet optionality."
            items={intelligence.hiddenOpportunities}
            emptyMessage="Ingest full Annual Report PDF or run Gemini Research to uncover hidden segment catalysts."
          />
          <FindingListSection
            title="3. Critical Information"
            subtitle="Regulatory adequacy, contingent claims, debt maturity profiles, promoter concentration, and audit notes."
            items={intelligence.criticalInformation}
            emptyMessage="No additional critical regulatory disclosures logged yet."
          />
        </div>
      )}

      {/* 4. Forensic Red Flags */}
      {show('red_flags') && <RedFlagsSection flags={intelligence.redFlags} />}

      {/* 5, 6, 7 */}
      {show('mgmt_moat') && (
        <div className="space-y-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
              <TrendingUp className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Competitive Moat Trajectory:</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {intelligence.moatTrajectory}
              </span>
            </div>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Evaluated from ROE/margin persistence &amp; disclosed advantages
            </span>
          </div>
          <FindingListSection
            title="5. Management Insights (Execution & Capital Allocation)"
            subtitle="Assessment of guidance follow-through, dividend/capex discipline, and management transparency."
            items={intelligence.managementInsights}
            emptyMessage="Management narrative awaits Annual Report Chairman/CEO letter ingestion."
          />
          <FindingListSection
            title="6. Competitive Advantages & Moat"
            subtitle="Structural reserves, pricing power, cost efficiency, and franchise positioning."
            items={intelligence.competitiveAdvantages}
            emptyMessage="Competitive advantage disclosures not yet itemized."
          />
          <FindingListSection
            title="7. Year-over-Year Changes"
            subtitle="Material shifts in profitability, capital returns, asset quality, and disclosures vs prior periods."
            items={intelligence.yoyChanges}
            emptyMessage="Load at least two reporting periods to populate automated YoY change logs."
          />
        </div>
      )}

      {/* 9 & 10 */}
      {show('valuation_impact') && (
        <div className="space-y-4">
          <section className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>9. 10-Point Valuation Impact Assessment</span>
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Maps each discovery to fundamental drivers without auto-mutating DCF inputs on unverified claims.
              </p>
            </div>
            {intelligence.valuationImpacts.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No material valuation-impacting findings recorded yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-1.5 text-left font-medium">Finding &amp; Source</th>
                      <th className="py-1.5 text-left font-medium">Discovery &amp; Financial Impact</th>
                      <th className="py-1.5 text-left font-medium">Drivers / Recurrence</th>
                      <th className="py-1.5 text-left font-medium">Next Monitoring Trigger</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {intelligence.valuationImpacts.map((vi) => (
                      <tr key={vi.findingId} className="align-top">
                        <td className="py-2 pr-3">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {vi.findingTitle}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            {vi.whereFound}
                          </div>
                        </td>
                        <td className="py-2 pr-3 text-slate-700 dark:text-slate-300">
                          <div>{vi.whatWasDiscovered}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            {vi.potentialFinancialImpact} · {vi.speculativeNote}
                          </div>
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px] whitespace-nowrap">
                          <div>{vi.affectedDrivers.join(', ')}</div>
                          <div className="text-slate-500 dark:text-slate-400">
                            {vi.recurrence} · MoS: {vi.affectsMarginOfSafety ? 'Yes' : 'No'}
                          </div>
                        </td>
                        <td className="py-2 text-[11px] text-slate-600 dark:text-slate-400">
                          {vi.monitorNext}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Eye className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>10. What the Market Might Be Missing &amp; Research Verdict</span>
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Synthesizes overlooked catalysts, permanent capital impairment risks, and thesis invalidation triggers.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="border border-slate-100 dark:border-slate-800 rounded p-3 space-y-1">
                <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span>Most Overlooked by Market</span>
                </div>
                <p className="text-slate-600 dark:text-slate-300">
                  {intelligence.whatMarketMightBeMissing.mostOverlooked}
                </p>
              </div>
              <div className="border border-slate-100 dark:border-slate-800 rounded p-3 space-y-1">
                <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Flame className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Biggest Upside Catalyst &amp; Multibagger Path</span>
                </div>
                <p className="text-slate-600 dark:text-slate-300">
                  {intelligence.whatMarketMightBeMissing.biggestUpsideCatalyst} —{' '}
                  {intelligence.whatMarketMightBeMissing.multibaggerPath}
                </p>
              </div>
              <div className="border border-slate-100 dark:border-slate-800 rounded p-3 space-y-1">
                <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>Hidden &amp; Permanent Impairment Risk</span>
                </div>
                <p className="text-slate-600 dark:text-slate-300">
                  {intelligence.whatMarketMightBeMissing.biggestHiddenRisk} —{' '}
                  {intelligence.whatMarketMightBeMissing.permanentImpairmentRisk}
                </p>
              </div>
              <div className="border border-slate-100 dark:border-slate-800 rounded p-3 space-y-1">
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  Priced-In Check &amp; Thesis Invalidation Evidence
                </div>
                <p className="text-slate-600 dark:text-slate-300">
                  {intelligence.whatMarketMightBeMissing.pricedInAssessment} Invalidation trigger:{' '}
                  {intelligence.whatMarketMightBeMissing.thesisInvalidationEvidence}
                </p>
              </div>
            </div>
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
              <span className="font-semibold">Verdict ({intelligence.verdict}):</span>{' '}
              {intelligence.verdictRationale}
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
