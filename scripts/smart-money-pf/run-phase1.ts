/**
 * SmartMoney Position Follow — Phase 1 runner
 *
 * Mirrors the **portfolio weights** of a target wallet, not individual trades.
 * Each cycle: fetch target + my positions → diff → BUY/SELL limit orders.
 *
 * Env:
 *   POLYMARKET_PRIVATE_KEY  — required (signer + "my wallet" default)
 *
 * Usage:
 *   pnpm exec tsx scripts/smart-money-pf/run-phase1.ts --target 0x...
 *   pnpm exec tsx scripts/smart-money-pf/run-phase1.ts --target 0x... --live --scale 0.05 --cycles 3
 */

import {
  PolymarketSDK,
  SmartMoneyPositionFollowPhase1,
  type SmartMoneyPositionFollowPhase1Config,
} from '../../src/index.js';

function parseArgs(argv: string[]) {
  const flag = (name: string) => argv.includes(`--${name}`);
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const num = (name: string, def: number) => {
    const v = parseFloat(arg(name) ?? '');
    return Number.isFinite(v) && v > 0 ? v : def;
  };
  const int = (name: string, def?: number) => {
    const v = parseInt(arg(name) ?? '', 10);
    return Number.isFinite(v) && v > 0 ? v : def;
  };

  const target = arg('target');
  if (!target) {
    console.error('--target <walletAddress> is required');
    process.exit(1);
  }

  const minWinRate = arg('min-win-rate');
  const maxConsecutiveLosses = arg('max-consecutive-losses');
  const minVolume = arg('min-volume');

  return {
    target,
    dryRun: !flag('live'),
    scale: num('scale', 0.05),
    cycles: int('cycles'),
    intervalSec: num('interval', 120),
    maxOrders: int('max-orders') ?? 5,
    maxNotional: int('max-notional'),
    myWallet: arg('my-wallet'),
    minWinRate: minWinRate !== undefined ? parseFloat(minWinRate) : undefined,
    maxConsecutiveLosses: maxConsecutiveLosses !== undefined ? parseInt(maxConsecutiveLosses, 10) : undefined,
    skipTargetValidation: flag('skip-target-validation'),
    minVolume24hUsdc: minVolume !== undefined ? parseFloat(minVolume) : undefined,
    maxDrawdownFraction: arg('max-drawdown') !== undefined ? parseFloat(arg('max-drawdown')!) : undefined,
  };
}

async function main() {
  const pk = process.env.POLYMARKET_PRIVATE_KEY;
  if (!pk) {
    console.error('Set POLYMARKET_PRIVATE_KEY');
    process.exit(1);
  }

  const {
    target,
    dryRun,
    scale,
    cycles,
    intervalSec,
    maxOrders,
    maxNotional,
    myWallet,
    minWinRate,
    maxConsecutiveLosses,
    skipTargetValidation,
    minVolume24hUsdc,
    maxDrawdownFraction,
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
    minDeltaShares: 1,
    skipRedeemable: true,
    minWinRate,
    maxConsecutiveLosses,
    skipTargetValidation,
    minVolume24hUsdc,
    maxDrawdownFraction,
  };

  console.log('=== SmartMoney Position Follow Phase 1 ===');
  console.log(
    JSON.stringify(
      { ...config, dryRunLabel: dryRun ? 'DRY (no submit)' : 'LIVE' },
      null,
      2
    )
  );

  const sdk = await PolymarketSDK.create({ privateKey: pk });
  const bot = new SmartMoneyPositionFollowPhase1(
    {
      wallets: sdk.wallets,
      trading: sdk.tradingService,
      markets: config.minVolume24hUsdc ? sdk.markets : undefined,
    },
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
