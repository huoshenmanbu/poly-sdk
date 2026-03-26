import { describe, expect, it } from 'vitest';
import { simulateCopyOnClosedPositions } from './copy-trade-sim.js';

describe('simulateCopyOnClosedPositions', () => {
  const now = 1_000_000_000_000;

  it('applies slippage haircut', () => {
    const rows = [
      { realizedPnl: 100, timestamp: now - 10_000 },
      { realizedPnl: 50, timestamp: now - 5_000 },
    ];
    const r = simulateCopyOnClosedPositions(rows, { slippageBps: 1000, nowMs: now }); // 10%
    expect(r.included).toBe(2);
    expect(r.leaderNetPnl).toBe(150);
    expect(r.followerNetPnl).toBeCloseTo(150 * 0.9);
  });

  it('skips recent closes due to latency', () => {
    const rows = [
      { realizedPnl: 10, timestamp: now - 1000 },
      { realizedPnl: 20, timestamp: now - 60_000 },
    ];
    const r = simulateCopyOnClosedPositions(rows, { latencyMs: 30_000, nowMs: now });
    expect(r.skippedDueToLatency).toBe(1);
    expect(r.included).toBe(1);
    expect(r.followerNetPnl).toBe(20);
  });
});
