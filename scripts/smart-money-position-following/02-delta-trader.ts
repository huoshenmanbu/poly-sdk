/**
 * scripts/smart-money-position-following/02-delta-trader.ts
 *
 * DRY-RUN delta display: fetch target + my positions, compute the adjustment
 * plan (PlannedAdjustment[]), and print the full breakdown including estimated
 * slippage, notional, and priority — without placing any orders.
 *
 * Usage:
 *   pnpm exec tsx scripts/smart-money-position-following/02-delta-trader.ts --target 0x...
 *   pnpm exec tsx scripts/smart-money-position-following/02-delta-trader.ts --target 0x... --scale 0.05
 */

import { PolymarketSDK } from '../../src/index.js';
import { buildPositionMap, computeAdjustments, toSnapshot } from '../../src/strategies/smart-money-position-follow/delta.js';

function parseArgs(argv: string[]) {
  const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const target = arg('target');
  if (!target) { console.error('--target <address> required'); process.exit(1); }
  return {
    target: target!,
    scale:        parseFloat(arg('scale')       ?? '0.05') || 0.05,
    maxOrders:    parseInt(arg('max-orders')    ?? '5',  10) || 5,
    minDelta:     parseFloat(arg('min-delta')   ?? '1')  || 1,
    maxNotional:  arg('max-notional') ? parseFloat(arg('max-notional')!) : undefined,
  };
}

async function main() {
  const pk = process.env.POLYMARKET_PRIVATE_KEY ?? '0x' + '1'.repeat(64);
  const { target, scale, maxOrders, minDelta, maxNotional } = parseArgs(process.argv.slice(2));

  const sdk = new PolymarketSDK({ privateKey: pk });
  await sdk.initialize();
  const myAddr = sdk.tradingService.getAddress();

  console.log(`\n=== Delta Trader (DRY) ===`);
  console.log(`target : ${target}`);
  console.log(`me     : ${myAddr}`);
  console.log(`scale  : ${scale}  (desired = target × ${scale})`);
  console.log();

  const [targetRaw, myRaw] = await Promise.all([
    sdk.wallets.getWalletPositions(target),
    sdk.wallets.getWalletPositions(myAddr),
  ]);

  const targetMap = buildPositionMap(targetRaw.map(p => toSnapshot(p)), { skipRedeemable: true });
  const myMap     = buildPositionMap(myRaw.map(p => toSnapshot(p)),     { skipRedeemable: true });

  console.log(`Target has ${targetMap.size} active assets, I have ${myMap.size}.`);
  console.log();

  const adjustments = computeAdjustments(targetMap, myMap, scale, {
    minDeltaShares: minDelta,
    minTradeValueUsdc: 1,
    maxOrders,
    maxNotionalPerOrderUsdc: maxNotional,
  });

  if (adjustments.length === 0) {
    console.log('No adjustments needed — portfolio already aligned.');
    return;
  }

  console.log(`Planned ${adjustments.length} order(s) (capped to maxOrders=${maxOrders}):\n`);
  const buySlip = 0.02;
  const sellSlip = 0.02;

  for (const [i, a] of adjustments.entries()) {
    const execPrice = a.side === 'BUY'
      ? (a.refPrice * (1 + buySlip)).toFixed(4)
      : (a.refPrice * (1 - sellSlip)).toFixed(4);
    console.log(`  [${i + 1}] ${a.side.padEnd(4)} ${a.size.toFixed(2)} shares @ ref=${a.refPrice.toFixed(4)} exec≈${execPrice}`);
    console.log(`       asset       : ${a.asset}`);
    console.log(`       conditionId : ${a.conditionId}`);
    console.log(`       notional    : $${a.priorityUsdc.toFixed(2)} USDC`);
    console.log(`       title       : ${a.title?.slice(0, 60) ?? 'n/a'}`);
    console.log();
  }

  const totalNotional = adjustments.reduce((s, a) => s + a.priorityUsdc, 0);
  console.log(`Total estimated notional: $${totalNotional.toFixed(2)} USDC`);
}

main().catch(e => { console.error(e); process.exit(1); });
