/**
 * Phase-1 reward market maker runner
 *
 * Defaults (your Phase-1 answers):
 * - Single top reward market (index 0), ~$50 USDC budget
 * - Dry-run: no orders; use --live for real quotes
 *
 * Env:
 *   POLYMARKET_PRIVATE_KEY — required for CLOB auth
 *
 * Usage:
 *   pnpm exec tsx scripts/reward-mm/run-phase1.ts
 *   pnpm exec tsx scripts/reward-mm/run-phase1.ts --live --cycles 1
 *   pnpm exec tsx scripts/reward-mm/run-phase1.ts --slug some-market-slug
 */

import {
  PolymarketSDK,
  RewardMarketMakerPhase1,
  type RewardMarketMakerPhase1Config,
} from '../../src/index.js';

function parseArgs(argv: string[]) {
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined;
  };
  const dryRun = !argv.includes('--live');
  const cycles = (() => {
    const v = arg('cycles');
    return v ? Math.max(1, parseInt(v, 10)) : undefined;
  })();
  const slug = arg('slug');
  const conditionId = arg('condition');
  const capital = (() => {
    const v = arg('capital');
    const raw = v ? parseFloat(v) : 50;
    return Number.isFinite(raw) && raw > 0 ? raw : 50;
  })();
  const intervalSec = (() => {
    const v = arg('interval');
    const raw = v ? parseInt(v, 10) : 60;
    return Number.isFinite(raw) && raw > 0 ? raw : 60;
  })();
  const minVolume = arg('min-volume');
  const marketSort = arg('market-sort');
  const maxDrawdown = arg('max-drawdown');

  return {
    dryRun,
    cycles,
    slug,
    conditionId,
    capital,
    intervalSec,
    minVolume24hUsdc: minVolume ? parseFloat(minVolume) : undefined,
    marketSelectionSort: marketSort as 'dailyRate' | 'volume' | 'volumeTimesRate' | undefined,
    maxDrawdownFraction: maxDrawdown ? parseFloat(maxDrawdown) : undefined,
  };
}

async function main() {
  const pk = process.env.POLYMARKET_PRIVATE_KEY;
  if (!pk) {
    console.error('Set POLYMARKET_PRIVATE_KEY');
    process.exit(1);
  }

  const {
    dryRun,
    cycles,
    slug,
    conditionId,
    capital,
    intervalSec,
    minVolume24hUsdc,
    marketSelectionSort,
    maxDrawdownFraction,
  } = parseArgs(process.argv.slice(2));

  const config: RewardMarketMakerPhase1Config = {
    totalCapitalUsdc: capital,
    dryRun,
    pollIntervalMs: intervalSec * 1000,
    maxCycles: cycles,
    perLegCapitalFraction: 0.45,
    spreadFractionOfMax: 0.35,
    cancelOnExit: true,
    ...(slug ? { marketSlug: slug } : {}),
    ...(conditionId ? { conditionId } : {}),
    minVolume24hUsdc,
    marketSelectionSort,
    maxDrawdownFraction,
  };

  console.log('=== Reward MM Phase 1 ===');
  console.log(JSON.stringify({ ...config, dryRunLabel: dryRun ? 'DRY (no submit)' : 'LIVE' }, null, 2));

  const sdk = await PolymarketSDK.create({ privateKey: pk });
  const bot = new RewardMarketMakerPhase1(
    { trading: sdk.tradingService, markets: sdk.markets },
    config
  );

  await bot.run();
  sdk.stop();
  console.log('Done.');
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
