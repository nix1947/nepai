import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type {
  FloorSheetContract,
  FloorSheetDataSource,
  FloorSheetRawArchiveMeta,
  FloorSheetSessionFile,
  FloorSheetSessionValidation,
} from '../../src/types/floorSheet.ts';
import type { SchedulerLogEntry } from '../../src/types/market.ts';
import { countTableRows, getAppDb } from '../db/bootstrap.ts';
import type { SqliteDatabase } from '../db/sqliteAdapter.ts';
import { FloorSheetRepository } from '../db/repositories/floorSheetRepository.ts';

const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_SYMBOL_RE = /^[A-Z0-9._-]{1,20}$/;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function isValidFloorSheetDate(dateStr: string): boolean {
  if (!VALID_DATE_RE.test(dateStr)) return false;
  const d = new Date(`${dateStr}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dateStr;
}

const INVALID_BROKER_TOKENS = new Set([
  '',
  '-',
  '--',
  'NULL',
  'UNDEFINED',
  'N/A',
  'NA',
  'NONE',
  'NIL',
  'UNKNOWN',
  'NAN',
]);

export function normalizeBrokerId(raw: unknown): string {
  const s = String(raw ?? '').trim().toUpperCase();
  if (!s || INVALID_BROKER_TOKENS.has(s)) return '';
  // Strip leading B/BR/BROKER prefix or leading zeros on purely numeric broker codes (e.g. "058" -> "58")
  const digits = s.replace(/^(?:BROKER|BR|B)[-\s#:]*/i, '').trim();
  if (!digits || INVALID_BROKER_TOKENS.has(digits)) return '';
  if (/^\d+$/.test(digits)) {
    const n = Number(digits);
    return Number.isFinite(n) && n > 0 ? String(n) : '';
  }
  const cleaned = digits.replace(/[^A-Z0-9_-]/g, '');
  if (!cleaned || INVALID_BROKER_TOKENS.has(cleaned) || !/\d/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

export function normalizeFloorSheetSymbol(raw: unknown): string {
  const sym = String(raw ?? '').trim().toUpperCase();
  return VALID_SYMBOL_RE.test(sym) ? sym : '';
}

function parseStrictPositiveNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  const s = String(raw ?? '')
    .replace(/,/g, '')
    .replace(/rs\.?/gi, '')
    .trim();
  if (!s || s === '-' || s === '--' || s === 'N/A' || s === 'null') return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export interface RawFloorSheetInputRow {
  contractId?: unknown;
  contractNo?: unknown;
  id?: unknown;
  symbol?: unknown;
  stockSymbol?: unknown;
  buyerMemberId?: unknown;
  buyerBrokerId?: unknown;
  buyer?: unknown;
  sellerMemberId?: unknown;
  sellerBrokerId?: unknown;
  seller?: unknown;
  contractQuantity?: unknown;
  quantity?: unknown;
  qty?: unknown;
  contractRate?: unknown;
  rate?: unknown;
  contractAmount?: unknown;
  amount?: unknown;
  businessDate?: unknown;
  tradingDate?: unknown;
  tradeTime?: unknown;
  tradedAt?: unknown;
}

export function normalizeAndValidateFloorSheetRows(
  rawRows: RawFloorSheetInputRow[],
  meta: {
    tradingDate: string;
    source: FloorSheetDataSource;
    sourceUrl: string | null;
    collectedAt?: string;
  }
): FloorSheetSessionFile {
  const collectedAt = meta.collectedAt || new Date().toISOString();
  const baseDate = isValidFloorSheetDate(meta.tradingDate) ? meta.tradingDate : '';

  const contracts: FloorSheetContract[] = [];
  const seenContracts = new Set<string>();
  let duplicateContractCount = 0;
  let rejectedRowCount = 0;
  let missingFieldsCount = 0;
  const noteSet = new Set<string>();

  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i];
    if (!r || typeof r !== 'object') {
      rejectedRowCount++;
      continue;
    }

    const symbol = normalizeFloorSheetSymbol(r.symbol ?? r.stockSymbol);
    const buyerBrokerId = normalizeBrokerId(r.buyerBrokerId ?? r.buyerMemberId ?? r.buyer);
    const sellerBrokerId = normalizeBrokerId(r.sellerBrokerId ?? r.sellerMemberId ?? r.seller);
    const quantity = parseStrictPositiveNumber(r.quantity ?? r.contractQuantity ?? r.qty);
    const rate = parseStrictPositiveNumber(r.rate ?? r.contractRate);
    const rawAmount = parseStrictPositiveNumber(r.amount ?? r.contractAmount);

    const rowDateCandidate = String(r.tradingDate ?? r.businessDate ?? baseDate).trim().slice(0, 10);
    const tradingDate = isValidFloorSheetDate(rowDateCandidate) ? rowDateCandidate : baseDate;

    if (!symbol || !buyerBrokerId || !sellerBrokerId || quantity === null || rate === null || !tradingDate) {
      rejectedRowCount++;
      missingFieldsCount++;
      if (noteSet.size < 8) {
        noteSet.add(
          `Rejected row #${i + 1}: missing ${!symbol ? 'symbol' : !buyerBrokerId ? 'buyerBroker' : !sellerBrokerId ? 'sellerBroker' : quantity === null ? 'quantity' : rate === null ? 'rate' : 'tradingDate'}`
        );
      }
      continue;
    }

    let amount = rawAmount;
    if (amount === null) {
      amount = round2(quantity * rate);
      missingFieldsCount++;
      if (noteSet.size < 8) {
        noteSet.add('Derived contract amount = quantity * rate for rows omitting explicit amount.');
      }
    }

    const rawContract = String(r.contractId ?? r.contractNo ?? r.id ?? '').trim();
    const contractId = rawContract || `${tradingDate}:${symbol}:${buyerBrokerId}:${sellerBrokerId}:${quantity}:${rate}:${i}`;
    if (seenContracts.has(contractId)) {
      duplicateContractCount++;
      continue;
    }
    seenContracts.add(contractId);

    const tradedAtRaw = String(r.tradedAt ?? r.tradeTime ?? '').trim();
    contracts.push({
      contractId,
      symbol,
      buyerBrokerId,
      sellerBrokerId,
      quantity: Math.round(quantity),
      rate: round2(rate),
      amount: round2(amount),
      tradingDate,
      tradedAt: tradedAtRaw || null,
    });
  }

  let totalVolume = 0;
  let totalTurnover = 0;
  const symbolSet = new Set<string>();
  const buyBrokerSet = new Set<string>();
  const sellBrokerSet = new Set<string>();

  for (const c of contracts) {
    totalVolume += c.quantity;
    totalTurnover += c.amount;
    symbolSet.add(c.symbol);
    buyBrokerSet.add(c.buyerBrokerId);
    sellBrokerSet.add(c.sellerBrokerId);
  }

  const effectiveDate = baseDate || contracts[0]?.tradingDate || '';
  const status: FloorSheetSessionValidation['status'] =
    contracts.length === 0 || !effectiveDate
      ? 'Invalid'
      : rejectedRowCount > Math.max(5, Math.floor(rawRows.length * 0.05))
        ? 'Partial'
        : 'Complete';

  return {
    version: 1,
    validation: {
      tradingDate: effectiveDate,
      collectedAt,
      source: meta.source,
      sourceUrl: meta.sourceUrl,
      rawRowCount: rawRows.length,
      validRowCount: contracts.length,
      duplicateContractCount,
      rejectedRowCount,
      missingFieldsCount,
      missingFieldsNotes: Array.from(noteSet),
      status,
      totalVolume,
      totalTurnover: round2(totalTurnover),
      totalTransactions: contracts.length,
      uniqueSymbols: symbolSet.size,
      uniqueBuyBrokers: buyBrokerSet.size,
      uniqueSellBrokers: sellBrokerSet.size,
    },
    contracts,
  };
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseFloorSheetUploadPayload(
  rawText: string,
  fallbackDate: string
): FloorSheetSessionFile {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Empty floor sheet payload provided.');
  }

  // JSON upload support (array of contracts or { contracts: [...] } or NEPSE API response { floorsheets: { content: [...] } })
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as unknown;
    let rows: RawFloorSheetInputRow[] = [];
    let detectedDate = fallbackDate;
    if (Array.isArray(parsed)) {
      rows = parsed as RawFloorSheetInputRow[];
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.tradingDate === 'string' && isValidFloorSheetDate(obj.tradingDate)) {
        detectedDate = obj.tradingDate;
      }
      if (Array.isArray(obj.contracts)) {
        rows = obj.contracts as RawFloorSheetInputRow[];
      } else if (Array.isArray(obj.content)) {
        rows = obj.content as RawFloorSheetInputRow[];
      } else if (
        obj.floorsheets &&
        typeof obj.floorsheets === 'object' &&
        Array.isArray((obj.floorsheets as Record<string, unknown>).content)
      ) {
        rows = (obj.floorsheets as Record<string, unknown>).content as RawFloorSheetInputRow[];
      }
    }
    if (rows.length === 0) {
      throw new Error('JSON floor sheet payload did not contain a contract array.');
    }
    return normalizeAndValidateFloorSheetRows(rows, {
      tradingDate: detectedDate,
      source: 'Manual Import',
      sourceUrl: null,
    });
  }

  // CSV upload support
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) {
    throw new Error('CSV floor sheet payload must have a header row and at least one contract row.');
  }
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
  const findCol = (candidates: string[]): number => {
    for (const c of candidates) {
      const idx = headers.indexOf(c);
      if (idx !== -1) return idx;
    }
    for (const c of candidates) {
      const idx = headers.findIndex((h) => h.includes(c));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const cContract = findCol(['contract no', 'contract id', 'contractid', 'contractno', 'transact no']);
  const cSym = findCol(['symbol', 'stock symbol', 'scrip']);
  const cBuyer = findCol(['buyer', 'buyer broker', 'buyer member', 'buyerr']);
  const cSeller = findCol(['seller', 'seller broker', 'seller member']);
  const cQty = findCol(['quantity', 'qty', 'contract quantity']);
  const cRate = findCol(['rate', 'price', 'contract rate']);
  const cAmt = findCol(['amount', 'total amount', 'contract amount']);
  const cDate = findCol(['date', 'trading date', 'business date']);
  const cTime = findCol(['time', 'traded at', 'trade time']);

  if (cSym === -1 || cBuyer === -1 || cSeller === -1 || cQty === -1 || cRate === -1) {
    throw new Error(
      'CSV header must include Symbol, Buyer, Seller, Quantity, and Rate columns.'
    );
  }

  const rawRows: RawFloorSheetInputRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (cols.length < 5) continue;
    rawRows.push({
      contractId: cContract >= 0 ? cols[cContract] : undefined,
      symbol: cols[cSym],
      buyerBrokerId: cols[cBuyer],
      sellerBrokerId: cols[cSeller],
      quantity: cols[cQty],
      rate: cols[cRate],
      amount: cAmt >= 0 ? cols[cAmt] : undefined,
      tradingDate: cDate >= 0 && isValidFloorSheetDate(cols[cDate]) ? cols[cDate] : fallbackDate,
      tradedAt: cTime >= 0 ? cols[cTime] : undefined,
    });
  }

  return normalizeAndValidateFloorSheetRows(rawRows, {
    tradingDate: fallbackDate,
    source: 'Manual Import',
    sourceUrl: null,
  });
}

export class FloorSheetStore {
  public readonly dataDir: string;
  public readonly floorSheetDir: string;
  public readonly rawDir: string;
  public readonly db: SqliteDatabase;
  public readonly repo: FloorSheetRepository;
  private cachedVersion = -1;
  private readonly sessionCache = new Map<string, FloorSheetSessionFile>();

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.floorSheetDir = path.resolve(this.dataDir, 'floorsheet');
    this.rawDir = this.safeResolve('raw');
    this.db = getAppDb(this.dataDir);
    this.repo = new FloorSheetRepository(this.db);
    this.bootstrapLegacyIfEmpty();
  }

  public get cacheVersion(): number {
    return this.repo.getMetaVersion();
  }

  private ensureFreshCache(): void {
    const v = this.repo.getMetaVersion();
    if (v !== this.cachedVersion) {
      this.cachedVersion = v;
      this.sessionCache.clear();
    }
  }

  private safeResolve(...segments: string[]): string {
    const root = path.resolve(this.floorSheetDir);
    for (const seg of segments) {
      if (!seg || seg.includes('\0') || seg.includes('..')) {
        throw new Error('Invalid floor sheet archive path segment.');
      }
    }
    const target = path.resolve(root, ...segments);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error('Floor sheet path traversal rejected.');
    }
    return target;
  }

  private ensureDirs(): void {
    if (!fs.existsSync(this.floorSheetDir)) {
      fs.mkdirSync(this.floorSheetDir, { recursive: true });
    }
    if (!fs.existsSync(this.rawDir)) {
      fs.mkdirSync(this.rawDir, { recursive: true });
    }
  }

  private atomicWrite(targetPath: string, content: string): void {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, targetPath);
  }

  private atomicWriteBinary(targetPath: string, content: Buffer): void {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, targetPath);
  }

  private readLegacySessionFile(dateStr: string): FloorSheetSessionFile | null {
    try {
      const jsonPath = this.safeResolve(`${dateStr}.json`);
      const gzPath = this.safeResolve(`${dateStr}.json.gz`);
      let rawJson: string | null = null;
      if (fs.existsSync(jsonPath)) {
        rawJson = fs.readFileSync(jsonPath, 'utf8');
      } else if (fs.existsSync(gzPath)) {
        rawJson = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8');
      }
      if (!rawJson) return null;
      const parsed = JSON.parse(rawJson) as FloorSheetSessionFile & {
        metadata?: {
          businessDate?: string;
          collectedAt?: string;
          source?: string;
          sourceUrl?: string | null;
          marketStatusAtFetch?: string;
          isComplete?: boolean;
        };
      };
      if (!parsed || !Array.isArray(parsed.contracts)) return null;
      if (parsed.validation) {
        return parsed;
      }
      if (
        parsed.metadata &&
        parsed.metadata.marketStatusAtFetch === 'CLOSE' &&
        parsed.metadata.isComplete !== false &&
        parsed.contracts.length > 0
      ) {
        const normalized = normalizeAndValidateFloorSheetRows(
          parsed.contracts as unknown as RawFloorSheetInputRow[],
          {
            tradingDate: parsed.metadata.businessDate || dateStr,
            source:
              parsed.metadata.source === 'nepse_official'
                ? 'NEPSE Official'
                : 'Manual Import',
            sourceUrl: parsed.metadata.sourceUrl ?? null,
            collectedAt: parsed.metadata.collectedAt,
          }
        );
        if (normalized.validation.status === 'Complete' && normalized.contracts.length > 0) {
          return normalized;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  private bootstrapLegacyIfEmpty(): void {
    if (countTableRows(this.db, 'floorsheet_sessions') === 0 && fs.existsSync(this.floorSheetDir)) {
      const seen = new Set<string>();
      for (const f of fs.readdirSync(this.floorSheetDir)) {
        if (/^\d{4}-\d{2}-\d{2}\.json(\.gz)?$/.test(f)) {
          const d = f.slice(0, 10);
          if (isValidFloorSheetDate(d)) seen.add(d);
        }
      }
      const dates = Array.from(seen).sort();
      let imported = 0;
      for (const d of dates) {
        const sess = this.readLegacySessionFile(d);
        if (sess && sess.contracts.length > 0) {
          this.repo.upsertSession(sess, { skipBump: true });
          imported++;
        }
      }
      if (imported > 0) {
        this.db.bumpMetaVersion('floorsheet');
      }
    }

    if (
      countTableRows(this.db, 'floorsheet_collection_logs') === 0 &&
      fs.existsSync(this.floorSheetDir)
    ) {
      try {
        const logPath = this.safeResolve('collection-log.json');
        if (fs.existsSync(logPath)) {
          const parsed = JSON.parse(fs.readFileSync(logPath, 'utf8'));
          if (Array.isArray(parsed)) {
            for (const entry of parsed) {
              if (entry && typeof entry === 'object') {
                this.repo.appendCollectionLog(entry);
              }
            }
          }
        }
      } catch {
        // non-fatal legacy log import
      }
    }
  }

  public getAvailableDates(): string[] {
    return this.repo.getAvailableDates();
  }

  public hasDate(dateStr: string): boolean {
    if (!isValidFloorSheetDate(dateStr)) return false;
    return this.repo.hasDate(dateStr);
  }

  public hasCompleteSession(dateStr: string): boolean {
    if (!isValidFloorSheetDate(dateStr)) return false;
    return this.repo.hasCompleteSession(dateStr);
  }

  public loadSession(dateStr: string): FloorSheetSessionFile | null {
    if (!isValidFloorSheetDate(dateStr)) return null;
    this.ensureFreshCache();
    const cached = this.sessionCache.get(dateStr);
    if (cached) return cached;

    const fromDb = this.repo.loadSession(dateStr);
    if (fromDb) {
      if (this.sessionCache.size >= 8) {
        const firstKey = this.sessionCache.keys().next().value;
        if (firstKey) this.sessionCache.delete(firstKey);
      }
      this.sessionCache.set(dateStr, fromDb);
      return fromDb;
    }

    const legacy = this.readLegacySessionFile(dateStr);
    if (legacy) {
      this.repo.upsertSession(legacy);
      this.sessionCache.set(dateStr, legacy);
      return legacy;
    }
    return null;
  }

  public saveRawSnapshot(
    dateStr: string,
    source: FloorSheetDataSource,
    sourceUrl: string | null,
    rawRecords: unknown
  ): FloorSheetRawArchiveMeta | null {
    if (!isValidFloorSheetDate(dateStr)) return null;
    this.ensureDirs();
    const slug = source.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const relName = `${dateStr}.${slug}.raw.json`;
    const target = this.safeResolve('raw', relName);
    const savedAt = new Date().toISOString();
    const rawRecordCount = Array.isArray(rawRecords) ? rawRecords.length : 1;
    const envelope = {
      tradingDate: dateStr,
      savedAt,
      source,
      sourceUrl,
      rawRecordCount,
      payload: rawRecords,
    };
    this.atomicWrite(target, JSON.stringify(envelope));
    return {
      tradingDate: dateStr,
      savedAt,
      source,
      sourceUrl,
      rawRecordCount,
      rawFilePath: path.relative(process.cwd(), target),
    };
  }

  public saveSession(
    session: FloorSheetSessionFile,
    options?: {
      rawPayload?: unknown;
      skipIfCompleteWithSameOrMore?: boolean;
      gzipArchive?: boolean;
    }
  ): {
    saved: boolean;
    tradingDate: string;
    contractsCount: number;
    skippedDuplicate: boolean;
    rawArchive: FloorSheetRawArchiveMeta | null;
  } {
    const dateStr = session.validation.tradingDate;
    if (!isValidFloorSheetDate(dateStr)) {
      throw new Error(`Invalid tradingDate "${dateStr}" in floor sheet session.`);
    }
    if (session.contracts.length === 0 || session.validation.status === 'Invalid') {
      throw new Error(`Refusing to persist empty or invalid floor sheet for ${dateStr}.`);
    }
    const missingBrokerContract = session.contracts.find(
      (c) => !normalizeBrokerId(c.buyerBrokerId) || !normalizeBrokerId(c.sellerBrokerId)
    );
    if (missingBrokerContract) {
      throw new Error(
        `Refusing to persist broken floor sheet for ${dateStr}: contract ${missingBrokerContract.contractId} is missing a valid buyer/seller broker ID.`
      );
    }
    if (
      session.validation.rawRowCount > 0 &&
      session.validation.rejectedRowCount > session.contracts.length
    ) {
      throw new Error(
        `Refusing to persist broken floor sheet for ${dateStr}: ${session.validation.rejectedRowCount} rejected rows exceed ${session.contracts.length} valid contracts.`
      );
    }

    this.ensureDirs();
    if (options?.skipIfCompleteWithSameOrMore) {
      let existingVal = this.repo.getSessionValidation(dateStr);
      if (!existingVal) {
        const legacy = this.readLegacySessionFile(dateStr);
        if (legacy) {
          this.repo.upsertSession(legacy);
          existingVal = legacy.validation;
        }
      }
      if (
        existingVal &&
        existingVal.status === 'Complete' &&
        existingVal.validRowCount >= session.contracts.length
      ) {
        return {
          saved: false,
          tradingDate: dateStr,
          contractsCount: existingVal.validRowCount,
          skippedDuplicate: true,
          rawArchive: null,
        };
      }
    }

    let rawArchive: FloorSheetRawArchiveMeta | null = null;
    if (options?.rawPayload !== undefined) {
      rawArchive = this.saveRawSnapshot(
        dateStr,
        session.validation.source,
        session.validation.sourceUrl,
        options.rawPayload
      );
    }

    const serialized = JSON.stringify(session);
    const jsonPath = this.safeResolve(`${dateStr}.json`);
    const gzPath = this.safeResolve(`${dateStr}.json.gz`);
    if (options?.gzipArchive) {
      this.atomicWriteBinary(gzPath, zlib.gzipSync(Buffer.from(serialized, 'utf8'), { level: 9 }));
      if (fs.existsSync(jsonPath)) {
        fs.unlinkSync(jsonPath);
      }
    } else {
      this.atomicWrite(jsonPath, serialized);
      if (fs.existsSync(gzPath)) {
        fs.unlinkSync(gzPath);
      }
    }
    this.repo.upsertSession(session);
    this.sessionCache.set(dateStr, session);
    this.cachedVersion = this.repo.getMetaVersion();
    this.rebuildIndex();

    return {
      saved: true,
      tradingDate: dateStr,
      contractsCount: session.contracts.length,
      skippedDuplicate: false,
      rawArchive,
    };
  }

  public queryContractsPaginated(params: {
    tradingDate: string;
    symbol?: string;
    brokerId?: string;
    minAmount?: number;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }) {
    return this.repo.queryContractsPaginated(params);
  }

  public getCollectionLogs(limit = 50): SchedulerLogEntry[] {
    return this.repo.getCollectionLogs(limit);
  }

  public appendCollectionLog(
    entry: SchedulerLogEntry & {
      source?: string;
      businessDate?: string | null;
      targetDate?: string | null;
      contractsSaved?: number;
    }
  ): void {
    this.repo.appendCollectionLog(entry);
  }

  public getIndexSummaries(): FloorSheetSessionValidation[] {
    return this.repo.getAllSessionValidations();
  }

  public rebuildIndex(): FloorSheetSessionValidation[] {
    const summaries = this.repo.getAllSessionValidations();
    if (fs.existsSync(this.floorSheetDir)) {
      this.atomicWrite(this.safeResolve('_index.json'), JSON.stringify(summaries, null, 2));
    }
    return summaries;
  }
}
