/**
 * scripts/market-making/02-quote-loop.ts
 *
 * DRY-RUN quote loop: prints intended YES/NO BUY quotes each cycle without
 * placing real orders.  Confirms market selection, midpoint, pricing within
 * reward band, and Q-Score estimate.
 *
 * Usage:
 *   pnpm exec tsx scripts/market-making/02-quote-loop.ts
 *   pnpm exec tsx scripts/market-making/02-quote-loop.ts --cycles 3 --interval 30
 *   pnpm exec tsx scripts/market-making/02-quote-loop.ts --slug some-market-slug
 */

import { PolymarketSDK, RewardMarketMakerPhase1, type RewardMarketMakerPhase1Config } from '../../src/index.js';

function parseArgs(argv: string[]) {
  const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  return {
    cycles:      parseInt(arg('cycles') ?? '0', 10) || undefined,
    intervalSec: parseInt(arg('interval') ?? '60', 10),
    slug:        arg('slug'),
    conditionId: arg('condition'),
    capital:     parseFloat(arg('capital') ?? '50') || 50,
  };
}

async function main() {
  const pk = process.env.POLYMARKET_PRIVATE_KEY;
  if (!pk) { console.error('Set POLYMARKET_PRIVATE_KEY'); process.exit(1); }

  const { cycles, intervalSec, slug, conditionId, capital } = parseArgs(process.argv.slice(2));

  const config: RewardMarketMakerPhase1Config = {
    totalCapitalUsdc: capital,
    dryRun: true,   // always dry-run in script 02
    pollIntervalMs: intervalSec * 1000,
    maxCycles: cycles,
    perLegCapitalFraction: 0.45,
    spreadFractionOfMax: 0.35,
    earningsCheckEveryNCycles: 999, // suppress in dry loop
    ...(slug        ? { marketSlug:  slug }        : {}),
    ...(conditionId ? { conditionId: conditionId } : {}),
  };

  console.log('=== Market Making — 02 DRY Quote Loop ===');
  console.log(JSON.stringify({ ...config, mode: 'DRY_RUN' }, null, 2));

  const sdk = await PolymarketSDK.create({ privateKey: pk });
  const bot = new RewardMarketMakerPhase1(
    { trading: sdk.tradingService, markets: sdk.markets },
    config
  );
  await bot.run();
  sdk.stop();
  console.log('Done.');
}

main().catch(e => { console.error(e); process.exit(1); });
