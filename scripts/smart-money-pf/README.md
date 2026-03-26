# SmartMoney Position Follow — Phase 1

**仓位跟随**，不是逐笔跟单。每个周期：

1. 拉取目标钱包 + 自己的 Data-API 仓位
2. diff → delta（按 `positionScale` 缩放）
3. 提交 BUY / SELL 限价单（dry-run 则跳过）
4. 日志展示：open 仓位、本轮计划 / 成交、拒单直方图

## 运行

```bash
# 干跑（不下单），观察 diff 输出
pnpm exec tsx scripts/smart-money-pf/run-phase1.ts --target 0x<TARGET_ADDR>

# 真实下单，缩放 5%，最多 5 单/周期，每 2 分钟一次
pnpm exec tsx scripts/smart-money-pf/run-phase1.ts \
  --target 0x<TARGET_ADDR> \
  --live --scale 0.05 --max-orders 5 --interval 120
```

## 主要参数

| 参数 | 默认 | 说明 |
|------|------|------|
| `--target` | **必填** | 要跟随的 Polymarket 代理钱包地址 |
| `--scale` | `0.05` | 仓位缩放比例（目标股数 × scale = 期望股数） |
| `--live` | dry-run | 加上才真实下单 |
| `--cycles` | 无限 | 运行多少个周期后退出 |
| `--interval` | `120`s | 每轮间隔秒数 |
| `--max-orders` | `5` | 每轮最多提交几笔单 |
| `--max-notional` | 无上限 | 单笔限额（USDC） |
| `--my-wallet` | 签名钱包地址 | 覆盖"我的仓位"查询地址 |
| `--min-win-rate` | 无 | 目标钱包最低胜率（0-1），不满足则拒绝启动 |
| `--max-consecutive-losses` | 无 | 目标钱包最大连续亏损笔数 |
| `--skip-target-validation` | false | 跳过目标钱包质量校验 |
| `--min-volume` | 无 | 最低 24h 成交量（USDC），跳过薄盘市场 |
| `--max-drawdown` | 无 | 回撤阈值（0-1），超过则停机 |

## 代码结构（5 阶段）

| 阶段 | 代码 | 作用 |
|------|------|------|
| 1 config | `phaseConfig()` | 校验参数 |
| 2 fetch | `phaseFetch()` | `getWalletPositions` × 2 |
| 3 plan | `phasePlan()` | `computeAdjustments()` pure diff |
| 4 execute | `phaseExecute()` | `createLimitOrder` / dry-run |
| 5 observe | `phaseObserve()` | 仓位/订单/拒单直方图日志 |

SDK 入口：`SmartMoneyPositionFollowPhase1`（`src/strategies/smart-money-position-follow/`）
