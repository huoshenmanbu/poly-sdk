/**
 * scripts/smart-money-position-following/03-execution-loop.ts
 *
 * LIVE execution loop:
 *   - Each cycle: cancel stale orders → compute delta → BUY/SELL limit orders
 *   - Explicit pre-flight: SELL requires token availability
 *   - Circuit breakers: consecutive full-rejection, cumulative rate, deviation
 *   - Observe: open positions, order count, rejection histogram
 *
 * Usage:
 *   pnpm exec tsx scripts/smart-money-position-following/03-execution-loop.ts \
 *     --target 0x... --scale 0.05 --cycles 5 --interval 120
 *
 * WARNING: Places real limit orders. Use --dry first (02-delta-trader.ts).
 */

import {
  PolymarketSDK,
  SmartMoneyPositionFollowPhase1,
  type SmartMoneyPositionFollowPhase1Config,
} from '../../src/index.js';

function parseArgs(argv: string[]) {
  const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const num = (name: string, def: number) => { const v = parseFloat(arg(name) ?? ''); return Number.isFinite(v) && v > 0 ? v : def; };
  const int = (name: string, def?: number) => { const v = parseInt(arg(name) ?? '', 10); return Number.isFinite(v) && v > 0 ? v : def; };

  const target = arg('target');
  if (!target) { console.error('--target <address> required'); process.exit(1); }

  return {
    target: target!,
    scale:        num('scale', 0.05),
    intervalSec:  num('interval', 120),
    cycles:       int('cycles'),
    maxOrders:    int('max-orders') ?? 5,
    maxNotional:  arg('max-notional') ? parseFloat(arg('max-notional')!) : undefined,
    minDelta:     num('min-delta', 1),
    myWallet:     arg('my-wallet'),
    maxConsecRej: int('max-consec-rej') ?? 3,
    maxDevCycles: int('max-dev-cycles') ?? 5,
    dryRun:       argv.includes('--dry'),
  };
}

async function main() {
  const pk = process.env.POLYMARKET_PRIVATE_KEY;
  if (!pk) { console.error('Set POLYMARKET_PRIVATE_KEY'); process.exit(1); }

  const {
    target, scale, intervalSec, cycles, maxOrders, maxNotional,
    minDelta, myWallet, maxConsecRej, maxDevCycles, dryRun,
  } = parseArgs(process.argv.slice(2));

  const config: SmartMoneyPositionFollowPhase1Config = {
    targetWalletAddress: target,
    positionScale: scale,
    dryRun,
    pollIntervalMs: intervalSec * 1000,
    maxCycles: cycles,
    maxOrdersPerCycle: maxOrders,
    maxNotionalPerOrderUsdc: maxNotional,
    myWalletAddress: myWallet,
    minDeltaShares: minDelta,
    skipRedeemable: true,
    buySlippage: 0.02,
    sellSlippage: 0.02,
    maxConsecutiveRejectionCycles: maxConsecRej,
    maxCumulativeRejectionRate: 0.8,
    maxDeviationFraction: 0.3,
    maxDeviationCycles: maxDevCycles,
  };

  console.log(`=== SmartMoney Position Following — 03 ${dryRun ? 'DRY' : 'LIVE'} Execution Loop ===`);
  if (!dryRun) console.log('!! LIVE MODE — real orders will be placed !!');
  console.log(JSON.stringify(config, (k, v) => v instanceof Set ? [...v] : v, 2));
  console.log();

  const sdk = await PolymarketSDK.create({ privateKey: pk });

  if (!dryRun) {
    try {
      const bal = await sdk.tradingService.getBalanceAllowance('COLLATERAL');
      console.log(`Pre-flight: USDC balance=${bal.balance}, allowance=${bal.allowance}\n`);
    } catch {
      console.warn('Could not fetch balance (continuing)');
    }
  }

  const bot = new SmartMoneyPositionFollowPhase1(
    { wallets: sdk.wallets, trading: sdk.tradingService },
    config
  );
  await bot.run();
  sdk.stop();
  console.log('Done.');
}

main().catch(e => { console.error(e); process.exit(1); });
