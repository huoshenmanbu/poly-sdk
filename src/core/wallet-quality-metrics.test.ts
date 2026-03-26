import { describe, expect, it } from 'vitest';
import {
  computeMaxConsecutiveLossesChrono,
  computePnlConcentration,
  computeRollingStability,
  computeTotalRealizedPnl,
  computeWinRate,
} from './wallet-quality-metrics.js';

describe('computePnlConcentration', () => {
  it('one big win dominates top1PositiveShare', () => {
    const rows = [
      { realizedPnl: 100, timestamp: 1 },
      { realizedPnl: 10, timestamp: 2 },
      { realizedPnl: 10, timestamp: 3 },
    ];
    const c = computePnlConcentration(rows);
    expect(c.top1PositiveShare).toBeCloseTo(100 / 120);
    expect(c.hhiPositive).toBeCloseTo((100 / 120) ** 2 + (10 / 120) ** 2 + (10 / 120) ** 2);
  });

  it('handles no wins', () => {
    const c = computePnlConcentration([
      { realizedPnl: -1, timestamp: 1 },
      { realizedPnl: -2, timestamp: 2 },
    ]);
    expect(c.top1PositiveShare).toBe(0);
    expect(c.hhiPositive).toBe(0);
    expect(c.top1AbsShare).toBeCloseTo(2 / 3);
  });
});

describe('computeWinRate & consecutive losses', () => {
  it('win rate ignores zero pnl as win', () => {
    expect(
      computeWinRate([
        { realizedPnl: 1, timestamp: 1 },
        { realizedPnl: 0, timestamp: 2 },
        { realizedPnl: -1, timestamp: 3 },
      ])
    ).toBeCloseTo(1 / 3);
  });

  it('max consecutive losses uses chronological order', () => {
    const chrono = [
      { realizedPnl: -1, timestamp: 1 },
      { realizedPnl: -1, timestamp: 2 },
      { realizedPnl: 1, timestamp: 3 },
      { realizedPnl: -1, timestamp: 4 },
      { realizedPnl: -1, timestamp: 5 },
      { realizedPnl: -1, timestamp: 6 },
    ];
    expect(computeMaxConsecutiveLossesChrono(chrono)).toBe(3);
  });
});

describe('computeRollingStability', () => {
  const now = 1_000_000_000_000; // arbitrary ms anchor
  const day = 86_400_000;

  it('returns score ~1 when win rates match', () => {
    const rows = [];
    for (let i = 0; i < 10; i++) {
      rows.push({ realizedPnl: i % 2 === 0 ? 1 : -1, timestamp: now - 15 * day + i * day });
    }
    for (let i = 0; i < 10; i++) {
      rows.push({ realizedPnl: i % 2 === 0 ? 1 : -1, timestamp: now - 45 * day + i * day });
    }
    const s = computeRollingStability(rows, 30, now, 5);
    expect(s).toBeDefined();
    expect(s!.recentWinRate).toBeCloseTo(0.5);
    expect(s!.previousWinRate).toBeCloseTo(0.5);
    expect(s!.score).toBeCloseTo(1);
  });

  it('returns score 0 when sample too thin', () => {
    const rows = [{ realizedPnl: 1, timestamp: now - day }];
    const s = computeRollingStability(rows, 30, now, 5);
    expect(s!.score).toBe(0);
  });
});

describe('computeTotalRealizedPnl', () => {
  it('sums pnl', () => {
    expect(
      computeTotalRealizedPnl([
        { realizedPnl: 3, timestamp: 1 },
        { realizedPnl: -1, timestamp: 2 },
      ])
    ).toBe(2);
  });
});
