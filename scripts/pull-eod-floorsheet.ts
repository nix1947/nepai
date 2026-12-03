import path from 'path';
import { fileURLToPath } from 'url';
import {
  collectDailyMarketAndFloorsheetWithRetry,
  FloorSheetStore,
} from '../server/floorsheet/floorsheetStore.ts';
import { MarketStore } from '../server/marketStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dataDir = process.env.NEPSE_DATA
  ? path.resolve(process.env.NEPSE_DATA)
  : path.resolve(__dirname, '..', 'data');

function parseNumFlag(name: string, fallback: number): number {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!arg) return fallback;
  const val = Number(arg.split('=')[1]);
  return Number.isFinite(val) ? val : fallback;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

async function main() {
  const maxWaitMinutes = Math.max(0, Math.min(90, parseNumFlag('max-wait-minutes', 35)));
  const pollIntervalSeconds = Math.max(15, Math.min(600, parseNumFlag('poll-interval-seconds', 120)));
  const force = hasFlag('force');
  const skipWeekendCheck = hasFlag('allow-saturday');
  const collectTodayPrice = !hasFlag('no-today-price');

  const marketStore = new MarketStore(dataDir);
  const floorStore = new FloorSheetStore(dataDir);

  console.log(
    `[EOD Collector] Starting NEPSE Today's Price + Floor Sheet sync (maxWait=${maxWaitMinutes}m, poll=${pollIntervalSeconds}s, force=${force})...`
  );

  const entry = await collectDailyMarketAndFloorsheetWithRetry(marketStore, floorStore, {
    force,
    maxWaitMs: maxWaitMinutes * 60 * 1000,
    pollIntervalMs: pollIntervalSeconds * 1000,
    skipWeekendCheck,
    collectTodayPrice,
  });

  console.log(
    `[EOD Collector] Status=${entry.status} | Date=${entry.businessDate ?? entry.targetDate} | Contracts=${entry.contractsSaved} | PriceRows=${entry.todayPriceRowsSaved} | Attempts=${entry.attempts} | ${entry.message}`
  );
  if (entry.warnings.length > 0) {
    console.warn('[EOD Collector] Warnings:', entry.warnings.join(' | '));
  }

  if (entry.status === 'error') {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[EOD Collector] Fatal error:', err);
  process.exit(1);
});
