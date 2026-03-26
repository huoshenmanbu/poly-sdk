/**
 * scripts/smart-money-position-following/04-multi-target-dryrun.ts
 *
 * 并发跟单多个目标地址 — 默认 DRY RUN（不下单）。
 * 每个目标独立运行 SmartMoneyPositionFollowPhase1，日志带地址前缀方便区分。
 *
 * 内置 5 个候选地址（低频持有 + 多市场分散型）：
 *   0x8c80d213  低频51.9天 有买卖
 *   0xc2e7800b  低频56.3天 100%买
 *   0xe72bb501  124市场 20.9天 有买卖
 *   0xc65ca475  87市场
 *   0xed107a85  61市场
 *
 * 用法：
 *   # 干跑（只看 plan，不下单）
 *   pnpm exec tsx scripts/smart-money-position-following/04-multi-target-dryrun.ts
 *
 *   # 指定轮数
 *   pnpm exec tsx scripts/smart-money-position-following/04-multi-target-dryrun.ts --cycles 3
 *
 *   # 调整轮询间隔（秒）
 *   pnpm exec tsx scripts/smart-money-position-following/04-multi-target-dryrun.ts --interval 60
 *
 *   # 自定义跟单比例（5% = 0.05）
 *   pnpm exec tsx scripts/smart-money-position-following/04-multi-target-dryrun.ts --scale 0.05
 *
 *   # 只跑指定地址（逗号分隔）
 *   pnpm exec tsx scripts/smart-money-position-following/04-multi-target-dryrun.ts --targets 0x8c80d213...,0xe72bb501...
 *
 *   # LIVE 模式（真实下单，需要 POLYMARKET_PRIVATE_KEY）
 *   pnpm exec tsx scripts/smart-money-position-following/04-multi-target-dryrun.ts --live --scale 0.02
 *
 * 环境变量：
 *   POLYMARKET_PRIVATE_KEY  私钥（live 模式必须；dry-run 模式可省略）
 */

import { ethers } from 'ethers';
import {
  PolymarketSDK,
  SmartMoneyPositionFollowPhase1,
  type SmartMoneyPositionFollowPhase1Config,
} from '../../src/index.js';

// ── 内置候选地址 ─────────────────────────────────────────────────────────────
const DEFAULT_TARGETS: { address: string; label: string }[] = [
  { address: '0x8c80d213c0cbad777d06ee3f58f6ca4bc03102c3', label: '8c80(低频51d)' },
  { address: '0xc2e7800b5af46e6093872b177b7a5e7f0563be51', label: 'c2e7(低频56d)' },
  { address: '0xe72bb501df5306c75c89383d48a1e81073fbb0a0', label: 'e72b(124市场)' },
  { address: '0xc65ca4755436f82d8eb461e65781584b8cadea39', label: 'c65c(87市场)' },
  { address: '0xed107a85a4585a381e48c7f7ca4144909e7dd2e5', label: 'ed10(61市场)' },
];

// ── CLI 解析 ──────────────────────────────────────────────────────────────────
function parseArgs(argv: string[]) {
  const flag = (name: string) => argv.includes(`--${name}`);
  const arg  = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const num  = (name: string, def: number) => { const v = parseFloat(arg(name) ?? ''); return Number.isFinite(v) && v > 0 ? v : def; };
  const int  = (name: string, def?: number) => { const v = parseInt(arg(name) ?? '', 10); return Number.isFinite(v) && v > 0 ? v : def; };

  const targetsRaw = arg('targets');
  const targets = targetsRaw
    ? targetsRaw.split(',').map(a => a.trim()).filter(Boolean).map(address => ({
        address,
        label: address.slice(2, 6) + '…',
      }))
    : DEFAULT_TARGETS;

  return {
    live:        flag('live'),
    scale:       num('scale', 0.05),
    cycles:      int('cycles'),
    intervalSec: num('interval', 120),
    maxOrders:   int('max-orders') ?? 5,
    maxNotional: int('max-notional'),
    myWallet:    arg('my-wallet'),
    targets,
  };
}

// ── 带前缀的 logger ────────────────────────────────────────────────────────────
function makeLogger(prefix: string) {
  return (msg: string, data?: Record<string, unknown>) => {
    const line = `[${prefix}] ${msg}`;
    if (data) {
      console.log(line, JSON.stringify(data, null, 2));
    } else {
      console.log(line);
    }
  };
}

type RunOpts = ReturnType<typeof parseArgs> & { myWallet?: string };

// ── 单目标运行器 ───────────────────────────────────────────────────────────────
async function runTarget(
  sdk: PolymarketSDK,
  target: { address: string; label: string },
  opts: RunOpts
): Promise<void> {
  const log = makeLogger(target.label);
  log(`启动跟单 ${target.address}`);

  const config: SmartMoneyPositionFollowPhase1Config = {
    targetWalletAddress: target.address,
    positionScale:       opts.scale,
    dryRun:              !opts.live,
    pollIntervalMs:      opts.intervalSec * 1000,
    maxCycles:           opts.cycles,
    maxOrdersPerCycle:   opts.maxOrders,
    maxNotionalPerOrderUsdc: opts.maxNotional,
    minDeltaShares:      1,
    skipRedeemable:      true,
    // dry-run 时用 myWalletAddress 绕过 tradingService.getAddress()
    // live 时如有真实私钥会自动推导地址，myWalletAddress 省略
    myWalletAddress:     opts.live ? undefined : opts.myWallet,
    // 这些地址已经过独立分析，跳过自动 bot 检测和胜率检测
    skipBotCheck:        true,
    skipTargetValidation: true,
  };

  const bot = new SmartMoneyPositionFollowPhase1(
    {
      wallets:  sdk.wallets,
      trading:  sdk.tradingService,
      markets:  sdk.markets,
    },
    config,
    log
  );

  try {
    await bot.run();
    log('完成');
  } catch (e) {
    log(`错误: ${String(e)}`);
  }
}

// ── MAIN ──────────────────────────────────────────────────────────────────────
async function main() {
  const opts = parseArgs(process.argv.slice(2));

  const pk = process.env.POLYMARKET_PRIVATE_KEY;
  if (opts.live && !pk) {
    console.error('❌ --live 模式需要设置 POLYMARKET_PRIVATE_KEY');
    process.exit(1);
  }

  // dry-run 时从私钥派生真实地址（如有），用作 myWalletAddress 观察"我的仓位"
  // 没有私钥则留空（策略将 myPositions 视为空仓，完整展示 target 的计划调仓）
  let myWallet = opts.myWallet;
  if (!opts.live && !myWallet && pk) {
    try {
      myWallet = new ethers.Wallet(pk).address;
      console.log(`  myWallet (从私钥派生): ${myWallet}`);
    } catch { /* 忽略无效私钥 */ }
  }
  const resolvedOpts = { ...opts, myWallet };

  // dry-run: 直接用构造函数，不调 initialize()（不注册 API key，无需私钥）
  // live:    必须 create() 完成 TradingService 初始化
  const sdk = opts.live
    ? await PolymarketSDK.create({ privateKey: pk! })
    : new PolymarketSDK({ privateKey: pk ?? ('0x' + '1'.repeat(64)) });

  console.log('═'.repeat(70));
  console.log(`  Multi-Target Position Follow  |  ${opts.live ? '🔴 LIVE' : '🟡 DRY RUN'}`);
  console.log(`  地址数: ${opts.targets.length}  |  scale: ${opts.scale}  |  间隔: ${opts.intervalSec}s  |  cycles: ${opts.cycles ?? '∞'}`);
  console.log('═'.repeat(70));
  for (const t of opts.targets) {
    console.log(`  ${t.label.padEnd(14)}  ${t.address}`);
  }
  console.log('═'.repeat(70) + '\n');

  // 并发启动所有目标
  await Promise.allSettled(resolvedOpts.targets.map(t => runTarget(sdk, t, resolvedOpts)));

  sdk.stop();
  console.log('\n所有目标完成。');
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
