/**
 * Phase-1 reward market maker — configuration & telemetry types.
 */

export type RewardMmPhase = 'config' | 'selectMarket' | 'quote' | 'execute' | 'observe';

export interface RewardMarketMakerPhase1Config {
  /** Total USDC budget for quoting (default: 50) */
  totalCapitalUsdc: number;
  /** Max fraction per BUY leg. Default 0.45 */
  perLegCapitalFraction?: number;
  /** Top-N market by daily reward rate (0 = highest). Ignored if conditionId/marketSlug set. */
  topMarketIndex?: number;
  marketSlug?: string;
  conditionId?: string;
  /**
   * Bid distance uses maxSpread * spreadFractionOfMax.
   * Default 0.35 (inside reward band).
   */
  spreadFractionOfMax?: number;
  /** When true, no cancel/place — only logs intended quotes */
  dryRun: boolean;
  pollIntervalMs?: number;
  maxCycles?: number;
  cancelOnExit?: boolean;

  // ── Circuit breaker ────────────────────────────────────────────────────────
  /** Max consecutive cycles where ALL orders were rejected before stopping. Default 3. */
  maxConsecutiveRejectionCycles?: number;
  /** Max cumulative rejection rate (0-1) over all cycles before stopping. Default 0.8. */
  maxCumulativeRejectionRate?: number;

  // ── Stale quote management ─────────────────────────────────────────────────
  /**
   * Orders older than this (ms) are cancelled and reposted each cycle.
   * Default: same as pollIntervalMs (i.e., always refresh each cycle).
   * Set to 0 to always cancel/repost on every cycle.
   */
  quoteMaxAgeMs?: number;

  // ── Earnings observation ───────────────────────────────────────────────────
  /** Pull earnings summary every N cycles in observe phase. Default 5. */
  earningsCheckEveryNCycles?: number;

  // ── Drawdown circuit breaker ────────────────────────────────────────────────
  /** Stop when drawdown (peak-to-current decline) exceeds this fraction (0-1). Omit = disabled. */
  maxDrawdownFraction?: number;
  /** When true and maxDrawdownFraction exceeded, hard stop. Default true. */
  hardStopOnDrawdown?: boolean;

  // ── Market selection (volume-aware) ─────────────────────────────────────────
  /** Minimum 24h volume (USDC) to consider a market. Omit = no filter. */
  minVolume24hUsdc?: number;
  /** How to rank markets when using top-by-rate: 'dailyRate' | 'volume' | 'volumeTimesRate'. Default dailyRate. */
  marketSelectionSort?: 'dailyRate' | 'volume' | 'volumeTimesRate';

  // ── Pure spread verification ─────────────────────────────────────────────────
  /** Log estimated spread PnL (1 - yesBid - noBid) per cycle when true. Default true. */
  logSpreadPnLEstimate?: boolean;
}

export interface SelectedRewardMarket {
  conditionId: string;
  question: string;
  marketSlug: string;
  maxSpread: number;
  minSize: number;
  dailyRate: number;
  /** 24h volume in USDC (from Gamma). 0 if unavailable. */
  volume24h?: number;
  yesTokenId: string;
  noTokenId: string;
}

export interface PlannedQuotes {
  yes: { tokenId: string; price: number; size: number };
  no: { tokenId: string; price: number; size: number };
  yesMid: number;
  noMid: number;
}

export interface CycleTelemetry {
  cycle: number;
  phase: RewardMmPhase;
  dryRun: boolean;
  market: SelectedRewardMarket;
  quotes: PlannedQuotes;
  placedOrderIds: string[];
  scoring: Record<string, boolean | 'unknown'>;
  rejectionHistogram: Record<string, number>;
}

export type RewardMmLogger = (msg: string, data?: Record<string, unknown>) => void;
