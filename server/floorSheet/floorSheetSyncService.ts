import type {
  FloorSheetDataSource,
  FloorSheetSessionValidation,
} from '../../src/types/floorSheet.ts';
import type { SchedulerLogEntry } from '../../src/types/market.ts';
import { getNepalDateStr } from '../fundamental/regulatoryKnowledgeBase.ts';
import type { MarketStore } from '../marketStore.ts';
import type { FloorSheetScraper } from './floorSheetScraper.ts';
import type { FloorSheetStore } from './floorSheetStore.ts';
import type { MarketMemoryEngine } from './phase2PatternDnaAndMemory.ts';
import type { Phase2AlertsEngine } from './phase2SignalsAndAlerts.ts';

export interface FloorSheetArchiveSyncResult {
  synced: boolean;
  fromArchive?: boolean;
  skippedDuplicate?: boolean;
  tradingDate?: string;
  contractsCount?: number;
  source?: FloorSheetDataSource;
  validationStatus?: FloorSheetSessionValidation['status'];
  marketStatus?: string;
  reason?: string;
  eodStatus?: string;
  availableDates: string[];
}

export async function syncFloorSheetArchiveFirst(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  floorSheetScraper: Pick<FloorSheetScraper, 'fetchFloorSheetWithFallback'>;
  marketMemoryEngine?: Pick<MarketMemoryEngine, 'syncAndEvaluate'> | null;
  phase2AlertsEngine?: Pick<Phase2AlertsEngine, 'evaluateAndStoreAlerts'> | null;
  pullEodFn?: (opts: {
    date?: string;
    force?: boolean;
    trigger: 'scheduled' | 'manual';
  }) => Promise<Pick<SchedulerLogEntry, 'status' | 'tradingDate' | 'rowsSaved' | 'message'>>;
  recordLogFn?: (entry: Omit<SchedulerLogEntry, 'id' | 'timestamp'>) => void;
  triggerGitHubPushFn?: (
    trigger: SchedulerLogEntry['trigger'],
    commitMessage?: string
  ) => Promise<unknown>;
  businessDate?: string;
  force?: boolean;
  gzipArchive?: boolean;
  trigger?: 'scheduled' | 'manual';
  skipEodPull?: boolean;
}): Promise<FloorSheetArchiveSyncResult> {
  const {
    floorSheetStore,
    marketStore,
    floorSheetScraper,
    marketMemoryEngine = null,
    phase2AlertsEngine = null,
    pullEodFn,
    recordLogFn,
    triggerGitHubPushFn,
    businessDate,
    force = false,
    gzipArchive = true,
    trigger = 'manual',
    skipEodPull = false,
  } = params;

  const todayNpt = getNepalDateStr();

  // 1. Archive-First short-circuit BEFORE any external HTTP request:
  // If a complete session is already stored locally for the requested date (or for today NPT when default sync runs),
  // serve directly from local disk without hitting NEPSE or fallback portals again.
  const archiveCheckDate = businessDate ?? todayNpt;
  if (!force && archiveCheckDate) {
    const archived = floorSheetStore.loadSession(archiveCheckDate);
    if (archived && archived.validation.status === 'Complete' && archived.contracts.length > 0) {
      let eodStatus = marketStore.hasDate(archiveCheckDate)
        ? `Archived EOD ${archiveCheckDate}.csv loaded (${marketStore.getDayPrices(archiveCheckDate, false).length} rows).`
        : 'Archived floor sheet ready locally.';

      // Only pull EOD if specifically missing for an explicit businessDate and not skipped
      if (!skipEodPull && pullEodFn && !marketStore.hasDate(archiveCheckDate)) {
        const eodEntry = await pullEodFn({
          date: archiveCheckDate,
          force: false,
          trigger,
        }).catch((e) => ({
          status: 'error' as const,
          tradingDate: archiveCheckDate,
          rowsSaved: 0,
          message: e instanceof Error ? e.message : 'Official EOD check skipped',
        }));
        eodStatus = eodEntry.message;
      }

      recordLogFn?.({
        trigger,
        status: 'skipped',
        tradingDate: archived.validation.tradingDate,
        rowsSaved: archived.contracts.length,
        durationMs: 0,
        message: `Floor sheet ${archived.validation.tradingDate} served from permanent local archive (${archived.contracts.length} contracts).`,
      });

      return {
        synced: true,
        fromArchive: true,
        skippedDuplicate: true,
        tradingDate: archived.validation.tradingDate,
        contractsCount: archived.contracts.length,
        source: archived.validation.source,
        validationStatus: archived.validation.status,
        eodStatus,
        availableDates: floorSheetStore.getAvailableDates(),
      };
    }
  }

  // 2. Sync Official EOD Today Price first (when enabled) to resolve latest trading date
  let eodMessage = skipEodPull ? 'Handled by active EOD scheduler.' : 'Official EOD check skipped.';
  let resolvedEodDate: string | null = businessDate ?? null;
  if (!skipEodPull && pullEodFn) {
    const eodEntry = await pullEodFn({
      date: businessDate,
      force,
      trigger,
    }).catch((e) => ({
      status: 'error' as const,
      tradingDate: businessDate ?? null,
      rowsSaved: 0,
      message: e instanceof Error ? e.message : 'Official EOD sync skipped',
    }));
    eodMessage = eodEntry.message;
    if (eodEntry.tradingDate) {
      resolvedEodDate = eodEntry.tradingDate;
    }
  }

  // Re-check local archive after EOD resolves NEPSE's active business date (e.g., holiday/latest prior day)
  if (!force && resolvedEodDate) {
    const archivedAfterEod = floorSheetStore.loadSession(resolvedEodDate);
    if (
      archivedAfterEod &&
      archivedAfterEod.validation.status === 'Complete' &&
      archivedAfterEod.contracts.length > 0
    ) {
      recordLogFn?.({
        trigger,
        status: 'skipped',
        tradingDate: archivedAfterEod.validation.tradingDate,
        rowsSaved: archivedAfterEod.contracts.length,
        durationMs: 0,
        message: `Floor sheet ${archivedAfterEod.validation.tradingDate} already permanently archived (${archivedAfterEod.contracts.length} contracts).`,
      });
      return {
        synced: true,
        fromArchive: true,
        skippedDuplicate: true,
        tradingDate: archivedAfterEod.validation.tradingDate,
        contractsCount: archivedAfterEod.contracts.length,
        source: archivedAfterEod.validation.source,
        validationStatus: archivedAfterEod.validation.status,
        eodStatus: eodMessage,
        availableDates: floorSheetStore.getAvailableDates(),
      };
    }
  }

  // 3. Fetch missing/incomplete/forced floor sheet externally and permanently archive under data/floorsheet/
  const fsRes = await floorSheetScraper.fetchFloorSheetWithFallback({ businessDate });
  if (fsRes.status === 'no_data') {
    return {
      synced: false,
      reason: fsRes.reason,
      marketStatus: fsRes.marketStatus,
      eodStatus: eodMessage,
      availableDates: floorSheetStore.getAvailableDates(),
    };
  }

  if (fsRes.marketStatus !== 'CLOSE' && !businessDate) {
    return {
      synced: false,
      reason: `NEPSE market status is "${fsRes.marketStatus}"; floor sheets are only downloaded and archived after market CLOSE with complete broker IDs.`,
      marketStatus: fsRes.marketStatus,
      eodStatus: eodMessage,
      availableDates: floorSheetStore.getAvailableDates(),
    };
  }

  if (fsRes.session.validation.status !== 'Complete') {
    return {
      synced: false,
      reason: `Refusing to archive incomplete or broken floor sheet for ${fsRes.session.validation.tradingDate} (${fsRes.session.validation.validRowCount} valid / ${fsRes.session.validation.rejectedRowCount} rejected).`,
      marketStatus: fsRes.marketStatus,
      eodStatus: eodMessage,
      availableDates: floorSheetStore.getAvailableDates(),
    };
  }

  const saveOut = floorSheetStore.saveSession(fsRes.session, {
    rawPayload: fsRes.rawRecords,
    skipIfCompleteWithSameOrMore: !force,
    gzipArchive,
  });

  recordLogFn?.({
    trigger,
    status: saveOut.skippedDuplicate ? 'skipped' : 'success',
    tradingDate: saveOut.tradingDate,
    rowsSaved: saveOut.contractsCount,
    durationMs: 0,
    message: saveOut.skippedDuplicate
      ? `Floor sheet ${saveOut.tradingDate} already archived (${saveOut.contractsCount} contracts).`
      : `Floor sheet ${saveOut.tradingDate}: permanently archived ${saveOut.contractsCount} contracts (${fsRes.session.validation.source}, status=${fsRes.session.validation.status}).`,
  });

  if (!saveOut.skippedDuplicate) {
    try {
      marketMemoryEngine?.syncAndEvaluate(marketStore, saveOut.tradingDate);
      phase2AlertsEngine?.evaluateAndStoreAlerts({
        marketStore,
        date: saveOut.tradingDate,
      });
    } catch {
      // non-fatal Phase 2 post-sync indexing
    }
    if (triggerGitHubPushFn) {
      void triggerGitHubPushFn(
        trigger,
        `chore(data): official NEPSE floor sheet & EOD (${saveOut.tradingDate})`
      );
    }
  }

  return {
    synced: true,
    fromArchive: false,
    tradingDate: saveOut.tradingDate,
    contractsCount: saveOut.contractsCount,
    skippedDuplicate: saveOut.skippedDuplicate,
    source: fsRes.session.validation.source,
    validationStatus: fsRes.session.validation.status,
    marketStatus: fsRes.marketStatus,
    eodStatus: eodMessage,
    availableDates: floorSheetStore.getAvailableDates(),
  };
}
