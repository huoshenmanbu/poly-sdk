/**
 * RewardMarketMakerPhase1 — single-market reward MM with:
 *   - Dual BUY quotes on YES + NO within rewardsMaxSpread
 *   - Stale-quote cancellation & repost each cycle
 *   - Circuit breaker: consecutive full-rejection cycles → stop
 *   - Observe: isOrderScoring + daily earnings every N cycles
 */

import type { MarketService } from '../../services/market-service.js';
import type { MarketReward, TopRewardMarket, TradingService } from '../../services/trading-service.js';
import type { TickSize } from '../../utils/price-utils.js';
import { computeBuyBidPrice, computeBuyOrderSize } from './sizing.js';
import type {
  CycleTelemetry,
  PlannedQuotes,
  RewardMarketMakerPhase1Config,
  RewardMmLogger,
  RewardMmPhase,
  SelectedRewardMarket,
} from './types.js';

export interface RewardMmDeps {
  trading: TradingService;
  markets: MarketService;
}

const PHASE: Record<RewardMmPhase, number> = {
  config: 1,
  selectMarket: 2,
  quote: 3,
  execute: 4,
  observe: 5,
};

function normalizeRejection(msg: string): string {
  const t = msg.trim().slice(0, 200);
  return t.length ? t : 'unknown_error';
}

export class RewardMarketMakerPhase1 {
  private readonly rejectionHist = new Map<string, number>();
  private cyclesCompleted = 0;
  private consecutiveFullRejectionCycles = 0;
  private totalOrdersAttempted = 0;
  private totalOrdersRejected = 0;
  private stopped = false;
  private peakValue = 0;
  private lastTodayEarnings = 0;

  constructor(
    private readonly deps: RewardMmDeps,
    private readonly config: RewardMarketMakerPhase1Config,
    private readonly log: RewardMmLogger = (m, d) =>
      d ? console.log(m, JSON.stringify(d, null, 2)) : console.log(m)
  ) {}

  async run(): Promise<void> {
    this.phaseConfig();
    const market = await this.phaseSelectMarket();
    const interval = this.config.pollIntervalMs ?? 60_000;
    const maxCycles = this.config.maxCycles;

    const runOnce = async (): Promise<boolean> => {
      if (this.stopped) return false;
      this.cyclesCompleted++;
      const quotes = await this.phaseQuote(market);
      const placed = await this.phaseExecute(market, quotes);
      await this.phaseObserve(market, quotes, placed);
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
          this.log('[reward-mm] cycle error', { error: String(e) });
        }
      }, interval);

      const onSig = () => {
        clearInterval(handle);
        void this.onShutdown(market).finally(() => resolve());
      };
      process.once('SIGINT', onSig);
      process.once('SIGTERM', onSig);
    });
  }

  // ── Phase 1 ──────────────────────────────────────────────────────────────

  private phaseConfig(): void {
    if (!(this.config.totalCapitalUsdc > 0)) {
      throw new Error('totalCapitalUsdc must be > 0');
    }
    this.log(`[phase ${PHASE.config}/5] config`, {
      totalCapitalUsdc: this.config.totalCapitalUsdc,
      dryRun: this.config.dryRun,
      perLegFraction: this.config.perLegCapitalFraction ?? 0.45,
      spreadFractionOfMax: this.config.spreadFractionOfMax ?? 0.35,
      maxConsecutiveRejectionCycles: this.config.maxConsecutiveRejectionCycles ?? 3,
    });
  }

  // ── Phase 2 ──────────────────────────────────────────────────────────────

  private async phaseSelectMarket(): Promise<SelectedRewardMarket> {
    const m = await this.resolveSelectedMarket();
    this.log(`[phase ${PHASE.selectMarket}/5] selected market`, {
      conditionId: m.conditionId,
      slug: m.marketSlug,
      dailyRate: m.dailyRate,
      maxSpread: m.maxSpread,
      minSize: m.minSize,
      question: m.question.slice(0, 80),
    });
    return m;
  }

  // ── Phase 3 ──────────────────────────────────────────────────────────────

  private async phaseQuote(market: SelectedRewardMarket): Promise<PlannedQuotes> {
    const [yesMid, noMid] = await Promise.all([
      this.deps.markets.getMidpoint(market.yesTokenId),
      this.deps.markets.getMidpoint(market.noTokenId),
    ]);

    const [tickYes, tickNo] = await Promise.all([
      this.deps.trading.getTickSize(market.yesTokenId),
      this.deps.trading.getTickSize(market.noTokenId),
    ]);

    const clob = await this.deps.markets.getClobMarket(market.conditionId);
    const clobMin = clob?.minimumOrderSize;

    const frac = this.config.spreadFractionOfMax ?? 0.35;
    const perLegBudget = this.config.totalCapitalUsdc * (this.config.perLegCapitalFraction ?? 0.45);

    const yesPrice = computeBuyBidPrice({ midpoint: yesMid, maxSpread: market.maxSpread, spreadFractionOfMax: frac, tickSize: tickYes as TickSize });
    const noPrice  = computeBuyBidPrice({ midpoint: noMid,  maxSpread: market.maxSpread, spreadFractionOfMax: frac, tickSize: tickNo  as TickSize });

    const yesSize = computeBuyOrderSize({ budgetUsdc: perLegBudget, price: yesPrice, rewardsMinSize: market.minSize, clobMinOrderSize: clobMin });
    const noSize  = computeBuyOrderSize({ budgetUsdc: perLegBudget, price: noPrice,  rewardsMinSize: market.minSize, clobMinOrderSize: clobMin });

    if (!yesSize.ok || !noSize.ok) {
      throw new Error(`Cannot size orders: YES ${yesSize.ok ? 'ok' : yesSize.reason}; NO ${noSize.ok ? 'ok' : noSize.reason}`);
    }

    const quotes: PlannedQuotes = {
      yesMid, noMid,
      yes: { tokenId: market.yesTokenId, price: yesPrice, size: yesSize.size },
      no:  { tokenId: market.noTokenId,  price: noPrice,  size: noSize.size  },
    };

    const qScore = this.deps.trading.estimateQScore({
      spread: market.maxSpread * frac,
      maxSpread: market.maxSpread,
      orderSize: Math.min(yesSize.size, noSize.size),
      isTwoSided: true,
    });

    const spreadPnLEst = 1 - yesPrice - noPrice;
    if (this.config.logSpreadPnLEstimate !== false) {
      this.log(`[phase ${PHASE.quote}/5] spread PnL estimate (no rewards)`, {
        spreadPnLPerPair: spreadPnLEst.toFixed(4),
        positive: spreadPnLEst > 0,
      });
    }

    this.log(`[phase ${PHASE.quote}/5] quotes`, {
      cycle: this.cyclesCompleted,
      yesMid, noMid,
      yesBid: { price: yesPrice, size: yesSize.size },
      noBid:  { price: noPrice,  size: noSize.size  },
      targetSpread: (market.maxSpread * frac).toFixed(4),
      maxSpread: market.maxSpread,
      inScoringBand: (market.maxSpread * frac) < market.maxSpread,
      qScore: { effectiveScore: qScore.effectiveScore.toFixed(4), percentile: qScore.percentile },
    });

    return quotes;
  }

  // ── Phase 4 ──────────────────────────────────────────────────────────────
  // Stale-quote handling: cancel all market orders, then repost fresh quotes.
  // This keeps quotes current every cycle and avoids stale-book exposure.

  private async phaseExecute(market: SelectedRewardMarket, quotes: PlannedQuotes): Promise<string[]> {
    if (this.config.dryRun) {
      this.log(`[phase ${PHASE.execute}/5] dry-run — would cancel+repost`, {
        conditionId: market.conditionId,
        yes: quotes.yes,
        no: quotes.no,
      });
      return [];
    }

    // Cancel stale quotes (all open orders for this market)
    try {
      await this.deps.trading.cancelMarketOrders(market.conditionId);
    } catch (e) {
      this.log('[reward-mm] cancel failed (continuing)', { error: String(e) });
    }

    const placed: string[] = [];
    let cycleRejections = 0;

    for (const leg of [quotes.yes, quotes.no]) {
      this.totalOrdersAttempted++;
      const res = await this.deps.trading.createLimitOrder({
        tokenId: leg.tokenId,
        side: 'BUY',
        price: leg.price,
        size: leg.size,
        orderType: 'GTC',
      });

      if (!res.success || !res.orderId) {
        const msg = res.errorMsg ?? 'limit_order_failed';
        this.recordRejection(msg);
        this.totalOrdersRejected++;
        cycleRejections++;
        this.log('[reward-mm] order rejected', { tokenId: leg.tokenId, error: msg });
      } else {
        placed.push(res.orderId);
      }
    }

    // Circuit breaker: all legs rejected this cycle
    if (cycleRejections === 2) {
      this.consecutiveFullRejectionCycles++;
    } else {
      this.consecutiveFullRejectionCycles = 0;
    }

    const maxConsec = this.config.maxConsecutiveRejectionCycles ?? 3;
    if (this.consecutiveFullRejectionCycles >= maxConsec) {
      this.stopped = true;
      this.log('[reward-mm] CIRCUIT BREAKER: consecutive full-rejection cycles exceeded — stopping', {
        consecutiveFullRejectionCycles: this.consecutiveFullRejectionCycles,
        rejectionHistogram: Object.fromEntries(this.rejectionHist),
      });
    }

    const maxRate = this.config.maxCumulativeRejectionRate ?? 0.8;
    if (this.totalOrdersAttempted > 4) {
      const rate = this.totalOrdersRejected / this.totalOrdersAttempted;
      if (rate >= maxRate) {
        this.stopped = true;
        this.log('[reward-mm] CIRCUIT BREAKER: cumulative rejection rate too high — stopping', {
          rate: rate.toFixed(2),
          threshold: maxRate,
        });
      }
    }

    this.log(`[phase ${PHASE.execute}/5] placed`, { cycle: this.cyclesCompleted, orderIds: placed });
    return placed;
  }

  // ── Phase 5 ──────────────────────────────────────────────────────────────

  private async phaseObserve(
    market: SelectedRewardMarket,
    quotes: PlannedQuotes,
    placedOrderIds: string[]
  ): Promise<void> {
    const open = await this.deps.trading.getOpenOrders(market.conditionId);
    const ids = open.map(o => o.id);
    let scoring: Record<string, boolean | 'unknown'> = {};

    if (ids.length > 0) {
      scoring = await this.deps.trading.areOrdersScoring(ids);
      const scoringTrue  = Object.values(scoring).filter(v => v === true).length;
      const scoringFalse = Object.values(scoring).filter(v => v === false).length;
      this.log(`[phase ${PHASE.observe}/5] scoring`, {
        cycle: this.cyclesCompleted,
        openOrders: ids.length,
        scoring: { true: scoringTrue, false: scoringFalse },
        detail: scoring,
      });
    } else {
      this.log(`[phase ${PHASE.observe}/5] no open orders`, {
        dryRun: this.config.dryRun,
        hint: 'Use --live to place real orders and observe scoring.',
      });
    }

    // Pull earnings every N cycles (default every 5)
    const earnEvery = this.config.earningsCheckEveryNCycles ?? 5;
    let todayTotal = 0;
    let yesterdayTotal = 0;
    if (this.cyclesCompleted % earnEvery === 0) {
      const snapshot = await this.observeEarnings();
      todayTotal = snapshot.todayTotal;
      yesterdayTotal = snapshot.yesterdayTotal;
    } else if (this.config.maxDrawdownFraction !== undefined) {
      const today = new Date().toISOString().split('T')[0]!;
      const yesterday = new Date(Date.now() - 86_400_000).toISOString().split('T')[0]!;
      const [todayEarnings, yesterdayEarnings] = await Promise.all([
        this.deps.trading.getEarningsForDay(today).catch(() => []),
        this.deps.trading.getEarningsForDay(yesterday).catch(() => []),
      ]);
      todayTotal = todayEarnings.reduce((s, e) => s + e.earnings, 0);
      yesterdayTotal = yesterdayEarnings.reduce((s, e) => s + e.earnings, 0);
    }

    if (this.config.maxDrawdownFraction !== undefined) {
      const value = this.config.totalCapitalUsdc + todayTotal + yesterdayTotal;
      if (this.peakValue === 0 && value > 0) this.peakValue = value;
      if (value > this.peakValue) this.peakValue = value;
      const drawdown = this.peakValue > 0 ? (this.peakValue - value) / this.peakValue : 0;
      this.log('[reward-mm] drawdown check', { value, peakValue: this.peakValue, drawdown: drawdown.toFixed(4) });
      if (drawdown >= this.config.maxDrawdownFraction) {
        const stop = this.config.hardStopOnDrawdown !== false;
        this.log('[reward-mm] DRAWDOWN', {
          drawdown: drawdown.toFixed(4),
          threshold: this.config.maxDrawdownFraction,
          hardStop: stop,
        });
        if (stop) this.stopped = true;
      }
    }

    const telemetry: CycleTelemetry = {
      cycle: this.cyclesCompleted,
      phase: 'observe',
      dryRun: this.config.dryRun,
      market,
      quotes,
      placedOrderIds,
      scoring,
      rejectionHistogram: Object.fromEntries(this.rejectionHist.entries()),
    };
    this.log('[reward-mm] cycle telemetry', {
      cycle: telemetry.cycle,
      dryRun: telemetry.dryRun,
      placedOrderIds: telemetry.placedOrderIds,
      scoring: telemetry.scoring,
      rejectionHistogram: telemetry.rejectionHistogram,
      consecutiveFullRejectionCycles: this.consecutiveFullRejectionCycles,
      cumulativeRejectionRate: this.totalOrdersAttempted > 0
        ? (this.totalOrdersRejected / this.totalOrdersAttempted).toFixed(2)
        : 'n/a',
    });
  }

  private async observeEarnings(): Promise<{ todayTotal: number; yesterdayTotal: number }> {
    const today = new Date().toISOString().split('T')[0]!;
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().split('T')[0]!;
    try {
      const [todayEarnings, yesterdayEarnings] = await Promise.all([
        this.deps.trading.getEarningsForDay(today).catch(() => []),
        this.deps.trading.getEarningsForDay(yesterday).catch(() => []),
      ]);
      const todayTotal     = todayEarnings.reduce((s, e) => s + e.earnings, 0);
      const yesterdayTotal = yesterdayEarnings.reduce((s, e) => s + e.earnings, 0);
      this.log('[reward-mm] earnings snapshot', { today: todayTotal.toFixed(4), yesterday: yesterdayTotal.toFixed(4) });
      return { todayTotal, yesterdayTotal };
    } catch (e) {
      this.log('[reward-mm] earnings fetch failed', { error: String(e) });
      return { todayTotal: 0, yesterdayTotal: 0 };
    }
  }

  private recordRejection(msg: string): void {
    const key = normalizeRejection(msg);
    this.rejectionHist.set(key, (this.rejectionHist.get(key) ?? 0) + 1);
  }

  private async onShutdown(market: SelectedRewardMarket): Promise<void> {
    if (!this.config.cancelOnExit || this.config.dryRun) return;
    try {
      await this.deps.trading.cancelMarketOrders(market.conditionId);
      this.log('[reward-mm] shutdown: cancelled market orders', { conditionId: market.conditionId });
    } catch (e) {
      this.log('[reward-mm] shutdown cancel failed', { error: String(e) });
    }
  }

  private async resolveSelectedMarket(): Promise<SelectedRewardMarket> {
    const idx = this.config.topMarketIndex ?? 0;

    if (this.config.conditionId) {
      const rewards = await this.deps.trading.getCurrentRewards();
      const r = rewards.find(x => x.conditionId === this.config.conditionId);
      if (!r) throw new Error(`No active rewards for conditionId=${this.config.conditionId}`);
      const m = await this.fromRewardWithVolume(r);
      return m;
    }

    if (this.config.marketSlug) {
      const rewards = await this.deps.trading.getCurrentRewards();
      const r = rewards.find(x => x.marketSlug === this.config.marketSlug);
      if (!r) throw new Error(`No active rewards for marketSlug=${this.config.marketSlug}`);
      return this.fromRewardWithVolume(r);
    }

    const minVol = this.config.minVolume24hUsdc ?? 0;
    const sortBy = this.config.marketSelectionSort ?? 'dailyRate';
    const top = await this.deps.trading.getTopRewardMarkets(100);

    if (minVol > 0 || sortBy !== 'dailyRate') {
      const gammaMarkets = await this.deps.markets.searchMarkets({
        active: true,
        closed: false,
        limit: 300,
        order: 'volume24hr',
        ascending: false,
      });
      const volMap = new Map<string, number>();
      for (const g of gammaMarkets) {
        volMap.set(g.conditionId, g.volume24hr ?? 0);
      }
      const enriched = top
        .map(t => ({ t, volume24h: volMap.get(t.conditionId) ?? 0 }))
        .filter(x => x.volume24h >= minVol);
      if (enriched.length === 0) {
        throw new Error(`No reward markets with volume >= ${minVol} USDC`);
      }
      if (sortBy === 'volume') {
        enriched.sort((a, b) => b.volume24h - a.volume24h);
      } else if (sortBy === 'volumeTimesRate') {
        enriched.sort((a, b) => b.volume24h * b.t.dailyRate - a.volume24h * a.t.dailyRate);
      }
      const pick = enriched[idx];
      if (!pick) throw new Error(`Not enough reward markets (index ${idx})`);
      return this.fromTopWithVolume(pick.t, pick.volume24h);
    }

    const pick = top[idx];
    if (!pick) throw new Error(`Not enough reward markets (index ${idx})`);
    return this.fromTop(pick);
  }

  private fromReward(r: MarketReward): SelectedRewardMarket {
    const yes = r.tokens.find(t => t.outcome.toLowerCase() === 'yes') ?? r.tokens[0];
    const no  = r.tokens.find(t => t.outcome.toLowerCase() === 'no')  ?? r.tokens[1];
    if (!yes || !no) throw new Error('Reward market missing YES/NO tokens');
    const active = r.rewardsConfig.find(c => {
      const now = new Date();
      return now >= new Date(c.startDate) && now <= new Date(c.endDate);
    });
    return { conditionId: r.conditionId, question: r.question, marketSlug: r.marketSlug, maxSpread: r.rewardsMaxSpread, minSize: r.rewardsMinSize, dailyRate: active?.ratePerDay ?? 0, yesTokenId: yes.tokenId, noTokenId: no.tokenId };
  }

  private async fromRewardWithVolume(r: MarketReward): Promise<SelectedRewardMarket> {
    const base = this.fromReward(r);
    try {
      const gamma = await this.deps.markets.searchMarkets({ conditionId: r.conditionId, limit: 1 });
      if (gamma?.[0]) {
        base.volume24h = gamma[0].volume24hr ?? 0;
      }
    } catch {
      base.volume24h = 0;
    }
    return base;
  }

  private fromTop(t: TopRewardMarket): SelectedRewardMarket {
    const yes = t.tokens.find(x => x.outcome.toLowerCase() === 'yes') ?? t.tokens[0];
    const no  = t.tokens.find(x => x.outcome.toLowerCase() === 'no')  ?? t.tokens[1];
    if (!yes || !no) throw new Error('Top reward market missing YES/NO tokens');
    return { conditionId: t.conditionId, question: t.question, marketSlug: t.marketSlug, maxSpread: t.maxSpread, minSize: t.minSize, dailyRate: t.dailyRate, yesTokenId: yes.tokenId, noTokenId: no.tokenId };
  }

  private fromTopWithVolume(t: TopRewardMarket, volume24h: number): SelectedRewardMarket {
    const m = this.fromTop(t);
    m.volume24h = volume24h;
    return m;
  }
}
