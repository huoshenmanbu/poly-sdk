# poly-market 机器人策略知识库（偏可验证）

> 本文把你“如何做一个更像能长期跑的 bot”所需要的策略、风控、验证指标，按 `@catalyst-team/poly-sdk` 项目现有能力做了归纳。
>
> 重要：加密/预测市场不存在确定收益；本文目标是做出**偏正期望**且**可诊断、可迭代**的策略框架。

---

## 0. 你要解决的问题（别从“预测”开始）

用 bot 赚钱通常不是靠“判断涨跌”，而是把以下问题做成闭环：

1. 机会识别：什么时候有足够边际可赚
2. 执行质量：下单到成交的滑点/失败/部分成交
3. 资金风险：裸露敞口、回撤、超时/异常退出
4. 验证归因：估算利润 vs 实际利润差多少、差在哪里

本项目已经把交易数据面与执行面拆开：你应优先复用内核策略（套利/短周期错价/DCA式跟单），然后用你自己的风控与统计把它变成可长期运行的系统。

---

## 1. 三个“可复用策略内核”（建议从 1 到 3 依次落地）

### 1.1 CTF 订单簿套利（`ArbitrageService`）

**目标**  
当订单簿出现“有效价格”错配时，计算 `YES + NO` 的合成成本/收益是否跨过阈值，然后用 `CTF merge/sell` 锁定收益。

**数据面（你复用什么）**
- WebSocket 订单簿更新：驱动实时机会判断
- `effective prices`：考虑 Polymarket 订单簿镜像关系（不要简单相加）

**执行闭环（你需要自己补的部分）**
- 机会阈值：只在 `profitThreshold` 以上才进入
- 订单大小与余额约束：避免部分成交导致的失配/敞口
- 交易冷却与并发保护：避免重复触发/抢跑

**关键风控参数（初期建议保守）**
- `profitThreshold`：先设大一些（例如 0.5% 起步，再逐步下调）
- `executionCooldown`：减少重复执行与成交成本侵蚀
- `sizeSafetyFactor`：用较小的深度比例，降低滑点与部分成交风险

**可复用代码/结构**
- `src/services/arbitrage-service.ts`（核心状态机、机会检测、执行、balancing/settle）

---

### 1.2 15m UP/DOWN Dip Arbitrage（`DipArbService`）

**目标**  
在 Polymarket 15 分钟 UP/DOWN 市场中，利用短周期“情绪性瞬时错价”触发两腿对冲：
- Leg1：买入暴跌侧
- Leg2：等另一侧价格也下降后买入
- 成本足够低时锁定正利润；并处理 Leg2 超时的应急退出

**数据面（你复用什么）**
- `RealtimeServiceV2`：UP/DOWN 两边订单簿 + underlying（Chainlink）价格
- Leg1 的触发依赖滑动窗口跌幅检测

**执行闭环（你需要自己补的部分）**
- 阈值门槛的调参：`dipThreshold` / `sumTarget` / `maxSlippage`
- 超时策略的损益：`leg2TimeoutSeconds` 导致的“半成型循环”应被统计
- 日志与归因：记录每一轮 Leg1/Leg2 的成交价偏差

**关键风控参数（初期建议保守）**
- `slidingWindowMs`：固定用策略默认的“短窗口”，不要一开始就拉长
- `dipThreshold`：先用偏高的触发门槛（减少噪音触发）
- `sumTarget`：Leg2 必须把总成本压在目标以下
- `maxSlippage`：执行偏差容忍度（偏小更稳但可能更少成交）
- `leg2TimeoutSeconds`：超时退出，避免未对冲敞口无限拖延

**可复用代码/结构**
- `src/services/dip-arb-service.ts`（策略状态机、两腿执行、merge/redeem 处理）
- `scripts/dip-arb/auto-trade.ts`（可直接跑的自动交易脚本/日志输出）

---

### 1.3 聪明钱跟单/复制（`SmartMoneyService`）

**目标**  
不做“预测”，而是复制其它钱包的交易行为；你的收益（如果有）来自：
- 复制的方向/时机本身可能有 alpha
- 你通过更好的执行质量与过滤降低成本

**数据面（本项目推荐）**
- Data API `/activity`（轮询，延迟通常在秒级）
- 可选 mempool 检测（需要额外 WSS 配置；用于更低延迟）

**执行闭环（你需要自己补的部分）**
- 过滤：`minTradeSize`、`priceRange`、`tradeFilter`、`sideFilter`
- 下单模式：尽量用 `limit`（配合 `limitPriceOffset` / 拆单）来控制成交价
- 成本统计：复制的成交价相对目标价格差多少

**关键风控参数（初期建议）**
- `dryRun=true` 先跑出统计，再切换真实执行
- `topN` 不要一开始就无限大：先小规模、观察跳过/失败/滑点
- `maxSlippage` 设得相对严格；宁愿少成交也不要把利润吃没

**可复用代码/结构**
- `src/services/smart-money-service.ts`
- `scripts/smart-money/04-auto-copy-trading.ts`（完整自动跟单示例，DRY_RUN 可切）
- `scripts/test-copy-trading-e2e.ts` / `scripts/test-copy-trading-full-e2e.ts`（E2E 延迟/生命周期验证）

---

## 2. “赚钱 bot”的路线图（建议按阶段验收，而不是一次到位）

### Phase A：只跑监控，不下真实单
- 只启策略的 monitor/信号输出
- 输出每个策略的：
  - 命中次数/机会次数
  - 估算利润分布（用策略内部估算）
  - 触发参数的边际敏感性（例如 dipThreshold 从 15%→12% 命中变化）

### Phase B：小资金真实执行（可回滚）
- 固定用最小量级（从满足 Polymarket 最小订单开始）
- 记录每笔：
  - 触发时的估算价格 vs 实际成交价
  - 订单是否成功、部分成交率
  - realized PnL 与估算 PnL 的偏差

### Phase C：做风控与停机规则（让系统“能活”）
- 设回撤停机：例如连续亏损 N 次或回撤超过 X%
- 设执行质量停机：例如失败率持续超过阈值
- 设异常退出：例如 DipArb Leg2 超时占比超过阈值

### Phase D：逐步加码
- 执行质量达标且偏差稳定后，再逐步放大：
  - 单笔规模
  - 同时交易数量
  - 触发频率（阈值调小）

---

## 3. 风控与验证指标（你应该长期监控的字段）

1. **真实净 PnL**（扣滑点/手续费后的）
2. **估算利润 vs 实际利润偏差**（均值/分位数/尾部）
3. **执行成功率**（success、部分成交、失败原因聚合）
4. **滑点统计**（执行价相对信号价/订单簿价）
5. **回撤指标**（最大回撤、连续亏损次数）
6. **异常占比**（例如 DipArb Leg2 超时轮次占比）
7. **订单生命周期质量**（limit 的成交率、平均成交时间）

建议你每次参数调整都要能回答：
- “这次调整提高了什么指标？同时恶化了什么？”
- “偏差变化来自机会端还是执行端？”

---

## 4. 初始参数建议（只给起步范围，不承诺收益）

> 你需要用 Phase A/B 的统计来反证/再调参。

### 4.1 ArbitrageService（起步）
- `profitThreshold`：`0.005`（0.5%）作为保守起点
- `executionCooldown`：先用几秒级别，避免重复触发
- `sizeSafetyFactor`：先偏保守（让订单尽量吃到可成交深度）

### 4.2 DipArbService（起步）
- `dipThreshold`：倾向从较高的触发阈值开始（减少噪音触发）
- `sumTarget`：成本门槛越严格，越像结构性收益（但机会更少）
- `maxSlippage`：从 2% 左右保守起步，之后观察偏差分布再放开
- `leg2TimeoutSeconds`：给足对冲时间，但要统计其损失分布

### 4.3 SmartMoneyService（起步）
- `dryRun=true` 观察：
  - tradesDetected / tradesSkipped / tradesFailed
  - 成交价偏差
- price 过滤优先：
  - `minTradeSize` 提高
  - `priceRange` 先覆盖主要可成交区，再逐步收窄
- 下单模式：
  - 能用 `limit` 就优先 `limit`（配套 limit offset 与成交率统计）

---

## 5. 你要实现的 bot 组件划分（建议这样组织工程）

一个可长期运行的 bot 通常包含：

1. **策略层（Strategy Kernel）**
   - Arbitrage：实时机会检测 + 执行器
   - DipArb：两腿对冲状态机 + 超时应急退出
   - SmartMoney：检测 + 过滤 + 下单适配

2. **风控层（Risk & Circuit Breaker）**
   - 回撤/失败率停机
   - 余额与敞口约束（避免部分成交导致失配）
   - 冷却与并发保护

3. **观测层（Observability & Metrics）**
   - 结构化日志（每笔订单/每轮策略的关键字段）
   - 统计报表（成功率、滑点、估算偏差、PnL 分布）

4. **验证层（E2E / Integration）**
   - 用仓库已有 e2e 测试验证延迟与生命周期

---

## 6. 建议的下一步

1. 先选择一条内核（优先：`ArbitrageService` 或 `DipArbService`）
2. 以 Phase A 跑出命中与估算利润分布
3. 用 Phase B 小额真实执行，记录估算偏差
4. 再把 SmartMoney 作为“策略增强/补收益”（前提是执行成本可控）

如果你告诉我：起步资金规模、你更偏好低风险还是高波动，以及你能接受的验证周期（比如 24h/7d），我可以把本知识库里的“初始参数范围”进一步收敛成一套可直接复制到配置里的版本。

---

## 7. 额外策略方向（基于资料补充的更好选择）

> 你上一轮问“还有什么好的策略”，经过资料补充后，这里把它们归并成 4 个可扩展的策略内核。每个内核都强调：可落地的工程闭环、关键风控、以及你后续该怎么验证。

### 7.1 市场做市 / 流动性农场（Market Making / Liquidity Farming）

**核心收益来源**
- 通过“resting limit orders”在订单簿提供流动性
- 收集官方 `liquidity rewards`（每天分发），且奖励机制明确偏好“紧价差 + 双边深度”

**必备工程闭环**
1. 库存准备：用 CTF `split -> YES/NO` 提供双边库存，需要时用 `merge` 兑回 USDC.e 降低方向性敞口（避免库存失衡把你变成方向押注）。
2. 报价循环：持续跟踪订单簿/公平价，更新 bid/ask（优先使用 `postOrders` 批量下单降低延迟）。
3. 风控循环：当 inventory skew 超阈值，触发 rebalancing（通过调整 quotes 与/或库存纠偏），并主动撤销 stale quotes。

**关键风险点**
- inventory skew（成交偏向一侧时的方向性风险）
- stale quotes（市场价格/事件临近时不撤单会“变 taker”）
- tick size / 下单粒度错误导致拒单

**可追溯来源**
- 官方 inventory 管理（split/merge/redeem 与 market maker workflow）  
  https://docs.polymarket.com/market-makers/inventory
- 官方 liquidity rewards 机制（奖励如何偏好紧 spread / 双边深度）  
  https://docs.polymarket.com/developers/market-makers/liquidity-rewards
- 官方市场做市 Trading best practices（GTC/GTD/FOK/FAK、撤单、kill switch、postOrders 等）  
  https://docs.polymarket.com/market-makers/trading

---

### 7.2 统计套利 / 均值回归（StatsArb / Mean Reversion）

**核心想法**
- 用订单簿失衡（LOB imbalance）或有效价格偏离（effective price deviation）的统计极端性做触发信号
- 假设在“非基本面解释的过度反应”之后，价格会回归，从而构造小仓位反向交易

**你在项目里要落地的关键点**
1. 信号工程：从 `RealtimeServiceV2` 的 orderbook 更新计算统计量（比如 imbalance 的 z-score）。
2. 执行工程：用 limit orders 控制成交价偏差，并把订单生命周期质量纳入统计（成交率、成交时间）。
3. 风控工程：加入硬 time stop + regime stop（当市场进入趋势期时，均值回归假设可能失效）。

**建议 MVP**
- 先只做“只记录信号 + 输出估计胜率/回归时间分布”，再做小额真实执行。

**可追溯来源**
- 用 LOB imbalance 做状态变量的统计套利可交易框架（论文/学位论文条目）  
  https://utoronto.scholaris.ca/items/f2da3e79-55ad-4bdf-951e-6f21dbd16d72
- 预测市场均值回归的工程化风险控制/分层进场建议（行业文章）  
  https://www.prevayo.com/blog/mean-reversion-trading-prediction-markets-statistical-edge

---

### 7.3 相关性对冲 / 相关事件交易（Correlation Trading / Hedging）

**核心想法**
- 市场并非独立：相关事件会导致一组市场价格出现联动或滞后
- 利用正相关/负相关的市场组合做对冲或提前布局（仍有残差风险，需要停机规则）

**项目落地路径**
1. 相关对配置：先手工建立相关市场对/市场簇（例如 BTC 相关的多层链路、宏观事件的跨市场映射）。
2. 交易动作：在相关市场上用 limit 构造配对仓位，并进行组合敞口约束。
3. 风控：相关性失效停机（当组合偏差持续扩大或联动突然断裂时停止加仓/撤单退出）。

**可追溯来源**
- Polymarket101 的相关交易策略说明（正/负相关、条件市场等）  
  https://www.polymarket101.com/en/docs/strategies/correlation-trading

---

### 7.4 SmartMoney 更稳模式：跟持仓（Position Following）而非只跟成交

**核心想法**
- 你现有 SmartMoney 主要是 “trade following”（跟成交）
- 若延迟/滑点导致实际成交更差，那么“position following（跟持仓权重/组合变化）”通常更稳：降低频率，用组合调仓复制方向

**项目落地建议**
1. 用 Data API 获取目标钱包 `positions`（以及 activity 作为辅助追踪）。
2. 每 N 分钟刷新目标仓位，并计算你与目标组合的差额。
3. 生成调仓订单（优先 limit + 过期/取消机制避免旧订单堆积）。

**可追溯来源**
- Data API activity/positions 端点与数据模型说明（官方文档）  
  https://docs.polymarket.com/developers/misc-endpoints/data-api-activity

---

## 8. 概念关系图（把策略内核变成“可实现系统”）

```mermaid
flowchart TD
  A[策略内核: Arbitrage] --> R[执行/订单生命周期统计]
  B[策略内核: DipArb] --> R
  C[策略内核: SmartMoney Trade Following] --> R
  D[策略内核: SmartMoney Position Following] --> R
  E[策略内核: Market Making] --> R
  F[策略内核: StatsArb] --> R
  G[策略内核: Correlation Hedging] --> R

  R --> K[风控: circuit breaker + 风险敞口/库存约束]
  K --> O[观测: PnL/滑点/成功率/回撤/异常占比]
  O --> T[调参: 阈值/窗口/频率]

  T --> A
  T --> B
  T --> C
  T --> D
  T --> E
  T --> F
  T --> G
```

---

## 9. 待验证问题清单（用于长期迭代的决策门槛）

1. 市场做市：官方 rewards 的量级是否覆盖加密市场 taker fees + 执行失败/部分成交损失？
2. Market Making：库存 skew 下你的 rebalancing 是否能避免连续方向性亏损？
3. StatsArb：你选定的 z-score/imbalance 阈值下，均值回归发生的时间分布是否足以覆盖 time stop？
4. Correlation Hedging：相关映射窗口内稳定吗？相关性失效时组合偏差的速度有多快？
5. Position Following：调仓频率与 limit 成交率之间的折中点在哪里？过期/取消策略怎么设？

---

## 10. Phase-1 实现（单 reward 市场 · ~$50 · 可观测）

- **代码**：`RewardMarketMakerPhase1`（`src/strategies/reward-market-maker/reward-market-maker-phase1.ts`），五阶段：`config` → `selectMarket` → `quote` → `execute` → `observe`。
- **运行脚本**：`pnpm script:reward-mm` 或 `tsx scripts/reward-mm/run-phase1.ts`（见 `scripts/reward-mm/README.md`）。
- **默认**：只做 **1 个** rewards 市场（按日奖励率排序取首条，或用 `--slug` / `--condition` 固定）；总预算默认 **50 USDC**（`--capital`）。
- **Dry-run**：不加 `--live` 时不撤单/下单；要稳定看到 **订单计分（`isOrderScoring`）** 与 **拒单原因收敛**，需 **`--live`** 且账户有足够余额与额度。


