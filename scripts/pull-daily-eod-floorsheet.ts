import path from 'path';
import { fileURLToPath } from 'url';
import { FloorSheetScraper } from '../server/floorSheet/floorSheetScraper.ts';
import { FloorSheetStore } from '../server/floorSheet/floorSheetStore.ts';
import { NepseLiveClient } from '../server/live/nepseLiveClient.ts';
import { isValidDateStr, MarketStore } from '../server/marketStore.ts';
import { MarketMemoryEngine } from '../server/floorSheet/phase2PatternDnaAndMemory.ts';
import { Phase2AlertsEngine } from '../server/floorSheet/phase2SignalsAndAlerts.ts';
import { ShareSansarClient } from '../server/scraper.ts';
import { closeAllAppDbs } from '../server/db/bootstrap.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dataDir = process.env.NEPSE_DATA
  ? path.resolve(process.env.NEPSE_DATA)
  : path.resolve(__dirname, '..', 'data');

function getKathmanduNow(): {
  dateStr: string;
  weekday: string;
  timeStr: string;
  minutesOfDay: number;
} {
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
  const hh = Number(map.hour || '0') % 24;
  const mm = Number(map.minute || '0');
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    weekday: map.weekday || '',
    timeStr: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
    minutesOfDay: hh * 60 + mm,
  };
}

function parseCliArgs(argv: string[]) {
  let targetDate: string | undefined;
  let waitMinutes = Number(process.env.NEPSE_WAIT_MINUTES ?? 0);
  let pollSeconds = Number(process.env.NEPSE_POLL_SECONDS ?? 75);
  let force = false;
  let once = false;
  let skipRaw = false;
  let gzipArchive = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--date' && argv[i + 1]) {
      targetDate = argv[++i].trim();
    } else if (arg === '--wait-minutes' && argv[i + 1]) {
      waitMinutes = Math.max(0, Number(argv[++i]) || 0);
    } else if (arg === '--poll-seconds' && argv[i + 1]) {
      pollSeconds = Math.max(15, Number(argv[++i]) || 75);
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--once') {
      once = true;
    } else if (arg === '--skip-raw') {
      skipRaw = true;
    } else if (arg === '--gzip') {
      gzipArchive = true;
    }
  }

  if (once) waitMinutes = 0;
  return { targetDate, waitMinutes, pollSeconds, force, once, skipRaw, gzipArchive };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rowsSignature(
  rows: Array<{ symbol: string; close: number; volume: number; turnover: number; trans?: number }>
): string {
  const totVol = rows.reduce((s, r) => s + (r.volume || 0), 0);
  const totTurn = Math.round(rows.reduce((s, r) => s + (r.turnover || 0), 0));
  const totTrans = rows.reduce((s, r) => s + (r.trans || 0), 0);
  return `${rows.length}:${totVol}:${totTurn}:${totTrans}`;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const { dateStr: nptToday, weekday, timeStr, minutesOfDay } = getKathmanduNow();

  if (args.targetDate && !isValidDateStr(args.targetDate)) {
    throw new Error(`Invalid --date "${args.targetDate}" (expected YYYY-MM-DD).`);
  }

  const expectedDate = args.targetDate ?? nptToday;
  const isOffDay = !args.targetDate && (weekday === 'Sat' || weekday === 'Sun');
  const isMorningCatchUp = !args.targetDate && !isOffDay && minutesOfDay < 14 * 60 + 45;
  // On off-days (delayed Friday cron crossing midnight UTC->NPT) or morning catch-up, run a fast single pass
  // to archive any missing prior closed session without spinning for 38 minutes.
  const effectiveWaitMinutes = isOffDay || isMorningCatchUp ? 0 : args.waitMinutes;

  const marketStore = new MarketStore(dataDir);
  const floorSheetStore = new FloorSheetStore(dataDir);
  const nepseClient = new NepseLiveClient();
  const shareSansar = new ShareSansarClient();
  const floorScraper = new FloorSheetScraper();

  const deadlineMs = Date.now() + effectiveWaitMinutes * 60_000;
  let attempt = 0;
  let eodSettled = false;
  let floorSheetSettled = false;
  let eodSavedAtLeastOnce = false;
  let floorSavedAtLeastOnce = false;
  let lastSavedDate: string | null = null;
  let ssEodCheckedForRecoveredDate = false;

  console.log(
    `[Daily Collector] Target=${expectedDate} (Kathmandu ${nptToday} ${timeStr} ${weekday}) · waitBudget=${effectiveWaitMinutes}m · force=${args.force} · gzip=${args.gzipArchive}${isOffDay ? ' · mode=off-day-catchup' : isMorningCatchUp ? ' · mode=morning-catchup' : ''}`
  );

  try {
  do {
    attempt++;
    const nowNpt = getKathmanduNow();
    const isPastLateSettlement = nowNpt.minutesOfDay >= 16 * 60 + 5 || nowNpt.dateStr > expectedDate;
    const isPastHolidayCutoff = nowNpt.minutesOfDay >= 16 * 60 + 15 || nowNpt.dateStr > expectedDate;
    let sawConfirmedStaleEod = false;
    let sawConfirmedStaleFloor = false;
    console.log(
      `\n[Attempt ${attempt}] Collecting NEPSE EOD + Floor Sheet at ${nowNpt.dateStr} ${nowNpt.timeStr} NPT...`
    );

    // 1. EOD Today's Price (Official NEPSE primary -> ShareSansar fallback)
    if (!eodSettled || args.force) {
      let officialSucceeded = false;
      try {
        const official = await nepseClient.fetchOfficialTodayPrice(
          args.targetDate,
          marketStore
        );
        if (official.status === 'ok') {
          const isStale = !args.targetDate && official.date < expectedDate;
          const isClosedSession = official.marketStatus === 'CLOSE' || Boolean(args.targetDate) || isPastLateSettlement;

          if (isStale && marketStore.hasDate(official.date)) {
            sawConfirmedStaleEod = official.marketStatus === 'CLOSE';
            console.log(
              `[EOD] Official /today-price still shows ${official.date} (< ${expectedDate}) and data/${official.date}.csv already exists (pending today's publish or holiday).`
            );
          } else if (!isClosedSession && !isOffDay) {
            console.log(
              `[EOD] Official /today-price for ${official.date} has marketStatus="${official.marketStatus}" (session still live); waiting for CLOSE before archiving CSV.`
            );
          } else {
            const existingRows = marketStore.hasDate(official.date)
              ? marketStore.getDayPrices(official.date, false)
              : [];
            const sameData =
              existingRows.length > 0 && rowsSignature(existingRows) === rowsSignature(official.rows);

            if (sameData && !args.force) {
              if (!marketStore.hasTodayPriceArchive(official.date)) {
                marketStore.saveTodayPriceArchive(official.date, official.rows, {
                  source: 'nepse_official',
                  sourceUrl: 'https://nepalstock.com.np/today-price',
                  marketStatus: official.marketStatus,
                });
              }
              console.log(
                `[EOD] data/${official.date}.csv up to date (${official.rows.length} rows, marketStatus=${official.marketStatus}).`
              );
            } else {
              const saved = marketStore.saveDayRows(official.date, official.rows);
              marketStore.saveTodayPriceArchive(official.date, official.rows, {
                source: 'nepse_official',
                sourceUrl: 'https://nepalstock.com.np/today-price',
                marketStatus: official.marketStatus,
              });
              console.log(
                `[EOD] Saved ${saved} closing rows from Official NEPSE /today-price (${official.marketStatus}) -> data/${official.date}.csv + data/today-price/${official.date}.json.gz`
              );
            }
            eodSavedAtLeastOnce = true;
            lastSavedDate = official.date;
            officialSucceeded = true;
            if ((official.date >= expectedDate || Boolean(args.targetDate) || isOffDay) && (isClosedSession || args.once)) {
              eodSettled = true;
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

      if (!officialSucceeded && !eodSettled) {
        try {
          const ssRes = await shareSansar.fetchLatestOrHoliday();
          if (ssRes.status === 'ok') {
            const isStale = !args.targetDate && ssRes.date < expectedDate;
            if (isStale && marketStore.hasDate(ssRes.date)) {
              console.log(
                `[EOD Fallback] ShareSansar still displays ${ssRes.date} (< ${expectedDate}) and CSV exists.`
              );
            } else if (marketStore.hasDate(ssRes.date) && !args.force) {
              console.log(`[EOD Fallback] data/${ssRes.date}.csv already present; preserving existing rows.`);
              if (ssRes.date >= expectedDate && (isPastLateSettlement || args.once)) {
                eodSettled = true;
              }
            } else {
              const saved = marketStore.saveDayRows(ssRes.date, ssRes.rows);
              eodSavedAtLeastOnce = true;
              console.log(
                `[EOD Fallback] Saved ${saved} ShareSansar closing rows -> data/${ssRes.date}.csv`
              );
              if (ssRes.date >= expectedDate && (isPastLateSettlement || args.once)) {
                eodSettled = true;
              }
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

    // 2. Floor Sheet (Official NEPSE primary -> MeroLagani / ShareSansar fallback)
    if (!floorSheetSettled || args.force) {
      try {
        const fsRes = await floorScraper.fetchFloorSheetWithFallback({
          businessDate: args.targetDate,
        });
        if (fsRes.status === 'ok') {
          const fsDate = fsRes.session.validation.tradingDate;
          const isStale = !args.targetDate && fsDate < expectedDate;
          const isClosedSession =
            fsRes.marketStatus === 'CLOSE' || Boolean(args.targetDate) || isPastLateSettlement;

          if (isStale && floorSheetStore.hasCompleteSession(fsDate)) {
            sawConfirmedStaleFloor = fsRes.marketStatus === 'CLOSE';
            console.log(
              `[FloorSheet] Feed still reflects ${fsDate} (< ${expectedDate}) and complete archive already exists (pending publish or market holiday).`
            );
          } else if (!isClosedSession && !isOffDay) {
            console.log(
              `[FloorSheet] Market status is "${fsRes.marketStatus}" — refusing pre-close snapshot until CLOSE finalizes.`
            );
          } else if (fsRes.session.validation.status !== 'Complete') {
            console.log(
              `[FloorSheet] Validation status is "${fsRes.session.validation.status}" (${fsRes.session.contracts.length} valid, ${fsRes.session.validation.rejectedRowCount} rejected) — refusing incomplete/broken data.`
            );
          } else {
            const saveOut = floorSheetStore.saveSession(fsRes.session, {
              rawPayload: args.skipRaw ? undefined : fsRes.rawRecords,
              skipIfCompleteWithSameOrMore: !args.force,
              gzipArchive: args.gzipArchive,
            });
            floorSavedAtLeastOnce = true;
            lastSavedDate = saveOut.tradingDate;
            if (saveOut.skippedDuplicate) {
              console.log(
                `[FloorSheet] ${saveOut.tradingDate} already archived (${saveOut.contractsCount} contracts, marketStatus=${fsRes.marketStatus}); duplicate skipped.`
              );
            } else {
              console.log(
                `[FloorSheet] Saved ${saveOut.contractsCount} validated contracts (${fsRes.session.validation.source}, status=${fsRes.session.validation.status}, marketStatus=${fsRes.marketStatus}) -> data/floorsheet/${saveOut.tradingDate}${args.gzipArchive ? '.json.gz' : '.json'}`
              );
            }
            if (fsDate >= expectedDate || Boolean(args.targetDate) || isOffDay) {
              floorSheetSettled = true;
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

    // 2b. If floor sheet recovered an unarchived prior closed session (e.g. Friday via MeroLagani while NEPSE is OPEN today),
    // ensure that recovered date's EOD CSV is also archived from ShareSansar if missing.
    if (
      floorSavedAtLeastOnce &&
      lastSavedDate &&
      !marketStore.hasDate(lastSavedDate) &&
      !ssEodCheckedForRecoveredDate
    ) {
      ssEodCheckedForRecoveredDate = true;
      try {
        const ssRes = await shareSansar.fetchLatestOrHoliday();
        if (ssRes.status === 'ok' && !marketStore.hasDate(ssRes.date)) {
          const saved = marketStore.saveDayRows(ssRes.date, ssRes.rows);
          eodSavedAtLeastOnce = true;
          console.log(
            `[EOD Backfill] Saved ${saved} ShareSansar closing rows for ${ssRes.date} -> data/${ssRes.date}.csv`
          );
        }
      } catch (ssErr) {
        console.warn(
          `[EOD Backfill] ShareSansar check error: ${ssErr instanceof Error ? ssErr.message : String(ssErr)}`
        );
      }
    }

    if (eodSettled && floorSheetSettled) {
      console.log(`\n[Complete] Settled EOD Today's Price and Floor Sheet verified for ${expectedDate}.`);
      break;
    }

    if (
      !args.targetDate &&
      isPastHolidayCutoff &&
      sawConfirmedStaleEod &&
      sawConfirmedStaleFloor
    ) {
      console.log(
        `\n[Holiday] Past 16:15 NPT with NEPSE CLOSE and both feeds still showing prior session. Exiting cleanly.`
      );
      break;
    }

    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 5_000) {
      console.log(
        `\n[Finished] Wait window elapsed. eodSettled=${eodSettled}, floorSheetSettled=${floorSheetSettled}.`
      );
      break;
    }

    const sleepMs = Math.min(args.pollSeconds * 1000, remainingMs);
    console.log(
      `[Retry Wait] Waiting ${Math.round(sleepMs / 1000)}s before next check (eodSettled=${eodSettled}, floorSheetSettled=${floorSheetSettled})...`
    );
    await sleep(sleepMs);
  } while (Date.now() < deadlineMs);

  if (eodSavedAtLeastOnce || floorSavedAtLeastOnce) {
    try {
      const targetMemDate = lastSavedDate || expectedDate;
      const memEngine = new MarketMemoryEngine(floorSheetStore);
      const alertsEngine = new Phase2AlertsEngine(floorSheetStore);
      const mem = memEngine.syncAndEvaluate(marketStore, targetMemDate);
      const alerts = alertsEngine.evaluateAndStoreAlerts({ marketStore, date: targetMemDate });
      console.log(
        `[Phase 2] Market Memory updated for ${targetMemDate} (${mem.totalFeatureSnapshots} snapshots) · ${alerts.newlyAddedCount} new Phase 2 alert(s).`
      );
    } catch (p2Err) {
      console.warn('[Phase 2] Non-fatal post-collection indexing error:', p2Err);
    }
  }
  } finally {
    closeAllAppDbs();
  }
}

main().catch((err) => {
  console.error('[Daily Collector] Fatal error:', err);
  process.exit(1);
});
