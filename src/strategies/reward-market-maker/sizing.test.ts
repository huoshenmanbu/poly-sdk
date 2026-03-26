import { describe, expect, it } from 'vitest';
import { computeBuyBidPrice, computeBuyOrderSize } from './sizing.js';
import type { TickSize } from '../../utils/price-utils.js';

describe('computeBuyOrderSize', () => {
  it('sizes up to budget when mins allow', () => {
    const r = computeBuyOrderSize({
      budgetUsdc: 25,
      price: 0.5,
      rewardsMinSize: 5,
      clobMinOrderSize: 5,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.size * 0.5).toBeLessThanOrEqual(25);
      expect(r.size).toBeGreaterThanOrEqual(5);
    }
  });

  it('fails when per-leg budget cannot meet mins', () => {
    const r = computeBuyOrderSize({
      budgetUsdc: 2,
      price: 0.5,
      rewardsMinSize: 100,
      clobMinOrderSize: 5,
    });
    expect(r.ok).toBe(false);
  });
});

describe('computeBuyBidPrice', () => {
  it('floors to tick and stays below mid', () => {
    const p = computeBuyBidPrice({
      midpoint: 0.5,
      maxSpread: 0.1,
      spreadFractionOfMax: 0.4,
      tickSize: '0.01' as TickSize,
    });
    expect(p).toBeLessThanOrEqual(0.5);
    expect(p).toBeGreaterThanOrEqual(0.01);
  });
});
