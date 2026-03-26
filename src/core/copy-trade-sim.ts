/**
 * Deterministic copy-trading simulation on a stream of closed positions.
 *
 * This is a **simplified** model: slippage is applied as a haircut on each
 * realized PnL; latency skips closes whose settlement time is too recent for
 * the follower to have replicated. It does not model entry price, partial
 * fills, or inventory — use for ranking / sanity checks, not execution guarantees.
 */

import type { ClosedPnlRow } from './wallet-quality-metrics.js';

export interface CopyTradeSimOptions {
  /** Basis points deducted from each close's PnL magnitude (e.g. 50 = 0.5%). */
  slippageBps?: number;
  /**
   * Follower only attributes PnL from closes at or before `nowMs - latencyMs`.
   * Simulates detection + execution delay.
   */
  latencyMs?: number;
  /** Reference "current" time for latency filter (default: Date.now()). */
  nowMs?: number;
}

export interface CopyTradeSimResult {
  /** Sum of follower PnL after slippage on included closes. */
  followerNetPnl: number;
  /** Leader total PnL on the same included closes (raw sum). */
  leaderNetPnl: number;
  /** Closes counted toward follower PnL. */
  included: number;
  /** Closes excluded because timestamp + latency > nowMs. */
  skippedDueToLatency: number;
  slippageBps: number;
  latencyMs: number;
}

/**
 * Walk closes in chronological order; apply latency gate then slippage haircut on each PnL.
 * Slippage: `effective = pnl * (1 - slippageBps/10000)` (same sign as pnl).
 */
export function simulateCopyOnClosedPositions(
  rowsNewestFirst: ClosedPnlRow[],
  options: CopyTradeSimOptions = {}
): CopyTradeSimResult {
  const slippageBps = Math.max(0, options.slippageBps ?? 0);
  const latencyMs = Math.max(0, options.latencyMs ?? 0);
  const nowMs = options.nowMs ?? Date.now();
  const factor = 1 - slippageBps / 10_000;

  const chrono = [...rowsNewestFirst].sort((a, b) => a.timestamp - b.timestamp);

  let followerNetPnl = 0;
  let leaderNetPnl = 0;
  let included = 0;
  let skippedDueToLatency = 0;

  for (const r of chrono) {
    if (r.timestamp + latencyMs > nowMs) {
      skippedDueToLatency++;
      continue;
    }
    leaderNetPnl += r.realizedPnl;
    followerNetPnl += r.realizedPnl * factor;
    included++;
  }

  return {
    followerNetPnl,
    leaderNetPnl,
    included,
    skippedDueToLatency,
    slippageBps,
    latencyMs,
  };
}
