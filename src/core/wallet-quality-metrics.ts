/**
 * Pure metrics for wallet closed-position quality: PnL concentration,
 * time-windowed stats, and rolling win-rate stability.
 */

export interface ClosedPnlRow {
  realizedPnl: number;
  /** Unix milliseconds */
  timestamp: number;
}

export interface PnlConcentrationMetrics {
  /**
   * Share of total *positive* realized PnL coming from the single largest winning close.
   * 1.0 = one trade explains all gains (lucky one-hit). Undefined if no wins.
   */
  top1PositiveShare: number;
  /** Herfindahl index over positive-PnL shares (1 = one win, lower = more distributed). */
  hhiPositive: number;
  /** Largest |pnl| / sum(|pnl|) over all closes. */
  top1AbsShare: number;
  /** HHI over absolute-PnL shares. */
  hhiAbs: number;
}

export interface RollingStabilityMetrics {
  recentWinRate: number;
  previousWinRate: number;
  recentClosed: number;
  previousClosed: number;
  /** In [0,1]: higher when win rates are similar and both buckets have enough samples. */
  score: number;
  bucketDays: number;
}

/**
 * Compute concentration metrics on closed positions (typically already filtered by time window).
 */
export function computePnlConcentration(rows: ClosedPnlRow[]): PnlConcentrationMetrics {
  if (rows.length === 0) {
    return { top1PositiveShare: 0, hhiPositive: 0, top1AbsShare: 0, hhiAbs: 0 };
  }

  const positives = rows.map((r) => r.realizedPnl).filter((p) => p > 0);
  const totalPos = positives.reduce((s, p) => s + p, 0);
  const maxPos = positives.length > 0 ? Math.max(...positives) : 0;
  const top1PositiveShare = totalPos > 0 ? maxPos / totalPos : 0;
  let hhiPositive = 0;
  if (totalPos > 0) {
    for (const p of positives) {
      const w = p / totalPos;
      hhiPositive += w * w;
    }
  }

  const absSum = rows.reduce((s, r) => s + Math.abs(r.realizedPnl), 0);
  const maxAbs = Math.max(...rows.map((r) => Math.abs(r.realizedPnl)));
  const top1AbsShare = absSum > 0 ? maxAbs / absSum : 0;
  let hhiAbs = 0;
  if (absSum > 0) {
    for (const r of rows) {
      const w = Math.abs(r.realizedPnl) / absSum;
      hhiAbs += w * w;
    }
  }

  return { top1PositiveShare, hhiPositive, top1AbsShare, hhiAbs };
}

/** Win rate = fraction of closes with realizedPnl > 0 */
export function computeWinRate(rows: ClosedPnlRow[]): number {
  if (rows.length === 0) return 0;
  return rows.filter((r) => r.realizedPnl > 0).length / rows.length;
}

export function computeTotalRealizedPnl(rows: ClosedPnlRow[]): number {
  return rows.reduce((s, r) => s + r.realizedPnl, 0);
}

/**
 * Max consecutive losing closes in **chronological** order (oldest → newest).
 */
export function computeMaxConsecutiveLossesChrono(rowsChronoAsc: ClosedPnlRow[]): number {
  let maxStreak = 0;
  let cur = 0;
  for (const r of rowsChronoAsc) {
    if (r.realizedPnl < 0) {
      cur++;
      maxStreak = Math.max(maxStreak, cur);
    } else {
      cur = 0;
    }
  }
  return maxStreak;
}

/**
 * Split rows into two consecutive time buckets of `bucketDays` each immediately before `nowMs`.
 */
export function computeRollingStability(
  rows: ClosedPnlRow[],
  bucketDays: number,
  nowMs: number,
  minPerBucket: number
): RollingStabilityMetrics | undefined {
  if (bucketDays <= 0) return undefined;
  const ms = bucketDays * 86_400_000;
  const t0 = nowMs - ms;
  const t1 = nowMs - 2 * ms;

  const recent = rows.filter((r) => r.timestamp >= t0 && r.timestamp <= nowMs);
  const previous = rows.filter((r) => r.timestamp >= t1 && r.timestamp < t0);

  if (recent.length < minPerBucket || previous.length < minPerBucket) {
    return {
      recentWinRate: computeWinRate(recent),
      previousWinRate: computeWinRate(previous),
      recentClosed: recent.length,
      previousClosed: previous.length,
      score: 0,
      bucketDays,
    };
  }

  const wrR = computeWinRate(recent);
  const wrP = computeWinRate(previous);
  const score = Math.max(0, 1 - Math.abs(wrR - wrP));

  return {
    recentWinRate: wrR,
    previousWinRate: wrP,
    recentClosed: recent.length,
    previousClosed: previous.length,
    score,
    bucketDays,
  };
}
