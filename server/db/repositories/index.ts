import type { SqliteDatabase } from '../sqliteAdapter.ts';
import { CacheSchedulerRepository } from './cacheSchedulerRepository.ts';
import { FloorSheetRepository } from './floorSheetRepository.ts';
import { FundamentalsRepository } from './fundamentalsRepository.ts';
import { KnowledgeValuationRepository } from './knowledgeValuationRepository.ts';
import { LiveTradingRepository } from './liveTradingRepository.ts';
import { MarketRepository } from './marketRepository.ts';

export { CacheSchedulerRepository } from './cacheSchedulerRepository.ts';
export { FloorSheetRepository } from './floorSheetRepository.ts';
export { FundamentalsRepository } from './fundamentalsRepository.ts';
export { KnowledgeValuationRepository } from './knowledgeValuationRepository.ts';
export { LiveTradingRepository } from './liveTradingRepository.ts';
export { MarketRepository } from './marketRepository.ts';

export interface AppRepositories {
  market: MarketRepository;
  floorSheet: FloorSheetRepository;
  fundamentals: FundamentalsRepository;
  knowledgeValuation: KnowledgeValuationRepository;
  liveTrading: LiveTradingRepository;
  cacheScheduler: CacheSchedulerRepository;
}

export function createRepositories(db: SqliteDatabase): AppRepositories {
  return {
    market: new MarketRepository(db),
    floorSheet: new FloorSheetRepository(db),
    fundamentals: new FundamentalsRepository(db),
    knowledgeValuation: new KnowledgeValuationRepository(db),
    liveTrading: new LiveTradingRepository(db),
    cacheScheduler: new CacheSchedulerRepository(db),
  };
}
