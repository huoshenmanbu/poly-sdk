/**
 * SmartMoneyPositionFollowPhase1 — 5-phase portfolio-delta loop:
 *
 *  1. config   — validate inputs
 *  2. fetch    — pull target + my positions from Data API
 *  3. plan     — diff → PlannedAdjustment[] (pure, testable)
 *  4. execute  — cancel stale orders → BUY/SELL limit orders (or dry-run)
 *  5. observe  — log rejection histogram, open positions, circuit-breaker state
 *
 * Circuit breakers:
 *  - Consecutive cycles with ALL orders rejected → stop (default 3)
 *  - Cumulative rejection rate too high → stop (default 0.8)
 *  - Deviation from target > threshold for N cycles → stop (default 5 cycles × 30% deviation)
 */

import type { MarketService } from '../../services/market-service.js';
import type { WalletService } from '../../services/wallet-service.js';
import type { TradingService } from '../../services/trading-service.js';
import { roundPrice } from '../../utils/price-utils.js';
import type { TickSize } from '../../utils/price-utils.js';
import { buildPositionMap, computeAdjustments, toSnapshot } from './delta.js';
import type {
  AssetPositionSnapshot,
  CycleTelemetry,
  PlannedAdjustment,
  SmartMoneyPositionFollowPhase1Config,
  SmPfLogger,
  SmPfPhase,
} from './types.js';

export interface SmPfDeps {
  wallets: WalletService;
  trading: TradingService;
  /** Optional: for minVolume24hUsdc filter (lookup volume by conditionId) */
  markets?: MarketService;
}

const PHASE_NUM: Record<SmPfPhase, number> = {
  config: 1,
  fetch:  2,
  plan:   3,
  execute: 4,
  observe: 5,
};

const MIN_ORDER_VALUE_USDC = 1;

function normalizeRejection(msg: string): string {
  return msg.trim().slice(0, 200) || 'unknown_error';
}

export class SmartMoneyPositionFollowPhase1 {
  private cyclesCompleted = 0;
  private readonly rejectionHist = new Map<string, number>();
  private myAddress = '';
  private stopped = false;

  // Circuit-breaker counters
  private consecutiveFullRejectionCycles = 0;
  private consecutiveHighDeviationCycles = 0;
  private totalOrdersAttempted = 0;
  private totalOrdersRejected = 0;

  // Drawdown
  private peakValue = 0;

  constructor(
    private readonly deps: SmPfDeps,
    private readonly config: SmartMoneyPositionFollowPhase1Config,
    private readonly log: SmPfLogger = (m, d) =>
      d ? console.log(m, JSON.stringify(d, null, 2)) : console.log(m)
  ) {}

  async run(): Promise<void> {
    await this.phaseConfig();
    this.myAddress = this.config.myWalletAddress ?? this.deps.trading.getAddress();

    const interval = this.config.pollIntervalMs ?? 60_000;
    const maxCycles = this.config.maxCycles;

    const runOnce = async (): Promise<boolean> => {
      if (this.stopped) return false;
      this.cyclesCompleted++;
      const [targetMap, myMap] = await this.phaseFetch();
      const adjustments = this.phasePlan(targetMap, myMap);
      const placed = await this.phaseExecute(adjustments, myMap, targetMap);
      await this.phaseObserve(myMap, targetMap, adjustments, placed);
      return !this.stopped;
    };

    const ok = await runOnce();
    if (!ok || maxCycles === 1) return;

    await new Promise<void>(resolve => {
      const handle = setInterval(async () => {
        try {
          if (this.stopped || (maxCycles !== undefined && this.cyclesCompleted >= maxCycles)) {
            clearInterval(handle);
            resolve();
            return;
          }
          const cont = await runOnce();
          if (!cont || (maxCycles !== undefined && this.cyclesCompleted >= maxCycles)) {
            clearInterval(handle);
            resolve();
          }
        } catch (e) {
          this.log('[sm-pf] cycle error', { error: String(e) });
        }
      }, interval);

      const onSig = () => { clearInterval(handle); resolve(); };
      process.once('SIGINT', onSig);
      process.once('SIGTERM', onSig);
    });
  }

  // ── Phase 1 ──────────────────────────────────────────────────────────────

  private async phaseConfig(): Promise<void> {
    const { targetWalletAddress, positionScale, dryRun } = this.config;
    if (!targetWalletAddress) throw new Error('targetWalletAddress is required');
    if (!(positionScale > 0)) throw new Error('positionScale must be > 0');

    if (
      !this.config.skipTargetValidation &&
      (this.config.minWinRate !== undefined || this.config.maxConsecutiveLosses !== undefined)
    ) {
      const stats = await this.deps.wallets.getTargetWalletQualityStats(targetWalletAddress);
      this.log('[sm-pf] target wallet quality', { ...stats } as Record<string, unknown>);
      if (this.config.minWinRate !== undefined && stats.winRate < this.config.minWinRate) {
        throw new Error(
          `Target wallet win rate ${(stats.winRate * 100).toFixed(1)}% < min ${(this.config.minWinRate * 100).toFixed(0)}%`
        );
      }
      if (
        this.config.maxConsecutiveLosses !== undefined &&
        stats.maxConsecutiveLosses > this.config.maxConsecutiveLosses
      ) {
        throw new Error(
          `Target wallet max consecutive losses ${stats.maxConsecutiveLosses} > allowed ${this.config.maxConsecutiveLosses}`
        );
      }
    }

    if (
      !this.config.skipBotCheck &&
      (this.config.excludeLikelyBots === true || this.config.maxBotScore != null)
    ) {
      // Preset default: copyTradeFriendly (high bar, fewer false rejects). `maxBotScore` overrides threshold.
      const bot = await this.deps.wallets.getWalletBotLikelihoodScore(targetWalletAddress, {
        preset: this.config.botFilterPreset ?? 'copyTradeFriendly',
        ...(this.config.maxBotScore != null ? { scoreThreshold: this.config.maxBotScore } : {}),
      });
      this.log('[sm-pf] target wallet bot likelihood', {
        botScore: bot.botScore,
        isLikelyBot: bot.isLikelyBot,
        insufficientData: bot.insufficientData,
      });
      if (bot.insufficientData) {
        this.log('[sm-pf] Insufficient activity for bot check, skipping');
      } else if (bot.isLikelyBot && this.config.excludeLikelyBots) {
        throw new Error(
          `Target ${targetWalletAddress} appears to be a bot (score ${bot.botScore.toFixed(2)})`
        );
      } else if (
        this.config.maxBotScore != null &&
        bot.botScore > this.config.maxBotScore
      ) {
        throw new Error(
          `Target bot score ${bot.botScore.toFixed(2)} exceeds max ${this.config.maxBotScore}`
        );
      }
    }

    this.log(`[phase ${PHASE_NUM.config}/5] config`, {
      target: targetWalletAddress,
      positionScale,
      dryRun,
      minDeltaShares:  this.config.minDeltaShares  ?? 1,
      maxOrdersPerCycle: this.config.maxOrdersPerCycle ?? 5,
      maxConsecutiveRejectionCycles: this.config.maxConsecutiveRejectionCycles ?? 3,
      maxDeviationCycles: this.config.maxDeviationCycles ?? 5,
    });
  }

  // ── Phase 2 ──────────────────────────────────────────────────────────────

  private async phaseFetch(): Promise<
    [Map<string, AssetPositionSnapshot>, Map<string, AssetPositionSnapshot>]
  > {
    const skipRedeemable = this.config.skipRedeemable !== false;
    const allowlist = this.config.conditionIdAllowlist;

    const [targetRaw, myRaw] = await Promise.all([
      this.deps.wallets.getWalletPositions(this.config.targetWalletAddress),
      this.deps.wallets.getWalletPositions(this.myAddress),
    ]);

    let targetMap = buildPositionMap(targetRaw.map(p => toSnapshot(p)), { allowlist, skipRedeemable });
    const myMap   = buildPositionMap(myRaw.map(p => toSnapshot(p)),     { allowlist, skipRedeemable });

    if (
      this.config.minVolume24hUsdc !== undefined &&
      this.config.minVolume24hUsdc > 0 &&
      this.deps.markets
    ) {
      const gammaMarkets = await this.deps.markets.searchMarkets({
        active: true,
        closed: false,
        limit: 500,
        order: 'volume24hr',
        ascending: false,
      });
      const allowed = new Set(
        gammaMarkets
          .filter(m => (m.volume24hr ?? 0) >= this.config.minVolume24hUsdc!)
          .map(m => m.conditionId)
      );
      targetMap = new Map(
        [...targetMap.entries()].filter(([, v]) => allowed.has(v.conditionId))
      );
      this.log('[sm-pf] thin-market filter', {
        minVolume24hUsdc: this.config.minVolume24hUsdc,
        allowedMarkets: allowed.size,
        targetPositionsAfter: targetMap.size,
      });
    }

    this.log(`[phase ${PHASE_NUM.fetch}/5] fetch`, {
      cycle: this.cyclesCompleted,
      targetPositions: targetMap.size,
      myPositions: myMap.size,
    });

    return [targetMap, myMap];
  }

  // ── Phase 3 ──────────────────────────────────────────────────────────────

  private phasePlan(
    target: Map<string, AssetPositionSnapshot>,
    mine:   Map<string, AssetPositionSnapshot>
  ): PlannedAdjustment[] {
    const adjustments = computeAdjustments(target, mine, this.config.positionScale, {
      minDeltaShares:       this.config.minDeltaShares       ?? 1,
      minTradeValueUsdc:    MIN_ORDER_VALUE_USDC,
      maxOrders:            this.config.maxOrdersPerCycle    ?? 5,
      maxNotionalPerOrderUsdc: this.config.maxNotionalPerOrderUsdc,
    });

    this.log(`[phase ${PHASE_NUM.plan}/5] plan`, {
      cycle: this.cyclesCompleted,
      adjustments: adjustments.map(a => ({
        side: a.side,
        size: a.size,
        refPrice: a.refPrice,
        notionalUsdc: a.priorityUsdc.toFixed(2),
        title: a.title?.slice(0, 60),
      })),
    });

    return adjustments;
  }

  // ── Phase 4 ──────────────────────────────────────────────────────────────
  // Cancel open orders for each conditionId in the plan (avoid pile-up),
  // then submit new limit orders with slippage buffer.

  private async phaseExecute(
    adjustments: PlannedAdjustment[],
    myMap: Map<string, AssetPositionSnapshot>,
    targetMap: Map<string, AssetPositionSnapshot>
  ): Promise<string[]> {
    if (this.config.dryRun) {
      this.log(`[phase ${PHASE_NUM.execute}/5] dry-run — skip cancel+submit`, { count: adjustments.length });
      return [];
    }

    // Cancel stale orders for each conditionId we plan to trade
    const conditionIds = new Set(adjustments.map(a => a.conditionId));
    for (const cid of conditionIds) {
      try {
        await this.deps.trading.cancelMarketOrders(cid);
      } catch (e) {
        this.log('[sm-pf] cancel failed', { conditionId: cid, error: String(e) });
      }
    }

    const placed: string[] = [];
    const buySlip  = this.config.buySlippage  ?? 0.02;
    const sellSlip = this.config.sellSlippage ?? 0.02;
    let cycleRejections = 0;

    for (const adj of adjustments) {
      // Explicit pre-flight: SELL requires token availability
      if (adj.side === 'SELL') {
        const myPos = myMap.get(adj.asset);
        if (!myPos || myPos.size < adj.size) {
          const reason = `SELL pre-flight: insufficient token balance (have=${myPos?.size ?? 0}, need=${adj.size})`;
          this.recordRejection(reason);
          this.log('[sm-pf] explicit downgrade — skipping SELL', { asset: adj.asset, reason });
          cycleRejections++;
          continue;
        }
      }

      this.totalOrdersAttempted++;
      const tickSize = await this.deps.trading.getTickSize(adj.asset) as TickSize;
      const rawPrice = adj.side === 'BUY'
        ? adj.refPrice * (1 + buySlip)
        : adj.refPrice * (1 - sellSlip);
      const limitPrice = roundPrice(rawPrice, tickSize, adj.side === 'BUY' ? 'ceil' : 'floor');

      const res = await this.deps.trading.createLimitOrder({
        tokenId:   adj.asset,
        side:      adj.side,
        price:     limitPrice,
        size:      adj.size,
        orderType: 'GTC',
      });

      if (!res.success || !res.orderId) {
        const msg = res.errorMsg ?? 'limit_order_failed';
        this.recordRejection(msg);
        this.totalOrdersRejected++;
        cycleRejections++;
        this.log('[sm-pf] order rejected', { asset: adj.asset, side: adj.side, error: msg });
      } else {
        placed.push(res.orderId);
      }
    }

    // Circuit breaker: all orders rejected this cycle
    if (adjustments.length > 0 && cycleRejections === adjustments.length) {
      this.consecutiveFullRejectionCycles++;
    } else {
      this.consecutiveFullRejectionCycles = 0;
    }

    const maxConsec = this.config.maxConsecutiveRejectionCycles ?? 3;
    if (this.consecutiveFullRejectionCycles >= maxConsec) {
      this.stopped = true;
      this.log('[sm-pf] CIRCUIT BREAKER: consecutive full-rejection cycles exceeded — stopping', {
        consecutiveFullRejectionCycles: this.consecutiveFullRejectionCycles,
        rejectionHistogram: Object.fromEntries(this.rejectionHist),
      });
    }

    const maxRate = this.config.maxCumulativeRejectionRate ?? 0.8;
    if (this.totalOrdersAttempted > 4) {
      const rate = this.totalOrdersRejected / this.totalOrdersAttempted;
      if (rate >= maxRate) {
        this.stopped = true;
        this.log('[sm-pf] CIRCUIT BREAKER: cumulative rejection rate too high — stopping', {
          rate: rate.toFixed(2), threshold: maxRate,
        });
      }
    }

    this.log(`[phase ${PHASE_NUM.execute}/5] placed`, { cycle: this.cyclesCompleted, orderIds: placed });
    return placed;
  }

  // ── Phase 5 ──────────────────────────────────────────────────────────────

  private async phaseObserve(
    myMap:      Map<string, AssetPositionSnapshot>,
    targetMap:  Map<string, AssetPositionSnapshot>,
    planned:    PlannedAdjustment[],
    placedOrderIds: string[]
  ): Promise<void> {
    // Deviation metric: what fraction of target assets still need adjustment?
    const deviationFrac = targetMap.size > 0 ? planned.length / targetMap.size : 0;
    const deviationThreshold = this.config.maxDeviationFraction ?? 0.3;

    if (deviationFrac > deviationThreshold) {
      this.consecutiveHighDeviationCycles++;
    } else {
      this.consecutiveHighDeviationCycles = 0;
    }

    const maxDevCycles = this.config.maxDeviationCycles ?? 5;
    if (this.consecutiveHighDeviationCycles >= maxDevCycles) {
      this.stopped = true;
      this.log('[sm-pf] CIRCUIT BREAKER: portfolio deviation too high for too long — stopping', {
        deviationFrac: deviationFrac.toFixed(2),
        threshold: deviationThreshold,
        consecutiveHighDeviationCycles: this.consecutiveHighDeviationCycles,
      });
    }

    if (this.config.maxDrawdownFraction !== undefined) {
      const value = [...myMap.values()].reduce(
        (s, p) => s + (p.currentValue ?? p.size * (p.curPrice ?? 0.5)),
        0
      );
      if (this.peakValue === 0 && value > 0) this.peakValue = value;
      if (value > this.peakValue) this.peakValue = value;
      const drawdown = this.peakValue > 0 ? (this.peakValue - value) / this.peakValue : 0;
      this.log('[sm-pf] drawdown check', { value, peakValue: this.peakValue, drawdown: drawdown.toFixed(4) });
      if (drawdown >= this.config.maxDrawdownFraction) {
        const stop = this.config.hardStopOnDrawdown !== false;
        this.log('[sm-pf] DRAWDOWN', {
          drawdown: drawdown.toFixed(4),
          threshold: this.config.maxDrawdownFraction,
          hardStop: stop,
        });
        if (stop) this.stopped = true;
      }
    }

    const openOrders = this.config.dryRun
      ? []
      : await this.deps.trading.getOpenOrders().catch(() => []);

    const telemetry: CycleTelemetry = {
      cycle: this.cyclesCompleted,
      dryRun: this.config.dryRun,
      targetAddress: this.config.targetWalletAddress,
      myAddress: this.myAddress,
      planned,
      placedOrderIds,
      rejectionHistogram: Object.fromEntries(this.rejectionHist),
    };

    this.log(`[phase ${PHASE_NUM.observe}/5] observe`, {
      cycle: telemetry.cycle,
      dryRun: telemetry.dryRun,
      targetPositions: targetMap.size,
      myOpenPositions: myMap.size,
      openOrders: openOrders.length,
      plannedThisCycle: planned.length,
      placedThisCycle:  placedOrderIds.length,
      deviationFrac: deviationFrac.toFixed(2),
      consecutiveHighDeviationCycles: this.consecutiveHighDeviationCycles,
      consecutiveFullRejectionCycles: this.consecutiveFullRejectionCycles,
      cumulativeRejectionRate: this.totalOrdersAttempted > 0
        ? (this.totalOrdersRejected / this.totalOrdersAttempted).toFixed(2)
        : 'n/a',
      rejectionHistogram: telemetry.rejectionHistogram,
    });
  }

  private recordRejection(msg: string): void {
    const key = normalizeRejection(msg);
    this.rejectionHist.set(key, (this.rejectionHist.get(key) ?? 0) + 1);
  }
}
