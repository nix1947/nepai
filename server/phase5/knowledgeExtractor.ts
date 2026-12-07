import { GoogleGenAI, Type } from '@google/genai';
import type {
  Phase5KnowledgeFact,
  Phase5NewsItem,
} from '../../src/types/phase5.ts';
import type { Phase5ArchiveStore } from './archiveStore.ts';

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function extractAndPersistCompanyKnowledgeFacts(params: {
  archive: Phase5ArchiveStore;
  symbol: string;
  companyName: string;
  useAi?: boolean;
}): Promise<{ facts: Phase5KnowledgeFact[]; aiUsed: boolean; modelUsed: string | null }> {
  const { archive, symbol, companyName, useAi = true } = params;
  const news = archive.getCompanyNews(symbol, 35);
  const actions = archive.getCompanyCorporateActions(symbol);
  const statements = archive.getCompanyFinancialStatements(symbol);

  const insertedFacts: Phase5KnowledgeFact[] = [];

  // 1. Deterministic Confirmed Facts from Statements & Corporate Actions
  if (statements.length > 0) {
    const latest = statements[0];
    const eps = latest.metricsJson.eps;
    const op = latest.metricsJson.operatingProfit;
    const np = latest.metricsJson.netProfit;
    const summaryParts = [
      `Latest archived period ${latest.periodLabel} (${latest.statementScope} · ${latest.periodBasis})`,
      eps !== null && eps !== undefined ? `EPS Rs ${eps.toFixed(2)}` : null,
      op !== null && op !== undefined ? `Operating Profit Rs ${(op / 1e7).toFixed(2)} Cr` : null,
      np !== null && np !== undefined ? `Net Profit Rs ${(np / 1e7).toFixed(2)} Cr` : null,
    ].filter(Boolean);

    insertedFacts.push(
      archive.upsertKnowledgeFact({
        symbol,
        topic: 'Earnings Driver',
        statement: summaryParts.join(' · '),
        provenance: 'Confirmed Fact',
        confidence: 94,
        sourcePortal: latest.sourcePortal,
        sourceUrl: latest.sourceUrl,
        docId: null,
        asOfDate: latest.publicationDate,
      })
    );
  }

  for (const act of actions.slice(0, 5)) {
    const topic: Phase5KnowledgeFact['topic'] =
      act.actionType === 'Dividend' || act.actionType === 'Bonus Share'
        ? 'Dividend Policy'
        : act.actionType === 'AGM' || act.actionType === 'SGM' || act.actionType === 'Management/Auditor Change'
          ? 'Corporate Governance'
          : act.actionType === 'IPO/FPO' || act.actionType === 'Right Share' || act.actionType === 'Debenture/Bond'
            ? 'Balance Sheet & Capital'
            : 'Expansion & Pipeline';

    insertedFacts.push(
      archive.upsertKnowledgeFact({
        symbol,
        topic,
        statement: `${act.headline}${act.bookClosureDateAd ? ` (Book closure: ${act.bookClosureDateAd})` : ''}`,
        provenance: act.provenance,
        confidence: act.provenance === 'Confirmed Fact' ? 92 : 76,
        sourcePortal: act.sourcePortal === 'kb' ? 'vault' : act.sourcePortal,
        sourceUrl: act.sourceUrl,
        docId: null,
        asOfDate: act.announcedDateAd || act.bookClosureDateAd || act.meetingDateAd,
      })
    );
  }

  // Extract governance / expansion / risk signals from archived news
  for (const n of news.slice(0, 12)) {
    const lower = `${n.title} ${n.summary}`.toLowerCase();
    let topic: Phase5KnowledgeFact['topic'] | null = null;
    if (/cod|commercial operation|megawatt|mw|capacity|plant|branch expansion|merger|acquisition/i.test(lower)) {
      topic = 'Expansion & Pipeline';
    } else if (/auditor|qualification|emphasis of matter|ceo|director|management|agm|sgm/i.test(lower)) {
      topic = 'Corporate Governance';
    } else if (/nrb|sebon|nia|penalty|suspension|rating|icra|care/i.test(lower)) {
      topic = 'Regulatory & Rating';
    } else if (/one-off|investment sale|property sale|non-operating|write-back|provision/i.test(lower)) {
      topic = 'Risk Factor';
    }
    if (topic) {
      insertedFacts.push(
        archive.upsertKnowledgeFact({
          symbol,
          topic,
          statement: `${n.title}${n.publishedDateAd ? ` (${n.publishedDateAd})` : ''}`,
          provenance: n.provenance,
          confidence: n.provenance === 'Company Statement' ? 84 : 72,
          sourcePortal: n.sourcePortal,
          sourceUrl: n.sourceUrl,
          docId: n.docId,
          asOfDate: n.publishedDateAd,
        })
      );
    }
  }

  // 2. Optional AI Synthesis strictly grounded in archived evidence and clearly labeled AI Inference
  let aiUsed = false;
  let modelUsed: string | null = null;
  if (useAi && news.length >= 2) {
    const ai = getAiClient();
    if (ai) {
      try {
        const evidenceDigest = news
          .slice(0, 15)
          .map(
            (n: Phase5NewsItem, idx: number) =>
              `[${idx + 1}] (${n.publishedDateAd || 'Undated'} · ${n.sourcePortal} · ${n.provenance}) ${n.title}: ${n.summary.slice(0, 220)}`
          )
          .join('\n');

        const resp = await ai.models.generateContent({
          model: 'gemini-3.1-flash-lite',
          contents: `Analyze ONLY the archived NEPSE documents below for ${companyName} (${symbol}). Produce concise factual bullets classifying earnings drivers, governance/audit notes, expansion milestones, and key risks without inventing unstated numbers.\n\nEVIDENCE:\n${evidenceDigest}`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                insights: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      topic: { type: Type.STRING },
                      statement: { type: Type.STRING },
                      confidence: { type: Type.NUMBER },
                      evidenceIndex: { type: Type.INTEGER },
                    },
                    required: ['topic', 'statement', 'confidence'],
                  },
                },
              },
              required: ['insights'],
            },
          },
        });

        const parsed = JSON.parse(resp.text || '{}') as {
          insights?: Array<{
            topic?: string;
            statement?: string;
            confidence?: number;
            evidenceIndex?: number;
          }>;
        };
        if (Array.isArray(parsed.insights)) {
          aiUsed = true;
          modelUsed = 'gemini-3.1-flash-lite';
          for (const ins of parsed.insights.slice(0, 6)) {
            if (!ins.statement || ins.statement.trim().length < 12) continue;
            const refNews =
              ins.evidenceIndex && news[ins.evidenceIndex - 1] ? news[ins.evidenceIndex - 1] : null;
            const mappedTopic: Phase5KnowledgeFact['topic'] =
              ins.topic && /governance|audit/i.test(ins.topic)
                ? 'Corporate Governance'
                : ins.topic && /expansion|capacity|cod/i.test(ins.topic)
                  ? 'Expansion & Pipeline'
                  : ins.topic && /risk/i.test(ins.topic)
                    ? 'Risk Factor'
                    : ins.topic && /dividend/i.test(ins.topic)
                      ? 'Dividend Policy'
                      : ins.topic && /capital|balance/i.test(ins.topic)
                        ? 'Balance Sheet & Capital'
                        : 'Earnings Driver';

            insertedFacts.push(
              archive.upsertKnowledgeFact({
                symbol,
                topic: mappedTopic,
                statement: ins.statement.trim(),
                provenance: 'AI Inference',
                confidence: Math.max(40, Math.min(85, Math.round(ins.confidence ?? 68))),
                sourcePortal: 'gemini',
                sourceUrl: refNews?.sourceUrl || null,
                docId: refNews?.docId || null,
                asOfDate: refNews?.publishedDateAd || null,
              })
            );
          }
        }
      } catch {
        // Silent graceful fallback to deterministic confirmed facts without failing pipeline
      }
    }
  }

  return {
    facts: archive.getCompanyKnowledgeFacts(symbol),
    aiUsed,
    modelUsed,
  };
}
