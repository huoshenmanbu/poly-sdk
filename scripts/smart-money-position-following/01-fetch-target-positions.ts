/**
 * scripts/smart-money-position-following/01-fetch-target-positions.ts
 *
 * Read-only: fetch & display target wallet positions (structure + value),
 * plus smart-money list for candidate selection.
 *
 * Usage:
 *   pnpm exec tsx scripts/smart-money-position-following/01-fetch-target-positions.ts --target 0x...
 *   pnpm exec tsx scripts/smart-money-position-following/01-fetch-target-positions.ts --top-n 3
 */

import { PolymarketSDK } from '../../src/index.js';

function parseArgs(argv: string[]) {
  const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  return {
    target: arg('target'),
    topN:   parseInt(arg('top-n') ?? '3', 10),
  };
}

async function main() {
  const pk = process.env.POLYMARKET_PRIVATE_KEY ?? '0x' + '1'.repeat(64);
  const { target, topN } = parseArgs(process.argv.slice(2));

  const sdk = new PolymarketSDK({ privateKey: pk });

  if (target) {
    console.log(`\n=== Positions for ${target} ===\n`);
    const positions = await sdk.wallets.getWalletPositions(target);
    if (positions.length === 0) {
      console.log('No open positions found.');
    } else {
      for (const p of positions) {
        console.log(`  [${p.outcome}] ${p.title?.slice(0, 60)}`);
        console.log(`    conditionId  : ${p.conditionId}`);
        console.log(`    asset        : ${p.asset}`);
        console.log(`    size         : ${p.size}`);
        console.log(`    avgPrice     : ${p.avgPrice}`);
        console.log(`    curPrice     : ${p.curPrice ?? 'n/a'}`);
        console.log(`    currentValue : ${p.currentValue?.toFixed(2) ?? 'n/a'} USDC`);
        console.log(`    cashPnl      : ${p.cashPnl?.toFixed(2) ?? 'n/a'} USDC`);
        console.log(`    redeemable   : ${p.redeemable ?? false}`);
        console.log();
      }
      const totalValue = positions.reduce((s, p) => s + (p.currentValue ?? 0), 0);
      console.log(`Total open positions: ${positions.length}, total value: $${totalValue.toFixed(2)}`);
    }
    return;
  }

  // No target: show top-N smart money candidates
  console.log(`\n=== Top-${topN} Smart Money candidates (by win rate) ===\n`);
  await sdk.initialize();
  const list = await sdk.smartMoney.getSmartMoneyList(topN);
  for (const [i, w] of list.entries()) {
    console.log(`[${i + 1}] ${w.address}`);
    if ('winRate' in w) console.log(`     winRate: ${(w as { winRate?: number }).winRate?.toFixed(1)}%`);
    if ('totalPnl' in w) console.log(`     totalPnl: $${(w as { totalPnl?: number }).totalPnl?.toFixed(2)}`);
    console.log();
  }
  console.log(`Use --target <address> to inspect a specific wallet.`);
}

main().catch(e => { console.error(e); process.exit(1); });
