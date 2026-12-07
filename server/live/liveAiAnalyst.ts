import { GoogleGenAI, Type } from '@google/genai';
import type {
  LiveAiAnalystResponse,
  LiveDailyMarketReport,
  LiveTerminalSnapshot,
  LiveTradeSetupCard,
  PaperTradingState,
  SetupAccuracySummary,
} from '../../src/types/liveMarket.ts';

export interface LiveAiDecisionContext {
  setups?: LiveTradeSetupCard[];
  setupAccuracy?: SetupAccuracySummary;
  paperState?: PaperTradingState;
  focusSymbol?: string;
}

const PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const TERTIARY_MODEL = 'gemini-2.5-flash';

function getAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to use the AI Market Analyst.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function buildCompactMarketBriefContext(
  snapshot: LiveTerminalSnapshot,
  decisionCtx?: LiveAiDecisionContext
): string {
  const { summary, stocks, sectorRotations } = snapshot;

  const fmtCr = (n: number) => `Rs ${(n / 1e7).toFixed(2)} Cr`;
  const summarizeStock = (s: (typeof stocks)[number]) =>
    `${s.symbol} (${s.sector}): LTP Rs ${s.ltp.toFixed(1)}, Δ ${
      s.changePct >= 0 ? '+' : ''
    }${s.changePct.toFixed(2)}%, Vol ${s.volume.toLocaleString()}, Turn ${fmtCr(
      s.turnover
    )}, RVOL ${s.rvol.toFixed(2)}x, RTO ${s.rto.toFixed(2)}x, Opp ${s.compositeOpportunityScore.toFixed(
      0
    )}/100, Anomaly ${s.anomalyScore.toFixed(0)}/100, Breakout=${s.breakoutWatch.stage}, Div=${
      s.divergenceType
    }, RankΔ=${s.ranks.opportunityDelta >= 0 ? '+' : ''}${s.ranks.opportunityDelta}${
      s.primarySignal ? `, Signal="${s.primarySignal}"` : ''
    }`;

  const top10Turn = [...stocks]
    .sort((a, b) => b.turnover - a.turnover)
    .slice(0, 10)
    .reduce((acc, s) => acc + s.turnover, 0);
  const top10ConcentrationPct =
    summary.totalTurnover > 0 ? ((top10Turn / summary.totalTurnover) * 100).toFixed(1) : '0';

  const topOpp = [...stocks]
    .filter((s) => s.turnover >= 500_000)
    .sort((a, b) => b.compositeOpportunityScore - a.compositeOpportunityScore)
    .slice(0, 8);

  const topAnomaly = [...stocks]
    .filter((s) => s.turnover >= 500_000)
    .sort((a, b) => b.anomalyScore - a.anomalyScore)
    .slice(0, 8);

  const topTurn = [...stocks]
    .sort((a, b) => b.turnover - a.turnover)
    .slice(0, 8);

  const topBreakouts = [...stocks]
    .filter((s) => s.breakoutWatch.stage !== 'None')
    .sort((a, b) => b.compositeOpportunityScore - a.compositeOpportunityScore)
    .slice(0, 6);

  const topDivergences = [...stocks]
    .filter((s) => s.divergenceType !== 'None')
    .sort((a, b) => b.rvol - a.rvol)
    .slice(0, 6);

  const topRankClimbers = [...stocks]
    .filter((s) => s.turnover >= 500_000 && s.ranks.opportunityDelta !== 0)
    .sort((a, b) => b.ranks.opportunityDelta - a.ranks.opportunityDelta)
    .slice(0, 6);

  const sectorLines = sectorRotations.slice(0, 11).map(
    (sec) =>
      `${sec.sector}: Turn ${fmtCr(sec.turnover)} (${sec.currentSharePct.toFixed(1)}% share, 5D Δ ${
        sec.shareDelta5dPct >= 0 ? '+' : ''
      }${sec.shareDelta5dPct.toFixed(1)}pp), Phase="${sec.rotationPhase}", avg Δ ${
        sec.avgChangePct >= 0 ? '+' : ''
      }${sec.avgChangePct.toFixed(2)}%${
        sec.indexChangePct !== null
          ? `, idx ${sec.indexChangePct >= 0 ? '+' : ''}${sec.indexChangePct.toFixed(2)}%`
          : ''
      }`
  );

  const setups = decisionCtx?.setups ?? [];
  const focusUpper = decisionCtx?.focusSymbol?.trim().toUpperCase();
  const focusSetup = focusUpper ? setups.find((c) => c.symbol === focusUpper) : null;
  const topSetups = [
    ...(focusSetup ? [focusSetup] : []),
    ...setups.filter((c) => c.symbol !== focusUpper).slice(0, 10),
  ];

  const setupLines = topSetups.map((c) => {
    const pendingConds = c.confirmationConditions
      .filter((x) => !x.met)
      .map((x) => x.label);
    return `${c.symbol} [${c.confirmationTier} · ${c.direction} · ${c.signalType}]: Conf=${c.confidenceScore}/100, LTP Rs ${c.ltp.toFixed(1)} (${c.changePct >= 0 ? '+' : ''}${c.changePct.toFixed(2)}%), Entry Rs ${c.entryZone.min.toFixed(1)}–${c.entryZone.max.toFixed(1)}, Stop Rs ${c.stopLoss.toFixed(1)}, Invalid Rs ${c.invalidationLevel.toFixed(1)}, T1/T2 Rs ${c.targets.slice(0, 2).map((t) => t.toFixed(1)).join('/')}, Net R:R=${c.netAfterCostRr !== null ? `1:${c.netAfterCostRr.toFixed(2)}` : 'N/A'}, RVOL ${c.rvol.toFixed(2)}x, RSI ${c.indicators.rsi14 ?? 'N/A'}, MACD=${c.indicators.macdRegime}, RS=${c.indicators.rsVsNepsePct !== null ? `${c.indicators.rsVsNepsePct >= 0 ? '+' : ''}${c.indicators.rsVsNepsePct.toFixed(1)}%` : 'N/A'}, Unmet=[${pendingConds.join('; ') || 'All Core Met'}], Risks=[${c.riskFlags.slice(0, 2).join('; ') || 'Standard'}]`;
  });

  const acc = decisionCtx?.setupAccuracy;
  const accLine = acc
    ? `Live Tracked Setups: ${acc.totalTracked} tracked, ${acc.resolvedCount} resolved, Win Rate ${acc.winRatePct.toFixed(1)}%, Avg Net Return ${acc.avgNetReturnPct >= 0 ? '+' : ''}${acc.avgNetReturnPct.toFixed(2)}%`
    : 'Setup accuracy ledger empty yet.';

  const paper = decisionCtx?.paperState;
  const paperLine = paper
    ? `Paper Portfolio: Equity Rs ${Math.round(paper.metrics.totalEquityNpr).toLocaleString()}, Exposure ${paper.metrics.totalExposurePct.toFixed(1)}% (Limit ${paper.riskConfig.maxTotalExposurePct}%), Open=${paper.openPositions.length}, Closed=${paper.metrics.totalClosedTrades} (Win ${paper.metrics.winRatePct.toFixed(1)}%)`
    : '';

  return [
    `SNAPSHOT METADATA:`,
    `- Trading Date: ${summary.tradingDate} | Observed At: ${summary.observedAt} | NEPSE AsOf: ${summary.nepseAsOf || 'N/A'}`,
    `- Market Status: ${summary.marketStatus} | Data Mode: ${summary.dataMode} | Source: ${summary.sourceName}`,
    `- Normalization: ${summary.baselineWindowLabel} (Horizon: ${summary.baselineHorizon.toUpperCase()})`,
    `- NEPSE Index: ${summary.nepseIndex ? `${summary.nepseIndex.currentValue.toFixed(2)} (${summary.nepseIndex.perChange >= 0 ? '+' : ''}${summary.nepseIndex.perChange.toFixed(2)}%)` : 'Unavailable'}`,
    `- Sensitive Index: ${summary.sensitiveIndex ? `${summary.sensitiveIndex.currentValue.toFixed(2)} (${summary.sensitiveIndex.perChange >= 0 ? '+' : ''}${summary.sensitiveIndex.perChange.toFixed(2)}%)` : 'Unavailable'}`,
    `- Breadth: ${summary.advancers} Advancers, ${summary.decliners} Decliners, ${summary.unchanged} Unchanged (A/D Ratio ${summary.adRatio.toFixed(2)})`,
    `- Market Totals: Turnover ${fmtCr(summary.totalTurnover)}, Top-10 Concentration ${top10ConcentrationPct}%, Volume ${summary.totalVolume.toLocaleString()} shares, Transactions ${summary.totalTransactions.toLocaleString()}`,
    `- Pressure Estimate: ${summary.buyingPressurePct.toFixed(1)}% Buying-tilted turnover vs ${summary.sellingPressurePct.toFixed(1)}% Selling-tilted turnover`,
    `- Sentiment: ${summary.sentimentLabel} (${summary.sentimentScore.toFixed(0)}/100)`,
    `- 5-Min Shift: ${summary.fiveMinuteShiftSummary}`,
    `- ${accLine}`,
    ...(paperLine ? [`- ${paperLine}`] : []),
    ``,
    `RANKED TRADE SETUPS & EXIT WARNINGS (WITH AFTER-COST R:R):`,
    ...(setupLines.length > 0 ? setupLines : ['No trade setups active on current filters.']),
    ``,
    `SECTOR ROTATION & FLOWS:`,
    ...sectorLines,
    ``,
    `TOP MARKET OPPORTUNITY SCORES:`,
    ...topOpp.map(summarizeStock),
    ``,
    `TOP ANOMALY / UNUSUAL STOCKS:`,
    ...topAnomaly.map(summarizeStock),
    ``,
    `TOP TURNOVER LEADERS:`,
    ...topTurn.map(summarizeStock),
    ``,
    `BREAKOUT WATCHLIST:`,
    ...(topBreakouts.length > 0 ? topBreakouts.map(summarizeStock) : ['None active']),
    ``,
    `VOLUME DIVERGENCES:`,
    ...(topDivergences.length > 0 ? topDivergences.map(summarizeStock) : ['None active']),
    ``,
    `BIGGEST OPPORTUNITY RANK CLIMBERS:`,
    ...(topRankClimbers.length > 0 ? topRankClimbers.map(summarizeStock) : ['None recorded yet']),
  ].join('\n');
}

export async function askLiveAiMarketAnalyst(
  snapshot: LiveTerminalSnapshot,
  question: string,
  decisionCtx?: LiveAiDecisionContext
): Promise<LiveAiAnalystResponse> {
  const cleanQ = question.trim().slice(0, 600);
  if (!cleanQ) {
    throw new Error('Provide a market question for the AI Analyst.');
  }

  const ai = getAiClient();
  const contextText = buildCompactMarketBriefContext(snapshot, decisionCtx);

  const systemInstruction = `You are the NEPSE Quantum AI Trading Decision Copilot embedded inside a live Nepal Stock Exchange surveillance and risk-management terminal.
Strict Evidence, Execution & Epistemic Rules:
1. Answer concisely in structured prose/bullets using ONLY the supplied snapshot, technical indicators, setup cards, after-cost R:R, and historical baseline context.
2. When discussing trade opportunities, explicitly cover: (a) which stocks currently have the strongest setups and their tier (Confirmed vs Early Warning vs Speculative vs Exit Warning), (b) why they qualify (RVOL, RTO, VWAP, RSI, MACD, RS, S/R), (c) what confirmation is still required before risking capital, and (d) exact invalidation/stop-loss levels and NEPSE execution risks (circuit proximity, Amihud thin liquidity, brokerage/CGT impact, T+2 long-only rule).
3. Cite exact ticker symbols, exact prices, and explicitly note the observation timestamp (${snapshot.summary.observedAt}) and data mode (${snapshot.summary.dataMode}).
4. Never invent news, broker identities, or Level-2 order-book depth not present in the context.
5. Prioritize capital preservation. Never promise guaranteed profits; frame all insights as disciplined decision support.`;

  const prompt = `CURRENT NEPSE SURVEILLANCE & TRADE SETUP DATA:\n${contextText}\n\nTRADER QUESTION:\n${cleanQ}`;

  let lastErr: unknown = null;
  for (const model of [PRIMARY_MODEL, FALLBACK_MODEL, TERTIARY_MODEL]) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction,
        },
      });
      const text = (response.text || '').trim();
      if (!text) {
        throw new Error(`Model ${model} returned an empty response.`);
      }

      const knownSymbols = new Set(snapshot.stocks.map((s) => s.symbol));
      const mentioned = Array.from(
        new Set(
          (text.match(/\b[A-Z0-9]{2,12}\b/g) || []).filter((tok) => knownSymbols.has(tok))
        )
      ).slice(0, 12);

      const caveats: string[] = [];
      if (snapshot.summary.dataMode !== 'LIVE') {
        caveats.push(`Current feed mode is ${snapshot.summary.dataMode} (not active live market hours).`);
      }
      if (snapshot.pulses.length < 3) {
        caveats.push(
          'Intraday 5-minute tick history has fewer than 3 snapshots in this session, so multi-minute acceleration reflects session-level baseline ratios.'
        );
      }
      caveats.push('NEPSE retail trading is long-only (T+2 settlement); bearish setups represent exit/take-profit warnings.');

      return {
        answer: text,
        question: cleanQ,
        observedAt: snapshot.summary.observedAt,
        dataMode: snapshot.summary.dataMode,
        model,
        referencedSymbols: mentioned,
        caveats,
      };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
        throw new Error('Gemini API key authentication failed. Verify GEMINI_API_KEY in Settings > Secrets.');
      }
    }
  }

  const msg = lastErr instanceof Error ? lastErr.message : 'AI Market Analyst request failed';
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    throw new Error(
      'Gemini API quota exceeded (429). Please retry in a moment or select a billing-enabled key in Settings > Secrets.'
    );
  }
  if (msg.includes('UNAVAILABLE') || msg.includes('503')) {
    throw new Error(
      'Gemini AI service is temporarily experiencing high demand (503). Please retry in a moment.'
    );
  }
  throw new Error(msg.slice(0, 260));
}

export async function generateLiveDailyMarketReport(
  snapshot: LiveTerminalSnapshot,
  decisionCtx?: LiveAiDecisionContext
): Promise<LiveDailyMarketReport> {
  const ai = getAiClient();
  const contextText = buildCompactMarketBriefContext(snapshot, decisionCtx);

  const systemInstruction = `You are an institutional NEPSE quantitative strategist generating a structured Daily Market & Trade Decision Report from real exchange snapshot telemetry.
Strict Rules:
1. Ground every single claim, number, percentage, setup tier, and ticker in the supplied NEPSE surveillance brief.
2. Cover: (a) Market Regime, Breadth & Turnover Concentration, (b) Sector Rotation Flows, (c) Confirmed vs Early-Warning Trade Setups (with entry/stop/net R:R & pending confirmations), (d) Reversal / Exit Warnings & Liquidity/Circuit Risks.
3. Never invent broker IDs, Level-2 depth, news events, or guaranteed forecasts.`;

  const prompt = `Generate a concise, high-signal institutional NEPSE Daily Market Report from this snapshot:\n\n${contextText}`;

  let lastErr: unknown = null;
  for (const model of [PRIMARY_MODEL, FALLBACK_MODEL, TERTIARY_MODEL]) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              headline: { type: Type.STRING, description: 'Concise 1-sentence market headline.' },
              regimeSummary: {
                type: Type.STRING,
                description: '2-3 sentence summary of index, breadth, and turnover concentration.',
              },
              sections: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    body: { type: Type.STRING },
                  },
                },
              },
              leadingStocks: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Up to 8 ticker symbols highlighted in the report.',
              },
            },
          },
        },
      });

      const rawText = (response.text || '').trim();
      if (!rawText) throw new Error(`Model ${model} returned an empty report.`);
      const parsed = JSON.parse(rawText) as {
        headline?: string;
        regimeSummary?: string;
        sections?: Array<{ title?: string; body?: string }>;
        leadingStocks?: string[];
      };

      const knownSymbols = new Set(snapshot.stocks.map((s) => s.symbol));
      const leadingStocks = (parsed.leadingStocks || [])
        .map((s) => String(s).trim().toUpperCase())
        .filter((s) => knownSymbols.has(s))
        .slice(0, 8);

      const caveats: string[] = [];
      if (snapshot.summary.dataMode !== 'LIVE') {
        caveats.push(`Report generated from ${snapshot.summary.dataMode} session data (${snapshot.summary.tradingDate}).`);
      }
      caveats.push('Quantitative surveillance summary for research only; not investment advice.');

      return {
        generatedAt: new Date().toISOString(),
        tradingDate: snapshot.summary.tradingDate,
        observedAt: snapshot.summary.observedAt,
        dataMode: snapshot.summary.dataMode,
        model,
        headline: parsed.headline || `NEPSE Market Intelligence Brief (${snapshot.summary.tradingDate})`,
        regimeSummary: parsed.regimeSummary || snapshot.summary.sentimentExplanation,
        sections: (parsed.sections || [])
          .filter((sec) => sec?.title && sec?.body)
          .map((sec) => ({ title: String(sec.title), body: String(sec.body) })),
        leadingStocks,
        caveats,
      };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
        throw new Error('Gemini API key authentication failed. Verify GEMINI_API_KEY in Settings > Secrets.');
      }
    }
  }

  const msg = lastErr instanceof Error ? lastErr.message : 'Daily Market Report generation failed';
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    throw new Error('Gemini API quota exceeded (429). Please retry shortly.');
  }
  throw new Error(msg.slice(0, 260));
}
