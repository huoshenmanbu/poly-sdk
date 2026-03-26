/**
 * Phase-1 smart-money **position** follow (portfolio delta), not per-trade copy.
 */

import type { WalletBotFilterPreset } from '../../core/wallet-bot-filter.js';

export type SmPfPhase = 'config' | 'fetch' | 'plan' | 'execute' | 'observe';

export interface SmartMoneyPositionFollowPhase1Config {
  /** Data-API wallet to mirror (often proxy / Polymarket profile address) */
  targetWalletAddress: string;
  /**
   * Multiply target share counts to get desired size, e.g. 0.05 = 5% of their shares per outcome.
   * Must be in (0, 1] for sensible copy; >1 allowed but risky.
   */
  positionScale: number;
  /** Optional override for Data API "my" positions address (defaults to TradingService signer) */
  myWalletAddress?: string;
  /** Skip tiny deltas (shares) */
  minDeltaShares?: number;
  /** Max limit orders submitted per cycle (cost control) */
  maxOrdersPerCycle?: number;
  /** Cap notional per single order (USDC); omit = no cap */
  maxNotionalPerOrderUsdc?: number;
  /** Ignore resolved / redeemable legs */
  skipRedeemable?: boolean;
  /** Optional allowlist of conditionIds; if set, only those markets are considered */
  conditionIdAllowlist?: Set<string>;
  /** When true, no createLimitOrder */
  dryRun: boolean;
  pollIntervalMs?: number;
  maxCycles?: number;
  /**
   * BUY: price >= ref * (1 + buySlippage)
   * SELL: price <= ref * (1 - sellSlippage)
   */
  buySlippage?: number;
  sellSlippage?: number;

  // ── Circuit breakers ────────────────────────────────────────────────────────
  /** Stop if all orders are rejected this many consecutive cycles. Default 3. */
  maxConsecutiveRejectionCycles?: number;
  /** Stop if cumulative rejection rate >= this (0-1). Default 0.8. */
  maxCumulativeRejectionRate?: number;
  /**
   * Portfolio deviation = (# assets still needing adjustment / # target assets).
   * If above maxDeviationFraction for maxDeviationCycles consecutive cycles → stop.
   */
  maxDeviationFraction?: number;
  maxDeviationCycles?: number;

  // ── Drawdown circuit breaker ────────────────────────────────────────────────
  /** Stop when drawdown (peak-to-current decline) exceeds this fraction (0-1). Omit = disabled. */
  maxDrawdownFraction?: number;
  /** When true and maxDrawdownFraction exceeded, hard stop. Default true. */
  hardStopOnDrawdown?: boolean;

  // ── Target wallet quality filter ────────────────────────────────────────────
  /** Minimum win rate (0-1) from closed positions. Omit = no filter. */
  minWinRate?: number;
  /** Max allowed consecutive losing positions. Omit = no filter. */
  maxConsecutiveLosses?: number;
  /** Skip target validation (use when target has no closed positions). Default false. */
  skipTargetValidation?: boolean;

  // ── Thin-market filter ───────────────────────────────────────────────────────
  /** Minimum 24h volume (USDC) per market. Skip adjustments for markets below this. Omit = no filter. */
  minVolume24hUsdc?: number;

  // ── Bot filter (smart money filter) ───────────────────────────────────────────
  /** When true, reject target if bot likelihood score exceeds threshold. Default false. */
  excludeLikelyBots?: boolean;
  /**
   * Max allowed bot score (0–1). When set, sets `scoreThreshold` for the API call and gates on `> maxBotScore`.
   * Omitted: uses **`copyTradeFriendly`** preset (high threshold, fewer false rejects) when bot check runs.
   */
  maxBotScore?: number;
  /**
   * Bot scoring preset (see `WALLET_BOT_FILTER_PRESETS` / `mergeWalletBotFilterOptions`).
   * Default **`copyTradeFriendly`** when bot check runs and this is omitted.
   */
  botFilterPreset?: WalletBotFilterPreset;
  /** When true, skip bot check entirely. Default false. */
  skipBotCheck?: boolean;
}

export interface AssetPositionSnapshot {
  asset: string;
  conditionId: string;
  size: number;
  curPrice?: number;
  currentValue?: number;
  title?: string;
  redeemable?: boolean;
}

export interface PlannedAdjustment {
  asset: string;
  conditionId: string;
  side: 'BUY' | 'SELL';
  size: number;
  refPrice: number;
  /** Sort key: approximate USDC magnitude */
  priorityUsdc: number;
  title?: string;
}

export interface CycleTelemetry {
  cycle: number;
  dryRun: boolean;
  targetAddress: string;
  myAddress: string;
  planned: PlannedAdjustment[];
  placedOrderIds: string[];
  rejectionHistogram: Record<string, number>;
}

export type SmPfLogger = (msg: string, data?: Record<string, unknown>) => void;
