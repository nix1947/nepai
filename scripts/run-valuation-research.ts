import path from 'path';
import { fileURLToPath } from 'url';
import { FundamentalVault } from '../server/fundamental/fundamentalVault.ts';
import { MarketStore } from '../server/marketStore.ts';
import { KnowledgeBaseManager } from '../server/valuation/knowledgeBase.ts';
import {
  PostFyResearchMonitor,
  runInitialCompanyResearch,
} from '../server/valuation/reportPipeline.ts';
import { closeAllAppDbs } from '../server/db/bootstrap.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.NEPSE_DATA
  ? path.resolve(process.env.NEPSE_DATA)
  : path.resolve(PROJECT_ROOT, 'data');

async function main() {
  const args = process.argv.slice(2);
  const mode = args.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'monitor';
  const symbolArg = args.find((a) => a.startsWith('--symbol='))?.split('=')[1];
  const limitArg = Number(args.find((a) => a.startsWith('--limit='))?.split('=')[1] || '5');
  const seedTopArg = Number(args.find((a) => a.startsWith('--seed-top='))?.split('=')[1] || '30');
  const runGemini = args.includes('--gemini');
  const benchmarkFd = Number(process.env.VALUATION_BENCHMARK_FD_PCT || '6.5');

  try {
  const store = new MarketStore(DATA_DIR);
  const vault = new FundamentalVault(DATA_DIR);
  const kb = new KnowledgeBaseManager(PROJECT_ROOT);
  const monitor = new PostFyResearchMonitor(kb);

  if (mode === 'rebuild-index') {
    const res = kb.rebuildIndexes(store, vault, {
      seedTopN: Number.isFinite(seedTopArg) ? seedTopArg : 30,
      benchmarkFdRatePct: Number.isFinite(benchmarkFd) ? benchmarkFd : 6.5,
    });
    console.log(
      `[Valuation KB] Rebuilt index: ${res.companyCount} companies, ${res.screeningCount} screened, ${res.gemsCount} undervalued gems, ${res.valueTrapsCount} value-trap flags, ${res.reportCount} tracked reports.`
    );
    return;
  }

  if (mode === 'research' && symbolArg) {
    const ws = await runInitialCompanyResearch({
      symbol: symbolArg,
      store,
      vault,
      kb,
      benchmarkFdRatePct: Number.isFinite(benchmarkFd) ? benchmarkFd : 6.5,
    });
    console.log(
      `[Valuation Research] ${ws.symbol}: Verdict=${ws.intelligence.verdict}, OverallScore=${ws.scores.overallScore}, IntrinsicBase=${ws.valuation.intrinsicValueBase ?? 'N/A'}`
    );
    return;
  }

  const result = await monitor.runCycle({
    store,
    vault,
    symbols: symbolArg ? [symbolArg] : undefined,
    runGeminiForDue: runGemini,
    limit: Number.isFinite(limitArg) ? limitArg : 5,
    benchmarkFdRatePct: Number.isFinite(benchmarkFd) ? benchmarkFd : 6.5,
  });

  console.log(
    `[Post-FY Monitor] Active FY=${result.activeNepalFy} (${result.activeQuarter}) | Tracked=${result.summary.totalTracked}, UpToDate=${result.summary.upToDate}, AnnualDue=${result.summary.annualDue}, QuarterlyDue=${result.summary.quarterlyDue}`
  );
  for (const log of result.recentLogs.slice(0, 10)) {
    console.log(`  [${log.status.toUpperCase()}] ${log.symbol} - ${log.action}: ${log.message}`);
  }
  } finally {
    closeAllAppDbs();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
