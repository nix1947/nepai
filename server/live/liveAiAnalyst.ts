import { GoogleGenAI, Type } from '@google/genai';
import type {
  LiveAiAnalystResponse,
  LiveDailyMarketReport,
  LiveTerminalSnapshot,
} from '../../src/types/liveMarket.ts';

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

function buildCompactMarketBriefContext(snapshot: LiveTerminalSnapshot): string {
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
  question: string
): Promise<LiveAiAnalystResponse> {
  const cleanQ = question.trim().slice(0, 600);
  if (!cleanQ) {
    throw new Error('Provide a market question for the AI Analyst.');
  }

  const ai = getAiClient();
  const contextText = buildCompactMarketBriefContext(snapshot);

  const systemInstruction = `You are the NEPSE Quantum Institutional Market Analyst embedded inside a live Nepal Stock Exchange surveillance terminal.
Strict Evidence & Epistemic Rules:
1. Answer concisely in structured plain prose/bullets using ONLY the supplied snapshot and historical baseline context.
2. Cite exact ticker symbols, exact prices/RVOL/RTO/turnover figures, and explicitly reference the observation timestamp (${snapshot.summary.observedAt}) and data mode (${snapshot.summary.dataMode}).
3. Never invent news, corporate announcements, broker identities, or Level-2 order book claims not present in the context.
4. Explicitly note uncertainty, market-closed status, or missing multi-minute deltas whenever applicable.
5. Frame insights strictly as quantitative analytical observations to investigate further—never guaranteed predictions or buy/sell financial advice.`;

  const prompt = `CURRENT NEPSE SURVEILLANCE DATA:\n${contextText}\n\nTRADER QUESTION:\n${cleanQ}`;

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
      caveats.push('Directional pressure is inferred from LTP, VWAP, intraday range, and trade volume—not Level-2 order-book depth.');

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
  snapshot: LiveTerminalSnapshot
): Promise<LiveDailyMarketReport> {
  const ai = getAiClient();
  const contextText = buildCompactMarketBriefContext(snapshot);

  const systemInstruction = `You are an institutional NEPSE quantitative strategist generating a structured Daily Market Intelligence Report from real exchange snapshot telemetry.
Strict Rules:
1. Ground every single claim, number, percentage, and ticker in the supplied NEPSE surveillance brief.
2. Cover: (a) Market Regime, Breadth & Turnover Concentration, (b) Sector Rotation Flows, (c) Leading Opportunity & Breakout Candidates, (d) Unusual Activity, Divergences & Liquidity/Volatility Risks.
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
