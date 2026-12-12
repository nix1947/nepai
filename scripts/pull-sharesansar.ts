import path from 'path';
import { fileURLToPath } from 'url';
import { MarketStore } from '../server/marketStore.ts';
import { ShareSansarClient } from '../server/scraper.ts';
import { closeAllAppDbs } from '../server/db/bootstrap.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dataDir = process.env.NEPSE_DATA
  ? path.resolve(process.env.NEPSE_DATA)
  : path.resolve(__dirname, '..', 'data');

function getKathmanduToday(): { dateStr: string; weekday: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(new Date());
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    weekday: map.weekday || '',
  };
}

async function main() {
  const { dateStr: todayNpt, weekday } = getKathmanduToday();
  const isOffDay = weekday === 'Sat' || weekday === 'Sun';

  const store = new MarketStore(dataDir);
  try {
    const scraper = new ShareSansarClient();
    const res = await scraper.fetchLatestOrHoliday();

    if (res.status === 'no_data') {
      console.log(`[Holiday / No Data] ${res.reason}. Skipping CSV write cleanly.`);
      return;
    }

    if (store.hasDate(res.date)) {
      if (isOffDay) {
        console.log(
          `[Off Day / Up To Date] NEPSE closed on ${weekday} (${todayNpt} NPT) and latest feed (${res.date}) is already archived.`
        );
      } else {
        console.log(
          `[Existing] data/${res.date}.csv is already present; preserving existing settled closing prices.`
        );
      }
      return;
    }

    const saved = store.saveDayRows(res.date, res.rows);
    console.log(`Saved ${saved} rows to data/${res.date}.csv and SQLite`);
  } finally {
    closeAllAppDbs();
  }
}

main().catch((err) => {
  console.error('ShareSansar daily pull failed:', err);
  process.exit(1);
});
