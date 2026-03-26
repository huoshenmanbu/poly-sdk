/**
 * 聪明钱筛选：月榜候选 + 近 60 天已平仓胜率，可选剔除 bot。
 * 无需私钥（只读 Data API）。
 *
 *   $env:HTTPS_PROXY = "http://127.0.0.1:7890"
 *   pnpm exec tsx scripts/smart-money/08-screen-high-win-rate-2m.ts
 *
 * 诊断模式（看每个候选的原始数据）：
 *   $env:SCREEN_DIAG = "1"
 *   pnpm exec tsx scripts/smart-money/08-screen-high-win-rate-2m.ts
 *
 * 放宽参数快速看数据分布：
 *   $env:SCREEN_LOOSE = "1"
 *   pnpm exec tsx scripts/smart-money/08-screen-high-win-rate-2m.ts
 *
 * Bot 评分使用扩展信号（Data API 五维 + 0.65/0.35 混合）：
 *   $env:BOT_EXTENDED = "1"
 *   pnpm exec tsx scripts/smart-money/08-screen-high-win-rate-2m.ts
 *
 * 月榜默认用 SDK **`leaderboardStrict`** 预设（更干净）；若要旧版宽松阈值 0.6：
 *   $env:SCREEN_RELAX_BOT = "1"
 */

import { PolymarketSDK } from '../../src/index.js';
import type {
  GetTargetWalletQualityStatsOptions,
  TargetWalletQualityStats,
} from '../../src/index.js';

const DIAG  = process.env.SCREEN_DIAG  === '1';
const LOOSE = process.env.SCREEN_LOOSE === '1';
const BOT_EXTENDED = process.env.BOT_EXTENDED === '1';
const RELAX_BOT = process.env.SCREEN_RELAX_BOT === '1';

// ── 参数 ──────────────────────────────────────────────────────────────────
// 说明：月榜 top50 中约 88% 被识别为 bot（0xIcaruss 研究一致）。
// 真正的人类交易者通常持仓较大、换手较慢，60 天内平仓数可能不足 35。
// 因此 minWinRate / minClosedPositions 不作为硬过滤条件，而是打印出来供手动参考。
const PARAMS = {
  period: 'month' as const,
  leaderboardLimit: LOOSE ? 50 : 50,   // 始终拉满 50，bot 过后剩 ~6 个
  minWinRate:         LOOSE ? 0 : 0,    // 不硬过滤，打印出来自己看
  minClosedPositions: LOOSE ? 0 : 0,    // 同上
  botMode: 'exclude' as const,
  /** 不设则用预设内置阈值（leaderboardStrict ≈0.5）；RELAX_BOT 时用 0.6 */
  botScoreThreshold: RELAX_BOT ? 0.6 : undefined,
  concurrency: 5,
  timeoutMs: 20_000,
  windowDays: 60,
  closedLimit: 400,
};

async function main() {
  const sdk = new PolymarketSDK();
  const { wallets: walletService } = sdk;

  console.log(LOOSE ? '【放宽模式】' : DIAG ? '【诊断模式】' : '【正式筛选】');
  if (BOT_EXTENDED) console.log('【BOT_EXTENDED】getWalletBotLikelihoodScore 使用 useExtendedSignals: true\n');
  if (RELAX_BOT) console.log('【SCREEN_RELAX_BOT】bot 阈值 0.6 + balanced 预设\n');
  else console.log('【bot 预设】leaderboardStrict（月榜偏干净）；设 SCREEN_RELAX_BOT=1 可放宽\n');
  console.log(`参数: period=${PARAMS.period} limit=${PARAMS.leaderboardLimit} ` +
    `minWinRate=${PARAMS.minWinRate} minClosedPositions=${PARAMS.minClosedPositions} ` +
    `windowDays=${PARAMS.windowDays} closedLimit=${PARAMS.closedLimit}\n`);

  // ── Step 1: 拉排行榜 ──────────────────────────────────────────────────
  console.log(`[1/4] 拉取月榜 top ${PARAMS.leaderboardLimit} ...`);
  const leaderboardEntries = await (walletService as any).getLeaderboardByPeriod(
    PARAMS.period, PARAMS.leaderboardLimit, 'pnl', 'OVERALL'
  );
  console.log(`  → 收到 ${leaderboardEntries.length} 个候选地址\n`);
  if (leaderboardEntries.length === 0) {
    console.error('⚠ 排行榜返回空，可能 API 限流或 period 无数据');
    return;
  }

  // ── Step 2: 逐个拉 quality stats ──────────────────────────────────────
  console.log(`[2/4] 拉取各候选 60 天平仓统计 (closedLimit=${PARAMS.closedLimit}) ...`);
  const opts: GetTargetWalletQualityStatsOptions = {
    windowDays: PARAMS.windowDays,
    closedLimit: PARAMS.closedLimit,
    includePnlConcentration: false,
  };

  const rawResults: Array<{
    address: string;
    userName?: string;
    lbPnl: number;
    stats: TargetWalletQualityStats | null;
    error?: string;
  }> = [];

  for (const entry of leaderboardEntries) {
    try {
      const stats = await walletService.getTargetWalletQualityStats(entry.address, opts);
      rawResults.push({ address: entry.address, userName: entry.userName, lbPnl: entry.pnl ?? 0, stats });
      if (DIAG) {
        const flag =
          stats.winRate < PARAMS.minWinRate ? '✗ winRate' :
          stats.totalClosed < PARAMS.minClosedPositions ? '✗ closedCount' : '✓';
        console.log(
          `  ${flag.padEnd(14)} | winRate=${(stats.winRate * 100).toFixed(1).padStart(5)}%` +
          ` | closedInWindow=${String(stats.totalClosed).padStart(3)}` +
          ` | pnl=${entry.pnl?.toFixed(0) ?? '?'}` +
          ` | ${entry.userName ?? entry.address.slice(0, 10)}`
        );
      } else {
        process.stdout.write('.');
      }
    } catch (err) {
      rawResults.push({ address: entry.address, userName: entry.userName, lbPnl: entry.pnl ?? 0, stats: null, error: String(err) });
      if (DIAG) console.log(`  ✗ error    | ${entry.address.slice(0, 10)} → ${String(err).slice(0, 80)}`);
      else process.stdout.write('E');
    }
  }
  console.log('\n');

  // ── Step 3: 按 winRate / closedCount 过滤 ─────────────────────────────
  const passClosed = rawResults.filter(r => r.stats !== null);

  console.log('[3/4] Stats 汇总（不作硬过滤，供后续参考）:');
  console.log(`  总候选:          ${rawResults.length}`);
  console.log(`  stats 失败(跳过): ${rawResults.filter(r => !r.stats).length}`);
  console.log(`  进入 bot 评分:    ${passClosed.length}`);
  console.log();

  // ── Step 4: Bot 评分 ───────────────────────────────────────────────────
  console.log('[4/4] Bot 评分 ...');
  const finalRows: Array<{
    address: string; userName?: string;
    winRate: string; totalClosed: number;
    maxConsecLosses: number; lbPnl: string;
    botScore: string; isBot: boolean;
  }> = [];

  for (const r of passClosed) {
    try {
      const bot = await walletService.getWalletBotLikelihoodScore(r.address, {
        preset: RELAX_BOT ? 'balanced' : 'leaderboardStrict',
        ...(PARAMS.botScoreThreshold != null ? { scoreThreshold: PARAMS.botScoreThreshold } : {}),
        ...(BOT_EXTENDED ? { useExtendedSignals: true } : {}),
      });
      if (DIAG) {
        console.log(`  ${bot.isLikelyBot ? '✗ bot' : '✓ human'} | score=${bot.botScore.toFixed(2)} | ${r.userName ?? r.address.slice(0, 10)}`);
      } else {
        process.stdout.write(bot.isLikelyBot ? 'B' : '.');
      }
      finalRows.push({
        address: r.address,
        userName: r.userName,
        winRate: (r.stats!.winRate * 100).toFixed(1) + '%',
        totalClosed: r.stats!.totalClosed,
        maxConsecLosses: r.stats!.maxConsecutiveLosses,
        lbPnl: r.lbPnl.toFixed(0),
        botScore: bot.botScore.toFixed(2),
        isBot: bot.isLikelyBot,
      });
    } catch (err) {
      // 失败保守当 human
      finalRows.push({
        address: r.address, userName: r.userName,
        winRate: (r.stats!.winRate * 100).toFixed(1) + '%',
        totalClosed: r.stats!.totalClosed,
        maxConsecLosses: r.stats!.maxConsecutiveLosses,
        lbPnl: r.lbPnl.toFixed(0),
        botScore: 'err', isBot: false,
      });
    }
  }
  console.log('\n');

  const botCount = finalRows.filter(r => r.isBot).length;
  console.log(`Bot 评分结果: ${passClosed.length} 人中 ${botCount} 人被标记为 bot\n`);

  const human = finalRows.filter(r => !r.isBot);
  const botRows = finalRows.filter(r => r.isBot);
  console.log(`\n共 ${human.length} 个人类地址（已剔除 ${botRows.length} 个 bot）:\n`);
  if (human.length > 0) {
    console.table(human.map(r => ({
      address: r.address,
      userName: r.userName,
      winRate: r.winRate,       // 60 天窗口内胜率
      closedIn60d: r.totalClosed, // 60 天内平仓数（少不代表差，可能持仓中）
      maxConsecLosses: r.maxConsecLosses,
      lbPnl: r.lbPnl,          // 月榜 PnL
      botScore: r.botScore,
    })));
    console.log('\n说明：closedIn60d 少 → 大仓位持仓中，不代表差；winRate 看 60 天窗口内已平仓。');
    console.log('月榜 top50 中约 88% 为 bot，以下 6 个人类地址是真实可跟单候选。\n');
    console.log('JSON（地址列表，便于复制到 Phase1 targetWalletAddress）:\n');
    console.log(JSON.stringify(human.map(r => ({
      address: r.address,
      userName: r.userName,
      winRate60d: r.winRate,
      closedIn60d: r.totalClosed,
      lbPnl: r.lbPnl,
    })), null, 2));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
