/**
 * Pure helpers for reward-MM sizing (unit-tested, no I/O).
 */

import { MIN_ORDER_SIZE_SHARES, MIN_ORDER_VALUE_USDC } from '../../services/trading-service.js';
import { roundPrice, roundSize, type TickSize } from '../../utils/price-utils.js';

export interface ComputeBuySizeInput {
  budgetUsdc: number;
  price: number;
  rewardsMinSize: number;
  /** CLOB minimum_order_size for the market (shares) */
  clobMinOrderSize?: number;
}

export type ComputeBuySizeResult =
  | { ok: true; size: number }
  | { ok: false; reason: string };

/**
 * Choose a BUY size that satisfies Polymarket mins, rewards min size, and per-leg budget.
 */
export function computeBuyOrderSize(input: ComputeBuySizeInput): ComputeBuySizeResult {
  const { budgetUsdc, price, rewardsMinSize, clobMinOrderSize } = input;
  if (!(price > 0) || !(budgetUsdc > 0)) {
    return { ok: false, reason: 'price and budgetUsdc must be positive' };
  }

  const minShares = Math.max(
    rewardsMinSize,
    clobMinOrderSize ?? MIN_ORDER_SIZE_SHARES,
    MIN_ORDER_SIZE_SHARES
  );

  let size = roundSize(minShares);

  if (size * price > budgetUsdc) {
    return {
      ok: false,
      reason: `Min qualifying size needs $${(size * price).toFixed(2)} but per-leg budget is $${budgetUsdc.toFixed(2)} — increase capital or pick a cheaper market`,
    };
  }

  if (size * price < MIN_ORDER_VALUE_USDC) {
    const neededShares = MIN_ORDER_VALUE_USDC / price;
    size = roundSize(Math.ceil(neededShares * 100) / 100);
  }

  if (size * price > budgetUsdc) {
    return {
      ok: false,
      reason: `Cannot meet min order value $${MIN_ORDER_VALUE_USDC} at price ${price} within per-leg budget $${budgetUsdc.toFixed(2)}`,
    };
  }

  // Use max size still fitting budget (improves scoring vs minimum-only)
  const maxAffordable = roundSize(Math.floor((budgetUsdc / price) * 100) / 100);
  if (maxAffordable >= size) {
    size = maxAffordable;
  }

  return { ok: true, size };
}

export interface BidPriceInput {
  midpoint: number;
  maxSpread: number;
  /** Typically 0.25–0.45 */
  spreadFractionOfMax: number;
  tickSize: TickSize;
}

/**
 * BUY bid below midpoint, staying inside reward spread band (heuristic).
 */
export function computeBuyBidPrice(input: BidPriceInput): number {
  const { midpoint, maxSpread, spreadFractionOfMax, tickSize } = input;
  const offset = maxSpread * spreadFractionOfMax;
  const raw = midpoint - offset / 2;
  return roundPrice(Math.max(0.01, Math.min(raw, 0.99)), tickSize, 'floor');
}
