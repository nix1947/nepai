import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Building2,
  Crosshair,
  ExternalLink,
  Filter,
  Globe,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  CompanyRegulatoryProfile,
  GemScreeningResponse,
  RegulatoryAgencyId,
  ScreeningIndexEntry,
} from '../../types/valuation';

interface GemDiscoveryPanelProps {
  screening: GemScreeningResponse | null;
  loading: boolean;
  onSelectSymbol: (symbol: string) => void;
  onInspectInAnalyzer?: (symbol: string) => void;
  onRefreshScreener: () => Promise<void>;
  onScreeningUpdated?: (next: GemScreeningResponse) => void;
}

type LensMode =
  | 'all'
  | 'gems'
  | 'fortress_bfi'
  | 'insurance_compounders'
  | 'thesis_inflections'
  | 'credit_rated'
  | 'value_traps';

type SortKey =
  | 'conviction'
  | 'mos'
  | 'intel'
  | 'roe'
  | 'regulatory'
  | 'pb_asc'
  | 'pe_asc';

type ScanCohort = 'top_conviction' | 'gems' | 'bfi' | 'insurance';

const AGENCY_SHORT_LABELS: Record<RegulatoryAgencyId, string> = {
  ICRA_NEPAL: 'ICRA Nepal',
  CARE_NEPAL: 'CARE Nepal',
  NRB: 'NRB',
  NIA: 'NIA',
  SEBON: 'SEBON',
  NEPSE: 'NEPSE',
  CDSC: 'CDSC',
};

export const GemDiscoveryPanel: React.FC<GemDiscoveryPanelProps> = ({
  screening,
  loading,
  onSelectSymbol,
  onInspectInAnalyzer,
  onRefreshScreener,
  onScreeningUpdated,
}) => {
  const [lens, setLens] = useState<LensMode>('all');
  const [sector, setSector] = useState<string>('ALL');
  const [capTier, setCapTier] = useState<string>('ALL');
  const [riskFilter, setRiskFilter] = useState<string>('ALL');
  const [moatFilter, setMoatFilter] = useState<string>('ALL');
  const [thesisFilter, setThesisFilter] = useState<string>('ALL');
  const [ratingFilter, setRatingFilter] = useState<string>('ALL');
  const [minMos, setMinMos] = useState<string>('');
  const [minConviction, setMinConviction] = useState<string>('');
  const [maxPe, setMaxPe] = useState<string>('');
  const [maxPb, setMaxPb] = useState<string>('');
  const [minRoe, setMinRoe] = useState<string>('');
  const [maxNpl, setMaxNpl] = useState<string>('');
  const [sortBy, setSortBy] = useState<SortKey>('conviction');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [dossierSymbol, setDossierSymbol] = useState<string | null>(null);
  const [hoveredSymbol, setHoveredSymbol] = useState<string | null>(null);
  const [regProfile, setRegProfile] = useState<CompanyRegulatoryProfile | null>(null);
  const [loadingReg, setLoadingReg] = useState<boolean>(false);
  const [fetchingSymbolReg, setFetchingSymbolReg] = useState<string | null>(null);
  const [scanCohort, setScanCohort] = useState<ScanCohort>('top_conviction');
  const [scanningCohort, setScanningCohort] = useState<boolean>(false);
  const [actionNotice, setActionNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const lensCounts = useMemo(() => {
    const items = screening?.items ?? [];
    return {
      all: items.length,
      gems: items.filter((i) => i.isUndervaluedGem).length,
      fortress_bfi: items.filter(
        (i) =>
          (i.sectorGroup === 'Banking' || i.sectorGroup === 'Microfinance') &&
          (i.kbSignals?.carPct ?? 0) >= 11.5 &&
          (i.kbSignals?.nplPct ?? 99) <= 3.5
      ).length,
      insurance_compounders: items.filter(
        (i) =>
          i.sectorGroup === 'Insurance' &&
          ((i.kbSignals?.solvencyRatio ?? 0) >= 1.4 ||
            (i.kbSignals?.reserveToCapitalRatio ?? 0) >= 0.5 ||
            (i.roePct ?? 0) >= 10)
      ).length,
      thesis_inflections: items.filter(
        (i) =>
          (i.whatChangedMyMindSummary?.strengthensCount ?? 0) > 0 ||
          i.moatTrajectory === 'Improving'
      ).length,
      credit_rated: items.filter((i) => Boolean(i.regulatorySummary?.ratingGrade)).length,
      value_traps: items.filter((i) => i.isValueTrapCandidate).length,
    };
  }, [screening]);

  const filtered = useMemo(() => {
    const items = screening?.items ?? [];
    const q = searchQuery.trim().toLowerCase();
    const mosMin = minMos.trim() ? Number(minMos) : null;
    const convMin = minConviction.trim() ? Number(minConviction) : null;
    const peMax = maxPe.trim() ? Number(maxPe) : null;
    const pbMax = maxPb.trim() ? Number(maxPb) : null;
    const roeMin = minRoe.trim() ? Number(minRoe) : null;
    const nplMax = maxNpl.trim() ? Number(maxNpl) : null;

    const list = items.filter((item) => {
      if (lens === 'gems' && !item.isUndervaluedGem) return false;
      if (
        lens === 'fortress_bfi' &&
        !(
          (item.sectorGroup === 'Banking' || item.sectorGroup === 'Microfinance') &&
          (item.kbSignals?.carPct ?? 0) >= 11.5 &&
          (item.kbSignals?.nplPct ?? 99) <= 3.5
        )
      ) {
        return false;
      }
      if (
        lens === 'insurance_compounders' &&
        !(
          item.sectorGroup === 'Insurance' &&
          ((item.kbSignals?.solvencyRatio ?? 0) >= 1.4 ||
            (item.kbSignals?.reserveToCapitalRatio ?? 0) >= 0.5 ||
            (item.roePct ?? 0) >= 10)
        )
      ) {
        return false;
      }
      if (
        lens === 'thesis_inflections' &&
        (item.whatChangedMyMindSummary?.strengthensCount ?? 0) === 0 &&
        item.moatTrajectory !== 'Improving'
      ) {
        return false;
      }
      if (lens === 'credit_rated' && !item.regulatorySummary?.ratingGrade) return false;
      if (lens === 'value_traps' && !item.isValueTrapCandidate) return false;

      if (sector !== 'ALL' && item.sector !== sector) return false;
      if (capTier !== 'ALL' && item.marketCapTier !== capTier) return false;
      if (riskFilter !== 'ALL' && item.riskTier !== riskFilter) return false;
      if (moatFilter !== 'ALL' && item.moatTrajectory !== moatFilter) return false;
      if (thesisFilter === 'Strengthens' && (item.whatChangedMyMindSummary?.strengthensCount ?? 0) === 0) {
        return false;
      }
      if (thesisFilter === 'Weakens' && (item.whatChangedMyMindSummary?.weakensCount ?? 0) === 0) {
        return false;
      }
      if (ratingFilter === 'RATED' && !item.regulatorySummary?.ratingGrade) return false;
      if (
        ratingFilter === 'INVESTMENT_PLUS' &&
        item.regulatorySummary?.ratingTier !== 'High Grade' &&
        item.regulatorySummary?.ratingTier !== 'Investment Grade'
      ) {
        return false;
      }

      if (mosMin !== null && Number.isFinite(mosMin) && (item.marginOfSafetyPct ?? -999) < mosMin) {
        return false;
      }
      if (
        convMin !== null &&
        Number.isFinite(convMin) &&
        (item.gemConvictionScore ?? item.scores.overallScore) < convMin
      ) {
        return false;
      }
      if (
        peMax !== null &&
        Number.isFinite(peMax) &&
        (item.pe === null || item.pe <= 0 || item.pe > peMax)
      ) {
        return false;
      }
      if (
        pbMax !== null &&
        Number.isFinite(pbMax) &&
        (item.pb === null || item.pb <= 0 || item.pb > pbMax)
      ) {
        return false;
      }
      if (roeMin !== null && Number.isFinite(roeMin) && (item.roePct ?? -999) < roeMin) {
        return false;
      }
      if (
        nplMax !== null &&
        Number.isFinite(nplMax) &&
        (item.kbSignals?.nplPct === null ||
          item.kbSignals?.nplPct === undefined ||
          item.kbSignals.nplPct > nplMax)
      ) {
        return false;
      }

      if (
        q &&
        !item.symbol.toLowerCase().includes(q) &&
        !item.companyName.toLowerCase().includes(q) &&
        !(item.discoveryArchetype || '').toLowerCase().includes(q) &&
        !(item.regulatorySummary?.ratingGrade || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'mos':
          return (b.marginOfSafetyPct ?? -999) - (a.marginOfSafetyPct ?? -999);
        case 'intel':
          return b.scores.overallScore - a.scores.overallScore;
        case 'roe':
          return (b.roePct ?? -999) - (a.roePct ?? -999);
        case 'regulatory':
          return (b.regulatorySummary?.regulatoryScore ?? -1) - (a.regulatorySummary?.regulatoryScore ?? -1);
        case 'pb_asc':
          return (a.pb && a.pb > 0 ? a.pb : 999) - (b.pb && b.pb > 0 ? b.pb : 999);
        case 'pe_asc':
          return (a.pe && a.pe > 0 ? a.pe : 999) - (b.pe && b.pe > 0 ? b.pe : 999);
        case 'conviction':
        default:
          return (
            (b.gemConvictionScore ?? b.scores.overallScore) -
            (a.gemConvictionScore ?? a.scores.overallScore)
          );
      }
    });
  }, [
    screening,
    lens,
    sector,
    capTier,
    riskFilter,
    moatFilter,
    thesisFilter,
    ratingFilter,
    minMos,
    minConviction,
    maxPe,
    maxPb,
    minRoe,
    maxNpl,
    sortBy,
    searchQuery,
  ]);

  const activeDossierItem = useMemo(() => {
    if (!dossierSymbol) return filtered[0] ?? null;
    return (
      filtered.find((i) => i.symbol === dossierSymbol) ??
      screening?.items.find((i) => i.symbol === dossierSymbol) ??
      filtered[0] ??
      null
    );
  }, [dossierSymbol, filtered, screening]);

  const loadRegulatoryProfile = useCallback(async (sym: string) => {
    setLoadingReg(true);
    try {
      const res = await fetch(`/api/valuation/regulatory/${encodeURIComponent(sym)}`);
      if (res.ok) {
        setRegProfile((await res.json()) as CompanyRegulatoryProfile);
      } else {
        setRegProfile(null);
      }
    } catch {
      setRegProfile(null);
    } finally {
      setLoadingReg(false);
    }
  }, []);

  useEffect(() => {
    if (activeDossierItem?.symbol) {
      void loadRegulatoryProfile(activeDossierItem.symbol);
    } else {
      setRegProfile(null);
    }
  }, [activeDossierItem?.symbol, loadRegulatoryProfile]);

  const handleFetchCompanyAgencies = async (sym: string) => {
    setFetchingSymbolReg(sym);
    setActionNotice(null);
    try {
      const res = await fetch(`/api/valuation/regulatory/fetch/${encodeURIComponent(sym)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceRefresh: true, useGemini: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Agency scan failed for ${sym}`);
      if (data.profile && (!activeDossierItem || activeDossierItem.symbol === sym)) {
        setRegProfile(data.profile as CompanyRegulatoryProfile);
      }
      if (data.screener && onScreeningUpdated) {
        onScreeningUpdated(data.screener as GemScreeningResponse);
      }
      setActionNotice({
        kind: 'ok',
        text: `Synced ${sym} across ${(data.profile as CompanyRegulatoryProfile)?.coveredAgencies?.length ?? 0} regulatory/rating source(s).`,
      });
    } catch (err) {
      setActionNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : `Failed to fetch agencies for ${sym}`,
      });
    } finally {
      setFetchingSymbolReg(null);
    }
  };

  const handleScanCohortAgencies = async () => {
    setScanningCohort(true);
    setActionNotice(null);
    try {
      const res = await fetch('/api/valuation/regulatory/scan-sector', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cohort: scanCohort, limit: 6, useGemini: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Cohort agency scan failed');
      if (data.screener && onScreeningUpdated) {
        onScreeningUpdated(data.screener as GemScreeningResponse);
      }
      if (activeDossierItem) {
        void loadRegulatoryProfile(activeDossierItem.symbol);
      }
      setActionNotice({
        kind: 'ok',
        text: `Harvested ICRA/CARE/NRB/NIA/SEBON/NEPSE/CDSC feeds for ${data.scanned ?? 0} companies (${(data.targets ?? []).join(', ')}).`,
      });
    } catch (err) {
      setActionNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Batch regulatory scan error',
      });
    } finally {
      setScanningCohort(false);
    }
  };

  const resetFilters = () => {
    setLens('all');
    setSector('ALL');
    setCapTier('ALL');
    setRiskFilter('ALL');
    setMoatFilter('ALL');
    setThesisFilter('ALL');
    setRatingFilter('ALL');
    setMinMos('');
    setMinConviction('');
    setMaxPe('');
    setMaxPb('');
    setMinRoe('');
    setMaxNpl('');
    setSearchQuery('');
    setSortBy('conviction');
  };

  const verdictColor = (v: ScreeningIndexEntry['verdict']) => {
    switch (v) {
      case 'Potential Undervalued Opportunity':
        return 'text-emerald-700 dark:text-emerald-400';
      case 'High-Quality Business at Fair Value':
        return 'text-blue-700 dark:text-blue-400';
      case 'Growth Opportunity – Expensive Valuation':
        return 'text-amber-700 dark:text-amber-400';
      case 'Potential Value Trap':
        return 'text-orange-700 dark:text-orange-400';
      case 'High Risk – Avoid Further Consideration':
        return 'text-red-600 dark:text-red-400';
      default:
        return 'text-slate-500 dark:text-slate-400';
    }
  };

  const scatterPoints = useMemo(() => {
    return filtered
      .filter((i) => i.marginOfSafetyPct !== null)
      .slice(0, 120)
      .map((i) => {
        const mosClamped = Math.max(-60, Math.min(60, i.marginOfSafetyPct ?? 0));
        const conv = Math.max(0, Math.min(100, i.gemConvictionScore ?? i.scores.overallScore));
        const x = 44 + ((mosClamped + 60) / 120) * 520;
        const y = 186 - (conv / 100) * 164;
        return { item: i, x, y, conv };
      });
  }, [filtered]);

  const hoveredItem = useMemo(
    () => (hoveredSymbol ? filtered.find((i) => i.symbol === hoveredSymbol) ?? null : null),
    [hoveredSymbol, filtered]
  );

  return (
    <div className="space-y-4">
      {/* Institutional KPI Strip (flat 1px container with vertical hairline dividers) */}
      <div className="grid grid-cols-2 md:grid-cols-5 border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-3.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Indexed Universe
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {screening?.totalIndexed ?? 0}
          </div>
          <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
            {filtered.length} matching filters
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
            Hidden Gems
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
            {screening?.gemsCount ?? 0}
          </div>
          <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
            MoS ≥ 15% · Quality verified
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-blue-700 dark:text-blue-400">
            Thesis Inflections
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-blue-700 dark:text-blue-300">
            {screening?.strengthenedThesisCount ?? lensCounts.thesis_inflections}
          </div>
          <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
            KB What Changed My Mind+
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Agency Coverage
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {screening?.regulatoryCoverageCount ?? 0}
          </div>
          <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
            {screening?.ratedCompaniesCount ?? 0} ICRA/CARE rated
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Value Trap Warnings
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-300">
            {screening?.valueTrapsCount ?? 0}
          </div>
          <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
            Optically cheap · Weak quality
          </div>
        </div>
      </div>

      {actionNotice && (
        <div
          className={`px-3.5 py-2 rounded-md border text-xs flex items-center justify-between gap-2 ${
            actionNotice.kind === 'err'
              ? 'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-red-700 dark:text-red-300'
              : 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span>{actionNotice.text}</span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="text-current opacity-70 hover:opacity-100 whitespace-nowrap"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Strategy Lenses + Multi-Agency Harvester Bar */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'all' as const, label: `All (${lensCounts.all})` },
              { id: 'gems' as const, label: `Hidden Gems (${lensCounts.gems})` },
              { id: 'fortress_bfi' as const, label: `Fortress BFIs · NRB (${lensCounts.fortress_bfi})` },
              {
                id: 'insurance_compounders' as const,
                label: `Insurance · NIA (${lensCounts.insurance_compounders})`,
              },
              {
                id: 'thesis_inflections' as const,
                label: `Thesis Inflections (${lensCounts.thesis_inflections})`,
              },
              { id: 'credit_rated' as const, label: `ICRA / CARE Rated (${lensCounts.credit_rated})` },
              { id: 'value_traps' as const, label: `Value Traps (${lensCounts.value_traps})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setLens(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  lens === tab.id
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={scanCohort}
              onChange={(e) => setScanCohort(e.target.value as ScanCohort)}
              aria-label="Regulatory scan cohort"
              className="px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 whitespace-nowrap"
            >
              <option value="top_conviction">Cohort: Top Conviction (6)</option>
              <option value="gems">Cohort: Hidden Gems</option>
              <option value="bfi">Cohort: Top BFIs (NRB + ICRA/CARE)</option>
              <option value="insurance">Cohort: Insurance (NIA + ICRA/CARE)</option>
            </select>

            <button
              type="button"
              disabled={scanningCohort}
              onClick={() => void handleScanCohortAgencies()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Globe className={`w-3.5 h-3.5 ${scanningCohort ? 'animate-spin' : ''}`} />
              <span>{scanningCohort ? 'Scanning Agencies…' : 'Harvest Agencies'}</span>
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => void onRefreshScreener()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Filter className="w-3.5 h-3.5" />
              <span>{loading ? 'Rebuilding…' : 'Rebuild Index'}</span>
            </button>
          </div>
        </div>

        {/* Multi-Factor Valuation + KB + Regulatory Filter Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-xs">
          <div className="relative col-span-2 sm:col-span-2 lg:col-span-1">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Ticker, rating, archetype…"
              className="w-full pl-8 pr-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>

          <select
            value={sector}
            onChange={(e) => setSector(e.target.value)}
            className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            <option value="ALL">All Sectors</option>
            {(screening?.sectors ?? []).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            value={capTier}
            onChange={(e) => setCapTier(e.target.value)}
            className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            <option value="ALL">All Cap Tiers</option>
            <option value="Large Cap">Large Cap</option>
            <option value="Mid Cap">Mid Cap</option>
            <option value="Small Cap">Small Cap</option>
          </select>

          <select
            value={riskFilter}
            onChange={(e) => setRiskFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            <option value="ALL">All Risk Tiers</option>
            <option value="Low Risk">Low Risk</option>
            <option value="Moderate Risk">Moderate Risk</option>
            <option value="High Risk">High Risk</option>
            <option value="Critical Risk">Critical Risk</option>
          </select>

          <select
            value={moatFilter}
            onChange={(e) => setMoatFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            <option value="ALL">Any Moat Trajectory</option>
            <option value="Improving">Moat: Improving</option>
            <option value="Stable">Moat: Stable</option>
            <option value="Deteriorating">Moat: Deteriorating</option>
          </select>

          <select
            value={thesisFilter}
            onChange={(e) => setThesisFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            <option value="ALL">Any KB Thesis Shift</option>
            <option value="Strengthens">WCMM: Strengthens</option>
            <option value="Weakens">WCMM: Weakens</option>
          </select>

          <select
            value={ratingFilter}
            onChange={(e) => setRatingFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            <option value="ALL">Any Credit Rating</option>
            <option value="RATED">ICRA / CARE Rated</option>
            <option value="INVESTMENT_PLUS">Investment Grade+</option>
          </select>

          <input
            type="number"
            value={minMos}
            onChange={(e) => setMinMos(e.target.value)}
            placeholder="Min MoS %"
            className="px-2.5 py-1.5 font-mono tabular-nums rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />

          <input
            type="number"
            value={minConviction}
            onChange={(e) => setMinConviction(e.target.value)}
            placeholder="Min Conviction"
            className="px-2.5 py-1.5 font-mono tabular-nums rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />

          <input
            type="number"
            value={maxPe}
            onChange={(e) => setMaxPe(e.target.value)}
            placeholder="Max P/E"
            className="px-2.5 py-1.5 font-mono tabular-nums rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />

          <input
            type="number"
            step="0.1"
            value={maxPb}
            onChange={(e) => setMaxPb(e.target.value)}
            placeholder="Max P/B"
            className="px-2.5 py-1.5 font-mono tabular-nums rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />

          <input
            type="number"
            value={minRoe}
            onChange={(e) => setMinRoe(e.target.value)}
            placeholder="Min ROE %"
            className="px-2.5 py-1.5 font-mono tabular-nums rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />

          <input
            type="number"
            step="0.1"
            value={maxNpl}
            onChange={(e) => setMaxNpl(e.target.value)}
            placeholder="Max NPL %"
            className="px-2.5 py-1.5 font-mono tabular-nums rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />

          <div className="flex items-center gap-1.5">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              aria-label="Sort screener results"
              className="flex-1 min-w-0 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="conviction">Sort: Conviction</option>
              <option value="mos">Sort: MoS %</option>
              <option value="intel">Sort: Intel Score</option>
              <option value="regulatory">Sort: Regulatory</option>
              <option value="roe">Sort: ROE %</option>
              <option value="pb_asc">Sort: Lowest P/B</option>
              <option value="pe_asc">Sort: Lowest P/E</option>
            </select>
            <button
              type="button"
              onClick={resetFilters}
              title="Reset all filters"
              className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Asymmetric Split: Quadrant Map + Screener Table (Left) | Live Gem & Regulatory Dossier (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-8 space-y-4">
          {/* Interactive Conviction vs Margin of Safety Quadrant Map */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Conviction vs. Margin of Safety Quadrant</span>
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Top-right sweet spot (MoS ≥ 15% &amp; Conviction ≥ 60) isolates quality + valuation discount + clean regulatory standing.
                </p>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {hoveredItem ? (
                  <span>
                    <strong className="text-blue-600 dark:text-blue-400">{hoveredItem.symbol}</strong> · MoS{' '}
                    {hoveredItem.marginOfSafetyPct?.toFixed(1)}% · Conviction{' '}
                    {(hoveredItem.gemConvictionScore ?? hoveredItem.scores.overallScore).toFixed(1)} ·{' '}
                    {hoveredItem.discoveryArchetype}
                  </span>
                ) : (
                  <span>Click any point to load dossier · {scatterPoints.length} plotted</span>
                )}
              </div>
            </div>

            <div className="w-full overflow-x-auto">
              <svg
                viewBox="0 0 580 210"
                className="w-full min-w-[440px] h-48 select-none"
                role="img"
                aria-label="Margin of Safety vs Conviction scatter plot"
              >
                {/* Sweet spot shading: MoS >= 15% (x >= 369) and Conviction >= 60 (y <= 87.6) */}
                <rect
                  x={369}
                  y={22}
                  width={195}
                  height={65.6}
                  className="fill-emerald-500/10 dark:fill-emerald-400/10"
                />
                <text
                  x={558}
                  y={34}
                  textAnchor="end"
                  className="fill-emerald-700 dark:fill-emerald-400 text-[9px] font-mono font-semibold"
                >
                  GEM SWEET SPOT
                </text>

                {/* Axes and gridlines */}
                <line x1={44} y1={22} x2={44} y2={186} className="stroke-slate-300 dark:stroke-slate-700" strokeWidth={1} />
                <line x1={44} y1={186} x2={564} y2={186} className="stroke-slate-300 dark:stroke-slate-700" strokeWidth={1} />
                {/* MoS 0% vertical line: x = 44 + 0.5*520 = 304 */}
                <line
                  x1={304}
                  y1={22}
                  x2={304}
                  y2={186}
                  className="stroke-slate-300 dark:stroke-slate-700"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                {/* MoS +15% vertical line */}
                <line
                  x1={369}
                  y1={22}
                  x2={369}
                  y2={186}
                  className="stroke-emerald-400/60"
                  strokeDasharray="2 3"
                  strokeWidth={1}
                />
                {/* Conviction 60 horizontal line */}
                <line
                  x1={44}
                  y1={87.6}
                  x2={564}
                  y2={87.6}
                  className="stroke-emerald-400/60"
                  strokeDasharray="2 3"
                  strokeWidth={1}
                />

                <text x={44} y={200} className="fill-slate-400 text-[9px] font-mono">-60% MoS</text>
                <text x={304} y={200} textAnchor="middle" className="fill-slate-400 text-[9px] font-mono">0% Fair</text>
                <text x={369} y={200} textAnchor="middle" className="fill-emerald-600 dark:fill-emerald-400 text-[9px] font-mono">+15%</text>
                <text x={564} y={200} textAnchor="end" className="fill-slate-400 text-[9px] font-mono">+60% MoS</text>

                <text x={38} y={186} textAnchor="end" className="fill-slate-400 text-[9px] font-mono">0</text>
                <text x={38} y={90} textAnchor="end" className="fill-emerald-600 dark:fill-emerald-400 text-[9px] font-mono">60</text>
                <text x={38} y={27} textAnchor="end" className="fill-slate-400 text-[9px] font-mono">100</text>

                {scatterPoints.map(({ item, x, y }) => {
                  const isActive = activeDossierItem?.symbol === item.symbol;
                  const fill = item.isUndervaluedGem
                    ? '#10b981'
                    : item.isValueTrapCandidate
                      ? '#f59e0b'
                      : item.criticalFlagCount > 0
                        ? '#ef4444'
                        : item.discoveryArchetype === 'Fortress BFI' ||
                            item.discoveryArchetype === 'Solvency Compounder'
                          ? '#3b82f6'
                          : '#64748b';
                  return (
                    <g
                      key={item.symbol}
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredSymbol(item.symbol)}
                      onMouseLeave={() => setHoveredSymbol(null)}
                      onClick={() => setDossierSymbol(item.symbol)}
                    >
                      <circle
                        cx={x}
                        cy={y}
                        r={isActive ? 6 : item.isUndervaluedGem ? 4.8 : 3.5}
                        fill={fill}
                        fillOpacity={isActive ? 1 : 0.78}
                        stroke={isActive ? '#0f172a' : 'none'}
                        strokeWidth={isActive ? 1.5 : 0}
                      />
                      {(item.isUndervaluedGem || isActive) && (
                        <text
                          x={x + 6}
                          y={y + 3}
                          className="fill-slate-800 dark:fill-slate-200 text-[9px] font-mono font-semibold"
                        >
                          {item.symbol}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Results Table */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                  <th className="px-3 py-2 text-left font-medium">Company &amp; Archetype</th>
                  <th className="px-3 py-2 text-right font-medium">LTP / Base IV</th>
                  <th className="px-3 py-2 text-right font-medium">MoS %</th>
                  <th className="px-3 py-2 text-right font-medium">Conviction</th>
                  <th className="px-3 py-2 text-right font-medium">P/E · P/B · ROE</th>
                  <th className="px-3 py-2 text-left font-medium">KB &amp; Agency Signals</th>
                  <th className="px-3 py-2 text-left font-medium">Verdict</th>
                  <th className="px-3 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {filtered.slice(0, 80).map((item) => {
                  const isSelected = activeDossierItem?.symbol === item.symbol;
                  const conv = item.gemConvictionScore ?? item.scores.overallScore;
                  const wcmm = item.whatChangedMyMindSummary;
                  const reg = item.regulatorySummary;
                  return (
                    <tr
                      key={item.symbol}
                      onClick={() => setDossierSymbol(item.symbol)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-blue-50/60 dark:bg-blue-950/25'
                          : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="px-3 py-2.5 align-top">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectSymbol(item.symbol);
                            }}
                            className="font-mono font-bold text-blue-600 dark:text-blue-400 hover:underline text-left"
                          >
                            {item.symbol}
                          </button>
                          {item.discoveryArchetype && (
                            <span
                              className={`text-[10px] font-medium ${
                                item.isUndervaluedGem
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : item.isValueTrapCandidate
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : item.criticalFlagCount > 0
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              · {item.discoveryArchetype}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300 max-w-[175px] truncate">
                          {item.companyName}
                        </div>
                        <div className="text-[11px] text-slate-400 dark:text-slate-500">
                          {item.sector} · {item.marketCapTier}
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono tabular-nums align-top whitespace-nowrap">
                        <div className="text-slate-900 dark:text-slate-100">
                          {item.latestMarketPrice !== null ? `Rs ${item.latestMarketPrice.toFixed(1)}` : 'N/A'}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          IV {item.intrinsicValueBase !== null ? `Rs ${item.intrinsicValueBase.toFixed(1)}` : 'N/A'}
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono tabular-nums align-top whitespace-nowrap">
                        <span
                          className={
                            item.marginOfSafetyPct === null
                              ? 'text-slate-400'
                              : item.marginOfSafetyPct >= 15
                                ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                                : item.marginOfSafetyPct < 0
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-slate-700 dark:text-slate-300'
                          }
                        >
                          {item.marginOfSafetyPct !== null
                            ? `${item.marginOfSafetyPct >= 0 ? '+' : ''}${item.marginOfSafetyPct.toFixed(1)}%`
                            : 'N/A'}
                        </span>
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono tabular-nums align-top whitespace-nowrap">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {conv.toFixed(1)}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Intel {item.scores.overallScore.toFixed(0)} · F {item.scores.financialStrength.toFixed(0)}
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono tabular-nums align-top whitespace-nowrap">
                        <div>
                          {item.pe !== null ? `${item.pe.toFixed(1)}x` : 'N/A'} ·{' '}
                          {item.pb !== null ? `${item.pb.toFixed(2)}x` : 'N/A'}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {item.roePct !== null ? `${item.roePct.toFixed(1)}% ROE` : 'ROE N/A'}
                        </div>
                      </td>

                      <td className="px-3 py-2.5 align-top max-w-[230px] text-[11px] space-y-0.5">
                        <div className="font-mono text-slate-700 dark:text-slate-300">
                          {reg?.ratingGrade ? (
                            <span className="font-semibold text-blue-700 dark:text-blue-400">
                              {reg.ratingGrade}
                              {reg.ratingOutlook ? ` (${reg.ratingOutlook})` : ''}
                            </span>
                          ) : reg?.headline ? (
                            <span>{reg.headline}</span>
                          ) : (
                            <span className="text-slate-400">Agency scan pending</span>
                          )}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400">
                          Moat {item.moatTrajectory || 'N/A'}
                          {wcmm && wcmm.strengthensCount > 0
                            ? ` · +${wcmm.strengthensCount} WCMM`
                            : wcmm && wcmm.weakensCount > 0
                              ? ` · -${wcmm.weakensCount} WCMM`
                              : ''}
                          {item.kbSignals?.reserveToCapitalRatio !== null &&
                          item.kbSignals?.reserveToCapitalRatio !== undefined
                            ? ` · Res/Cap ${item.kbSignals.reserveToCapitalRatio.toFixed(2)}x`
                            : ''}
                        </div>
                      </td>

                      <td className="px-3 py-2.5 align-top max-w-[180px]">
                        <div className={`font-semibold leading-snug ${verdictColor(item.verdict)}`}>
                          {item.verdict}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {item.riskTier} · {item.redFlagCount} flag(s)
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-right align-top whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleFetchCompanyAgencies(item.symbol);
                            }}
                            disabled={fetchingSymbolReg === item.symbol}
                            title="Fetch live ICRA, CARE, NRB/NIA, SEBON, NEPSE & CDSC records"
                            className="px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                          >
                            {fetchingSymbolReg === item.symbol ? 'Syncing…' : 'Agencies'}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectSymbol(item.symbol);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                          >
                            <span>Valuation</span>
                            <ArrowUpRight className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td
                      colSpan={8}
                      className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400"
                    >
                      No companies match the active valuation, knowledge base, and regulatory filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right Sticky Gem & Multi-Agency Dossier Panel */}
        <div className="xl:col-span-4 border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 p-4 space-y-4">
          {!activeDossierItem ? (
            <div className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">
              Select a company from the quadrant or screener table to inspect its multi-agency dossier.
            </div>
          ) : (
            <>
              {/* Header */}
              <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="min-w-0">
                  <div className="flex items-baseline gap-2">
                    <span className="text-lg font-bold font-mono text-slate-900 dark:text-slate-100">
                      {activeDossierItem.symbol}
                    </span>
                    <span className="text-xs font-medium text-blue-600 dark:text-blue-400">
                      {activeDossierItem.discoveryArchetype}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300 truncate">
                    {activeDossierItem.companyName}
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500 mt-0.5">
                    {activeDossierItem.sector} · FY {activeDossierItem.latestAvailableFy || 'Latest'} ·{' '}
                    {activeDossierItem.marketCapTier}
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">Conviction</div>
                  <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {(activeDossierItem.gemConvictionScore ?? activeDossierItem.scores.overallScore).toFixed(1)}
                  </div>
                </div>
              </div>

              {/* Valuation Bear / Base / Bull Ladder */}
              <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums">
                <div className="border-r border-slate-200 dark:border-slate-800 pr-2">
                  <div className="text-[10px] font-sans uppercase text-slate-400">Bear IV</div>
                  <div className="font-semibold text-slate-700 dark:text-slate-300">
                    {activeDossierItem.intrinsicValueBear !== null
                      ? `Rs ${activeDossierItem.intrinsicValueBear.toFixed(1)}`
                      : 'N/A'}
                  </div>
                </div>
                <div className="border-r border-slate-200 dark:border-slate-800 pr-2">
                  <div className="text-[10px] font-sans uppercase text-slate-400">Base IV</div>
                  <div className="font-bold text-emerald-700 dark:text-emerald-400">
                    {activeDossierItem.intrinsicValueBase !== null
                      ? `Rs ${activeDossierItem.intrinsicValueBase.toFixed(1)}`
                      : 'N/A'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-sans uppercase text-slate-400">Bull IV</div>
                  <div className="font-semibold text-slate-700 dark:text-slate-300">
                    {activeDossierItem.intrinsicValueBull !== null
                      ? `Rs ${activeDossierItem.intrinsicValueBull.toFixed(1)}`
                      : 'N/A'}
                  </div>
                </div>
              </div>

              {/* Quick Navigation Actions */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onSelectSymbol(activeDossierItem.symbol)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded bg-blue-600 text-white hover:bg-blue-700 whitespace-nowrap"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                  <span>Full Valuation</span>
                </button>
                {onInspectInAnalyzer && (
                  <button
                    type="button"
                    onClick={() => onInspectInAnalyzer(activeDossierItem.symbol)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                    <span>Auto Analyzer</span>
                  </button>
                )}
              </div>

              {/* Knowledge Base Signals & Thesis Shifts */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Knowledge Base Thesis
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    Moat: {activeDossierItem.moatTrajectory || 'N/A'}
                  </span>
                </div>

                {activeDossierItem.whatChangedMyMindSummary?.topShiftTopic && (
                  <div className="text-[11px] text-slate-700 dark:text-slate-300 space-y-0.5">
                    <div className="font-semibold">
                      What Changed My Mind ({activeDossierItem.whatChangedMyMindSummary.topShiftImpact}):{' '}
                      {activeDossierItem.whatChangedMyMindSummary.topShiftTopic}
                    </div>
                    {activeDossierItem.whatChangedMyMindSummary.topShiftDiscovery && (
                      <div className="text-slate-500 dark:text-slate-400">
                        {activeDossierItem.whatChangedMyMindSummary.topShiftDiscovery}
                      </div>
                    )}
                  </div>
                )}

                {activeDossierItem.qualifyingReasons.length > 0 && (
                  <div className="space-y-1">
                    {activeDossierItem.qualifyingReasons.slice(0, 3).map((r, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-400"
                      >
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{r}</span>
                      </div>
                    ))}
                  </div>
                )}

                {activeDossierItem.valueTrapReasons.length > 0 && (
                  <div className="space-y-1">
                    {activeDossierItem.valueTrapReasons.slice(0, 3).map((r, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-400"
                      >
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{r}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Multi-Agency Regulatory & Credit Rating Hub */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <Building2 className="w-3.5 h-3.5" />
                    <span>Regulatory &amp; Rating Agencies</span>
                  </div>
                  <button
                    type="button"
                    disabled={fetchingSymbolReg === activeDossierItem.symbol}
                    onClick={() => void handleFetchCompanyAgencies(activeDossierItem.symbol)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${
                        fetchingSymbolReg === activeDossierItem.symbol ? 'animate-spin' : ''
                      }`}
                    />
                    <span>
                      {fetchingSymbolReg === activeDossierItem.symbol
                        ? 'Fetching…'
                        : 'Fetch Live Agencies'}
                    </span>
                  </button>
                </div>

                {loadingReg ? (
                  <div className="h-20 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                ) : regProfile ? (
                  <div className="space-y-2.5 text-xs">
                    <div className="flex items-center justify-between font-mono text-[11px]">
                      <span className="text-slate-700 dark:text-slate-300 font-semibold">
                        {regProfile.ratingGrade
                          ? `${regProfile.ratingGrade}${regProfile.ratingOutlook ? ` · ${regProfile.ratingOutlook}` : ''}`
                          : 'Credit Rating: Unfetched'}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        Reg Score:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {regProfile.regulatoryScore !== null ? `${regProfile.regulatoryScore}/100` : 'N/A'}
                        </strong>
                      </span>
                    </div>

                    {/* Applicable Agencies Coverage Matrix */}
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-mono">
                      {regProfile.applicableAgencies.map((ag) => {
                        const covered = regProfile.coveredAgencies.includes(ag);
                        return (
                          <span
                            key={ag}
                            className={
                              covered
                                ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                : 'text-slate-400 dark:text-slate-500'
                            }
                          >
                            {covered ? '✓' : '○'} {AGENCY_SHORT_LABELS[ag]}
                          </span>
                        );
                      })}
                    </div>

                    {/* Verified Evidence List */}
                    {regProfile.evidence.length > 0 ? (
                      <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto pr-1">
                        {regProfile.evidence.slice(0, 8).map((ev) => (
                          <div key={ev.id} className="py-2 space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                                {ev.agencyName} · {ev.title}
                              </span>
                              {ev.sourceUrl && (
                                <a
                                  href={ev.sourceUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-0.5 text-[10px] shrink-0"
                                >
                                  <span>Source</span>
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </a>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
                              {ev.summary}
                            </p>
                            <div className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                              {ev.sourceType}
                              {ev.publishedDate ? ` · ${ev.publishedDate}` : ''}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Click <strong>Fetch Live Agencies</strong> to query ICRA Nepal, CARE Ratings Nepal, NRB/NIA, SEBON, NEPSE &amp; CDSC.
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Regulatory profile unavailable. Click Fetch Live Agencies to scan official portals.
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
