import type { FundamentalVault } from '../fundamental/fundamentalVault.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import type { Phase5ArchiveStore } from './archiveStore.ts';

export interface CompanyCatalogEntry {
  symbol: string;
  companyName: string;
  normalizedName: string;
  tokens: string[];
  sector: string;
}

export interface EntityResolutionResult {
  matchedSymbol: string | null;
  companyName: string | null;
  confidence: number; // 0..1
  method: 'exact_symbol' | 'alias_table' | 'exact_name' | 'fuzzy_tokens' | 'unmatched';
  ambiguous: boolean;
  candidates: Array<{ symbol: string; companyName: string; score: number }>;
  reason: string;
}

const CORPORATE_SUFFIXES = new Set([
  'limited',
  'ltd',
  'pvt',
  'company',
  'co',
  'nepal',
  'bittiya',
  'sanstha',
  'laghubitta',
  'bank',
  'development',
  'hydropower',
  'power',
  'energy',
  'insurance',
  'life',
  'general',
  'finance',
  'capital',
  'reinsurance',
  'microfinance',
]);

export function normalizeCompanyText(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .toLowerCase()
    .replace(/['’]s\b/gi, '')
    .replace(/&/g, ' and ')
    .replace(/\blimited\b/gi, 'ltd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractDistinctiveTokens(raw: string | null | undefined): string[] {
  const norm = normalizeCompanyText(raw);
  if (!norm) return [];
  return norm
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !CORPORATE_SUFFIXES.has(t));
}

export class Phase5EntityResolver {
  private readonly archive: Phase5ArchiveStore;
  private catalog: CompanyCatalogEntry[] = [];
  private bySymbol = new Map<string, CompanyCatalogEntry>();
  private byNormalizedName = new Map<string, CompanyCatalogEntry>();
  private aliasMap = new Map<string, { symbol: string; confidence: number }>();

  constructor(archive: Phase5ArchiveStore) {
    this.archive = archive;
  }

  public refreshCatalog(store?: MarketStore | null, vault?: FundamentalVault | null): void {
    this.archive.init();
    const map = new Map<string, CompanyCatalogEntry>();

    if (store) {
      const dates = store.getDates();
      const latest = dates[dates.length - 1];
      if (latest) {
        for (const row of store.getDayPrices(latest, false)) {
          const sym = row.symbol.trim().toUpperCase();
          if (!/^[A-Z0-9._-]{1,20}$/.test(sym)) continue;
          const companyName = row.name?.trim() || sym;
          map.set(sym, {
            symbol: sym,
            companyName,
            normalizedName: normalizeCompanyText(companyName),
            tokens: extractDistinctiveTokens(companyName),
            sector: getNepseSector(sym, companyName),
          });
        }
      }
    }

    if (vault) {
      vault.initIfNeeded();
      for (const ledger of vault.getAllLedgers()) {
        const sym = ledger.symbol.trim().toUpperCase();
        if (!/^[A-Z0-9._-]{1,20}$/.test(sym)) continue;
        const existing = map.get(sym);
        const companyName =
          ledger.companyName && ledger.companyName.length > (existing?.companyName.length || 0)
            ? ledger.companyName
            : existing?.companyName || sym;
        map.set(sym, {
          symbol: sym,
          companyName,
          normalizedName: normalizeCompanyText(companyName),
          tokens: extractDistinctiveTokens(companyName),
          sector: ledger.sector || existing?.sector || getNepseSector(sym, companyName),
        });
      }
    }

    for (const co of this.archive.getAllCompanies()) {
      const sym = co.symbol.trim().toUpperCase();
      if (!map.has(sym)) {
        map.set(sym, {
          symbol: sym,
          companyName: co.companyName || sym,
          normalizedName: normalizeCompanyText(co.companyName || sym),
          tokens: extractDistinctiveTokens(co.companyName || sym),
          sector: co.sector,
        });
      }
    }

    this.catalog = Array.from(map.values());
    this.bySymbol.clear();
    this.byNormalizedName.clear();
    for (const c of this.catalog) {
      this.bySymbol.set(c.symbol, c);
      if (c.normalizedName && c.normalizedName.length >= 4) {
        this.byNormalizedName.set(c.normalizedName, c);
      }
    }

    this.aliasMap.clear();
    for (const alias of this.archive.getAllAliases()) {
      this.aliasMap.set(alias.aliasNormalized, {
        symbol: alias.symbol.toUpperCase(),
        confidence: alias.confidence,
      });
    }
  }

  public getCatalog(): CompanyCatalogEntry[] {
    return this.catalog;
  }

  public resolve(params: {
    symbolHint?: string | null;
    companyNameHint?: string | null;
    title?: string | null;
    bodyText?: string | null;
    isFinancialStatement?: boolean;
  }): EntityResolutionResult {
    const symHint = params.symbolHint?.trim().toUpperCase() || '';
    if (symHint && this.bySymbol.has(symHint)) {
      const co = this.bySymbol.get(symHint)!;
      return {
        matchedSymbol: co.symbol,
        companyName: co.companyName,
        confidence: 1.0,
        method: 'exact_symbol',
        ambiguous: false,
        candidates: [{ symbol: co.symbol, companyName: co.companyName, score: 100 }],
        reason: `Exact NEPSE symbol match (${co.symbol}).`,
      };
    }

    // 1. Check alias table for companyNameHint
    const normHint = normalizeCompanyText(params.companyNameHint);
    if (normHint && this.aliasMap.has(normHint)) {
      const hit = this.aliasMap.get(normHint)!;
      const co = this.bySymbol.get(hit.symbol);
      return {
        matchedSymbol: hit.symbol,
        companyName: co?.companyName || params.companyNameHint || hit.symbol,
        confidence: hit.confidence,
        method: 'alias_table',
        ambiguous: false,
        candidates: [{ symbol: hit.symbol, companyName: co?.companyName || hit.symbol, score: Math.round(hit.confidence * 100) }],
        reason: `Matched historical alias "${params.companyNameHint}" -> ${hit.symbol}.`,
      };
    }

    // 2. Check exact normalized corporate name
    if (normHint && this.byNormalizedName.has(normHint)) {
      const co = this.byNormalizedName.get(normHint)!;
      return {
        matchedSymbol: co.symbol,
        companyName: co.companyName,
        confidence: 0.96,
        method: 'exact_name',
        ambiguous: false,
        candidates: [{ symbol: co.symbol, companyName: co.companyName, score: 96 }],
        reason: `Matched normalized company name (${co.companyName}).`,
      };
    }

    // 3. Scan title / hint for explicit ticker tokens (e.g., "(NABIL)", "NABIL:", "symbol=NABIL")
    const combinedHeader = `${params.companyNameHint || ''} ${params.title || ''}`.trim();
    const upperHeader = combinedHeader.toUpperCase();
    const parenOrQuotedMatches: CompanyCatalogEntry[] = [];
    for (const co of this.catalog) {
      if (co.symbol.length < 3) continue;
      const strictTickerRe = new RegExp(`(?:\\(${co.symbol}\\)|\\b${co.symbol}\\b(?:\\s+(?:shares|stock|ltd|limited|announces|posts|reports|agm|dividend))?)`, 'i');
      if (new RegExp(`\\(${co.symbol}\\)`).test(upperHeader)) {
        return {
          matchedSymbol: co.symbol,
          companyName: co.companyName,
          confidence: 0.97,
          method: 'exact_symbol',
          ambiguous: false,
          candidates: [{ symbol: co.symbol, companyName: co.companyName, score: 97 }],
          reason: `Explicit ticker citation (${co.symbol}) in headline.`,
        };
      }
      if (strictTickerRe.test(combinedHeader) && !['HIGH', 'LIFE', 'CARE', 'BEST', 'CITY', 'STAR', 'APEX', 'MEGA'].includes(co.symbol)) {
        parenOrQuotedMatches.push(co);
      }
    }
    if (parenOrQuotedMatches.length === 1) {
      const co = parenOrQuotedMatches[0];
      return {
        matchedSymbol: co.symbol,
        companyName: co.companyName,
        confidence: 0.9,
        method: 'exact_symbol',
        ambiguous: false,
        candidates: [{ symbol: co.symbol, companyName: co.companyName, score: 90 }],
        reason: `Unique ticker token match (${co.symbol}).`,
      };
    }

    // 3.5. Exact substring match against longest distinctive corporate core name (beats generic bank/distillery token ties)
    const headerNorm = normalizeCompanyText(`${params.companyNameHint || ''} ${params.title || ''}`);
    if (headerNorm.length >= 8) {
      const coreMatches: Array<{ entry: CompanyCatalogEntry; coreLen: number }> = [];
      for (const co of this.catalog) {
        const core = co.normalizedName.replace(/\bltd$/i, '').trim();
        if (core.length < 10 || !core.includes(' ')) continue;
        if (new RegExp(`\\b${core.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(headerNorm)) {
          coreMatches.push({ entry: co, coreLen: core.length });
        }
      }
      if (coreMatches.length > 0) {
        coreMatches.sort((a, b) => b.coreLen - a.coreLen);
        const best = coreMatches[0];
        const tiedSameLen = coreMatches.filter((m) => m.coreLen === best.coreLen);
        if (tiedSameLen.length === 1) {
          return {
            matchedSymbol: best.entry.symbol,
            companyName: best.entry.companyName,
            confidence: 0.94,
            method: 'exact_name',
            ambiguous: false,
            candidates: [{ symbol: best.entry.symbol, companyName: best.entry.companyName, score: 94 }],
            reason: `Matched corporate name "${best.entry.companyName}".`,
          };
        }
      }
    }

    // 4. Token overlap scoring against catalog
    const probeText = `${params.companyNameHint || ''} ${params.title || ''} ${(params.bodyText || '').slice(0, 600)}`;
    const probeLower = normalizeCompanyText(probeText);
    const probeTokens = new Set(extractDistinctiveTokens(probeText));

    const scored: Array<{ entry: CompanyCatalogEntry; score: number }> = [];
    for (const co of this.catalog) {
      if (co.tokens.length === 0) continue;
      let matchedTokens = 0;
      for (const tok of co.tokens) {
        if (probeTokens.has(tok) || (tok.length >= 5 && probeLower.includes(tok))) {
          matchedTokens++;
        }
      }
      if (matchedTokens === 0) continue;
      const coverage = matchedTokens / co.tokens.length;
      let score = Math.round(coverage * 85 + Math.min(15, matchedTokens * 5));
      const corePhrase = co.normalizedName.replace(/\bltd$/i, '').trim();
      if (co.tokens.length === 1 && corePhrase && !probeLower.includes(corePhrase)) {
        score = Math.min(score, 76);
      }
      if (score >= 45) {
        scored.push({ entry: co, score });
      }
    }
    scored.sort((a, b) => b.score - a.score);

    const candidates = scored.slice(0, 5).map((s) => ({
      symbol: s.entry.symbol,
      companyName: s.entry.companyName,
      score: s.score,
    }));

    if (scored.length === 0) {
      return {
        matchedSymbol: null,
        companyName: params.companyNameHint || null,
        confidence: 0,
        method: 'unmatched',
        ambiguous: false,
        candidates: [],
        reason: 'No matching listed company in NEPSE catalog.',
      };
    }

    const top = scored[0];
    const second = scored[1];
    const isCloseTie = Boolean(second && top.score - second.score < 12 && second.score >= 70);
    // Strict guard: financial statements require high un-ambiguous confidence (>= 0.88)
    const minScore = params.isFinancialStatement ? 88 : 78;

    if (top.score >= minScore && !isCloseTie) {
      return {
        matchedSymbol: top.entry.symbol,
        companyName: top.entry.companyName,
        confidence: Number((top.score / 100).toFixed(2)),
        method: 'fuzzy_tokens',
        ambiguous: false,
        candidates,
        reason: `Fuzzy corporate token match (${top.score}% confidence).`,
      };
    }

    return {
      matchedSymbol: null,
      companyName: params.companyNameHint || null,
      confidence: Number((top.score / 100).toFixed(2)),
      method: 'unmatched',
      ambiguous: isCloseTie,
      candidates,
      reason: isCloseTie
        ? `Ambiguous candidate tie (${top.entry.symbol} ${top.score}% vs ${second.entry.symbol} ${second.score}%) — queued for review.`
        : `Confidence (${top.score}%) below safety threshold (${minScore}%) — queued for review.`,
    };
  }
}
