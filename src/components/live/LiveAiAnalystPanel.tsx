import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Bot, Check, Copy, FileText, Send, Sparkles } from 'lucide-react';
import type {
  LiveAiAnalystResponse,
  LiveDailyMarketReport,
  LiveDataMode,
} from '../../types/liveMarket';
import type { LiveThemeTokens } from './liveTheme';

interface LiveAiAnalystPanelProps {
  dataMode: LiveDataMode;
  observedAt: string;
  theme: LiveThemeTokens;
  onOpenDeepDive: (symbol: string) => void;
  externalPrompt?: { question: string; focusSymbol?: string; nonce: number } | null;
}

const QUICK_PROMPTS = [
  'Which stocks currently have the strongest Confirmed setups and why do they qualify?',
  'Which Early Warning setups are close to confirmation and what exact trigger is still needed?',
  'What risks, invalidation levels, or NEPSE circuit/liquidity constraints apply to the top setups?',
  'Which stocks are triggering Reversal or Exit Warnings right now?',
  'How does my current paper exposure align with risk limits and market breadth?',
  'Which sectors are rotating in with genuine relative volume?',
  'Which stocks show Stealth Accumulation (high RVOL with flat price)?',
  'What changed in the last 5 minutes across NEPSE?',
];

export const LiveAiAnalystPanel: React.FC<LiveAiAnalystPanelProps> = ({
  dataMode,
  observedAt,
  theme,
  onOpenDeepDive,
  externalPrompt,
}) => {
  const [panelMode, setPanelMode] = useState<'qa' | 'report'>('qa');
  const [question, setQuestion] = useState(QUICK_PROMPTS[0]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reply, setReply] = useState<LiveAiAnalystResponse | null>(null);

  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [report, setReport] = useState<LiveDailyMarketReport | null>(null);
  const [copied, setCopied] = useState(false);

  const askAnalyst = async (qText?: string, focusSymbol?: string) => {
    const prompt = (qText ?? question).trim();
    if (!prompt) return;
    if (qText) setQuestion(qText);
    setPanelMode('qa');
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/live/ai-analyst', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: prompt, focusSymbol }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body?.error || `AI Market Analyst returned ${res.status}`);
      }
      setReply(body as LiveAiAnalystResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach AI Market Analyst');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (externalPrompt && externalPrompt.question) {
      void askAnalyst(externalPrompt.question, externalPrompt.focusSymbol);
    }
  }, [externalPrompt?.nonce]);

  const generateReport = async () => {
    setReportLoading(true);
    setReportError(null);
    try {
      const res = await fetch('/api/live/ai-daily-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body?.error || `AI Daily Report returned ${res.status}`);
      }
      setReport(body as LiveDailyMarketReport);
    } catch (err) {
      setReportError(err instanceof Error ? err.message : 'Unable to generate daily report');
    } finally {
      setReportLoading(false);
    }
  };

  const copyReportMarkdown = async () => {
    if (!report) return;
    const md = [
      `# ${report.headline}`,
      `Date: ${report.tradingDate} · Mode: ${report.dataMode} · Model: ${report.model}`,
      '',
      report.regimeSummary,
      '',
      ...report.sections.flatMap((s) => [`## ${s.title}`, s.body, '']),
      report.leadingStocks.length > 0 ? `Leading Tickers: ${report.leadingStocks.join(', ')}` : '',
      report.caveats.length > 0 ? `\nCaveats:\n${report.caveats.map((c) => `- ${c}`).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // ignore clipboard errors
    }
  };

  const formattedObserved = useMemo(() => {
    const iso = (panelMode === 'report' ? report?.observedAt : reply?.observedAt) || observedAt;
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kathmandu',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  }, [panelMode, report?.observedAt, reply?.observedAt, observedAt]);

  return (
    <section className={`border rounded-xl p-4 sm:p-5 space-y-4 ${theme.sectionCard}`}>
      <div className={`flex flex-wrap items-center justify-between gap-2 pb-3 border-b ${theme.border}`}>
        <div className="flex flex-wrap items-center gap-2">
          <Bot className={`w-4 h-4 shrink-0 ${theme.accentText}`} />
          <h3 className={`font-display text-base font-bold ${theme.headingText}`}>
            AI Market Analyst &amp; Daily Brief
          </h3>
          <span className={`px-2 py-0.5 text-[11px] font-mono border rounded ${theme.badgeClosed}`}>
            {dataMode} · {formattedObserved} NPT
          </span>
        </div>

        <div className={`inline-flex p-0.5 rounded border text-xs ${theme.segmentedBg}`}>
          <button
            type="button"
            onClick={() => setPanelMode('qa')}
            className={`px-2.5 py-1 rounded font-medium whitespace-nowrap ${
              panelMode === 'qa' ? theme.activeTab : theme.inactiveTab
            }`}
          >
            Q&amp;A Analyst
          </button>
          <button
            type="button"
            onClick={() => setPanelMode('report')}
            className={`px-2.5 py-1 rounded font-medium whitespace-nowrap ${
              panelMode === 'report' ? theme.activeTab : theme.inactiveTab
            }`}
          >
            AI Daily Market Report
          </button>
        </div>
      </div>

      {panelMode === 'qa' ? (
        <>
          {/* 9 Quick Intelligence Prompt Chips */}
          <div className="flex flex-wrap gap-1.5">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={loading}
                onClick={() => void askAnalyst(q)}
                className={`px-2.5 py-1.5 text-[11px] font-medium rounded border transition-colors text-left disabled:opacity-50 ${theme.inactiveChip}`}
              >
                {q}
              </button>
            ))}
          </div>

          {/* Custom Question Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void askAnalyst();
            }}
            className="flex flex-wrap sm:flex-nowrap items-center gap-2"
          >
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about NEPSE sectors, RVOL anomalies, divergences, or momentum shifts…"
              className={`flex-1 min-w-0 px-3 py-2 text-xs rounded-md border focus:outline-none focus:border-blue-500 ${theme.inputBg}`}
            />
            <button
              type="submit"
              disabled={loading || !question.trim()}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md disabled:opacity-50 whitespace-nowrap shrink-0 ${theme.accentButton}`}
            >
              {loading ? (
                <Sparkles className="w-3.5 h-3.5 animate-pulse" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>{loading ? 'Analyzing Snapshot…' : 'Ask Analyst'}</span>
            </button>
          </form>

          {error && (
            <div
              className={`p-3 rounded-md border text-xs flex items-start gap-2 ${
                theme.isDark
                  ? 'border-rose-800/80 bg-rose-950/40 text-rose-200'
                  : 'border-rose-300 bg-rose-50 text-rose-900'
              }`}
            >
              <AlertCircle className={`w-4 h-4 shrink-0 mt-0.5 ${theme.negativeText}`} />
              <div>
                <div className="font-semibold">AI Analyst Unavailable</div>
                <div className="mt-0.5 opacity-90">{error}</div>
              </div>
            </div>
          )}

          {reply && (
            <div className={`space-y-3 pt-2 border-t ${theme.border}`}>
              <div className={`flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono ${theme.mutedText}`}>
                <span>
                  Model: <span className={theme.headingText}>{reply.model}</span> · Feed:{' '}
                  <span className={theme.accentText}>{reply.dataMode}</span>
                </span>
                <span>Question: “{reply.question}”</span>
              </div>

              <div className={`text-xs sm:text-[13px] leading-relaxed whitespace-pre-wrap p-3.5 rounded-md border ${theme.subSurface} ${theme.bodyText}`}>
                {reply.answer}
              </div>

              {reply.referencedSymbols.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={`text-[11px] font-mono mr-1 ${theme.mutedText}`}>
                    Inspect Tickers:
                  </span>
                  {reply.referencedSymbols.map((sym) => (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => onOpenDeepDive(sym)}
                      className={`px-2 py-0.5 text-[11px] font-mono font-semibold rounded border whitespace-nowrap ${theme.subSurface} ${theme.accentText} ${theme.subSurfaceHover}`}
                    >
                      {sym}
                    </button>
                  ))}
                </div>
              )}

              {reply.caveats.length > 0 && (
                <div className={`text-[11px] space-y-1 pt-1 ${theme.mutedText}`}>
                  <div className={`font-semibold ${theme.bodyText}`}>Analytical Caveats</div>
                  {reply.caveats.map((c, idx) => (
                    <div key={idx}>• {c}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {!reply && !error && (
            <div className={`text-xs leading-relaxed ${theme.mutedText}`}>
              Select a prompt above or enter a question. Answers strictly reference the live NEPSE
              snapshot, sector indices, time-normalized RVOL/RTO leaders, and multi-minute shifts.
            </div>
          )}
        </>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`text-xs ${theme.mutedText}`}>
              Generates a structured institutional market brief from the current NEPSE snapshot covering breadth, turnover concentration, sector rotation, breakouts, and divergences.
            </p>
            <div className="flex items-center gap-2">
              {report && (
                <button
                  type="button"
                  onClick={() => void copyReportMarkdown()}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap ${theme.subSurface} ${theme.bodyText} ${theme.subSurfaceHover}`}
                >
                  {copied ? <Check className={`w-3.5 h-3.5 ${theme.positiveText}`} /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'Copied Markdown' : 'Copy Markdown'}</span>
                </button>
              )}
              <button
                type="button"
                disabled={reportLoading}
                onClick={() => void generateReport()}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded disabled:opacity-50 whitespace-nowrap ${theme.accentButton}`}
              >
                {reportLoading ? (
                  <Sparkles className="w-3.5 h-3.5 animate-pulse" />
                ) : (
                  <FileText className="w-3.5 h-3.5" />
                )}
                <span>{reportLoading ? 'Generating Report…' : report ? 'Regenerate Report' : 'Generate Daily Report'}</span>
              </button>
            </div>
          </div>

          {reportError && (
            <div className={`p-3 rounded-md border text-xs ${theme.negativeText} ${theme.subSurface}`}>
              {reportError}
            </div>
          )}

          {report && (
            <div className={`space-y-3 pt-2 border-t ${theme.border}`}>
              <div className={`p-3.5 rounded-lg border space-y-1.5 ${theme.subSurface}`}>
                <div className={`font-display text-sm font-bold ${theme.headingText}`}>
                  {report.headline}
                </div>
                <div className={`text-xs leading-relaxed ${theme.bodyText}`}>
                  {report.regimeSummary}
                </div>
                <div className={`text-[11px] font-mono ${theme.mutedText}`}>
                  Session {report.tradingDate} · Model {report.model} · Mode {report.dataMode}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {report.sections.map((sec, idx) => (
                  <div key={idx} className={`p-3 rounded-lg border space-y-1 ${theme.subSurface}`}>
                    <div className={`text-xs font-semibold ${theme.accentText}`}>{sec.title}</div>
                    <p className={`text-xs leading-relaxed ${theme.bodyText}`}>{sec.body}</p>
                  </div>
                ))}
              </div>

              {report.leadingStocks.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={`text-[11px] font-mono mr-1 ${theme.mutedText}`}>
                    Key Stocks Highlighted:
                  </span>
                  {report.leadingStocks.map((sym) => (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => onOpenDeepDive(sym)}
                      className={`px-2 py-0.5 text-[11px] font-mono font-semibold rounded border whitespace-nowrap ${theme.subSurface} ${theme.accentText} ${theme.subSurfaceHover}`}
                    >
                      {sym}
                    </button>
                  ))}
                </div>
              )}

              {report.caveats.length > 0 && (
                <div className={`text-[11px] space-y-0.5 ${theme.mutedText}`}>
                  {report.caveats.map((c, idx) => (
                    <div key={idx}>• {c}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
