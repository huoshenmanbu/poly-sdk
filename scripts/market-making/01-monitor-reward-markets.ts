/**
 * scripts/market-making/01-monitor-reward-markets.ts
 *
 * Read-only scan: list all active reward markets with rewardsMaxSpread,
 * rewardsMinSize, tokens, dailyRate — no private key required for the
 * market listing itself; POLYMARKET_PRIVATE_KEY enables richer CLOB data.
 *
 * Usage:
 *   pnpm exec tsx scripts/market-making/01-monitor-reward-markets.ts
 *   pnpm exec tsx scripts/market-making/01-monitor-reward-markets.ts --top 20
 */

import { PolymarketSDK } from '../../src/index.js';

function parseArgs(argv: string[]) {
  const i = argv.indexOf('--top');
  return { top: i >= 0 && argv[i + 1] ? parseInt(argv[i + 1]!, 10) : 10 };
}

async function main() {
  const pk = process.env.POLYMARKET_PRIVATE_KEY ?? '0x' + '1'.repeat(64);
  const { top } = parseArgs(process.argv.slice(2));

  const sdk = new PolymarketSDK({ privateKey: pk });
  await sdk.initialize();

  console.log(`\n=== Active Reward Markets (top ${top} by daily rate) ===\n`);

  const markets = await sdk.tradingService.getTopRewardMarkets(top);

  if (markets.length === 0) {
    console.log('No active reward markets found.');
    return;
  }

  for (const [i, m] of markets.entries()) {
    console.log(`[${i + 1}] ${m.question.slice(0, 70)}`);
    console.log(`    slug         : ${m.marketSlug}`);
    console.log(`    conditionId  : ${m.conditionId}`);
    console.log(`    dailyRate    : ${m.dailyRate}`);
    console.log(`    maxSpread    : ${m.maxSpread}`);
    console.log(`    minSize      : ${m.minSize}`);
    console.log(`    recSpread    : ${m.recommendedSpread.toFixed(4)} (40% of max)`);
    for (const t of m.tokens) {
      console.log(`    token [${t.outcome.padEnd(3)}] : ${t.tokenId.slice(0, 20)}… price=${t.price}`);
    }
    console.log();
  }

  console.log(`Total: ${markets.length} markets\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
