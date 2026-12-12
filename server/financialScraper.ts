import * as cheerio from 'cheerio';
import fs from 'fs';
import path from 'path';
import { getAppDb } from './db/bootstrap.ts';
import { FundamentalsRepository } from './db/repositories/fundamentalsRepository.ts';
import { computePeriodSortKey, parseNepalPeriodLabel } from './fundamental/nepalCalendar.ts';

export interface FinancialTableRow {
  section: string;
  isSectionHeader: boolean;
  particulars: string;
  values: string[];
  numericValues: Array<number | null>;
}

export interface FinancialReportTab {
  key: string;
  title: string;
  headers: string[];
  rows: FinancialTableRow[];
}

export interface CompanyFinancialSnapshot {
  symbol: string;
  companyName: string;
  sector: string;
  companyId: string;
  scrapedAt: string;
  sourceUrl: string;
  periods: string[];
  tabs: FinancialReportTab[];
}

export interface SavedFinancialIndexItem {
  symbol: string;
  companyName: string;
  sector: string;
  scrapedAt: string;
  periods: string[];
  tabTitles: string[];
  jsonFile: string;
  csvFile: string;
}

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export function isValidSymbol(symbol: string): boolean {
  return /^[A-Z0-9._-]{1,20}$/.test(symbol);
}

export function ensureFinancialDir(dataDir: string): string {
  const finDir = path.resolve(dataDir, 'financial');
  if (!fs.existsSync(finDir)) {
    fs.mkdirSync(finDir, { recursive: true });
  }
  return finDir;
}

function safeFinancialFilePath(finDir: string, symbol: string, ext: 'json' | 'csv'): string {
  const clean = symbol.trim().toUpperCase();
  if (!isValidSymbol(clean)) {
    throw new Error(`Invalid symbol: ${symbol}`);
  }
  const resolved = path.resolve(finDir, `${clean}.${ext}`);
  if (!resolved.startsWith(finDir + path.sep)) {
    throw new Error('Unsafe file path rejected');
  }
  return resolved;
}

function extractCookies(res: Response): string {
  const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === 'function') {
    const rawCookies = anyHeaders.getSetCookie();
    if (rawCookies.length > 0) {
      return rawCookies.map((c) => c.split(';')[0]).join('; ');
    }
  }
  const single = res.headers.get('set-cookie');
  if (!single) return '';
  return single
    .split(/,(?=\s*[^;=]+=[^;]+)/)
    .map((c) => c.split(';')[0].trim())
    .join('; ');
}

function parseNumericCell(raw: string): number | null {
  let s = raw.replace(/,/g, '').replace(/%/g, '').replace(/[*†‡]/g, '').trim();
  if (!s || s === '-' || s === '--' || s === 'N/A' || s === 'n/a') return null;
  if (/^\([\d.]+\)$/.test(s)) {
    s = `-${s.slice(1, -1)}`;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function validateShareSansarUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Unsupported URL protocol');
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'sharesansar.com' && host !== 'www.sharesansar.com') {
    throw new Error(`Blocked non-ShareSansar host: ${host}`);
  }
  return parsed.toString();
}

function csvCell(v: string): string {
  const s = String(v ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function canonicalPeriodKey(label: string): { key: string; sortKey: number } {
  const parsed = parseNepalPeriodLabel(label);
  if (parsed) {
    return {
      key: `${parsed.fiscalYear}:${parsed.quarter}`,
      sortKey: parsed.sortKey,
    };
  }
  const clean = (label || '').replace(/\s+/g, ' ').trim();
  return {
    key: clean.toLowerCase(),
    sortKey: computePeriodSortKey(clean, 'Annual'),
  };
}

/**
 * Merges a newly scraped ShareSansar quarterly snapshot with an existing saved snapshot
 * without discarding older historical quarters when ShareSansar rotates columns.
 * Newest quarter appears first; matching (fiscalYear, quarter) slots are refreshed with incoming values.
 */
export function mergeFinancialSnapshots(
  existing: CompanyFinancialSnapshot | null,
  incoming: CompanyFinancialSnapshot
): CompanyFinancialSnapshot {
  if (!existing || !Array.isArray(existing.tabs) || existing.tabs.length === 0) {
    const ordered = [...incoming.periods].sort(
      (a, b) => canonicalPeriodKey(b).sortKey - canonicalPeriodKey(a).sortKey
    );
    if (ordered.join('|') === incoming.periods.join('|')) return incoming;
    // Align row values to canonical newest-first period order
    return {
      ...incoming,
      periods: ordered,
      tabs: incoming.tabs.map((t) => {
        const tabPeriods = t.headers.slice(1);
        const idxByKey = new Map<string, number>();
        tabPeriods.forEach((p, idx) => idxByKey.set(canonicalPeriodKey(p).key, idx));
        return {
          ...t,
          headers: [t.headers[0] || 'Particulars', ...ordered],
          rows: t.rows.map((r) => {
            if (r.isSectionHeader) return r;
            const values = ordered.map((p) => {
              const idx = idxByKey.get(canonicalPeriodKey(p).key);
              return idx !== undefined ? (r.values[idx] ?? '') : '';
            });
            return {
              ...r,
              values,
              numericValues: values.map(parseNumericCell),
            };
          }),
        };
      }),
    };
  }

  // 1. Collect all canonical periods from incoming (preferred label) + existing
  const periodMap = new Map<string, { label: string; sortKey: number }>();
  for (const p of existing.periods ?? []) {
    const meta = canonicalPeriodKey(p);
    if (meta.key && !periodMap.has(meta.key)) {
      periodMap.set(meta.key, { label: p, sortKey: meta.sortKey });
    }
  }
  for (const p of incoming.periods ?? []) {
    const meta = canonicalPeriodKey(p);
    if (meta.key) {
      periodMap.set(meta.key, { label: p, sortKey: meta.sortKey });
    }
  }

  const mergedPeriods = Array.from(periodMap.values())
    .sort((a, b) => b.sortKey - a.sortKey)
    .map((p) => p.label);
  const mergedKeys = mergedPeriods.map((p) => canonicalPeriodKey(p).key);

  // 2. Index existing tabs by key/title
  const existingTabByKey = new Map<string, FinancialReportTab>();
  const existingTabByTitle = new Map<string, FinancialReportTab>();
  for (const t of existing.tabs) {
    existingTabByKey.set(t.key.toLowerCase(), t);
    existingTabByTitle.set(t.title.trim().toLowerCase(), t);
  }

  const buildRowPeriodLookup = (tab: FinancialReportTab, fallbackPeriods: string[]) => {
    const tabPeriods = tab.headers.length > 1 ? tab.headers.slice(1) : fallbackPeriods;
    const periodKeys = tabPeriods.map((p) => canonicalPeriodKey(p).key);
    const map = new Map<string, Map<string, string>>();
    for (const r of tab.rows) {
      const rKey = `${r.section.trim().toLowerCase()}|${r.isSectionHeader ? 'H' : 'R'}|${r.particulars
        .trim()
        .toLowerCase()}`;
      const valMap = new Map<string, string>();
      periodKeys.forEach((pk, idx) => {
        const val = r.values[idx];
        if (val !== undefined && val !== '') {
          valMap.set(pk, val);
        }
      });
      map.set(rKey, valMap);
    }
    return map;
  };

  const mergedTabs: FinancialReportTab[] = [];
  const consumedExistingKeys = new Set<string>();

  const mergeTabPair = (
    incTab: FinancialReportTab | null,
    extTab: FinancialReportTab | null
  ): FinancialReportTab => {
    const base = incTab ?? extTab!;
    const incLookup = incTab ? buildRowPeriodLookup(incTab, incoming.periods) : new Map();
    const extLookup = extTab ? buildRowPeriodLookup(extTab, existing.periods) : new Map();

    const seenRowKeys = new Set<string>();
    const orderedTemplateRows: FinancialTableRow[] = [];

    for (const r of incTab?.rows ?? []) {
      const rKey = `${r.section.trim().toLowerCase()}|${r.isSectionHeader ? 'H' : 'R'}|${r.particulars
        .trim()
        .toLowerCase()}`;
      if (!seenRowKeys.has(rKey)) {
        seenRowKeys.add(rKey);
        orderedTemplateRows.push(r);
      }
    }
    for (const r of extTab?.rows ?? []) {
      const rKey = `${r.section.trim().toLowerCase()}|${r.isSectionHeader ? 'H' : 'R'}|${r.particulars
        .trim()
        .toLowerCase()}`;
      if (!seenRowKeys.has(rKey)) {
        seenRowKeys.add(rKey);
        orderedTemplateRows.push(r);
      }
    }

    const mergedRows: FinancialTableRow[] = orderedTemplateRows.map((r) => {
      if (r.isSectionHeader) return r;
      const rKey = `${r.section.trim().toLowerCase()}|R|${r.particulars.trim().toLowerCase()}`;
      const incVals: Map<string, string> | undefined = incLookup.get(rKey);
      const extVals: Map<string, string> | undefined = extLookup.get(rKey);
      const values = mergedKeys.map((pk) => {
        const iv = incVals?.get(pk);
        if (iv !== undefined && iv !== '') return iv;
        const ev = extVals?.get(pk);
        if (ev !== undefined && ev !== '') return ev;
        return '';
      });
      return {
        ...r,
        values,
        numericValues: values.map(parseNumericCell),
      };
    });

    const labelColHeader = base.headers[0] || 'Particulars';
    return {
      key: base.key,
      title: base.title,
      headers: [labelColHeader, ...mergedPeriods],
      rows: mergedRows,
    };
  };

  for (const incTab of incoming.tabs) {
    const extMatch =
      existingTabByKey.get(incTab.key.toLowerCase()) ??
      existingTabByTitle.get(incTab.title.trim().toLowerCase()) ??
      null;
    if (extMatch) {
      consumedExistingKeys.add(extMatch.key.toLowerCase());
    }
    mergedTabs.push(mergeTabPair(incTab, extMatch));
  }

  for (const extTab of existing.tabs) {
    if (!consumedExistingKeys.has(extTab.key.toLowerCase())) {
      mergedTabs.push(mergeTabPair(null, extTab));
    }
  }

  return {
    symbol: incoming.symbol,
    companyName: incoming.companyName || existing.companyName,
    sector: incoming.sector && incoming.sector !== 'Unknown' ? incoming.sector : existing.sector,
    companyId: incoming.companyId || existing.companyId,
    scrapedAt: incoming.scrapedAt,
    sourceUrl: incoming.sourceUrl || existing.sourceUrl,
    periods: mergedPeriods,
    tabs: mergedTabs,
  };
}

export function buildFinancialCsv(snapshot: CompanyFinancialSnapshot): string {
  const periodCols = snapshot.periods.length > 0 ? snapshot.periods : ['Latest Quarter'];
  const header = ['Symbol', 'Tab', 'Section', 'Particulars', ...periodCols];
  const lines = [header.map(csvCell).join(',')];

  for (const tab of snapshot.tabs) {
    for (const row of tab.rows) {
      if (row.isSectionHeader) continue;
      const paddedValues = periodCols.map((_, idx) => row.values[idx] ?? '');
      lines.push(
        [snapshot.symbol, tab.title, row.section, row.particulars, ...paddedValues]
          .map(csvCell)
          .join(',')
      );
    }
  }
  return lines.join('\n') + '\n';
}

export async function scrapeCompanyFinancials(
  dataDir: string,
  rawSymbol: string
): Promise<CompanyFinancialSnapshot> {
  const symbolUpper = rawSymbol.trim().toUpperCase();
  if (!isValidSymbol(symbolUpper)) {
    throw new Error('Invalid ticker symbol');
  }

  const companyUrl = `https://www.sharesansar.com/company/${encodeURIComponent(
    symbolUpper.toLowerCase()
  )}`;
  const res1 = await fetch(companyUrl, {
    signal: AbortSignal.timeout(15_000),
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  });

  if (!res1.ok) {
    throw new Error(`Financial portal returned HTTP ${res1.status} for ${symbolUpper}`);
  }

  const cookieHeader = extractCookies(res1);
  const html1 = await res1.text();
  const $1 = cheerio.load(html1);

  const token =
    $1('meta[name="_token"]').attr('content') ||
    $1('meta[name=_token]').attr('content') ||
    $1('input[name="_token"]').val()?.toString() ||
    '';

  const companyId = $1('#companyid').text().trim();
  const pageSymbol = $1('#symbol').text().trim().toUpperCase() || symbolUpper;
  const sector = $1('#sector').text().trim() || 'Unknown';
  const rawTitle = $1('title').text().trim();
  const companyName = rawTitle.split('- ||')[0]?.trim() || pageSymbol;

  if (!token || !companyId) {
    throw new Error(`Quarterly report metadata not available for ${symbolUpper}`);
  }

  const body = new URLSearchParams({
    company: companyId,
    symbol: pageSymbol,
    sector,
  });

  const res2 = await fetch('https://www.sharesansar.com/company-quarterly-report', {
    method: 'POST',
    signal: AbortSignal.timeout(15_000),
    headers: {
      'User-Agent': USER_AGENT,
      'X-CSRF-Token': token,
      Cookie: cookieHeader,
      'X-Requested-With': 'XMLHttpRequest',
      Referer: companyUrl,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'text/html, */*; q=0.01',
    },
    body: body.toString(),
  });

  if (!res2.ok) {
    throw new Error(`Quarterly report POST returned HTTP ${res2.status} for ${symbolUpper}`);
  }

  const qtrHtml = await res2.text();
  const $2 = cheerio.load(qtrHtml);

  const tabMap = new Map<string, string>();
  $2('ul.nav-tabs a, .nav-tabs a, a[data-toggle="tab"]').each((_, el) => {
    const href = ($2(el).attr('href') || '').trim();
    const title = $2(el).text().replace(/\s+/g, ' ').trim();
    if (href.startsWith('#') && title) {
      tabMap.set(href.slice(1), title);
    }
  });

  const tabs: FinancialReportTab[] = [];
  const allPeriodsSet = new Set<string>();

  $2('.tab-pane').each((idx, pane) => {
    const paneEl = $2(pane);
    const key = paneEl.attr('id')?.trim() || `tab_${idx}`;
    const title = tabMap.get(key) || key.toUpperCase();
    const table = paneEl.find('table').first();
    if (!table.length) return;

    const headers: string[] = [];
    table
      .find('thead tr')
      .last()
      .find('th, td')
      .each((_, th) => {
        const text = $2(th).text().replace(/\s+/g, ' ').trim();
        if (text) headers.push(text);
      });

    if (headers.length === 0) {
      table
        .find('tr')
        .first()
        .find('th')
        .each((_, th) => {
          const text = $2(th).text().replace(/\s+/g, ' ').trim();
          if (text) headers.push(text);
        });
    }

    for (const p of headers.slice(1)) {
      allPeriodsSet.add(p);
    }

    const rows: FinancialTableRow[] = [];
    let currentSection = 'General';

    table.find('tbody tr').each((_, tr) => {
      const cells = $2(tr)
        .find('td, th')
        .map((__, td) => $2(td).text().replace(/\s+/g, ' ').trim())
        .get();

      if (cells.length === 0) return;
      if (cells.length === 1 || (cells[0] && cells.slice(1).every((c) => !c))) {
        currentSection = cells[0];
        rows.push({
          section: currentSection,
          isSectionHeader: true,
          particulars: cells[0],
          values: [],
          numericValues: [],
        });
        return;
      }

      const particulars = cells[0];
      if (!particulars) return;
      const values = cells.slice(1);
      rows.push({
        section: currentSection,
        isSectionHeader: false,
        particulars,
        values,
        numericValues: values.map(parseNumericCell),
      });
    });

    if (rows.length > 0) {
      tabs.push({ key, title, headers, rows });
    }
  });

  if (tabs.length === 0) {
    throw new Error(`No quarterly financial tables found for ${symbolUpper}`);
  }

  const finDir = ensureFinancialDir(dataDir);
  const existingSnapshot = getSavedFinancials(dataDir, pageSymbol);
  const snapshot = mergeFinancialSnapshots(existingSnapshot, {
    symbol: pageSymbol,
    companyName,
    sector,
    companyId,
    scrapedAt: new Date().toISOString(),
    sourceUrl: companyUrl,
    periods: Array.from(allPeriodsSet),
    tabs,
  });

  const jsonPath = safeFinancialFilePath(finDir, pageSymbol, 'json');
  const csvPath = safeFinancialFilePath(finDir, pageSymbol, 'csv');

  const repo = new FundamentalsRepository(getAppDb(dataDir));
  repo.upsertFinancialSnapshot(snapshot);
  fs.writeFileSync(jsonPath, JSON.stringify(snapshot, null, 2), 'utf8');
  fs.writeFileSync(csvPath, buildFinancialCsv(snapshot), 'utf8');

  return snapshot;
}

function getRepoAndSeedIfEmpty(dataDir: string): FundamentalsRepository {
  const repo = new FundamentalsRepository(getAppDb(dataDir));
  if (repo.countFinancialSnapshots() === 0) {
    const finDir = ensureFinancialDir(dataDir);
    if (fs.existsSync(finDir)) {
      const files = fs.readdirSync(finDir).filter((f) => f.endsWith('.json')).sort();
      for (const file of files) {
        try {
          const parsed = JSON.parse(
            fs.readFileSync(path.join(finDir, file), 'utf8')
          ) as CompanyFinancialSnapshot;
          if (parsed?.symbol && Array.isArray(parsed.tabs)) {
            repo.upsertFinancialSnapshot(parsed);
          }
        } catch {
          // skip corrupt json
        }
      }
    }
  }
  return repo;
}

export function getSavedFinancials(
  dataDir: string,
  symbol: string
): CompanyFinancialSnapshot | null {
  const clean = symbol.trim().toUpperCase();
  if (!isValidSymbol(clean)) return null;
  const repo = getRepoAndSeedIfEmpty(dataDir);
  const fromDb = repo.getFinancialSnapshot(clean);
  if (fromDb) return fromDb;

  const finDir = ensureFinancialDir(dataDir);
  const jsonPath = safeFinancialFilePath(finDir, clean, 'json');
  if (!fs.existsSync(jsonPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as CompanyFinancialSnapshot;
    if (parsed?.symbol && Array.isArray(parsed.tabs)) {
      repo.upsertFinancialSnapshot(parsed);
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getSavedFinancialCsvPath(dataDir: string, symbol: string): string | null {
  const clean = symbol.trim().toUpperCase();
  if (!isValidSymbol(clean)) return null;
  const finDir = ensureFinancialDir(dataDir);
  const csvPath = safeFinancialFilePath(finDir, clean, 'csv');
  if (fs.existsSync(csvPath)) return csvPath;
  const fromDb = getSavedFinancials(dataDir, clean);
  if (!fromDb) return null;
  fs.writeFileSync(csvPath, buildFinancialCsv(fromDb), 'utf8');
  return csvPath;
}

export function listSavedFinancials(dataDir: string): SavedFinancialIndexItem[] {
  const repo = getRepoAndSeedIfEmpty(dataDir);
  return repo.listFinancialIndex();
}

export async function scrapeBatchFinancials(
  dataDir: string,
  symbols: string[]
): Promise<{
  total: number;
  succeeded: string[];
  failed: Array<{ symbol: string; error: string }>;
}> {
  const unique = Array.from(
    new Set(symbols.map((s) => s.trim().toUpperCase()).filter(isValidSymbol))
  ).slice(0, 30);
  const succeeded: string[] = [];
  const failed: Array<{ symbol: string; error: string }> = [];

  for (const sym of unique) {
    try {
      await scrapeCompanyFinancials(dataDir, sym);
      succeeded.push(sym);
    } catch (err) {
      failed.push({
        symbol: sym,
        error: err instanceof Error ? err.message : 'Fetch failed',
      });
    }
    // Polite pacing between ShareSansar requests
    await new Promise((r) => setTimeout(r, 180));
  }

  return { total: unique.length, succeeded, failed };
}

export interface ShareSansarAnnouncementQuarterNotice {
  fiscalYear: string;
  quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4' | 'Annual';
  periodLabel: string;
  publishedDate: string | null;
  sourceUrl: string;
  headline: string;
  netProfitNpr: number | null;
}

function parseMoneyHeadlineNpr(text: string): number | null {
  const clean = text.replace(/,/g, ' ');
  const m = clean.match(
    /(?:net\s+(?:profit|loss)(?:\s+of)?|posted\s+a\s+net\s+(?:profit|loss)\s+of)\s+(?:rs\.?|npr)?\s*(\d+(?:\.\d+)?)\s*(kharba|arba|arab|billion|bn|crores?|cr|millions?|mn|lakhs?|lac|thousands?)/i
  );
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const unit = m[2].toLowerCase();
  const mult =
    unit === 'kharba'
      ? 100_000_000_000
      : unit === 'arba' || unit === 'arab' || unit === 'billion' || unit === 'bn'
        ? 1_000_000_000
        : unit.startsWith('crore') || unit === 'cr'
          ? 10_000_000
          : unit.startsWith('million') || unit === 'mn'
            ? 1_000_000
            : unit.startsWith('lakh') || unit === 'lac'
              ? 100_000
              : 1_000;
  const isLoss = /net\s+loss/i.test(m[0]);
  return (isLoss ? -1 : 1) * base * mult;
}

/**
 * Parses structured financial comparison tables from a ShareSansar `newsdetail` page
 * (e.g. "Particulars (In Rs '000) | Q4 2082/83 | Q4 2081/82 | Difference").
 */
export function parseShareSansarNewsTables(
  html: string,
  meta: {
    symbol: string;
    companyName: string;
    sector: string;
    companyId: string;
    sourceUrl: string;
    scrapedAt?: string;
  }
): CompanyFinancialSnapshot | null {
  const $ = cheerio.load(html);
  const allPeriods: string[] = [];
  const tabs: FinancialReportTab[] = [];

  $('table').each((tblIdx, tbl) => {
    const trs = $(tbl).find('tr').toArray();
    if (trs.length < 4) return;

    const rowCellsList: string[][] = trs.map((tr) =>
      $(tr)
        .find('th, td')
        .map((__, td) => $(td).text().replace(/\s+/g, ' ').trim())
        .get()
    );

    // Find which header row (within first 3 rows) contains Nepal period labels (e.g. "Q4 2082/83", "Q1 2081/82")
    let periodRowIdx = -1;
    const periodCols: Array<{ headerCellIdx: number; label: string }> = [];
    for (let rIdx = 0; rIdx < Math.min(3, rowCellsList.length); rIdx++) {
      const cells = rowCellsList[rIdx];
      const found: Array<{ headerCellIdx: number; label: string }> = [];
      for (let cIdx = 0; cIdx < cells.length; cIdx++) {
        const parsed = parseNepalPeriodLabel(cells[cIdx]);
        if (parsed && !/difference|change|growth|particular/i.test(cells[cIdx])) {
          found.push({ headerCellIdx: cIdx, label: parsed.periodLabel });
        }
      }
      if (found.length > 0) {
        periodRowIdx = rIdx;
        periodCols.push(...found);
        break;
      }
    }

    if (periodRowIdx === -1 || periodCols.length === 0) return;

    // Detect unit banner (e.g. "Particulars (In Rs '000)") in header rows up to periodRowIdx
    let unitHeader = 'Particulars';
    for (let rIdx = 0; rIdx <= periodRowIdx; rIdx++) {
      for (const cell of rowCellsList[rIdx]) {
        if (/particular|in\s+rs|rs\s+in|'000|crore|million|lakh/i.test(cell)) {
          unitHeader = cell;
          break;
        }
      }
      if (unitHeader !== 'Particulars') break;
    }

    // Handle rowspan="2" on Particulars column: if periodRow cell[0] IS a period (not "Particulars"),
    // then data rows have 1 extra leading column ("Particulars" in dataCell[0]), so dataColIdx = headerCellIdx + 1.
    const periodRowHasParticulars =
      !parseNepalPeriodLabel(rowCellsList[periodRowIdx][0] || '') &&
      rowCellsList[periodRowIdx].length > periodCols.length;
    const colShift = periodRowHasParticulars ? 0 : 1;

    const rows: FinancialTableRow[] = [];
    let currentSection = 'Financial Summary';
    for (let rIdx = periodRowIdx + 1; rIdx < rowCellsList.length; rIdx++) {
      const cells = rowCellsList[rIdx];
      if (cells.length === 0) continue;
      if (cells.length === 1 || cells.slice(1).every((c) => !c)) {
        if (cells[0]) {
          currentSection = cells[0];
          rows.push({
            section: currentSection,
            isSectionHeader: true,
            particulars: cells[0],
            values: [],
            numericValues: [],
          });
        }
        continue;
      }
      const particulars = cells[0];
      if (!particulars || /^particular/i.test(particulars)) continue;
      const values = periodCols.map((pc) => cells[pc.headerCellIdx + colShift] ?? '');
      rows.push({
        section: currentSection,
        isSectionHeader: false,
        particulars,
        values,
        numericValues: values.map(parseNumericCell),
      });
    }

    if (rows.length >= 3) {
      const periodLabels = periodCols.map((p) => p.label);
      for (const pl of periodLabels) {
        if (!allPeriods.includes(pl)) allPeriods.push(pl);
      }
      tabs.push({
        key: `news_table_${tblIdx}`,
        title: unitHeader.toLowerCase().includes('000')
          ? "News Financial Table (In Rs '000)"
          : unitHeader,
        headers: [unitHeader, ...periodLabels],
        rows,
      });
    }
  });

  if (tabs.length === 0 || allPeriods.length === 0) return null;

  return {
    symbol: meta.symbol.toUpperCase(),
    companyName: meta.companyName,
    sector: meta.sector,
    companyId: meta.companyId,
    scrapedAt: meta.scrapedAt || new Date().toISOString(),
    sourceUrl: meta.sourceUrl,
    periods: allPeriods,
    tabs,
  };
}

/**
 * Parses a ShareSansar `company-announcement-category` (category=11) DataTables entry
 * like "... has posted a net profit of Rs 788.40 million and published its 3rd quarter company analysis of the fiscal year 2082/83."
 */
export function parseShareSansarAnnouncementNotice(row: {
  title?: string;
  published_date?: string;
}): ShareSansarAnnouncementQuarterNotice | null {
  if (!row?.title) return null;
  const $ = cheerio.load(row.title);
  const a = $('a').first();
  const href = (a.attr('href') || '').trim();
  const headline = (a.text() || $.text()).replace(/\s+/g, ' ').trim();
  if (!headline) return null;

  const parsedPeriod = parseNepalPeriodLabel(headline);
  if (!parsedPeriod) return null;

  let safeUrl = '';
  if (href) {
    try {
      safeUrl = validateShareSansarUrl(href);
    } catch {
      safeUrl = '';
    }
  }

  return {
    fiscalYear: parsedPeriod.fiscalYear,
    quarter: parsedPeriod.quarter,
    periodLabel: parsedPeriod.periodLabel,
    publishedDate:
      typeof row.published_date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(row.published_date)
        ? row.published_date.slice(0, 10)
        : null,
    sourceUrl: safeUrl,
    headline,
    netProfitNpr: parseMoneyHeadlineNpr(headline),
  };
}

export interface HistoricalBackfillScrapeOutput {
  symbol: string;
  companyName: string;
  sector: string;
  companyId: string;
  latestSnapshotScraped: boolean;
  newsArticlesScanned: number;
  newsTablesParsed: number;
  announcementNoticesParsed: number;
  mergedSnapshot: CompanyFinancialSnapshot | null;
  announcementNotices: ShareSansarAnnouncementQuarterNotice[];
  articleSnapshots: CompanyFinancialSnapshot[];
  periodsDiscovered: string[];
  errors: string[];
}

/**
 * Scrapes historical multi-quarter & prior-FY financial disclosures for a NEPSE company
 * from ShareSansar's Company Quarterly Report widget, Company Analysis / News earnings tables,
 * and Historical Financial Report announcements (`category=11`), merging them without overwriting
 * existing historical periods.
 */
export async function scrapeHistoricalQuartersFromShareSansar(
  dataDir: string,
  rawSymbol: string,
  options: { maxNewsArticles?: number; fetchImpl?: typeof fetch } = {}
): Promise<HistoricalBackfillScrapeOutput> {
  const symbolUpper = rawSymbol.trim().toUpperCase();
  if (!isValidSymbol(symbolUpper)) {
    throw new Error('Invalid ticker symbol');
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxNewsArticles = Math.max(2, Math.min(18, options.maxNewsArticles ?? 12));
  const errors: string[] = [];

  const companyUrl = validateShareSansarUrl(
    `https://www.sharesansar.com/company/${encodeURIComponent(symbolUpper.toLowerCase())}`
  );
  const res1 = await fetchImpl(companyUrl, {
    signal: AbortSignal.timeout(15_000),
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  });
  if (!res1.ok) {
    throw new Error(`ShareSansar company page returned HTTP ${res1.status} for ${symbolUpper}`);
  }

  const cookieHeader = extractCookies(res1);
  const html1 = await res1.text();
  const $1 = cheerio.load(html1);

  const token =
    $1('meta[name="_token"]').attr('content') ||
    $1('meta[name=_token]').attr('content') ||
    $1('input[name="_token"]').val()?.toString() ||
    '';
  const companyId = $1('#companyid').text().trim();
  const pageSymbol = $1('#symbol').text().trim().toUpperCase() || symbolUpper;
  const sector = $1('#sector').text().trim() || 'Unknown';
  const rawTitle = $1('title').text().trim();
  const companyName = rawTitle.split('- ||')[0]?.trim() || pageSymbol;

  if (!token || !companyId) {
    throw new Error(`ShareSansar metadata missing for ${symbolUpper}`);
  }

  // 1. Refresh latest quarterly widget first (gives newest QTR full statements)
  let workingSnapshot: CompanyFinancialSnapshot | null = getSavedFinancials(dataDir, pageSymbol);
  let latestSnapshotScraped = false;
  try {
    workingSnapshot = await scrapeCompanyFinancials(dataDir, pageSymbol);
    latestSnapshotScraped = true;
  } catch (err) {
    errors.push(
      `Latest quarterly widget: ${err instanceof Error ? err.message : 'unavailable'}`
    );
  }

  const ajaxHeaders = {
    'User-Agent': USER_AGENT,
    'X-CSRF-Token': token,
    Cookie: cookieHeader,
    'X-Requested-With': 'XMLHttpRequest',
    Referer: companyUrl,
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    Accept: 'application/json, text/javascript, */*; q=0.01',
  };

  // 2. Collect historical Financial Report announcements (category=11) -> Q1/Q2/Q3/Q4 across multiple FYs
  const announcementNotices: ShareSansarAnnouncementQuarterNotice[] = [];
  const seenNoticeKeys = new Set<string>();
  for (const start of [0, 25]) {
    try {
      const rAnn = await fetchImpl(
        validateShareSansarUrl('https://www.sharesansar.com/company-announcement-category'),
        {
          method: 'POST',
          signal: AbortSignal.timeout(12_000),
          headers: ajaxHeaders,
          body: new URLSearchParams({
            draw: '1',
            start: String(start),
            length: '25',
            company: companyId,
            category: '11',
          }).toString(),
        }
      );
      if (!rAnn.ok) break;
      const jAnn = (await rAnn.json()) as {
        recordsTotal?: number;
        data?: Array<{ title?: string; published_date?: string }>;
      };
      const rows = jAnn.data || [];
      if (rows.length === 0) break;
      for (const row of rows) {
        const parsed = parseShareSansarAnnouncementNotice(row);
        if (!parsed) continue;
        const k = `${parsed.fiscalYear}:${parsed.quarter}`;
        if (!seenNoticeKeys.has(k)) {
          seenNoticeKeys.add(k);
          announcementNotices.push(parsed);
        }
      }
      if ((jAnn.recordsTotal ?? 0) <= start + 25) break;
    } catch (err) {
      errors.push(
        `Announcements cat=11: ${err instanceof Error ? err.message : 'fetch failed'}`
      );
      break;
    }
  }

  // 3. Collect historical Company Analysis (cat=19) + Company News `newsdetail` links containing full HTML tables
  const candidateNewsLinks: Array<{ url: string; title: string; publishedDate: string }> = [];
  const seenUrls = new Set<string>();

  const collectNewsEndpoint = async (
    endpoint: string,
    extra: Record<string, string>
  ): Promise<void> => {
    try {
      const res = await fetchImpl(validateShareSansarUrl(`https://www.sharesansar.com/${endpoint}`), {
        method: 'POST',
        signal: AbortSignal.timeout(12_000),
        headers: ajaxHeaders,
        body: new URLSearchParams({
          draw: '1',
          length: '25',
          company: companyId,
          ...extra,
        }).toString(),
      });
      if (!res.ok) return;
      const j = (await res.json()) as {
        data?: Array<{ title?: string; published_date?: string }>;
      };
      for (const row of j.data || []) {
        if (!row?.title) continue;
        const $ = cheerio.load(row.title);
        const href = ($('a').attr('href') || '').trim();
        const title = $('a').text().replace(/\s+/g, ' ').trim();
        if (!href || !title) continue;
        if (!/newsdetail/i.test(href)) continue;
        if (!/q[1-4]|quarter|profit|eps|208[0-4]|207[89]|financial|operating/i.test(title)) {
          continue;
        }
        try {
          const safe = validateShareSansarUrl(href);
          if (!seenUrls.has(safe)) {
            seenUrls.add(safe);
            candidateNewsLinks.push({
              url: safe,
              title,
              publishedDate: row.published_date || '',
            });
          }
        } catch {
          // skip untrusted host
        }
      }
    } catch (err) {
      errors.push(
        `${endpoint}: ${err instanceof Error ? err.message : 'fetch failed'}`
      );
    }
  };

  await collectNewsEndpoint('company-news-category', { start: '0', category: '19' });
  await collectNewsEndpoint('company-news', { start: '0' });
  await collectNewsEndpoint('company-news', { start: '25' });

  // Prioritize company-specific earnings news over generic multi-bank roundups
  const nameTokens = companyName
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !/limited|bank|finance|hydropower|company|nepal|development/.test(w));
  const companySpecificRe = new RegExp(
    `\\b${pageSymbol.toLowerCase()}\\b|${nameTokens.slice(0, 2).join('|') || pageSymbol.toLowerCase()}`,
    'i'
  );
  const prioritizedLinks = [...candidateNewsLinks]
    .sort((a, b) => {
      const aSpec = companySpecificRe.test(a.title) ? 1 : 0;
      const bSpec = companySpecificRe.test(b.title) ? 1 : 0;
      if (aSpec !== bSpec) return bSpec - aSpec;
      return b.publishedDate.localeCompare(a.publishedDate);
    })
    .slice(0, maxNewsArticles);

  const articleSnapshots: CompanyFinancialSnapshot[] = [];
  let newsArticlesScanned = 0;

  // Fetch articles in small batches of 3
  for (let i = 0; i < prioritizedLinks.length; i += 3) {
    const batch = prioritizedLinks.slice(i, i + 3);
    const results = await Promise.allSettled(
      batch.map(async (item) => {
        const res = await fetchImpl(item.url, {
          signal: AbortSignal.timeout(12_000),
          headers: { 'User-Agent': USER_AGENT },
        });
        newsArticlesScanned++;
        if (!res.ok) return null;
        const html = await res.text();
        return parseShareSansarNewsTables(html, {
          symbol: pageSymbol,
          companyName,
          sector,
          companyId,
          sourceUrl: item.url,
          scrapedAt: item.publishedDate
            ? `${item.publishedDate}T06:00:00.000Z`
            : new Date().toISOString(),
        });
      })
    );
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) {
        articleSnapshots.push(r.value);
        workingSnapshot = mergeFinancialSnapshots(workingSnapshot, r.value);
      }
    }
  }

  if (workingSnapshot) {
    const repo = new FundamentalsRepository(getAppDb(dataDir));
    repo.upsertFinancialSnapshot(workingSnapshot);
    const finDir = ensureFinancialDir(dataDir);
    const jsonPath = safeFinancialFilePath(finDir, pageSymbol, 'json');
    const csvPath = safeFinancialFilePath(finDir, pageSymbol, 'csv');
    fs.writeFileSync(jsonPath, JSON.stringify(workingSnapshot, null, 2), 'utf8');
    fs.writeFileSync(csvPath, buildFinancialCsv(workingSnapshot), 'utf8');
  }

  const periodsSet = new Set<string>(workingSnapshot?.periods ?? []);
  for (const n of announcementNotices) {
    periodsSet.add(n.periodLabel);
  }

  return {
    symbol: pageSymbol,
    companyName,
    sector,
    companyId,
    latestSnapshotScraped,
    newsArticlesScanned,
    newsTablesParsed: articleSnapshots.length,
    announcementNoticesParsed: announcementNotices.length,
    mergedSnapshot: workingSnapshot,
    announcementNotices,
    articleSnapshots,
    periodsDiscovered: Array.from(periodsSet),
    errors,
  };
}
