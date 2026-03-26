# Smart Money Filter — 聪明钱筛选与机器人剔除

基于 `getActivity` 行为数据，对候选钱包进行 bot 倾向评分，用于 copy-trading 筛选。

## 设计依据

- **研究来源**：`.tmp/research-nex/poly-smart-money-filter/final_report.md`
- **引用**：0xIcaruss「Polymarket Has a Bot Problem」、Ratio 博客

## 信号与权重

| 信号 | 描述 | Bot 特征 | 人类特征 |
|------|------|----------|----------|
| intervalStdDev | 交易间隔标准差（秒） | 低（规律如节拍器） | 高（不规则） |
| preciseDecimalRatio | 非整数 USDC 占比 | 高（$47.83） | 低（$50、$100） |
| hourEntropy | 小时分布熵 | 低（24h 均匀） | 高（有睡眠空档） |
| tradeFrequencyPerDay | 日均交易数 | 高（50+） | 低 |

### 扩展信号（研究综述 · 落地优先级）

以下为 **research-nex + search-nex** 检索与社区研究摘要；**GRADE**：A=同行/官方；B=权威博客/技术文档；C=行业实践；D=社区/预印本（需交叉验证）。

| 信号 | Bot 倾向 | 人类倾向 | 证据来源 | 仅用 Data API `Activity` | SDK 字段（`useExtendedSignals: true` 时参与打分） |
|------|----------|----------|----------|--------------------------|------|
| **跨市场短时爆发** | 数秒～数分钟内对 **多个不同 `conditionId`** 连续成交 | 同窗口内较少市场切换 | 0xIcaruss：多市场在 90s 内连续下单案例 [D] | ✅ 可算：短窗内 `conditionId` 去重数峰值 | `distinctMarketsInPeakWindow`（窗宽 `crossMarketWindowMs`，默认 120s） |
| **唯一市场/日覆盖** | 长期活跃于 **极多不同市场**（市场广度） | 市场数少、集中 | 0xInsider：bot 人均市场数远高于人类 [D] | ✅ 可算：去重 `conditionId` ÷ 活跃 UTC 日 | `marketsPerActiveDay` |
| **成交后反应延迟分布** | 相对外部价格/盘口变化 **极短延迟**（秒级） | 分钟级 | 0xIcaruss：重大赔率变动后前几笔常来自同一批 bot [D] | ⚠️ 需 **事件时间序列**：要么接 **WS/盘口**，要么用 **同一市场内** 成交时间差作弱代理 | 完整版需 `RealtimeServiceV2` / CLOB |
| **重复名义金额** | 同一 `usdcSize`（或 `size×price`）**高频重复** | 更随意 | 订单流 bot 检测常见：短窗重复规模 [B/C] | ✅ 可算：四舍五入到分后 **众数桶占比** | `repeatUsdcTop1Share` |
| **买卖侧交替/规律性** | BUY/SELL 相邻成交 **频繁反向**（做市式） | 更随机 | 微观结构文献：报价振荡与算法单 [C] | ✅ 可算：按时间新→旧相邻对的变侧比例 | `sideAlternationRate` |
| **星期/日历熵** | 7 天分布 **均匀**（高熵，无「周末」） | 周末活动少（熵较低） | 行业实践 | ✅ 可算：UTC 星期 0–6 的 Shannon 熵 | `weekdayEntropy`（与 `hourEntropy` 并列；**高熵** 更偏 bot） |
| **限价单占比** | 高（若可得 CLOB 侧） | 低 | 0xIcaruss / Ratio 社区观点 [D] | ❌ `Activity` 未必区分 **市价 vs 限价**；需 CLOB API | 文档级「待数据源」 |
| **订单簿层行为** | 报价距离、撤单率、spoofing 模式 | — | 学术 HFT 检测 [A/C] | ❌ 需 **订单簿/逐笔** | 非本 SDK 默认可用范围 |

**推荐落地顺序（仅 Activity、低成本）**

1. **跨市场爆发** + **唯一市场数/日** — 与 `tradeFrequencyPerDay` 同数据源，实现简单，对齐 0xIcaruss 叙事。  
2. **重复金额占比** — 与 `preciseDecimalRatio` 相关但不同：后者看「小数位」，前者看「同一数字重复」。  
3. **星期熵** — 与 `hourEntropy` 对称，防「只在 UTC 均匀」的变体。  
4. **side 序列规律** — 注意 **做市/套利** 人类也可能高规律 → 权重宜低或仅作 tie-break。

**显式不采用（除非另接数据源）**

- 纯 ML 黑盒分类（无解释、需标注集）  
- 需 IP/设备指纹（链上不可得）

**外部参考（链接）**

- [0xIcaruss — Polymarket Has a Bot Problem](https://medium.com/@0xicaruss/polymarket-has-a-bot-problem-i-spent-2-weeks-figuring-out-whos-actually-human-b8aeef1980b2) [D]  
- [0xInsider — Bots vs Humans on Polymarket](https://0xinsider.com/research/bots-vs-humans-polymarket-trading) [D]  

## API

### `WalletService.getWalletBotLikelihoodScore(address, options?)`

```typescript
const result = await walletService.getWalletBotLikelihoodScore('0x...', {
  preset: 'copyTradeFriendly', // 或 'balanced' | 'leaderboardStrict'；可省略，默认 balanced
  activityLimit: 100,
  scoreThreshold: 0.6, // 省略则用预设内置阈值
  minSample: 20,
  useExtendedSignals: false,
});

// result.botScore ∈ [0, 1]
// result.isLikelyBot === (botScore >= scoreThreshold)
// result.insufficientData === true 当 Trade 数 < minSample
// result.signals 始终包含核心 + 扩展字段（扩展是否参与 botScore 由 useExtendedSignals 决定）
```

**`useExtendedSignals: true` 时**：`botScore = extendedBlendCore × coreFour + (1 − extendedBlendCore) × extendedComposite`（默认 **0.65 / 0.35**）。`extendedComposite` 为五个扩展维度的 **[0,1] bot 倾向分** 的简单平均（见 `computeExtendedBotComposite`）。此时 `getActivity` 的 `limit` 自动 **≥ activityLimitExtendedMin（默认 200）**，以降低短样本噪声。

服务端与单元测试应通过 **`mergeWalletBotFilterOptions(partial?)`** 合并默认值，并对 **NaN/∞、除零用 cap、区间颠倒**（如 repeat cap ≤ low）做规整，避免打分出现非有限数。

### 命名预设 `preset`（已调好，可再覆盖）

合并顺序：**`DEFAULT_WALLET_BOT_OPTIONS`** → **`WALLET_BOT_FILTER_PRESETS[preset]`** → **你在 options 里写的字段**（后者优先）。

| 预设 | 场景 | 设计要点 |
|------|------|----------|
| **`balanced`** | 与早期 SDK 一致 | `scoreThreshold` 0.6、仅核心四维、默认样本与拉取量。 |
| **`copyTradeFriendly`** | **尽量少误杀跟单目标** | **提高** `scoreThreshold`（默认 **0.74**）、略 **收紧** 核心维敏感度（更难凑满 1.0）、**提高** `minSample`、**关闭** `useExtendedSignals`，降低职业/高频真人被误伤。 |
| **`leaderboardStrict`** | **月榜尽量干净** | **降低** `scoreThreshold`（默认 **0.5**）、**略抬高** `intervalStdDevMax`（更易拿到「规律间隔」分）、**略降低** `tradesPerDayMax`（更易拿满「高频」分）、**开启** 扩展五维并略 **提高** 扩展权重、`activityLimit` 更大。 |

**调参原则（对照上表即可）：**

- **少误杀**：优先 **拉高** `scoreThreshold`；其次 **抬高** `minSample`；再动核心：`intervalStdDevMax` **略降**、`tradesPerDayMax` **略升**、`hourEntropyMin` **略降**、`preciseDecimalRatioMax` **略升**（含义见下表「默认阈值」列）。扩展维易误伤宽基交易者，跟单场景默认 **关**。
- **尽量干净**：优先 **拉低** `scoreThreshold`；打开 **`useExtendedSignals`**；核心侧让 `tradesPerDayMax` **略降**、`hourEntropyMin` **略升**；保证 `activityLimit` / `activityLimitExtendedMin` 够大。

```typescript
import { mergeWalletBotFilterOptions, WALLET_BOT_FILTER_PRESETS } from '@catalyst-team/poly-sdk';

// 跟单前评估：友好预设 + 仍可单项覆盖
const opts = mergeWalletBotFilterOptions({
  preset: 'copyTradeFriendly',
  activityLimit: 200,
});

// 只看对象里有哪些键
console.log(WALLET_BOT_FILTER_PRESETS.leaderboardStrict);
```

### 默认阈值（可配置）

| 参数 | 默认 | 说明 |
|------|------|------|
| activityLimit | 100 | 拉取 TRADE 数量 |
| scoreThreshold | 0.6 | ≥ 此值标为 isLikelyBot |
| minSample | 20 | 样本不足时 insufficientData |
| intervalStdDevMax | 120 | 秒，> 此值视为人类 |
| preciseDecimalRatioMax | 0.3 | 非整数占比 < 此不扣分 |
| hourEntropyMin | 2.0 | 熵 < 此加分 |
| tradesPerDayMax | 50 | 日均 > 此加分 |
| useExtendedSignals | false | 为 true 时合并扩展五维 |
| extendedBlendCore | 0.65 | 核心四分权重；扩展为 `1 − 此值` |
| crossMarketWindowMs | 120000 | `distinctMarketsInPeakWindow` 滑窗（毫秒） |
| extendedCrossMarketCap | 5 | 峰值去重市场数达此 → 该维满分 |
| extendedMarketsPerDayCap | 15 | `marketsPerActiveDay` 达此 → 该维满分 |
| extendedRepeatTop1Low / Cap | 0.25 / 0.6 | 众数金额占比线性区 |
| extendedWeekdayEntropyMin / Upper | 2.0 / 2.85 | 低熵→人类端，高熵→bot 端（约 log₂7） |
| extendedSideAltLow / High | 0.52 / 0.9 | 变侧率低→人类，高→bot |
| activityLimitExtendedMin | 200 | 开扩展时 `limit` 下限 |

## SmartMoneyPositionFollow 集成

开启 bot 检查时，默认使用 **`copyTradeFriendly`** 预设（**约 0.74** 判定线，少误杀）。`maxBotScore` 若设置，会作为 **`scoreThreshold`** 并参与 `>` 硬闸。

```typescript
const config: SmartMoneyPositionFollowPhase1Config = {
  targetWalletAddress: '0x...',
  positionScale: 0.05,
  dryRun: true,
  excludeLikelyBots: true,   // 拒绝 bot（默认 copyTradeFriendly）
  maxBotScore: 0.72,         // 可选：显式覆盖阈值；与 isLikelyBot 的 >= 对齐
  botFilterPreset: 'copyTradeFriendly', // 可选：'balanced' | 'leaderboardStrict'
  skipBotCheck: false,       // 为 true 时跳过检查
};
```

- **excludeLikelyBots: true**：`botScore >= scoreThreshold` 时抛出（默认阈值来自 **`copyTradeFriendly`**，未设 `maxBotScore` 时约 **0.74**）
- **maxBotScore**：同时设置 `scoreThreshold`；且 `botScore > maxBotScore` 时拒绝
- **skipBotCheck: true**：跳过 bot 检查（快速启动）

## 样本不足

当 `getActivity` 返回的 TRADE 数 < `minSample` 时：

- 返回 `insufficientData: true`
- `isLikelyBot: false`（不误杀）
- `botScore: 0`

SmartMoneyPositionFollow 在 insufficientData 时仅 log 并继续，不拒绝。

## 高胜率钱包发现（getHighWinRateWalletsFromLeaderboard）

组合排行榜与质量统计，一步拿到高胜率地址，并可选剔除或分离 bot。

**两个时间维度不要混用：**

| 参数 | 含义 |
|------|------|
| `period` | Polymarket **排行榜**周期：`day` / `week` / `month` / `all`，只决定「从哪张榜拉候选地址」 |
| `qualityStatsOptions.windowDays` | **已平仓**里只统计最近 N 天的数据；不设则默认用最近 `closedLimit` 条平仓（按时间从新到旧拉满再算） |

要看 **过去两个月** 的胜率，必须设 **`qualityStatsOptions: { windowDays: 60 }`**，并建议把 **`closedLimit` 提高到 300～400**（否则两个月内平仓很多时会截断样本）。

### API

```typescript
const result = await walletService.getHighWinRateWalletsFromLeaderboard({
  period: 'month',          // 'day' | 'week' | 'month' | 'all'
  leaderboardLimit: 50,     // 候选地址数（排行榜前 N）
  minWinRate: 0.6,          // 最小胜率 [0–1]
  minClosedPositions: 50,   // 最小已关闭仓位数
  botMode: 'include',       // 'include' | 'exclude' | 'separate'
  // exclude/separate 且未传 botFilterPreset 时，默认 leaderboardStrict
  botFilterPreset: 'leaderboardStrict',
  // 不传 botScoreThreshold → 用预设内置线（leaderboardStrict 约 0.5）；传 0.6 可兼容旧习惯
  botScoreThreshold: 0.6,
  concurrency: 5,           // 并发数（避免 API 限流）
});
```

### botMode 三种模式

| botMode | 行为 | 返回结构 |
|---------|------|----------|
| `include` (默认) | 不调用 bot 评分，全部返回 | `{ mode: 'include', wallets }` |
| `exclude` | 评分后剔除 bot | `{ mode: 'exclude', wallets }` |
| `separate` | 评分后分成两列 | `{ mode: 'separate', human, bot }` |

### 示例

```typescript
// 仅高胜率，不区分 bot（最快）
const { wallets } = await walletService.getHighWinRateWalletsFromLeaderboard({
  period: 'month',
  minWinRate: 0.6,
  minClosedPositions: 50,
  botMode: 'include',
});

// 剔除 bot
const { wallets } = await walletService.getHighWinRateWalletsFromLeaderboard({
  botMode: 'exclude',
  botScoreThreshold: 0.6,
});

// 分成人类 / Bot 两列
const { human, bot } = await walletService.getHighWinRateWalletsFromLeaderboard({
  botMode: 'separate',
});
```

### 示例：近两个月高胜率（跟单前筛一轮）

```typescript
// 候选来自「月榜」；胜率 / minClosed 仅统计最近 60 天内已平仓
const { wallets } = await walletService.getHighWinRateWalletsFromLeaderboard({
  period: 'month',
  leaderboardLimit: 30,
  minWinRate: 0.58,
  minClosedPositions: 35, // 60 天内至少这么多笔「已关闭」才保留（可按结果多少调到 25～50）
  botMode: 'exclude',
  botScoreThreshold: 0.6,
  concurrency: 5,
  timeoutMs: 15_000,
  qualityStatsOptions: {
    windowDays: 60,
    closedLimit: 400, // 约 8 页 closed-positions，降低「两个月内很活跃但被截断」的概率
  },
});

// wallets[].address 即可作为后续 Phase1 的 targetWalletAddress 候选
```

### HighWinRateWalletEntry 字段

| 字段 | 类型 | 说明 |
|------|------|------|
| address | string | 钱包地址 |
| winRate | number | 胜率 [0–1] |
| totalClosed | number | 已关闭仓位总数 |
| totalRealizedPnl | number | 已实现总盈亏 (USDC) |
| maxConsecutiveLosses | number | 最大连续亏损次数 |
| pnl | number | 排行榜期间盈亏 |
| volume | number | 排行榜期间成交量 |
| isLikelyBot? | boolean | 是否疑似 bot（exclude/separate 时填充） |
| botScore? | number | Bot 分数 [0–1]（exclude/separate 时填充） |
| pnlConcentration? | object | 盈利集中度（见下），默认会计算 |
| rollingStability? | object | 滚动窗口胜率稳定性（需配置 `qualityStatsOptions.rollingBucketDays`） |
| copySim? | object | 简化跟单模拟结果（需 `qualityStatsOptions.includeCopySim`） |
| qualityWindowNote? | object | 若使用 `windowDays` / `closedAfterMs` 会标注 |

### 扩展：`getTargetWalletQualityStats`

在原有胜率 / 连亏 / 已实现盈亏基础上，支持：

| 能力 | 选项字段 | 说明 |
|------|----------|------|
| **时间分窗** | `windowDays` 或 `closedAfterMs` | 仅用最近一段时间内的已关闭仓位计算主指标 |
| **PnL 集中度** | `includePnlConcentration`（默认 true） | `top1PositiveShare`（最大单笔盈利占正盈利之和）、`hhiPositive`、`top1AbsShare` 等 |
| **滚动稳定性** | `rollingBucketDays` + `minClosedPerRollingBucket` | 对比「最近 bucket 天」与「再往前 bucket 天」的胜率，得到 `score = 1 - \|wr1-wr2\|`（样本不足时 score=0） |
| **跟单模拟** | `includeCopySim: true` + `copySim` | 对同一批 closes 做确定性滑点/延迟毛估（见 `simulateCopyOnClosedPositions`） |

连亏次数按 **时间升序** 的已关闭仓位计算（与旧版按 API 返回顺序不同，更符合「连续」语义）。

### 排行榜一步过滤（可选）

`getHighWinRateWalletsFromLeaderboard` 新增参数（均可选）：

- **`qualityStatsOptions`**：透传给 `getTargetWalletQualityStats`（窗口、滚动桶、跟单模拟等）。
- **`maxTop1PositiveShare`**：剔除「单笔正盈利占比过高」的钱包（防一笔暴富）；会自动打开集中度计算。
- **`minRollingStabilityScore`**：要求 `rollingStability.score` ≥ 阈值（需同时设置 `qualityStatsOptions.rollingBucketDays`）。
- **`minCopySimFollowerPnl`**：要求跟单模拟的 `followerNetPnl` ≥ 阈值（会自动打开 `includeCopySim`）。

示例：近 30 天胜率 + 30 天滚动稳定性 + 限制单笔盈利占比：

```typescript
await walletService.getHighWinRateWalletsFromLeaderboard({
  minWinRate: 0.55,
  minClosedPositions: 20,
  maxTop1PositiveShare: 0.45,
  minRollingStabilityScore: 0.85,
  qualityStatsOptions: {
    windowDays: 30,
    rollingBucketDays: 30,
    closedLimit: 200,
  },
});
```

### 纯函数（高级用法）

SDK 导出 `computePnlConcentration`、`computeRollingStability`、`simulateCopyOnClosedPositions` 等，可在自有数据管道上复用。

### 限流与 API 调用预算

#### 实际调用次数（公式）

记 **`P = ceil(closedLimit / 50)`**（closed positions 每页 50 条，`closedLimit` 默认 200 → **P=4**）。

| `leaderboardLimit` | `botMode` | Data API 调用（单次发现、最坏） |
|---|---|---|
| N | `include` | **1**（`fetchLeaderboard`）+ **N×P**（每地址 `getClosedPositions` 分页） |
| N | `exclude` / `separate` | 上式 + **K×1**（`getActivity`，K = 通过胜率/仓位过滤后的地址数，K≤N） |

示例：N=50、P=4、`include` → 1+200=**201**；若 K=50 再算 bot → +50 ≈ **251**。

> 若还开了 `maxTop1PositiveShare` / `minRollingStabilityScore` / `minCopySimFollowerPnl` 等，仍只在上述 closed 分页与（可选）activity 之内，**不额外增加** Data 端点数。

#### 跟单实测：`SmartMoneyPositionFollowPhase1`（每轮）

以下均为 **Data API**（经 SDK `RateLimiter`，`DATA_API` 默认约 5 并发、最小间隔 100ms），与排行榜发现 **分开累计**。

| 阶段 | 调用 | 每轮次数 |
|------|------|----------|
| `phaseFetch` | `getPositions`（目标 + 自己） | **2** |
| 可选 `minVolume24hUsdc` | `markets.searchMarkets`（**Gamma**，非 Data API） | **1**/轮 |
| `phaseExecute` | `getTickSize`、下单、撤单等（**CLOB**，另计） | 随计划单数变化 |

**steady-state Data API（仅持仓同步）**：

\[
\text{req/min} \approx \frac{120\,000}{T_{\text{poll}}}
\]

- `pollIntervalMs = 60_000` → 约 **2** 次/分钟（仅 positions）。
- `pollIntervalMs = 15_000` → 约 **8** 次/分钟。

若开启 **按 24h 成交量过滤**，Gamma `searchMarkets` 约为 **60_000 / T_poll** 次/分钟（与 Data 配额独立，但仍需防 Gamma/CLOB 侧限流）。

#### 三档场景速算（便于实测前对齐）

假设 **`closedLimit=200`（P=4）**、Data API **300 req/min** 文档口径。

| 档位 | 行为 | Data API 量级 | 备注 |
|------|------|----------------|------|
| **轻** | Phase1，`T_poll=60s`，无 volume 过滤 | ~2/min | 首测、dry-run 推荐 |
| **中** | Phase1，`T_poll=30s`，无 volume 过滤 | ~4/min | 注意 `setInterval` 若叠轮会倍增 |
| **重** | 发现 50 人 + `include` + 同时 Phase1 `T_poll=15s` | 发现 **~201 次 burst** + 运行期 ~8/min | 发现与应用错开分钟执行更稳 |

#### 建议配置

- Polymarket Data API 限速约 **300 次/分钟**；50 地址、P=4 时一整轮发现 ≈ **201** 次，接近单分钟上限，宜 **与跟单轮询错开**，或降低 `leaderboardLimit` / `closedLimit`。
- **集成测试首次运行**：建议 `leaderboardLimit: 5–10` + `timeoutMs: 10_000`，防止挂起。
- 默认 `concurrency: 5`（可调），单个地址失败会跳过并继续（不中断整体）。
- 完整 50 地址约需 15–60 秒（取决于历史数据量与网络速度）。
- **高换手地址**：若依赖 `windowDays`，请同步 **提高 `closedLimit`**，否则窗口内平仓 > N 时统计会被截断（见上文 API 说明）。
- **Phase1**：`pollIntervalMs` 建议 **大于** 单轮 P95/P99 耗时，避免 `setInterval` 与 async 叠轮导致请求与下单并发翻倍。

### 单机（单出口 IP）推荐参数包（可直接照抄）

**前提**：只有一台机器、一条公网出口；同一进程里可能同时跑「排行榜发现」和「Phase1 跟单」。Data API 按文档约 **300 req/min** 共享，故发现阶段 **缩小 N**、跟单 **拉长轮询**，并 **错开执行窗口**。

#### 调度约定（很重要）

| 任务 | 建议 |
|------|------|
| `getHighWinRateWalletsFromLeaderboard` | **不要每分钟跑**；单机建议 **每小时整点 1 次** 或 **手动/定时一天 2～4 次** |
| Phase1 | 可 **7×24** 跑，但 `pollIntervalMs` 用下表 **保守值** |
| 同一分钟 | 尽量避免「整轮发现」与 Phase1 **同一分钟峰值叠在一起**（发现耗掉 ~80～100+ req 时，仍给 Phase1 留余量） |

#### 参数表（已替你填好）

| 参数 | 推荐值 | 说明 |
|------|--------|------|
| `leaderboardLimit` | **20** | N=50、`include` 时约 **201** 次/轮；N=20、`include` 约 **81** 次；`exclude` 再 +K 次 `getActivity`（K≤N），N=20 最坏约 **101** 次 |
| `closedLimit` | **200** | 与默认分页 P=4 一致；目标极高频平仓时再 **300～400** |
| `windowDays` | **30** | 放在 `qualityStatsOptions`；看长期可改 60 |
| `botMode` | **`'exclude'`** | 跟单前剔除疑似机器人；只要列表不要分桶可用 `'include'` + 下游自己筛 |
| `concurrency` | **5** | 与 SDK `DATA_API` limiter 默认并发一致 |
| `timeoutMs` | **12_000** | 单地址质量统计+网络慢时防挂死；仍超时则该地址跳过 |
| `pollIntervalMs`（Phase1） | **90_000** | 单机保守：**~1.33 次/分钟** ×2 positions ≈ **2.7 Data req/min**；若你观测单轮总耗时 &lt;15s 可降到 **60_000** |
| `minVolume24hUsdc`（Phase1） | **先省略** | 首周少打 Gamma；流动性过滤稳定后再设 **5_000～20_000** |
| `maxOrdersPerCycle`（Phase1） | **3** | 实测首周控风险；熟悉后 **5** |
| `dryRun`（Phase1） | **true → 再 false** | 至少先跑满数十个周期再实盘 |
| `excludeLikelyBots` | **true** | 与 `botMode: 'exclude'` 同向 |
| `maxBotScore` | **0.55** | 略严于默认 0.6，实测可放宽到 **0.6** |
| `minWinRate`（Phase1 可选） | **0.55** | 与发现侧 `minWinRate: 0.6` 可二选一更严；这里略松以减少「目标稍降就拒跑」 |
| `maxConsecutiveLosses`（Phase1 可选） | **8** | 按风险偏好 6～12 调整 |

#### 代码片段：`getHighWinRateWalletsFromLeaderboard`（单机版）

```typescript
const { wallets } = await walletService.getHighWinRateWalletsFromLeaderboard({
  period: 'month',
  minWinRate: 0.6,
  minClosedPositions: 50,
  leaderboardLimit: 20,
  botMode: 'exclude',
  concurrency: 5,
  timeoutMs: 12_000,
  qualityStatsOptions: {
    closedLimit: 200,
    windowDays: 30,
    // 需要排行榜一步过滤时再开：
    // includePnlConcentration: true,
    // rollingBucketDays: 30,
    // includeCopySim: true,
  },
});
```

#### 代码片段：`SmartMoneyPositionFollowPhase1Config`（单机版）

```typescript
const phase1Config: SmartMoneyPositionFollowPhase1Config = {
  targetWalletAddress: '0x…',
  positionScale: 0.05,
  dryRun: true, // 验证后改为 false
  pollIntervalMs: 90_000,
  maxOrdersPerCycle: 3,
  // minVolume24hUsdc: 10_000, // 稳定后再开
  minWinRate: 0.55,
  maxConsecutiveLosses: 8,
  excludeLikelyBots: true,
  maxBotScore: 0.55,
  buySlippage: 0.02,
  sellSlippage: 0.02,
};
```

#### 单机下一分钟峰值（心算校验）

- **仅 Phase1**（上表）：Data ≈ **120 / 90 × 2 ≈ 2.7 req/min**（加安全余量按 **3～4** 计亦可）。
- **仅发现**（N=20，P=4，`exclude` 且 K≈20）：约 **1 + 20×4 + 20 = 101** 次，宜落在 **独立一分钟** 内执行，勿与别的大批量 Data 任务并行。

## 故障排查：`TypeError: fetch failed` / `UND_ERR_CONNECT_TIMEOUT` / `schannel: failed to receive handshake`

### 两种错误的区别

| 错误 | 层级 | 含义 |
|------|------|------|
| `UND_ERR_CONNECT_TIMEOUT` | **TCP 建连层** | 完全连不上，IP/端口被拦截 |
| `schannel: failed to receive handshake` (curl 35) | **TLS 握手层** | TCP 连上了，但握手被网络设备中断（SNI 过滤） |

**Schannel 错误** 说明 443 端口可达，但 TLS ClientHello 里的 SNI（域名）被识别并重置，是 **SNI-based 过滤**，不是服务器问题。

> Node v20 的 `globalThis.fetch` **不自动读取 `HTTPS_PROXY` 环境变量**。SDK 已在 `src/core/polymarket-http.ts` 里接入 undici `ProxyAgent` / `EnvHttpProxyAgent`，支持通过环境变量走本地代理。

### 解决步骤

#### 第 1 步：找到本地代理端口

| 工具 | 常见 HTTP 代理端口 |
|------|------------------|
| Clash | `http://127.0.0.1:7890` |
| v2rayN | `http://127.0.0.1:10809` |
| Shadowsocks | 需在客户端开启 HTTP 转发后使用 |

**验证代理有效（PowerShell）：**

```powershell
curl.exe --proxy "http://127.0.0.1:7890" -I "https://data-api.polymarket.com/v1/leaderboard?timePeriod=MONTH&orderBy=PNL&category=OVERALL&limit=1&offset=0"
```

返回 `HTTP/2 200` 即可继续。

#### 第 2 步：通过代理安装依赖（解决 pnpm install 失败）

```powershell
$env:HTTPS_PROXY = "http://127.0.0.1:7890"   # 换成你实际端口
$env:HTTP_PROXY  = "http://127.0.0.1:7890"
pnpm install
```

pnpm 自动读取 `HTTPS_PROXY`；安装成功后 `node_modules/undici` 会存在。

#### 第 3 步：运行筛选脚本

```powershell
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
pnpm exec tsx scripts/smart-money/08-screen-high-win-rate-2m.ts
```

SDK 启动时会打印：  
`[polymarket-http] Using proxy: http://127.0.0.1:7890 (connectTimeout: 60000ms)`

#### 可选：拉长超时（慢链路）

```powershell
$env:POLY_HTTP_CONNECT_TIMEOUT_MS = "120000"
```

#### 若 `undici` 仍未加载

启动时看到 `[polymarket-http] undici not loadable` → 说明 `pnpm install` 没装成功，重走第 2 步。

## 相关

- [copy-trading-data-sources.md](copy-trading-data-sources.md) — 数据源对比
- [poly-market-bot-earning-knowledge-base.md](strategies/poly-market-bot-earning-knowledge-base.md) — 策略知识库
