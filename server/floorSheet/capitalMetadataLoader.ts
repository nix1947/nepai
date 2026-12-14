import type { SqliteDatabase } from '../db/sqliteAdapter.ts';
import type { MasterScreenerResponse, MasterScreenerRow } from '../../src/types/fundamental.ts';
import type {
  CapitalStructureMetrics,
  NDayFloorsheetSymbolIntel,
} from '../../src/types/tradeDeskIntel.ts';

export interface ResolvedSymbolMetadata {
  symbol: string;
  companyName: string | null;
  sector: string | null;
  hasFundamentalData: boolean;
  fundamentalSnapshot?: NDayFloorsheetSymbolIntel['fundamentalSnapshot'];
  capitalStructure: CapitalStructureMetrics;
}

function parsePositiveNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string') {
    const clean = v.replace(/,/g, '').trim();
    const n = Number(clean);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function parseNonNegNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  if (typeof v === 'string') {
    const clean = v.replace(/,/g, '').trim();
    const n = Number(clean);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

export function normalizeBrokerKey(raw: unknown): string {
  const s = String(raw ?? '').trim().toUpperCase();
  const stripped = s.replace(/^(?:BROKER|BR|B)[-\s#:]*/i, '').replace(/^#/, '').trim();
  if (/^\d+$/.test(stripped)) return String(Number(stripped));
  return stripped;
}

function parseCdscOwnershipPct(cdscStatus: unknown): {
  promoterPct: number | null;
  publicPct: number | null;
} {
  const txt = String(cdscStatus || '');
  if (!txt) return { promoterPct: null, publicPct: null };
  const promMatch = txt.match(/(\d+(?:\.\d+)?)\s*%\s*Promoter/i);
  const pubMatch = txt.match(/(\d+(?:\.\d+)?)\s*%\s*Public/i);
  const promoterPct = promMatch ? Number(promMatch[1]) : null;
  const publicPct = pubMatch ? Number(pubMatch[1]) : null;
  return {
    promoterPct: promoterPct !== null && Number.isFinite(promoterPct) ? promoterPct : null,
    publicPct: publicPct !== null && Number.isFinite(publicPct) ? publicPct : null,
  };
}

export function loadCapitalAndFundamentalMetadata(
  db: SqliteDatabase,
  masterScreener?: MasterScreenerResponse | null
): Map<string, ResolvedSymbolMetadata> {
  const out = new Map<string, ResolvedSymbolMetadata>();

  const masterBySym = new Map<string, MasterScreenerRow>();
  if (masterScreener?.rows) {
    for (const r of masterScreener.rows) {
      masterBySym.set(r.symbol.toUpperCase(), r);
    }
  }

  interface RawAccumulator {
    companyName: string | null;
    sector: string | null;
    alphaPaidUpCapitalNpr: number | null;
    stmtShareCapitalNpr: number | null;
    stmtPaidUpShares: number | null;
    publicShares: number | null;
    promoterShares: number | null;
    promoterPct: number | null;
    publicPct: number | null;
    lockedPct: number | null;
    lockInEndDate: string | null;
    topBrokers1Y: Array<{ brokerId: string; units: number | null; unitsLabel: string }>;
    hasStatementRow: boolean;
    hasCompanyIntel: boolean;
    hasCdscEstimate: boolean;
  }

  const rawBySym = new Map<string, RawAccumulator>();
  const ensure = (sym: string): RawAccumulator => {
    const clean = sym.trim().toUpperCase();
    let acc = rawBySym.get(clean);
    if (!acc) {
      acc = {
        companyName: null,
        sector: null,
        alphaPaidUpCapitalNpr: null,
        stmtShareCapitalNpr: null,
        stmtPaidUpShares: null,
        publicShares: null,
        promoterShares: null,
        promoterPct: null,
        publicPct: null,
        lockedPct: null,
        lockInEndDate: null,
        topBrokers1Y: [],
        hasStatementRow: false,
        hasCompanyIntel: false,
        hasCdscEstimate: false,
      };
      rawBySym.set(clean, acc);
    }
    return acc;
  };

  // 1. company_intel_snapshots (verified NepseAlpha & ShareSansar corporate share structure)
  try {
    const intelRows = db.query<{
      symbol: string;
      nepse_alpha_json: string | null;
      distilled_json: string | null;
    }>('SELECT symbol, nepse_alpha_json, distilled_json FROM company_intel_snapshots');

    for (const row of intelRows) {
      const sym = String(row.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      const acc = ensure(sym);
      acc.hasCompanyIntel = true;

      const parseSnap = (rawJson: string | null) => {
        if (!rawJson) return;
        try {
          const obj = JSON.parse(rawJson) as Record<string, any>;
          if (typeof obj.companyName === 'string' && obj.companyName.trim()) {
            acc.companyName = acc.companyName || obj.companyName.trim();
          }
          if (typeof obj.sector === 'string' && obj.sector.trim()) {
            acc.sector = acc.sector || obj.sector.trim();
          }
          const pu = parsePositiveNum(obj.paidUpCapitalNpr);
          if (pu && !acc.alphaPaidUpCapitalNpr) acc.alphaPaidUpCapitalNpr = pu;

          const gi = obj.generalInfo as Record<string, any> | undefined;
          if (gi && typeof gi === 'object') {
            const pubSh = parsePositiveNum(gi.publicShares);
            const promSh = parseNonNegNum(gi.promoterShares);
            const pubPct = parsePositiveNum(gi.publicHoldingPct);
            const promPct = parseNonNegNum(gi.promoterHoldingPct);
            const lockPct = parseNonNegNum(gi.lockedHoldingPct);
            if (pubSh && !acc.publicShares) acc.publicShares = pubSh;
            if (promSh !== null && acc.promoterShares === null) acc.promoterShares = promSh;
            if (pubPct && !acc.publicPct) acc.publicPct = pubPct;
            if (promPct !== null && acc.promoterPct === null) acc.promoterPct = promPct;
            if (lockPct !== null && acc.lockedPct === null) acc.lockedPct = lockPct;
            if (typeof gi.lockInEndDate === 'string' && gi.lockInEndDate.trim() && !acc.lockInEndDate) {
              acc.lockInEndDate = gi.lockInEndDate.trim();
            }
            if (Array.isArray(gi.topBrokers1Y) && acc.topBrokers1Y.length === 0) {
              acc.topBrokers1Y = gi.topBrokers1Y
                .filter((b: any) => b && (b.brokerId || b.broker))
                .map((b: any) => ({
                  brokerId: normalizeBrokerKey(b.brokerId ?? b.broker),
                  units: parsePositiveNum(b.units),
                  unitsLabel: String(b.unitsLabel || (b.units ? `${Number(b.units).toLocaleString()} units` : 'Top 1Y')).trim(),
                }))
                .filter((b) => Boolean(b.brokerId));
            }
          }
        } catch {
          // ignore malformed JSON
        }
      };

      parseSnap(row.nepse_alpha_json);
      parseSnap(row.distilled_json);
    }
  } catch {
    // table may not exist in minimal unit-test DBs
  }

  // 2. fundamental_ledgers & fundamental_statements
  try {
    const ledgerRows = db.query<{
      symbol: string;
      company_name: string | null;
      sector: string | null;
    }>('SELECT symbol, company_name, sector FROM fundamental_ledgers');
    for (const row of ledgerRows) {
      const sym = String(row.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      const acc = ensure(sym);
      if (row.company_name && !acc.companyName) acc.companyName = row.company_name;
      if (row.sector && !acc.sector) acc.sector = row.sector;
    }
  } catch {
    // ignore in minimal DBs
  }

  try {
    const stmtRows = db.query<{
      symbol: string;
      payload_json: string | null;
    }>('SELECT symbol, payload_json FROM fundamental_statements ORDER BY sort_key DESC');

    for (const row of stmtRows) {
      const sym = String(row.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      const acc = ensure(sym);
      if (!row.payload_json) continue;
      try {
        const parsed = JSON.parse(row.payload_json) as Record<string, any>;
        const m = parsed.metrics as Record<string, { value?: unknown }> | undefined;
        if (m) {
          const cap = parsePositiveNum(m.shareCapital?.value);
          const shares = parsePositiveNum(m.outstandingShares?.value);
          if (cap && !acc.stmtShareCapitalNpr) acc.stmtShareCapitalNpr = cap;
          if (shares && !acc.stmtPaidUpShares) acc.stmtPaidUpShares = shares;
          if (
            cap !== null ||
            shares !== null ||
            parsePositiveNum(m.eps?.value) !== null ||
            parsePositiveNum(m.bookValuePerShare?.value) !== null ||
            parsePositiveNum(m.netProfit?.value) !== null
          ) {
            acc.hasStatementRow = true;
          }
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore in minimal DBs
  }

  // 3. phase5_financial_statements (fallback for paidUpShares / shareCapital & fundamental presence)
  try {
    const p5Rows = db.query<{
      symbol: string;
      metrics_json: string | null;
    }>('SELECT symbol, metrics_json FROM phase5_financial_statements');

    for (const row of p5Rows) {
      const sym = String(row.symbol || '').trim().toUpperCase();
      if (!sym || !row.metrics_json) continue;
      const acc = ensure(sym);
      try {
        const m = JSON.parse(row.metrics_json) as Record<string, any>;
        const cap = parsePositiveNum(m.shareCapital);
        const shares = parsePositiveNum(m.paidUpShares);
        if (cap && !acc.stmtShareCapitalNpr) acc.stmtShareCapitalNpr = cap;
        if (shares && !acc.stmtPaidUpShares) acc.stmtPaidUpShares = shares;
        if (cap !== null || shares !== null || m.eps !== undefined || m.roePct !== undefined) {
          acc.hasStatementRow = true;
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }

  // 4. regulatory_company_kb (ownership % fallback if NepseAlpha generalInfo lacks float split)
  try {
    const kbRows = db.query<{
      symbol: string;
      sector: string | null;
      payload_json: string | null;
    }>('SELECT symbol, sector, payload_json FROM regulatory_company_kb');

    for (const row of kbRows) {
      const sym = String(row.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      const acc = ensure(sym);
      if (row.sector && !acc.sector) acc.sector = row.sector;
      if (!row.payload_json) continue;
      try {
        const p = JSON.parse(row.payload_json) as Record<string, any>;
        const { promoterPct, publicPct } = parseCdscOwnershipPct(p.cdscStatus);
        if (publicPct !== null && publicPct > 0 && acc.publicPct === null) {
          acc.publicPct = publicPct;
          acc.hasCdscEstimate = true;
        }
        if (promoterPct !== null && acc.promoterPct === null) {
          acc.promoterPct = promoterPct;
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }

  // Merge with masterScreener symbols so every row in masterScreener has an entry
  for (const sym of masterBySym.keys()) {
    ensure(sym);
  }

  for (const [sym, acc] of rawBySym.entries()) {
    const master = masterBySym.get(sym);
    const hasFundamentalData = Boolean(master?.hasFundamentalData ?? acc.hasStatementRow);

    const paidUpCapitalNpr = acc.alphaPaidUpCapitalNpr ?? acc.stmtShareCapitalNpr ?? null;

    // Resolve exact paidUpShares respecting Rs 50 vs Rs 100 par shares when publicShares + publicPct exist
    let paidUpShares: number | null = null;
    if (acc.publicShares && acc.publicPct && acc.publicPct > 0 && acc.publicPct <= 100) {
      paidUpShares = Math.round(acc.publicShares / (acc.publicPct / 100));
    } else if (acc.publicShares && acc.promoterShares !== null && acc.publicShares + acc.promoterShares > 0) {
      paidUpShares = Math.round(acc.publicShares + acc.promoterShares);
    } else if (acc.stmtPaidUpShares) {
      paidUpShares = Math.round(acc.stmtPaidUpShares);
    } else if (paidUpCapitalNpr) {
      paidUpShares = Math.round(paidUpCapitalNpr / 100);
    }

    let floatedShares: number | null = null;
    let floatSource: CapitalStructureMetrics['floatSource'] = 'Unverified';
    let isEstimatedFloat = false;
    if (acc.publicShares && acc.publicShares > 0) {
      floatedShares = Math.round(acc.publicShares);
      floatSource = 'Verified Public Float';
      isEstimatedFloat = false;
    } else if (paidUpShares && acc.publicPct && acc.publicPct > 0 && acc.publicPct <= 100) {
      floatedShares = Math.round(paidUpShares * (acc.publicPct / 100));
      floatSource = 'CDSC Public % Estimate';
      isEstimatedFloat = true;
    }

    const capitalSource: CapitalStructureMetrics['capitalSource'] = acc.stmtShareCapitalNpr || acc.stmtPaidUpShares
      ? 'Verified Financial Statement'
      : acc.alphaPaidUpCapitalNpr || acc.publicShares
        ? 'Verified Company Profile'
        : 'Unverified';

    const fundamentalSnapshot = master && hasFundamentalData
      ? {
          verdict: master.fundamentals.verdict,
          masterScore: master.masterScore,
          pe: master.valuation.pe,
          roePct: master.fundamentals.roePct,
          marginOfSafetyPct: master.valuation.marginOfSafetyPct,
          nextQuarterDirection: master.comingQuarterOutlook.direction,
          lockInOverhangFlag: master.fundamentals.lockInOverhangFlag,
          regulatoryStanding: master.fundamentals.regulatoryStanding,
        }
      : undefined;

    out.set(sym, {
      symbol: sym,
      companyName: master?.companyName ?? acc.companyName,
      sector: master?.sector ?? acc.sector,
      hasFundamentalData,
      fundamentalSnapshot,
      capitalStructure: {
        paidUpCapitalNpr,
        paidUpShares,
        floatedShares,
        promoterHoldingPct: acc.promoterPct,
        publicHoldingPct: acc.publicPct,
        lockedHoldingPct: acc.lockedPct,
        lockInEndDate: acc.lockInEndDate,
        capitalSource,
        floatSource,
        isEstimatedFloat,
        verifiedTopBrokers1Y: acc.topBrokers1Y,
      },
    });
  }

  return out;
}
