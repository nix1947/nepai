# Phase 2: Trade Discovery, Predictive Floor Sheet Intelligence & Market Memory

## Overview

Phase 2 extends NEPSE Workbench with an automated, strictly causal multi-session intelligence layer built directly atop `MarketStore` (`data/YYYY-MM-DD.csv`) and `FloorSheetStore` (`data/floorsheet/YYYY-MM-DD.json.gz`).

## Configurable Thresholds (`DEFAULT_PHASE2_CONFIG`)

| Parameter | Default | Purpose |
| --- | --- | --- |
| `windowSizes` | `[2, 3, 5, 7, 10, 15, 20]` | Trading-session lookback windows (never calendar days) |
| `accumBnfThreshold` | `8` | Minimum Broker Net Flow (`BNF`) to count as a net-accumulation session |
| `distBnfThreshold` | `-8` | Maximum `BNF` to count as a net-distribution session |
| `repeatBrokerMinSessions` | `2` | Minimum positive/negative sessions to flag repeat broker participation |
| `minTurnoverNpr` | `1,000,000` | Liquidity floor (`Rs 10 Lakh`) to suppress illiquid noise |
| `breakoutProximityPct` | `5.0%` | Maximum distance below 20-day resistance for Breakout Ready ranking |
| `sidewaysMaxAbsMovePct` | `3.5%` | Max absolute return over window to flag accumulation despite sideways price |
| `risingPriceMinPct` | `1.5%` | Min return over window to flag distribution divergence despite rising price |

## Normalized Advanced Metrics (`0–100` Scale)

1. **Continuous Accumulation Index (`CAI`, `0–100`)**
   - `0.35 * streakScore + 0.30 * positiveSessionShare + 0.20 * norm(avgBnf) + 0.15 * repeatBuyerDepth`
2. **Continuous Distribution Index (`CDI`, `0–100`)**
   - `0.35 * distStreakScore + 0.30 * negativeSessionShare + 0.20 * norm(-avgBnf) + 0.15 * repeatSellerDepth`
3. **Broker Rotation Index (`BRI`, `0–100`)**
   - `0.50 * top3BuyerTurnoverShift% + 0.30 * clip(|buyerTop5Delta%| * 2.5) + 0.20 * clip(|BNF_t - BNF_{t-1}| * 1.8)`
4. **Accumulation Acceleration (`AA`, `0–100`, neutral `50`)**
   - `50 + clip((recentHalfDailyNetFlow - priorHalfDailyNetFlow) / avgDailyTurnover * 140, -50, 50)`
5. **Seller Exhaustion Index (`SEI`, `0–100`)**
   - `0.35 * sellerParticipationDropScore + 0.30 * sellerConcentrationDecay + 0.20 * volumeDryupStability + 0.15 * priceResilience`
6. **Supply Absorption Index (`SAI`, `0–100`)**
   - `0.35 * sellingIntensity + 0.35 * priceResilienceVsVwap + 0.30 * buyingParticipation` (attenuated by `0.72x` when thin-liquidity or single-desk churn conditions apply)
7. **Broker Consistency Score (`BCS`, `0–100`)**
   - `0.65 * (maxRepeatBuyerPositiveSessions / trackedSessions) * 100 + 0.35 * repeatBuyBreadth`
8. **Accumulation Divergence (`AccumDiv`, `0–100`)**
   - Highlights net buying while price stays compressed/sideways.
9. **Distribution Divergence (`DistDiv`, `0–100`)**
   - Warns when net broker flow turns negative during flat or rising prices.
10. **Breakout Readiness Score (`BRS`, `0–100`)**
    - Combines `CAI`, 20-day resistance proximity, 10-day range compression, volume contraction-then-expansion, and `RSI(14)`.
11. **Dump Probability Score (`DPS`, `0–100`)**
    - Combines `CDI`, `DRS`, prior-buyer-to-seller flips, `DistDiv`, and 20-day support breakdown pressure.
12. **Opportunity Quality Score (`OQS`, `0–100`)**
    - `0.28 * CAI + 0.20 * BRS + 0.18 * SAI + 0.14 * BCS + 0.10 * PVBC + 0.10 * (100 - DPS)`

## Look-Ahead Prevention & Provenance Guarantees

- **Trading Sessions Only**: All multi-session streaks and windows operate strictly over ordered trading dates on disk (`floorStore.getAvailableDates()`), never calendar-day subtraction.
- **No Client-Identity Claims**: Broker IDs aggregate all client orders executed through each NEPSE member desk; outputs explicitly avoid claiming beneficial owner identity.
- **Causal Pattern DNA & Market Memory**: Historical matching compares features strictly with `obsDate + horizon <= asOfDate`, uses chronological train/validation out-of-sample splits, separates `floorsheet_exact` vs `ohlcv_proxy` observations, and records false positives transparently.
- **EOD vs Live Provenance**: All trading playbooks tag `LIVE_INTRADAY` only when fetched with NEPSE status `OPEN`; post-market captures are labeled `EOD_DERIVED`.
