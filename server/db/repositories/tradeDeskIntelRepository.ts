import type { LiveDailyMarketReport } from '../../../src/types/liveMarket.ts';
import {
  RECOMMENDATION_TABS,
  type ApprovalQueueItem,
  type DataFreshnessStatus,
  type LiveRecommendationItem,
  type PaperPortfolioProfile,
  type PaperPortfolioProfileId,
  type PortfolioAuditEntry,
  type RecommendationTabId,
  type SignalEffectivenessSummary,
} from '../../../src/types/tradeDeskIntel.ts';
import type { SqliteDatabase } from '../sqliteAdapter.ts';

export const DEFAULT_PORTFOLIO_PROFILES: PaperPortfolioProfile[] = [
  {
    accountId: 'auto_signal',
    displayName: 'Auto-Signal Portfolio',
    strategyFocus: 'Consolidated Top Score (>= 72)',
    description: 'Automatically paper-executes highest-ranked consolidated signals meeting liquidity & net R:R rules.',
    autoExecute: true,
    requireApproval: false,
    targetTabs: ['top_picks', 'confirmed_breakouts'],
  },
  {
    accountId: 'manual_approval',
    displayName: 'Manual-Approval Desk',
    strategyFocus: 'Trader Queue Review',
    description: 'Stages qualified trade plans into the Pending Approval Queue for manual one-click Approve or Reject.',
    autoExecute: false,
    requireApproval: true,
    targetTabs: ['top_picks', 'breakout_candidates', 'pullback_opportunities'],
  },
  {
    accountId: 'breakout_strategy',
    displayName: 'Breakout Portfolio',
    strategyFocus: 'Confirmed & Coil Breakouts',
    description: 'Targets resistance breakouts backed by RVOL expansion, closing strength, and ATR contraction.',
    autoExecute: false,
    requireApproval: true,
    targetTabs: ['confirmed_breakouts', 'consolidation_breakouts', 'breakout_candidates'],
  },
  {
    accountId: 'floorsheet_accum',
    displayName: 'Floorsheet Accumulation',
    strategyFocus: 'Broker Net Buying & Absorption',
    description: 'Tracks repeated buyer broker concentration and stealth institutional accumulation before wide moves.',
    autoExecute: false,
    requireApproval: true,
    targetTabs: ['early_accumulation', 'floorsheet_intelligence'],
  },
  {
    accountId: 'momentum_strategy',
    displayName: 'Momentum Leaders',
    strategyFocus: 'RS Outperformers & ADX Trend',
    description: 'Concentrates on highest Relative Strength leaders outperforming NEPSE with strong ADX & EMA stacks.',
    autoExecute: false,
    requireApproval: true,
    targetTabs: ['momentum_leaders', 'volume_surge'],
  },
  {
    accountId: 'fundamental_growth',
    displayName: 'Fundamental Value & Growth',
    strategyFocus: 'Margin of Safety & Earnings',
    description: 'Focuses on undervalued companies with strong ROE, clean governance, and positive quarterly catalysts.',
    autoExecute: false,
    requireApproval: true,
    targetTabs: ['fundamentally_strong', 'pullback_opportunities'],
  },
  {
    accountId: 'experimental',
    displayName: 'Experimental Lab',
    strategyFocus: 'Volume Dry-Up & Pattern Experiments',
    description: 'Sandbox paper ledger for testing experimental dry-up coils, pullbacks, and custom strategies.',
    autoExecute: false,
    requireApproval: true,
    targetTabs: ['early_accumulation', 'pullback_opportunities', 'consolidation_breakouts'],
  },
  {
    accountId: 'default',
    displayName: 'Classic Paper Account',
    strategyFocus: 'General Paper Execution',
    description: 'Original unified NEPSE paper trading account preserved for full backwards compatibility.',
    autoExecute: false,
    requireApproval: true,
    targetTabs: ['top_picks'],
  },
];

export class TradeDeskIntelRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
    this.ensurePortfolioProfiles();
  }

  public ensurePortfolioProfiles(): void {
    if (this.db.isReadOnly()) return;
    const now = new Date().toISOString();
    this.db.transaction(() => {
      for (const p of DEFAULT_PORTFOLIO_PROFILES) {
        this.db.run(
          `INSERT INTO paper_portfolio_profiles (
             account_id, display_name, strategy_focus, description,
             auto_execute, require_approval, target_tabs_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id) DO NOTHING`,
          [
            p.accountId,
            p.displayName,
            p.strategyFocus,
            p.description,
            p.autoExecute ? 1 : 0,
            p.requireApproval ? 1 : 0,
            JSON.stringify(p.targetTabs),
            now,
            now,
          ]
        );
      }
    });
  }

  public listPortfolioProfiles(): PaperPortfolioProfile[] {
    this.ensurePortfolioProfiles();
    const rows = this.db.query<{
      account_id: PaperPortfolioProfileId;
      display_name: string;
      strategy_focus: string;
      description: string;
      auto_execute: number;
      require_approval: number;
      target_tabs_json: string;
    }>('SELECT * FROM paper_portfolio_profiles ORDER BY CASE account_id WHEN \'default\' THEN 99 ELSE 1 END, account_id ASC');

    return rows.map((r) => {
      let tabs: RecommendationTabId[] = [];
      try {
        const parsed = JSON.parse(r.target_tabs_json);
        if (Array.isArray(parsed)) tabs = parsed;
      } catch {
        tabs = [];
      }
      return {
        accountId: r.account_id,
        displayName: r.display_name,
        strategyFocus: r.strategy_focus,
        description: r.description,
        autoExecute: Boolean(r.auto_execute),
        requireApproval: Boolean(r.require_approval),
        targetTabs: tabs,
      };
    });
  }

  public updatePortfolioProfileSettings(
    accountId: PaperPortfolioProfileId,
    patch: { autoExecute?: boolean; requireApproval?: boolean }
  ): PaperPortfolioProfile | null {
    this.ensurePortfolioProfiles();
    const existing = this.listPortfolioProfiles().find((p) => p.accountId === accountId);
    if (!existing) return null;
    const autoExec = patch.autoExecute ?? existing.autoExecute;
    const reqAppr = patch.requireApproval ?? existing.requireApproval;
    this.db.run(
      `UPDATE paper_portfolio_profiles
       SET auto_execute = ?, require_approval = ?, updated_at = ?
       WHERE account_id = ?`,
      [autoExec ? 1 : 0, reqAppr ? 1 : 0, new Date().toISOString(), accountId]
    );
    return { ...existing, autoExecute: autoExec, requireApproval: reqAppr };
  }

  public logRecommendationSnapshots(
    tradingDate: string,
    observedAt: string,
    dataFreshness: DataFreshnessStatus,
    tabs: Record<RecommendationTabId, LiveRecommendationItem[]>
  ): void {
    if (!tradingDate) return;
    this.db.transaction(() => {
      for (const tabMeta of RECOMMENDATION_TABS) {
        if (tabMeta.id === 'high_risk_avoid') continue; // Do not log avoid warnings as buy picks
        const list = (tabs[tabMeta.id] || []).slice(0, 12);
        for (const item of list) {
          const snapId = `sig_${tradingDate}_${tabMeta.id}_${item.symbol}`;
          this.db.run(
            `INSERT INTO recommendation_signal_snapshots (
               id, trading_date, observed_at, data_freshness, tab_id, symbol, sector,
               entry_price, stop_loss, target_1, target_2, consolidated_score,
               breakout_stage, action_status, payload_json
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
             ON CONFLICT(trading_date, tab_id, symbol) DO UPDATE SET
               observed_at = excluded.observed_at,
               data_freshness = excluded.data_freshness,
               entry_price = excluded.entry_price,
               stop_loss = excluded.stop_loss,
               target_1 = excluded.target_1,
               target_2 = excluded.target_2,
               consolidated_score = excluded.consolidated_score,
               breakout_stage = excluded.breakout_stage,
               payload_json = excluded.payload_json`,
            [
              snapId,
              tradingDate,
              observedAt,
              dataFreshness,
              tabMeta.id,
              item.symbol,
              item.sector,
              item.tradePlan.idealEntry,
              item.tradePlan.stopLoss,
              item.tradePlan.target1,
              item.tradePlan.target2,
              item.scores.consolidatedOpportunityScore,
              item.breakoutClassification,
              JSON.stringify({
                ltp: item.ltp,
                rvol20: item.rvol20,
                netRr: item.tradePlan.netAfterCostRr,
                explanation: item.explanation,
              }),
            ]
          );
        }
      }
    });
  }

  public markSignalsActionBySymbol(
    symbol: string,
    tradingDate: string,
    actionStatus: 'APPROVED' | 'AUTO_TRADED' | 'REJECTED' | 'SKIPPED',
    portfolioAccountId: string
  ): void {
    const cleanSym = symbol.trim().toUpperCase();
    this.db.run(
      `UPDATE recommendation_signal_snapshots
       SET action_status = ?, portfolio_account_id = ?
       WHERE symbol = ? AND trading_date = ? AND action_status = 'PENDING'`,
      [actionStatus, portfolioAccountId, cleanSym, tradingDate]
    );
  }

  public resolveOpenSignalsAgainstQuotes(
    latestDate: string,
    quoteBySymbol: Map<string, { close: number; high: number; low: number }>
  ): number {
    if (!latestDate || quoteBySymbol.size === 0) return 0;
    const openRows = this.db.query<{
      id: string;
      trading_date: string;
      symbol: string;
      entry_price: number;
      stop_loss: number;
      target_1: number;
    }>(
      `SELECT id, trading_date, symbol, entry_price, stop_loss, target_1
       FROM recommendation_signal_snapshots
       WHERE outcome_status = 'OPEN' AND trading_date < ?
       LIMIT 500`,
      [latestDate]
    );
    if (openRows.length === 0) return 0;

    let resolved = 0;
    this.db.transaction(() => {
      for (const row of openRows) {
        const q = quoteBySymbol.get(row.symbol);
        if (!q || row.entry_price <= 0) continue;
        let outcome: 'WIN' | 'LOSS' | null = null;
        let exitPx = q.close;
        if (q.low > 0 && q.low <= row.stop_loss) {
          outcome = 'LOSS';
          exitPx = row.stop_loss;
        } else if (q.high >= row.target_1) {
          outcome = 'WIN';
          exitPx = row.target_1;
        } else {
          // Resolve signals older than 10 calendar days at current mark so ledger settles objectively
          const ageDays = Math.floor(
            (Date.parse(`${latestDate}T00:00:00Z`) - Date.parse(`${row.trading_date}T00:00:00Z`)) /
              86_400_000
          );
          if (ageDays >= 12) {
            outcome = q.close > row.entry_price * 1.008 ? 'WIN' : 'LOSS';
            exitPx = q.close;
          }
        }
        if (!outcome) continue;
        const rawRetPct = ((exitPx - row.entry_price) / row.entry_price) * 100 - 0.9; // approx round-trip cost drag
        this.db.run(
          `UPDATE recommendation_signal_snapshots
           SET outcome_status = ?, resolved_at = ?, resolved_price = ?, net_return_pct = ?
           WHERE id = ?`,
          [outcome, latestDate, exitPx, Math.round(rawRetPct * 100) / 100, row.id]
        );
        resolved += 1;
      }
    });
    return resolved;
  }

  public getSignalEffectivenessSummary(): SignalEffectivenessSummary {
    const counts = this.db.get<{
      total: number;
      pending: number;
      traded: number;
      rejected: number;
      resolved: number;
      wins: number;
      avg_ret: number | null;
    }>(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN action_status = 'PENDING' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN action_status IN ('APPROVED', 'AUTO_TRADED') THEN 1 ELSE 0 END) AS traded,
         SUM(CASE WHEN action_status IN ('REJECTED', 'SKIPPED') THEN 1 ELSE 0 END) AS rejected,
         SUM(CASE WHEN outcome_status IN ('WIN', 'LOSS') THEN 1 ELSE 0 END) AS resolved,
         SUM(CASE WHEN outcome_status = 'WIN' THEN 1 ELSE 0 END) AS wins,
         AVG(CASE WHEN outcome_status IN ('WIN', 'LOSS') THEN net_return_pct END) AS avg_ret
       FROM recommendation_signal_snapshots`
    );

    const total = Number(counts?.total ?? 0);
    const pending = Number(counts?.pending ?? 0);
    const traded = Number(counts?.traded ?? 0);
    const rejected = Number(counts?.rejected ?? 0);
    const resolved = Number(counts?.resolved ?? 0);
    const wins = Number(counts?.wins ?? 0);
    const minSampleForWinRate = 5;

    const validationStatus: SignalEffectivenessSummary['validationStatus'] =
      resolved < minSampleForWinRate
        ? 'insufficient_history'
        : resolved < 15
          ? 'early_sample'
          : 'validated';

    const winRatePct =
      resolved >= minSampleForWinRate && resolved > 0
        ? Math.round((wins / resolved) * 1000) / 10
        : null;
    const avgNetReturnPct =
      resolved >= minSampleForWinRate && counts?.avg_ret !== null && counts?.avg_ret !== undefined
        ? Math.round(Number(counts.avg_ret) * 100) / 100
        : null;

    const validationNote =
      validationStatus === 'insufficient_history'
        ? `${total} recommendation snapshots logged (${resolved} resolved so far). Win rate stays withheld until at least ${minSampleForWinRate} signals resolve across subsequent sessions.`
        : validationStatus === 'early_sample'
          ? `Early forward sample (${resolved} resolved signals). Treat win rate as preliminary until >= 15 resolved trades.`
          : `Validated across ${resolved} resolved recommendation signals tracked across subsequent NEPSE sessions.`;

    const byTabRows = this.db.query<{
      tab_id: RecommendationTabId;
      total: number;
      resolved: number;
      wins: number;
      avg_ret: number | null;
    }>(
      `SELECT
         tab_id,
         COUNT(*) AS total,
         SUM(CASE WHEN outcome_status IN ('WIN', 'LOSS') THEN 1 ELSE 0 END) AS resolved,
         SUM(CASE WHEN outcome_status = 'WIN' THEN 1 ELSE 0 END) AS wins,
         AVG(CASE WHEN outcome_status IN ('WIN', 'LOSS') THEN net_return_pct END) AS avg_ret
       FROM recommendation_signal_snapshots
       GROUP BY tab_id`
    );
    const tabMap = new Map(byTabRows.map((r) => [r.tab_id, r]));
    const byTab = RECOMMENDATION_TABS.filter((t) => t.id !== 'high_risk_avoid').map((t) => {
      const r = tabMap.get(t.id);
      const tResolved = Number(r?.resolved ?? 0);
      const tWins = Number(r?.wins ?? 0);
      return {
        tabId: t.id,
        label: t.label,
        totalLogged: Number(r?.total ?? 0),
        resolvedCount: tResolved,
        wins: tWins,
        winRatePct:
          tResolved >= minSampleForWinRate && tResolved > 0
            ? Math.round((tWins / tResolved) * 1000) / 10
            : null,
        avgNetReturnPct:
          tResolved >= minSampleForWinRate && r?.avg_ret !== null && r?.avg_ret !== undefined
            ? Math.round(Number(r.avg_ret) * 100) / 100
            : null,
      };
    });

    return {
      totalSnapshotsLogged: total,
      pendingCount: pending,
      approvedOrTradedCount: traded,
      rejectedOrSkippedCount: rejected,
      resolvedCount: resolved,
      minSampleForWinRate,
      winRatePct,
      avgNetReturnPct,
      validationStatus,
      validationNote,
      byTab,
    };
  }

  public enqueueApprovalItem(item: Omit<ApprovalQueueItem, 'id' | 'status' | 'createdAt' | 'decidedAt' | 'decisionNote'>): ApprovalQueueItem {
    // Avoid duplicate PENDING item for same account + symbol
    const existing = this.db.get<{ id: string }>(
      `SELECT id FROM paper_approval_queue WHERE account_id = ? AND symbol = ? AND status = 'PENDING' LIMIT 1`,
      [item.accountId, item.symbol.toUpperCase()]
    );
    const now = new Date().toISOString();
    const id = existing?.id ?? `pq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${item.symbol.toUpperCase()}`;
    if (existing) {
      this.db.run(
        `UPDATE paper_approval_queue
         SET shares = ?, entry_price = ?, stop_loss = ?, target_1 = ?, target_2 = ?,
             consolidated_score = ?, rationale = ?, tab_id = ?
         WHERE id = ?`,
        [
          item.shares,
          item.entryPrice,
          item.stopLoss,
          item.target1,
          item.target2,
          item.consolidatedScore,
          item.rationale,
          item.tabId,
          id,
        ]
      );
    } else {
      this.db.run(
        `INSERT INTO paper_approval_queue (
           id, account_id, symbol, company_name, sector, tab_id, signal_snapshot_id,
           shares, entry_price, stop_loss, target_1, target_2, consolidated_score,
           rationale, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`,
        [
          id,
          item.accountId,
          item.symbol.toUpperCase(),
          item.companyName,
          item.sector,
          item.tabId,
          item.signalSnapshotId,
          item.shares,
          item.entryPrice,
          item.stopLoss,
          item.target1,
          item.target2,
          item.consolidatedScore,
          item.rationale,
          now,
        ]
      );
    }
    return {
      ...item,
      id,
      symbol: item.symbol.toUpperCase(),
      status: 'PENDING',
      createdAt: now,
      decidedAt: null,
      decisionNote: null,
    };
  }

  public listApprovalQueue(accountId?: string, status: 'PENDING' | 'ALL' = 'PENDING'): ApprovalQueueItem[] {
    const clauses: string[] = [];
    const params: Array<string> = [];
    if (accountId && accountId !== 'ALL') {
      clauses.push('account_id = ?');
      params.push(accountId);
    }
    if (status === 'PENDING') {
      clauses.push(`status = 'PENDING'`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.query<{
      id: string;
      account_id: PaperPortfolioProfileId;
      symbol: string;
      company_name: string;
      sector: string;
      tab_id: RecommendationTabId;
      signal_snapshot_id: string | null;
      shares: number;
      entry_price: number;
      stop_loss: number;
      target_1: number;
      target_2: number;
      consolidated_score: number;
      rationale: string;
      status: ApprovalQueueItem['status'];
      created_at: string;
      decided_at: string | null;
      decision_note: string | null;
    }>(`SELECT * FROM paper_approval_queue ${where} ORDER BY created_at DESC LIMIT 120`, params);

    return rows.map((r) => ({
      id: r.id,
      accountId: r.account_id,
      symbol: r.symbol,
      companyName: r.company_name,
      sector: r.sector,
      tabId: r.tab_id,
      signalSnapshotId: r.signal_snapshot_id,
      shares: r.shares,
      entryPrice: r.entry_price,
      stopLoss: r.stop_loss,
      target1: r.target_1,
      target2: r.target_2,
      consolidatedScore: r.consolidated_score,
      rationale: r.rationale,
      status: r.status,
      createdAt: r.created_at,
      decidedAt: r.decided_at,
      decisionNote: r.decision_note,
    }));
  }

  public getApprovalItem(id: string): ApprovalQueueItem | null {
    const list = this.listApprovalQueue('ALL', 'ALL');
    return list.find((q) => q.id === id) ?? null;
  }

  public markApprovalDecision(
    id: string,
    status: 'APPROVED' | 'REJECTED',
    decisionNote?: string
  ): void {
    this.db.run(
      `UPDATE paper_approval_queue
       SET status = ?, decided_at = ?, decision_note = ?
       WHERE id = ?`,
      [status, new Date().toISOString(), decisionNote ?? null, id]
    );
  }

  public appendAuditLog(entry: {
    accountId: string;
    eventType: string;
    symbol?: string | null;
    summary: string;
    payload?: unknown;
  }): void {
    const id = `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    this.db.run(
      `INSERT INTO portfolio_audit_logs (id, account_id, event_type, symbol, summary, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        entry.accountId,
        entry.eventType,
        entry.symbol ? entry.symbol.toUpperCase() : null,
        entry.summary.slice(0, 400),
        entry.payload ? JSON.stringify(entry.payload) : null,
        new Date().toISOString(),
      ]
    );
  }

  public listAuditLogs(accountId?: string, limit = 60): PortfolioAuditEntry[] {
    const cleanLimit = Math.max(1, Math.min(200, Math.round(limit)));
    const rows =
      accountId && accountId !== 'ALL'
        ? this.db.query<{
            id: string;
            account_id: string;
            event_type: string;
            symbol: string | null;
            summary: string;
            created_at: string;
          }>(
            'SELECT id, account_id, event_type, symbol, summary, created_at FROM portfolio_audit_logs WHERE account_id = ? ORDER BY created_at DESC LIMIT ?',
            [accountId, cleanLimit]
          )
        : this.db.query<{
            id: string;
            account_id: string;
            event_type: string;
            symbol: string | null;
            summary: string;
            created_at: string;
          }>(
            'SELECT id, account_id, event_type, symbol, summary, created_at FROM portfolio_audit_logs ORDER BY created_at DESC LIMIT ?',
            [cleanLimit]
          );
    return rows.map((r) => ({
      id: r.id,
      accountId: r.account_id,
      eventType: r.event_type,
      symbol: r.symbol,
      summary: r.summary,
      createdAt: r.created_at,
    }));
  }

  public saveDailyAiBrief(report: LiveDailyMarketReport): void {
    const id = `ai_brief_${report.tradingDate}_${Date.now()}`;
    this.db.run(
      `INSERT INTO daily_ai_market_briefs (id, trading_date, observed_at, data_mode, model, headline, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        report.tradingDate,
        report.observedAt,
        report.dataMode,
        report.model,
        report.headline,
        JSON.stringify(report),
        report.generatedAt || new Date().toISOString(),
      ]
    );
  }

  public getLatestDailyAiBrief(): LiveDailyMarketReport | null {
    const row = this.db.get<{ payload_json: string }>(
      'SELECT payload_json FROM daily_ai_market_briefs ORDER BY created_at DESC LIMIT 1'
    );
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(row.payload_json) as LiveDailyMarketReport;
    } catch {
      return null;
    }
  }
}
