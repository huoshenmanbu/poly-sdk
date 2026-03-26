/**
 * Pure planning: target vs my positions → limit-order deltas.
 */

import type { AssetPositionSnapshot, PlannedAdjustment } from './types.js';

export function toSnapshot(p: {
  asset: string;
  conditionId: string;
  size: number;
  curPrice?: number;
  currentValue?: number;
  title?: string;
  redeemable?: boolean;
}): AssetPositionSnapshot {
  return {
    asset: p.asset,
    conditionId: p.conditionId,
    size: p.size,
    curPrice: p.curPrice,
    currentValue: p.currentValue,
    title: p.title,
    redeemable: p.redeemable,
  };
}

export function buildPositionMap(
  rows: AssetPositionSnapshot[],
  opts?: { allowlist?: Set<string>; skipRedeemable?: boolean }
): Map<string, AssetPositionSnapshot> {
  const m = new Map<string, AssetPositionSnapshot>();
  for (const r of rows) {
    if (opts?.allowlist && !opts.allowlist.has(r.conditionId)) {
      continue;
    }
    if (opts?.skipRedeemable && r.redeemable) {
      continue;
    }
    m.set(r.asset, r);
  }
  return m;
}

export interface ComputeAdjustmentsOpts {
  minDeltaShares: number;
  minTradeValueUsdc: number;
  maxOrders: number;
  maxNotionalPerOrderUsdc?: number;
}

/**
 * desiredSize = target.size * scale (rounded to 2dp)
 * delta = desired - mySize (same asset)
 * Only assets present in `target` are considered (no auto-liquidate extras in Phase-1).
 */
export function computeAdjustments(
  target: Map<string, AssetPositionSnapshot>,
  mine: Map<string, AssetPositionSnapshot>,
  scale: number,
  opts: ComputeAdjustmentsOpts
): PlannedAdjustment[] {
  const out: PlannedAdjustment[] = [];

  for (const [asset, t] of target) {
    const desired = roundShares(t.size * scale);
    const my = mine.get(asset)?.size ?? 0;
    const delta = roundShares(desired - my);
    if (Math.abs(delta) < opts.minDeltaShares) {
      continue;
    }

    const refPrice = clamp01(t.curPrice ?? 0.5);
    const notional = Math.abs(delta) * refPrice;
    if (notional < opts.minTradeValueUsdc) {
      continue;
    }

    let size = Math.abs(delta);
    if (opts.maxNotionalPerOrderUsdc !== undefined) {
      const maxShares = opts.maxNotionalPerOrderUsdc / Math.max(refPrice, 0.01);
      size = roundShares(Math.min(size, maxShares));
    }

    if (size < opts.minDeltaShares) {
      continue;
    }

    const finalNotional = size * refPrice;
    if (finalNotional < opts.minTradeValueUsdc) {
      continue;
    }

    out.push({
      asset,
      conditionId: t.conditionId,
      side: delta > 0 ? 'BUY' : 'SELL',
      size,
      refPrice,
      priorityUsdc: finalNotional,
      title: t.title,
    });
  }

  out.sort((a, b) => b.priorityUsdc - a.priorityUsdc);
  return out.slice(0, opts.maxOrders);
}

function roundShares(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp01(p: number): number {
  if (!Number.isFinite(p) || p <= 0) {
    return 0.5;
  }
  return Math.min(0.999, Math.max(0.001, p));
}
