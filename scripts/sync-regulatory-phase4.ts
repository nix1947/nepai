import path from 'path';
import { FundamentalVault } from '../server/fundamental/fundamentalVault.ts';
import { RegulatoryKnowledgeBase } from '../server/fundamental/regulatoryKnowledgeBase.ts';
import { MarketStore } from '../server/marketStore.ts';
import { distillDocumentWithGemini } from '../server/regulatory/regulatoryDistillerAndScorer.ts';
import { RegulatoryIntelligenceService } from '../server/regulatory/regulatoryIntelligenceService.ts';
import { closeAllAppDbs } from '../server/db/bootstrap.ts';

async function main() {
  const projectRoot = process.cwd();
  const dataDir = path.join(projectRoot, 'data');
  const useAi = !process.argv.includes('--ai=false') && Boolean((process.env.GEMINI_API_KEY || '').trim());

  try {
  const store = new MarketStore(dataDir);

  const vault = new FundamentalVault(dataDir);
  vault.initIfNeeded();

  const kb = new RegulatoryKnowledgeBase(dataDir);
  kb.initIfNeeded();

  const regService = new RegulatoryIntelligenceService(projectRoot);
  const cache = regService.syncDistilledIndex({
    store,
    vault,
    kb,
    syncToKb: true,
  });

  let aiUpgraded = 0;
  if (useAi) {
    // Distill top non-AI documents with Gemini 4 Hydrogen incrementally
    const targets = cache.documents.filter((d) => !d.aiDistilled && d.scores.marketImpactScore >= 40).slice(0, 12);
    for (const doc of targets) {
      const updated = await distillDocumentWithGemini(doc);
      if (updated.aiDistilled) {
        const idx = cache.documents.findIndex((x) => x.docId === doc.docId);
        if (idx >= 0) cache.documents[idx] = updated;
        aiUpgraded++;
      }
    }
    if (aiUpgraded > 0) {
      regService.syncDistilledIndex({ store, vault, kb, syncToKb: true });
    }
  }

  const overview = regService.getOverview(store, vault, kb);
  console.log(
    JSON.stringify(
      {
        syncedAt: new Date().toISOString(),
        totalDocuments: overview.totalDocuments,
        bySource: overview.bySource,
        highRiskCount: overview.highRiskCount,
        highOpportunityCount: overview.highOpportunityCount,
        upcomingDeadlinesCount: overview.upcomingDeadlinesCount,
        opportunitiesCount: overview.opportunities.length,
        eventImpactsCount: overview.eventImpacts.length,
        aiUpgraded,
      },
      null,
      2
    )
  );
  } finally {
    closeAllAppDbs();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
