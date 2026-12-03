import path from 'path';
import { fileURLToPath } from 'url';
import {
  saveDistilledMarketCapSnapshot,
  saveTodayPriceArchive,
} from '../server/floorsheet/floorsheetStore.ts';
import { NepseMarketClient } from '../server/floorsheet/nepseClient.ts';
import { MarketStore } from '../server/marketStore.ts';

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
  if (weekday === 'Sat') {
    console.log(`[Off Day] Market closed on ${weekday} (${todayNpt} NPT). Skipping closing price pull.`);
    return;
  }

  const store = new MarketStore(dataDir);
  const nepse = new NepseMarketClient();
  const hints = store.getMarketCapHints();
  const res = await nepse.fetchTodayPrices(hints);

  if (res.rows.length === 0) {
    console.log(`[Holiday / No Data] 0 rows returned from ${res.source}. Skipping CSV write cleanly.`);
    return;
  }

  if (res.businessDate < todayNpt && store.hasDate(res.businessDate)) {
    const existing = store.getDayPrices(res.businessDate, false);
    const hasOfficialCap = existing.some((r) => (r.market_cap ?? 0) > 0);
    if (hasOfficialCap) {
      console.log(
        `[Holiday / Stale Feed] Feed still shows ${res.businessDate} (today in Kathmandu is ${todayNpt}) and data/${res.businessDate}.csv is already complete. Skipping.`
      );
      return;
    }
  }

  let finalRows = res.rows;
  if (store.hasDate(res.businessDate)) {
    const existingMap = new Map(
      store.getDayPrices(res.businessDate, false).map((r) => [r.symbol, r])
    );
    finalRows = res.rows.map((r) => {
      const prev = existingMap.get(r.symbol);
      if (!prev) return r;
      return {
        ...r,
        conf: r.conf ?? prev.conf,
        d120: r.d120 ?? prev.d120,
        d180: r.d180 ?? prev.d180,
        market_cap: r.market_cap ?? prev.market_cap ?? null,
      };
    });
  }

  const saved = store.saveDayRows(res.businessDate, finalRows);
  saveTodayPriceArchive(dataDir, {
    businessDate: res.businessDate,
    fetchedAt: res.fetchedAt,
    source: res.source,
    sourceUrl: res.sourceUrl,
    marketStatus: res.marketStatus,
    totalMarketCapNpr: res.totalMarketCapNpr,
    rowCount: finalRows.length,
    rows: finalRows,
    rawRows: res.rawRows,
  });
  saveDistilledMarketCapSnapshot(dataDir, {
    date: res.businessDate,
    collectedAt: res.fetchedAt,
    source: res.source,
    sourceUrl: res.sourceUrl,
    rows: finalRows,
  });

  console.log(
    `Saved ${saved} rows (${res.source}) to data/${res.businessDate}.csv + archived today-price & market-cap-latest.json`
  );
  if (res.warnings.length > 0) {
    console.warn('Warnings:', res.warnings.join(' | '));
  }
}

main().catch((err) => {
  console.error('Closing price pull failed:', err);
  process.exit(1);
});
