import path from 'path';
import { fileURLToPath } from 'url';
import { FloorSheetScraper } from '../server/floorSheet/floorSheetScraper.ts';
import { FloorSheetStore } from '../server/floorSheet/floorSheetStore.ts';
import { NepseLiveClient } from '../server/live/nepseLiveClient.ts';
import { isValidDateStr, MarketStore } from '../server/marketStore.ts';
import { MarketMemoryEngine } from '../server/floorSheet/phase2PatternDnaAndMemory.ts';
import { Phase2AlertsEngine } from '../server/floorSheet/phase2SignalsAndAlerts.ts';
import { ShareSansarClient } from '../server/scraper.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dataDir = process.env.NEPSE_DATA
  ? path.resolve(process.env.NEPSE_DATA)
  : path.resolve(__dirname, '..', 'data');

function getKathmanduNow(): { dateStr: string; weekday: string; timeStr: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    weekday: map.weekday || '',
    timeStr: `${map.hour || '00'}:${map.minute || '00'}`,
  };
}

function parseCliArgs(argv: string[]) {
  let targetDate: string | undefined;
  let waitMinutes = Number(process.env.NEPSE_WAIT_MINUTES ?? 0);
  let pollSeconds = Number(process.env.NEPSE_POLL_SECONDS ?? 90);
  let force = false;
  let once = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--date' && argv[i + 1]) {
      targetDate = argv[++i].trim();
    } else if (arg === '--wait-minutes' && argv[i + 1]) {
      waitMinutes = Math.max(0, Number(argv[++i]) || 0);
    } else if (arg === '--poll-seconds' && argv[i + 1]) {
      pollSeconds = Math.max(15, Number(argv[++i]) || 90);
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--once') {
      once = true;
    }
  }

  if (once) waitMinutes = 0;
  return { targetDate, waitMinutes, pollSeconds, force };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const { dateStr: nptToday, weekday, timeStr } = getKathmanduNow();

  if (args.targetDate && !isValidDateStr(args.targetDate)) {
    throw new Error(`Invalid --date "${args.targetDate}" (expected YYYY-MM-DD).`);
  }

  const expectedDate = args.targetDate ?? nptToday;
  if (!args.targetDate && (weekday === 'Fri' || weekday === 'Sat')) {
    console.log(
      `[Off Day] NEPSE closed on ${weekday} (${nptToday} ${timeStr} NPT). Skipping automated EOD & floor sheet pull.`
    );
    return;
  }

  const marketStore = new MarketStore(dataDir);
  const floorSheetStore = new FloorSheetStore(dataDir);
  const nepseClient = new NepseLiveClient();
  const shareSansar = new ShareSansarClient();
  const floorScraper = new FloorSheetScraper();

  const deadlineMs = Date.now() + args.waitMinutes * 60_000;
  let attempt = 0;
  let eodDone = false;
  let floorSheetDone = false;

  console.log(
    `[Daily Collector] Target=${expectedDate} (Kathmandu ${nptToday} ${timeStr} ${weekday}) · waitBudget=${args.waitMinutes}m · force=${args.force}`
  );

  do {
    attempt++;
    const nowNpt = getKathmanduNow();
    console.log(
      `\n[Attempt ${attempt}] Collecting NEPSE EOD + Floor Sheet at ${nowNpt.dateStr} ${nowNpt.timeStr} NPT...`
    );

    // 1. EOD Today's Price (Official NEPSE primary -> ShareSansar fallback)
    if (!eodDone || args.force) {
      try {
        const official = await nepseClient.fetchOfficialTodayPrice(
          args.targetDate,
          marketStore
        );
        if (official.status === 'ok') {
          const isStale = !args.targetDate && official.date < expectedDate;
          if (isStale && marketStore.hasDate(official.date)) {
            console.log(
              `[EOD] Official /today-price still shows ${official.date} (< ${expectedDate}) and data/${official.date}.csv already exists (likely holiday or pending EOD publish).`
            );
          } else if (marketStore.hasDate(official.date) && !args.force) {
            console.log(
              `[EOD] data/${official.date}.csv already exists (${official.rows.length} rows); skipping duplicate write.`
            );
            if (official.date >= expectedDate || Boolean(args.targetDate)) {
              eodDone = true;
            }
          } else {
            const saved = marketStore.saveDayRows(official.date, official.rows);
            console.log(
              `[EOD] Saved ${saved} closing rows from Official NEPSE /today-price -> data/${official.date}.csv`
            );
            if (official.date >= expectedDate || Boolean(args.targetDate)) {
              eodDone = true;
            }
          }
        } else {
          console.log(`[EOD] Official NEPSE note: ${official.reason}`);
        }
      } catch (err) {
        console.warn(
          `[EOD] Official NEPSE /today-price error: ${err instanceof Error ? err.message : String(err)}`
        );
      }

      if (!eodDone) {
        try {
          const ssRes = await shareSansar.fetchLatestOrHoliday();
          if (ssRes.status === 'ok') {
            const isStale = !args.targetDate && ssRes.date < expectedDate;
            if (isStale && marketStore.hasDate(ssRes.date)) {
              console.log(
                `[EOD Fallback] ShareSansar still displays ${ssRes.date} (< ${expectedDate}) and CSV exists.`
              );
            } else if (marketStore.hasDate(ssRes.date) && !args.force) {
              console.log(`[EOD Fallback] ShareSansar ${ssRes.date} already archived.`);
              if (ssRes.date >= expectedDate) eodDone = true;
            } else {
              const saved = marketStore.saveDayRows(ssRes.date, ssRes.rows);
              console.log(
                `[EOD Fallback] Saved ${saved} ShareSansar closing rows -> data/${ssRes.date}.csv`
              );
              if (ssRes.date >= expectedDate) eodDone = true;
            }
          } else {
            console.log(`[EOD Fallback] ShareSansar note: ${ssRes.reason}`);
          }
        } catch (ssErr) {
          console.warn(
            `[EOD Fallback] ShareSansar error: ${ssErr instanceof Error ? ssErr.message : String(ssErr)}`
          );
        }
      }
    }

    // 2. Floor Sheet (Official NEPSE primary -> ShareSansar fallback)
    if (!floorSheetDone || args.force) {
      try {
        const fsRes = await floorScraper.fetchFloorSheetWithFallback({
          businessDate: args.targetDate,
        });
        if (fsRes.status === 'ok') {
          const fsDate = fsRes.session.validation.tradingDate;
          const isStale = !args.targetDate && fsDate < expectedDate;
          if (isStale && floorSheetStore.hasDate(fsDate)) {
            console.log(
              `[FloorSheet] Feed still reflects ${fsDate} (< ${expectedDate}) and is already archived (likely market holiday or pending publish).`
            );
          } else {
            const saveOut = floorSheetStore.saveSession(fsRes.session, {
              rawPayload: fsRes.rawRecords,
              skipIfCompleteWithSameOrMore: !args.force,
            });
            if (saveOut.skippedDuplicate) {
              console.log(
                `[FloorSheet] ${saveOut.tradingDate} already archived completely (${saveOut.contractsCount} contracts); duplicate skipped.`
              );
            } else {
              console.log(
                `[FloorSheet] Saved ${saveOut.contractsCount} validated contracts (${fsRes.session.validation.source}, status=${fsRes.session.validation.status}) -> data/floorsheet/${saveOut.tradingDate}.json`
              );
            }
            if (fsDate >= expectedDate || Boolean(args.targetDate)) {
              floorSheetDone = true;
            }
          }
        } else {
          console.log(`[FloorSheet] Not published yet: ${fsRes.reason}`);
        }
      } catch (fsErr) {
        console.warn(
          `[FloorSheet] Scrape attempt error: ${fsErr instanceof Error ? fsErr.message : String(fsErr)}`
        );
      }
    }

    if (eodDone && floorSheetDone) {
      console.log(`\n[Complete] Both EOD Today's Price and Floor Sheet verified for ${expectedDate}.`);
      try {
        const memEngine = new MarketMemoryEngine(floorSheetStore);
        const alertsEngine = new Phase2AlertsEngine(floorSheetStore);
        const mem = memEngine.syncAndEvaluate(marketStore, expectedDate);
        const alerts = alertsEngine.evaluateAndStoreAlerts({ marketStore, date: expectedDate });
        console.log(
          `[Phase 2] Market Memory updated (${mem.totalFeatureSnapshots} snapshots) · ${alerts.newlyAddedCount} new Phase 2 alert(s).`
        );
      } catch (p2Err) {
        console.warn('[Phase 2] Non-fatal post-collection indexing error:', p2Err);
      }
      break;
    }

    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 5_000) {
      console.log(
        `\n[Finished] Wait window elapsed. eodDone=${eodDone}, floorSheetDone=${floorSheetDone}. Existing archived data remains intact.`
      );
      break;
    }

    const sleepMs = Math.min(args.pollSeconds * 1000, remainingMs);
    console.log(
      `[Retry Wait] Waiting ${Math.round(sleepMs / 1000)}s before next check (eodDone=${eodDone}, floorSheetDone=${floorSheetDone})...`
    );
    await sleep(sleepMs);
  } while (Date.now() < deadlineMs);
}

main().catch((err) => {
  console.error('[Daily Collector] Fatal error:', err);
  process.exit(1);
});
