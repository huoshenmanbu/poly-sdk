/**
 * scripts/market-making/03-live-small-quotes.ts
 *
 * LIVE small-amount execution:
 *   - Each cycle: cancel all market orders → repost YES + NO BUY quotes
 *   - Observe: isOrderScoring per order + earnings every 5 cycles
 *   - Circuit breaker: stop if consecutive full-rejection cycles >= 3
 *
 * Usage:
 *   pnpm exec tsx scripts/market-making/03-live-small-quotes.ts --capital 20 --cycles 10
 *   pnpm exec tsx scripts/market-making/03-live-small-quotes.ts --slug some-market --interval 90
 *
 * WARNING: This places real limit orders. Start with --capital 10-20.
 */

import { PolymarketSDK, RewardMarketMakerPhase1, type RewardMarketMakerPhase1Config } from '../../src/index.js';

function parseArgs(argv: string[]) {
  const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const num = (name: string, def: number) => { const v = parseFloat(arg(name) ?? ''); return Number.isFinite(v) && v > 0 ? v : def; };
  const int = (name: string, def?: number) => { const v = parseInt(arg(name) ?? '', 10); return Number.isFinite(v) && v > 0 ? v : def; };

  return {
    capital:       num('capital', 20),
    intervalSec:   num('interval', 60),
    cycles:        int('cycles'),
    slug:          arg('slug'),
    conditionId:   arg('condition'),
    spreadFrac:    num('spread-frac', 0.35),
    maxConsecRej:  int('max-consec-rej') ?? 3,
    earningsEvery: int('earnings-every') ?? 5,
  };
}

async function main() {
  const pk = process.env.POLYMARKET_PRIVATE_KEY;
  if (!pk) { console.error('Set POLYMARKET_PRIVATE_KEY'); process.exit(1); }

  const { capital, intervalSec, cycles, slug, conditionId, spreadFrac, maxConsecRej, earningsEvery } = parseArgs(process.argv.slice(2));

  const config: RewardMarketMakerPhase1Config = {
    totalCapitalUsdc: capital,
    dryRun: false,   // LIVE
    pollIntervalMs: intervalSec * 1000,
    maxCycles: cycles,
    perLegCapitalFraction: 0.45,
    spreadFractionOfMax: spreadFrac,
    cancelOnExit: true,
    maxConsecutiveRejectionCycles: maxConsecRej,
    maxCumulativeRejectionRate: 0.8,
    earningsCheckEveryNCycles: earningsEvery,
    ...(slug        ? { marketSlug:  slug }        : {}),
    ...(conditionId ? { conditionId: conditionId } : {}),
  };

  console.log('=== Market Making — 03 LIVE Small Quotes ===');
  console.log('!! LIVE MODE — real orders will be placed !!');
  console.log(JSON.stringify(config, null, 2));
  console.log();

  const sdk = await PolymarketSDK.create({ privateKey: pk });

  // Pre-flight: check USDC balance
  try {
    const bal = await sdk.tradingService.getBalanceAllowance('COLLATERAL');
    console.log(`Pre-flight: USDC balance=${bal.balance}, allowance=${bal.allowance}\n`);
  } catch {
    console.warn('Could not fetch balance (continuing)');
  }

  const bot = new RewardMarketMakerPhase1(
    { trading: sdk.tradingService, markets: sdk.markets },
    config
  );
  await bot.run();
  sdk.stop();
  console.log('Done.');
}

main().catch(e => { console.error(e); process.exit(1); });
