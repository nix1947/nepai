import 'dotenv/config';
import path from 'path';
import { fileURLToPath } from 'url';
import { MarketStore } from '../server/marketStore.ts';
import { FundamentalVault } from '../server/fundamental/fundamentalVault.ts';
import { RegulatoryKnowledgeBase } from '../server/fundamental/regulatoryKnowledgeBase.ts';
import { CompanyIntelService } from '../server/fundamental/companyIntelService.ts';
import { Phase5ArchiveStore } from '../server/phase5/archiveStore.ts';
import { Phase5EntityResolver } from '../server/phase5/entityResolver.ts';
import { Phase5MultiSourceHarvester } from '../server/phase5/multiSourceHarvester.ts';
import { extractAndPersistCompanyKnowledgeFacts } from '../server/phase5/knowledgeExtractor.ts';
import { closeAllAppDbs } from '../server/db/bootstrap.ts';
import type { Phase5SourcePortal } from '../src/types/phase5.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = process.env.NEPSE_DATA ? path.resolve(process.env.NEPSE_DATA) : path.resolve(ROOT_DIR, 'data');

function parseArg(prefix: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`${prefix}=`));
  return hit ? hit.slice(prefix.length + 1).trim() : null;
}

async function main() {
  const modeRaw = (parseArg('--mode') || 'incremental') as 'backfill' | 'incremental' | 'targeted' | 'retry_failed';
  const mode = ['backfill', 'incremental', 'targeted', 'retry_failed'].includes(modeRaw) ? modeRaw : 'incremental';
  const sourcesArg = parseArg('--sources');
  const sources = sourcesArg
    ? (sourcesArg
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s): s is Phase5SourcePortal => ['sharesansar', 'merolagani', 'nepsealpha'].includes(s)))
    : (['sharesansar', 'merolagani', 'nepsealpha'] as Phase5SourcePortal[]);
  const symbolsArg = parseArg('--symbols');
  const symbols = symbolsArg
    ? symbolsArg
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    : undefined;
  const maxCompanies = Number(parseArg('--max-companies') || (mode === 'backfill' ? '20' : '8'));
  const maxPages = Number(parseArg('--max-pages') || (mode === 'backfill' ? '5' : '2'));
  const force = process.argv.includes('--force');
  const aiExtract = process.argv.includes('--ai-extract');

  const store = new MarketStore(DATA_DIR);
  const vault = new FundamentalVault(DATA_DIR);
  const kb = new RegulatoryKnowledgeBase(DATA_DIR);
  const companyIntel = new CompanyIntelService(DATA_DIR);
  const archive = new Phase5ArchiveStore(DATA_DIR);
  try {
  const resolver = new Phase5EntityResolver(archive);
  const harvester = new Phase5MultiSourceHarvester(archive, resolver);

  const run = await harvester.runHarvest({
    store,
    vault,
    kb,
    companyIntel,
    options: {
      mode,
      trigger: 'cli',
      sources,
      symbols,
      maxCompanies: Number.isFinite(maxCompanies) ? maxCompanies : 10,
      maxPagesPerSection: Number.isFinite(maxPages) ? maxPages : 2,
      force,
    },
  });

  if (aiExtract) {
    const targetSyms = symbols || archive.getAllCompanies().slice(0, 8).map((c) => c.symbol);
    for (const sym of targetSyms) {
      await extractAndPersistCompanyKnowledgeFacts({
        archive,
        symbol: sym,
        companyName: sym,
        useAi: true,
      });
    }
  }

  console.log(JSON.stringify({ run, totals: archive.getDashboardCounts(), sourceHealth: archive.getSourceHealth() }, null, 2));
  } finally {
    archive.close();
    closeAllAppDbs();
  }
}

main().catch((err) => {
  console.error('Phase 5 archive CLI error:', err);
  process.exit(1);
});
