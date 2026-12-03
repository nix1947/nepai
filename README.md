# NEPSE Turnover & Scanner Workbench

Full-stack analytics, algorithmic stock scanner, and capital-flow workbench for the Nepal Stock Exchange (NEPSE), powered by ShareSansar end-of-day CSV market data (`data/YYYY-MM-DD.csv`).

## Features

- **Market Overview & Market Pulse**: Daily turnover, advance/decline breadth, gainers/losers, high-volume/low-trade block alerts, and intraday VWAP vs. close dispersion.
- **Turnover × Direction (Momentum & Distribution Finder)**: Isolates the top `X%` highest-turnover equities and scores momentum (`0–100`) across turnover dominance, price expansion, green-day consistency, VWAP & close conviction, and MA120/52-week trend alignment—with Buying vs. Selling capital flow balance and shaded quadrants.
- **Top Turnover & Mon–Fri Weekly Heatmap**: Period turnover rankings and Monday–Friday multi-week capital rotation tracking.
- **8 Algorithmic Technical Scanners**:
  - Consolidation → Volume Breakout (`+ Setups`)
  - Support + Volume Breakout
  - Heavy Selloff at Resistance
  - High Breakout (`N`-Day Donchian)
  - Support Breakdown (Bearish)
  - Quiet Accumulation
  - Near 52-Week High
  - Relative Strength Leaders
- **Stock Explorer & NEPSE Trade Planner**: Candlestick/OHLC history, technical overlays (`MA120`, `MA180`, `VWAP`), watchlist starring, quick `⌘K` ticker jump, CSV export, and SEBON broker/DP/CGT buy-sell break-even calculator.
- **Algorithm Reference & Interactive Score Lab**: Step-by-step execution pipelines, worked NEPSE numerical examples, a real-time What-If Conviction Score Simulator, and a Live Stock Step-by-Step Formula Tracer.
- **Automated Daily Sync**: GitHub Actions pulls official NEPSE Today's Price (including live `marketCapitalization`) + Complete Floor Sheet at `15:30 NPT` (`09:45 UTC`, `.github/workflows/eod-floorsheet-pipeline.yml`) with retry-until-published polling, holiday skip, and automatic ShareSansar fallback (`daily-sharesansar.yml`), archiving `data/YYYY-MM-DD.csv`, `data/today-price/YYYY-MM-DD.json.gz`, `data/market-cap-latest.json`, and `data/floorsheet/YYYY-MM-DD.json.gz`.
- **Floor Sheet & Broker Intelligence**:
  - **Floor Sheet Dashboard**: Daily turnover, contract completeness, top buying/selling brokers, top accumulated/distributed stocks, unusual activity alerts, and the **Broker Footprint & Early Accumulation Radar**.
  - **Broker Intelligence**: Broker leaderboard with configurable multi-factor classification (`Strong Accumulation` through `Strong Distribution`, never tx-count alone), net flow charts, and top bought/sold stock drill-downs.
  - **Stock Floor Sheet Analysis**: Active buyer/seller dispersion, Top 3/5/10 & HHI concentration, context-aware dominance flags, execution size-tier proxies (with non-identity caveats), and all 10 normalized metrics (`BNF`, `NAS`, `BSI`, `BCI`, `SMAP`, `APS`, `VWBF`, `UAS`, `DRS`, `PVBC`).
  - **Trading Intelligence**: Combined price/VWAP/MA/RSI/support-resistance + broker-flow signals (`BUY`/`SELL`/`WATCHLIST`/`HOLD`), explicit `EOD_DERIVED` vs `LIVE_INTRADAY` provenance, counter-arguments, invalidation rules, and zero-lookahead causal backtesting.
- **Phase 2 Predictive Floor Sheet Intelligence & Market Memory** ([Formula & Config Docs](docs/PHASE2_INTELLIGENCE.md)):
  - **Trade Opportunity Radar**: Multi-session accumulation/distribution tracking across trading-session windows (`2, 3, 5, 7, 10, 15, 20`), early breakout scanner, dump/distribution alerts, supply absorption vs. thin-churn filtering, broker rotation fingerprints, sector capital flows, 12 normalized (`0–100`) floor sheet metrics (`CAI`, `CDI`, `BRI`, `AA`, `SEI`, `SAI`, `BCS`, `AccumDiv`, `DistDiv`, `BRS`, `DPS`, `OQS`), 3-target playbook signals (`BUY`/`SELL`/`HOLD`/`WATCH`), and 11 configurable deduplicated alerts (`/api/phase2/*`).
  - **Market Memory & Pattern DNA**: Strictly causal historical pattern-matching (`1/3/5/10/20`-session forward returns, MFE/MAE, drawdown, train/validation out-of-sample split) paired with persistent forward-outcome resolution, archetype reliability drift (`Strengthening` / `Weakening`), and false-positive audits.

---

## Prerequisites

- **Node.js** `20.x` or `22.x` (recommended `22+`)
- **npm** (comes with Node.js) or **Git**

---

## Download & Run Locally

### 1. Clone or Download the Repository

Using Git:

```bash
git clone https://github.com/nix1947/nepai.git
cd nepai
```

Or click **Code → Download ZIP** on GitHub, extract the archive, and open a terminal inside the extracted `nepai` folder.

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment Variables (Optional)

Copy `.env.example` to `.env` if you want to customize tokens or data paths:

```bash
cp .env.example .env
```

Available variables:

| Variable | Required | Description |
| --- | --- | --- |
| `GITHUB_TOKEN` | Optional | GitHub Personal Access Token (`contents: read/write`) needed only for private repos or pushing changes back to GitHub. |
| `NEPSE_DATA` | Optional | Custom directory path for `YYYY-MM-DD.csv` files (defaults to `./data`). |

> You do **not** need `GEMINI_API_KEY` or `GITHUB_TOKEN` just to run the workbench locally on public `nix1947/nepai` data or local CSVs.

### 4. Start the Local Server

```bash
npm run dev
```

Open your browser to:

```text
http://localhost:3000
```

---

## Loading & Updating Market Data

You have three ways to populate historical and daily NEPSE CSV files in `data/`:

1. **GitHub Auto-Sync (Recommended)**: Open **Scheduler & Data** in the sidebar and click **Sync from GitHub** to pull all `YYYY-MM-DD.csv` files from `nix1947/nepai`.
2. **Pull Latest or Backfill from ShareSansar (CLI or UI)**:
   - In the UI: Click **Pull Latest** in the top bar or run a date-range backfill in **Scheduler & Data**.
   - In the terminal:
     ```bash
     npx tsx scripts/pull-sharesansar.ts
     ```
3. **Import Local CSVs**: Drop ShareSansar `YYYY-MM-DD.csv` files directly into `./data/` (or upload them via **Scheduler & Data**).

> Multi-week scanners (e.g. Consolidation Breakout, Relative Strength, 20-day Breakouts) require `15–25+` trading sessions in `data/`. Use the backfill tool in **Scheduler & Data** or load historical CSVs to unlock full scanner coverage.

---

## Production Build

To build and serve the optimized production bundle locally on port `3000`:

```bash
npm run build
NODE_ENV=production npx tsx server.ts
```

## Available Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Express API + Vite dev server on `http://localhost:3000` |
| `npm run build` | Build frontend assets into `dist/` |
| `npm run lint` | Run TypeScript typechecking (`tsc --noEmit`) |
| `npm run test` | Run all analyzer, fundamental, and floor sheet unit tests |
| `npx tsx scripts/pull-sharesansar.ts` | Fetch the latest ShareSansar EOD table into `data/` |
| `npx tsx scripts/pull-eod-floorsheet.ts` | Fetch NEPSE Today's Price + Complete Floor Sheet (`data/floorsheet/YYYY-MM-DD.json.gz`) |

## Project Structure

```text
├── .github/workflows/
│   ├── eod-floorsheet-pipeline.yml          # 3:30 PM NPT automated NEPSE EOD + Floor Sheet pull
│   └── daily-sharesansar.yml                # Automated ShareSansar fallback closing pull
├── data/
│   ├── YYYY-MM-DD.csv                       # Daily NEPSE EOD OHLCV + VWAP + market_cap CSVs
│   ├── market-cap-latest.json               # Distilled Market Cap, tier & velocity snapshot
│   ├── today-price/YYYY-MM-DD.json.gz       # Archived NEPSE Today's Price raw & normalized feed
│   └── floorsheet/YYYY-MM-DD.json.gz        # Complete gzipped daily floor sheet & audit metadata
├── scripts/
│   ├── pull-eod-floorsheet.ts               # Retry-until-published NEPSE EOD & Floor Sheet CLI
│   └── pull-sharesansar.ts                  # Standalone ShareSansar scraper CLI
├── server/
│   └── floorsheet/                          # NEPSE client, gzip store, 10 metrics engine, radar & causal backtester
├── src/                                     # React + Tailwind v4 frontend views & charts
├── tests/                                   # Automated unit tests
├── server.ts                                # Express + Vite server entrypoint (port 3000)
└── package.json
```
