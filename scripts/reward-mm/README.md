# Reward market maker — Phase 1

Single **active rewards** market, dual **BUY** quotes on YES + NO (USDC-only, no inventory needed for SELL).

## Defaults (project Phase-1 answers)

- One market: top reward rate (`getTopRewardMarkets`, index `0`), or pin with `--slug` / `--condition`
- ~**$50** total budget: `--capital 50` (default)
- **Dry-run** by default (no `cancel` / `create`). Use `--live` after you see stable scoring + rejection reasons.

## Run

```bash
# Requires POLYMARKET_PRIVATE_KEY
pnpm script:reward-mm

# One cycle, dry-run
pnpm script:reward-mm -- --cycles 1

# Live (real orders) — small capital strongly recommended
pnpm script:reward-mm -- --live --cycles 3 --interval 90

# Volume-aware market selection (min $5K 24h volume)
pnpm script:reward-mm -- --min-volume 5000

# Sort markets by volume (instead of daily rate)
pnpm script:reward-mm -- --market-sort volume

# Drawdown circuit breaker (stop if 10% drawdown)
pnpm script:reward-mm -- --max-drawdown 0.1
```

## Observability

- **Phase 5** logs `areOrdersScoring` for all open orders on that market (`dryRun=false` required for new orders).
- Rejection strings from `createLimitOrder` are aggregated per cycle (histogram in logs).

## Code map (5 phases)

| Phase | Module | Role |
|-------|--------|------|
| 1 | `phaseConfig` | Validate capital / flags |
| 2 | `phaseSelectMarket` | One rewards market |
| 3 | `phaseQuote` | Midpoints, ticks, sizes |
| 4 | `phaseExecute` | Cancel market + place (or skip if dry-run) |
| 5 | `phaseObserve` | Scoring + rejection histogram |

SDK entry: `RewardMarketMakerPhase1` in `src/strategies/reward-market-maker/`.
