# Automated Fundamental Research, Financial Intelligence & Valuation Architecture

## 1. System Overview
The **Valuation & Report Intelligence** engine integrates multi-method intrinsic valuation, forensic accounting checks, 8-pillar institutional scoring with safeguards, annual/quarterly report intelligence, and a structured `financial/` knowledge base into the existing NEPSE Turnover & Scanner Workbench.

## 2. Folder & Knowledge Base Structure (`financial/`)
```text
financial/
├── index/
│   ├── company_registry.json         # Tracked companies, latest FY, AGM vs publication dates, verdict
│   ├── report_registry.json          # Deduplicated SHA-256 registry of processed reports
│   ├── screening_index.json          # Multi-factor Gem & Value Trap index
│   └── post_fy_monitor_entries.json  # Post-FY-end & quarterly monitoring queue
├── archive/
│   └── manifest.json                 # External PDF / filing manifest (raw PDFs excluded from git)
└── <SYMBOL>/
    ├── metadata.json                 # FY list, processed hashes, AGM/pub dates, versionHistory
    ├── FY_<FY_SLUG>/                 # Immutable fiscal-year snapshot (never overwritten by newer FYs)
    │   ├── financial_summary.json
    │   ├── financial_statements.json
    │   ├── business_analysis.md
    │   ├── management_analysis.md
    │   ├── governance_analysis.md
    │   ├── risk_analysis.md
    │   ├── hidden_opportunities.md
    │   ├── annual_report_intelligence.md
    │   ├── valuation_inputs.json
    │   └── source_references.json
    ├── QUARTERLY/
    │   └── <Q>_<FY_SLUG>.json
    └── knowledge_base/               # Cumulative cross-FY intelligence & thesis
        ├── cumulative_financial_history.json
        ├── cumulative_business_analysis.md
        ├── management_track_record.md
        ├── governance_history.md
        ├── risk_history.md
        ├── opportunity_history.md
        ├── financial_trend_analysis.json
        ├── valuation_history.json
        ├── investment_thesis.md
        └── latest_research_verdict.json
```

### Non-Overwrite Immutability Guarantee
When a new fiscal year report is ingested or analyzed, `KnowledgeBaseManager.writeCompanyDistillation` writes only the target `FY_<FY_SLUG>/` directory and updates the cumulative `knowledge_base/` and `metadata.json` (`versionHistory`). Prior `FY_*` directories remain intact on disk.

## 3. Core Backend Modules (`server/valuation/`)
- `valuationModels.ts`: Multi-method intrinsic valuation (10-stage tapering DCF with BFI residual equity adaptation, peer-benchmarked Relative P/E / P/B / EV/EBITDA, Historical multiple bands over loaded `MarketStore` + `FundamentalVault` history, EPV, Gordon DDM, Asset-Based / NCAV, SOTP) producing Bear / Base / Bull estimates, Margin of Safety, and stale market price checks.
- `forensicAndScoring.ts`: Deterministic forensic anomaly detector (`Low` / `Medium` / `High` / `Critical`), 8-pillar scoring with strict anti-masking safeguards (critical governance/auditor/capital flags cap overall score; weak cash conversion caps Business Quality; missing data scores 0/neutral), 10-section Annual Report Intelligence synthesis (including *What Changed My Mind?* & 10-point Valuation Impact Assessment), and Gem vs Value Trap classification.
- `knowledgeBase.ts`: Path-confined `KnowledgeBaseManager`, SHA-256 report deduplication, and full index rebuilding (`rebuildIndexes`).
- `reportPipeline.ts`: SSRF-safe external report downloader (`validatePublicHttpUrl` + DNS IP blocklist + redirect re-check + 15 MB limit), `@google/genai` multimodal PDF OCR & search-grounded research (`gemini-4-hydrogen` / fallback `gemini-3.1-flash-lite`), and `PostFyResearchMonitor`.

## 4. API Endpoints (`server.ts`)
- `GET /api/valuation/screener` — Gem Discovery & Value Trap index
- `GET /api/valuation/company/:symbol` — Complete Valuation Workspace for a ticker
- `POST /api/valuation/company/:symbol/calculate` — Interactive Bear/Base/Bull assumption recalculation
- `GET /api/valuation/company/:symbol/file?path=...` — Safe reader for distilled `.json`/`.md` KB files
- `POST /api/valuation/company/:symbol/research` — Gemini Google-Search grounded company research
- `POST /api/valuation/company/:symbol/analyze-report` — Ingest URL, uploaded PDF (OCR), or raw text
- `GET /api/valuation/knowledge-base/index` & `POST /api/valuation/knowledge-base/rebuild`
- `GET /api/valuation/monitor` & `POST /api/valuation/monitor/run`
- `GET /api/valuation/automation/status`, `POST /api/valuation/automation/alerts/:alertId/acknowledge`, `PUT /api/valuation/automation/notifications`, `POST /api/valuation/automation/run-gather`, `POST /api/valuation/automation/run-distill`

## 5. Environment Variables & GitHub Actions Automation
- `GEMINI_API_KEY` (required only for live Gemini search discovery & PDF OCR extraction; server-side / GitHub Actions Secret only)
- `VALUATION_BENCHMARK_FD_PCT` (optional fixed-deposit baseline override, default `6.5`)
- `NEPSE_FINANCIAL_DIR` (optional knowledge base path override; used in isolated tests)
- **Workflow A — Weekly Knowledge Gathering (`.github/workflows/weekly_financial_gathering.yml`)**: Runs every Sunday at `0 20 * * 6` UTC (2:00 AM `Asia/Kathmandu`) or via `workflow_dispatch`. Executes `scripts/gather_financial_knowledge.py` to discover annual/quarterly reports, AGM notices, official IR updates, and hash changes into `financial/staging/` (`discovery_registry.json`, `documents/`, `execution_status.json`, `logs/`) without mutating distilled `FY_*` folders.
- **Workflow B — Daily Knowledge Distillation (`.github/workflows/daily_financial_distillation.yml`)**: Runs daily at `15 17 * * *` UTC (11:00 PM `Asia/Kathmandu`) or via `workflow_dispatch` (`all`, `company`, `only_new`, `full_historical`). Executes `scripts/distill_financial_knowledge.py` (incremental hash deduplication, statement validation, historical FY comparison, *What Changed My Mind?*, retryable `failed_jobs.json`, alert generation), rebuilds indexes (`scripts/run-valuation-research.ts --mode=rebuild-index`), validates JSON integrity (`--validate-only`), runs `npm run lint` & `npm test`, and commits updates safely under concurrency group `financial-kb-sync`.

