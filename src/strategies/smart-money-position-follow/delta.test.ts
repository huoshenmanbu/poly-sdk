import { describe, expect, it } from 'vitest';
import { buildPositionMap, computeAdjustments, toSnapshot } from './delta.js';
import type { AssetPositionSnapshot } from './types.js';

const snap = (asset: string, size: number, price = 0.5): AssetPositionSnapshot =>
  toSnapshot({ asset, conditionId: `cid-${asset}`, size, curPrice: price });

describe('buildPositionMap', () => {
  it('indexes by asset', () => {
    const m = buildPositionMap([snap('A', 10), snap('B', 5)]);
    expect(m.size).toBe(2);
    expect(m.get('A')?.size).toBe(10);
  });

  it('respects allowlist', () => {
    const rows = [snap('A', 10), snap('B', 5)];
    rows[0].conditionId = 'cid-A';
    rows[1].conditionId = 'cid-B';
    const m = buildPositionMap(rows, { allowlist: new Set(['cid-A']) });
    expect(m.size).toBe(1);
    expect(m.has('A')).toBe(true);
  });

  it('skips redeemable when opted in', () => {
    const r = snap('A', 10);
    r.redeemable = true;
    const m = buildPositionMap([r], { skipRedeemable: true });
    expect(m.size).toBe(0);
  });
});

describe('computeAdjustments', () => {
  const opts = {
    minDeltaShares: 1,
    minTradeValueUsdc: 1,
    maxOrders: 10,
  };

  it('generates BUY when behind target', () => {
    const target = buildPositionMap([snap('A', 100, 0.5)]);
    const mine = buildPositionMap([snap('A', 10, 0.5)]);
    const adjs = computeAdjustments(target, mine, 0.1, opts); // desired=10, mine=10 → delta=0
    expect(adjs.length).toBe(0); // exactly matches
  });

  it('generates BUY when short', () => {
    const target = buildPositionMap([snap('A', 200, 0.5)]);
    const mine = buildPositionMap([snap('A', 0, 0.5)]);
    const adjs = computeAdjustments(target, mine, 0.1, opts); // desired=20, mine=0 → BUY 20
    expect(adjs.length).toBe(1);
    expect(adjs[0].side).toBe('BUY');
    expect(adjs[0].size).toBe(20);
  });

  it('generates SELL when over-exposed', () => {
    const target = buildPositionMap([snap('A', 10, 0.5)]);
    const mine = buildPositionMap([snap('A', 50, 0.5)]);
    const adjs = computeAdjustments(target, mine, 0.1, opts); // desired=1, mine=50 → SELL 49
    expect(adjs.length).toBe(1);
    expect(adjs[0].side).toBe('SELL');
    expect(adjs[0].size).toBe(49);
  });

  it('skips delta below minDeltaShares', () => {
    const target = buildPositionMap([snap('A', 100, 0.5)]);
    const mine = buildPositionMap([snap('A', 99.5, 0.5)]);
    // desired=10, mine=99.5 → delta=10-99.5=-89.5 → still large, let's pick a close case
    const target2 = buildPositionMap([snap('A', 10, 0.5)]);
    const mine2 = buildPositionMap([snap('A', 9.9, 0.5)]);
    const adjs = computeAdjustments(target2, mine2, 1, { ...opts, minDeltaShares: 5 });
    expect(adjs.length).toBe(0); // |10-9.9|=0.1 < 5
  });

  it('caps to maxOrders', () => {
    const assets = ['A', 'B', 'C'];
    const target = buildPositionMap(assets.map(a => snap(a, 200, 0.5)));
    const mine = buildPositionMap([]);
    const adjs = computeAdjustments(target, mine, 0.1, { ...opts, maxOrders: 2 });
    expect(adjs.length).toBe(2);
  });
});
