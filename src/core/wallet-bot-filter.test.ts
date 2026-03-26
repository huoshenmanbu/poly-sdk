import { describe, expect, it } from 'vitest';
import {
  computeIntervalStdDev,
  computePreciseDecimalRatio,
  computeHourEntropy,
  computeTradesPerDay,
  computeDistinctMarketsInPeakWindow,
  computeMarketsPerActiveDay,
  computeRepeatUsdcTop1Share,
  computeWeekdayEntropy,
  computeSideAlternationRate,
  computeBurstRateBelow2s,
  computeMinIntervalSec,
  computeBuyOnlyRatio,
  computeWalletBotSignals,
  computeExtendedBotComposite,
  computeBotScore,
  mergeWalletBotFilterOptions,
  WALLET_BOT_FILTER_PRESETS,
  DEFAULT_WALLET_BOT_OPTIONS,
} from './wallet-bot-filter.js';
import type { WalletBotSignals } from './wallet-bot-filter.js';
import type { Activity } from '../clients/data-api.js';

function trade(
  ts: number,
  usdcSize?: number,
  size = 100,
  price = 0.5,
  extra?: Partial<Pick<Activity, 'side' | 'conditionId'>>
): Activity {
  return {
    type: 'TRADE',
    side: extra?.side ?? 'BUY',
    size,
    price,
    usdcSize,
    asset: '0x',
    conditionId: extra?.conditionId ?? '0x',
    outcome: 'Yes',
    timestamp: ts,
    transactionHash: '0x',
  };
}

/** Extended dims ignored when `useExtendedSignals` is false; included for typing. */
function humanishExtended(): Pick<
  WalletBotSignals,
  | 'distinctMarketsInPeakWindow'
  | 'marketsPerActiveDay'
  | 'repeatUsdcTop1Share'
  | 'weekdayEntropy'
  | 'sideAlternationRate'
  | 'burstRateBelow2s'
  | 'minIntervalSec'
  | 'buyOnlyRatio'
> {
  return {
    distinctMarketsInPeakWindow: 1,
    marketsPerActiveDay: 2,
    repeatUsdcTop1Share: 0.15,
    weekdayEntropy: 2.0,
    sideAlternationRate: 0.45,
    burstRateBelow2s: 0,
    minIntervalSec: 60,
    buyOnlyRatio: 0.55,
  };
}

describe('computeIntervalStdDev', () => {
  it('returns 0 for < 2 trades', () => {
    expect(computeIntervalStdDev([trade(1000)])).toBe(0);
    expect(computeIntervalStdDev([])).toBe(0);
  });

  it('returns 0 for exactly 2 trades (single delta)', () => {
    const a = [trade(2000), trade(1000)];
    const stddev = computeIntervalStdDev(a);
    expect(stddev).toBe(0);
  });

  it('computes stddev for regular intervals (bot-like)', () => {
    const base = 1000000;
    const a = [
      trade(base + 4000),
      trade(base + 3000),
      trade(base + 2000),
      trade(base + 1000),
      trade(base),
    ];
    const stddev = computeIntervalStdDev(a);
    expect(stddev).toBe(0);
  });

  it('computes higher stddev for irregular intervals (human-like)', () => {
    const base = 1000000;
    const regular = [
      trade(base + 4000),
      trade(base + 3000),
      trade(base + 2000),
      trade(base + 1000),
      trade(base),
    ];
    const irregular = [
      trade(base + 10000),
      trade(base + 8000),
      trade(base + 1000),
      trade(base + 500),
      trade(base),
    ];
    const stddevRegular = computeIntervalStdDev(regular);
    const stddevIrregular = computeIntervalStdDev(irregular);
    expect(stddevIrregular).toBeGreaterThan(stddevRegular);
    expect(stddevIrregular).toBeGreaterThan(1);
  });
});

describe('computePreciseDecimalRatio', () => {
  it('returns 0 for empty', () => {
    expect(computePreciseDecimalRatio([])).toBe(0);
  });

  it('returns 0 when all round numbers', () => {
    const a = [
      trade(1000, 50),
      trade(2000, 100),
      trade(3000, 500),
    ];
    expect(computePreciseDecimalRatio(a)).toBe(0);
  });

  it('returns 1 when all precise decimals', () => {
    const a = [
      trade(1000, 47.83),
      trade(2000, 112.06),
      trade(3000, 289.41),
    ];
    expect(computePreciseDecimalRatio(a)).toBe(1);
  });

  it('returns ratio for mixed', () => {
    const a = [
      trade(1000, 50),
      trade(2000, 112.06),
      trade(3000, 289.41),
    ];
    expect(computePreciseDecimalRatio(a)).toBeCloseTo(2 / 3, 2);
  });

  it('falls back to size*price when usdcSize missing', () => {
    const a = [trade(1000, undefined, 95.66, 0.5)];
    expect(computePreciseDecimalRatio(a)).toBe(1);
  });
});

describe('computeHourEntropy', () => {
  it('returns 0 for empty', () => {
    expect(computeHourEntropy([])).toBe(0);
  });

  it('returns 0 for single trade', () => {
    expect(computeHourEntropy([trade(1000)])).toBe(0);
  });

  it('returns low entropy for concentrated hours (bot schedule)', () => {
    const base = new Date('2026-01-01T12:00:00Z').getTime();
    const a = [
      trade(base),
      trade(base + 3600000),
      trade(base + 7200000),
      trade(base + 10800000),
    ];
    const entropy = computeHourEntropy(a);
    expect(entropy).toBeLessThan(2.5);
  });

  it('returns higher entropy for spread hours (human)', () => {
    const base = new Date('2026-01-01T00:00:00Z').getTime();
    const hours = [0, 8, 14, 20];
    const a = hours.map((h) => trade(base + h * 3600000));
    const entropy = computeHourEntropy(a);
    expect(entropy).toBeGreaterThan(1.5);
  });
});

describe('computeTradesPerDay', () => {
  it('returns 0 for empty', () => {
    expect(computeTradesPerDay([])).toBe(0);
  });

  it('returns trades/day for single day span', () => {
    const base = 1000000;
    const a = [
      trade(base + 86400000),
      trade(base + 43200000),
      trade(base),
    ];
    expect(computeTradesPerDay(a)).toBe(3);
  });

  it('returns lower for multi-day span', () => {
    const base = 1000000;
    const a = [
      trade(base + 7 * 86400000),
      trade(base + 3 * 86400000),
      trade(base),
    ];
    const freq = computeTradesPerDay(a);
    expect(freq).toBeLessThan(1);
    expect(freq).toBeGreaterThan(0.3);
  });
});

describe('computeDistinctMarketsInPeakWindow', () => {
  it('returns 0 when no trades with conditionId', () => {
    expect(computeDistinctMarketsInPeakWindow([], 60_000)).toBe(0);
  });

  it('returns 1 for single market only', () => {
    const t0 = 1_000_000;
    const a = [
      trade(t0, 10, 10, 0.5, { conditionId: 'm1' }),
      trade(t0 + 500, 10, 10, 0.5, { conditionId: 'm1' }),
      trade(t0 + 900, 10, 10, 0.5, { conditionId: 'm1' }),
    ];
    expect(computeDistinctMarketsInPeakWindow(a, 2000)).toBe(1);
  });

  it('counts max distinct markets in any sliding window', () => {
    const w = 1000;
    const t0 = 0;
    const a = [
      trade(t0, 1, 1, 1, { conditionId: 'A' }),
      trade(t0 + 400, 1, 1, 1, { conditionId: 'B' }),
      trade(t0 + 800, 1, 1, 1, { conditionId: 'C' }),
    ];
    expect(computeDistinctMarketsInPeakWindow(a, w)).toBe(3);
  });

  it('drops stale ids when they fall outside the window', () => {
    const w = 500;
    const a = [
      trade(0, 1, 1, 1, { conditionId: 'A' }),
      trade(400, 1, 1, 1, { conditionId: 'B' }),
      trade(2000, 1, 1, 1, { conditionId: 'C' }),
    ];
    expect(computeDistinctMarketsInPeakWindow(a, w)).toBe(2);
  });
});

describe('computeMarketsPerActiveDay', () => {
  it('returns 0 for empty', () => {
    expect(computeMarketsPerActiveDay([])).toBe(0);
  });

  it('is markets / days for one UTC day', () => {
    const d = Date.UTC(2026, 0, 10, 12, 0, 0);
    const a = [
      trade(d, 1, 1, 1, { conditionId: 'm1' }),
      trade(d + 3600_000, 1, 1, 1, { conditionId: 'm2' }),
    ];
    expect(computeMarketsPerActiveDay(a)).toBe(2);
  });

  it('divides by distinct calendar days', () => {
    const day1 = Date.UTC(2026, 0, 10, 12, 0, 0);
    const day2 = Date.UTC(2026, 0, 11, 12, 0, 0);
    const a = [
      trade(day1, 1, 1, 1, { conditionId: 'm1' }),
      trade(day2, 1, 1, 1, { conditionId: 'm2' }),
    ];
    expect(computeMarketsPerActiveDay(a)).toBe(1);
  });
});

describe('computeRepeatUsdcTop1Share', () => {
  it('returns 0 for empty', () => {
    expect(computeRepeatUsdcTop1Share([])).toBe(0);
  });

  it('returns 1 when all notionals map to same cent bucket', () => {
    const a = [trade(1, 10.001), trade(2, 10.004), trade(3, 9.996)];
    expect(computeRepeatUsdcTop1Share(a)).toBe(1);
  });

  it('returns max bucket share for mixed sizes', () => {
    const a = [
      trade(1, 50),
      trade(2, 50),
      trade(3, 50),
      trade(4, 77),
    ];
    expect(computeRepeatUsdcTop1Share(a)).toBeCloseTo(0.75, 5);
  });

  it('uses size*price when usdcSize missing', () => {
    const a = [
      trade(1, undefined, 100, 0.5),
      trade(2, undefined, 100, 0.5),
      trade(3, undefined, 80, 0.5),
    ];
    expect(computeRepeatUsdcTop1Share(a)).toBeCloseTo(2 / 3, 5);
  });
});

describe('computeWeekdayEntropy', () => {
  it('returns 0 for empty', () => {
    expect(computeWeekdayEntropy([])).toBe(0);
  });

  it('returns 0 for single weekday', () => {
    const sun = Date.UTC(2026, 0, 4, 12, 0, 0); // Sunday
    const a = [trade(sun), trade(sun + 3600_000)];
    expect(computeWeekdayEntropy(a)).toBe(0);
  });

  it('is higher when trades spread across more weekdays', () => {
    const base = Date.UTC(2026, 0, 5, 12, 0, 0); // Monday
    const oneDay = [trade(base), trade(base + 3600_000)];
    const spread = [0, 1, 2, 3, 4].map((d) => trade(base + d * 86400_000));
    expect(computeWeekdayEntropy(spread)).toBeGreaterThan(computeWeekdayEntropy(oneDay));
  });
});

describe('computeSideAlternationRate', () => {
  it('returns 0 for < 2 trades', () => {
    expect(computeSideAlternationRate([trade(1)])).toBe(0);
  });

  it('returns 0 when all same side (newest-first adjacency)', () => {
    const a = [trade(3, 1, 1, 1, { side: 'BUY' }), trade(2, 1, 1, 1, { side: 'BUY' }), trade(1, 1, 1, 1, { side: 'BUY' })];
    expect(computeSideAlternationRate(a)).toBe(0);
  });

  it('returns 1 when sides strictly alternate', () => {
    const a = [
      trade(400, 1, 1, 1, { side: 'BUY' }),
      trade(300, 1, 1, 1, { side: 'SELL' }),
      trade(200, 1, 1, 1, { side: 'BUY' }),
      trade(100, 1, 1, 1, { side: 'SELL' }),
    ];
    expect(computeSideAlternationRate(a)).toBe(1);
  });

  it('returns 0.5 for half alternations', () => {
    const a = [
      trade(400, 1, 1, 1, { side: 'BUY' }),
      trade(300, 1, 1, 1, { side: 'BUY' }),
      trade(200, 1, 1, 1, { side: 'SELL' }),
      trade(100, 1, 1, 1, { side: 'SELL' }),
    ];
    expect(computeSideAlternationRate(a)).toBeCloseTo(1 / 3, 5);
  });
});

describe('computeBurstRateBelow2s', () => {
  it('returns 0 for < 2 trades', () => {
    expect(computeBurstRateBelow2s([])).toBe(0);
    expect(computeBurstRateBelow2s([trade(1000)])).toBe(0);
  });

  it('returns 1 when all intervals < 2s', () => {
    const a = [trade(0), trade(500), trade(1000), trade(1500)];
    expect(computeBurstRateBelow2s(a)).toBe(1);
  });

  it('returns 0 when all intervals >= 2s', () => {
    const a = [trade(0), trade(5000), trade(10000)];
    expect(computeBurstRateBelow2s(a)).toBe(0);
  });

  it('returns partial fraction for mixed', () => {
    // intervals: 500ms (burst), 5000ms (not), 500ms (burst) → 2/3
    const a = [trade(0), trade(500), trade(5500), trade(6000)];
    expect(computeBurstRateBelow2s(a)).toBeCloseTo(2 / 3, 5);
  });
});

describe('computeMinIntervalSec', () => {
  it('returns Infinity for < 2 trades', () => {
    expect(computeMinIntervalSec([])).toBe(Infinity);
    expect(computeMinIntervalSec([trade(1000)])).toBe(Infinity);
  });

  it('returns 0 when two trades have same timestamp', () => {
    const a = [trade(1000), trade(1000), trade(5000)];
    expect(computeMinIntervalSec(a)).toBe(0);
  });

  it('returns minimum interval in seconds', () => {
    const a = [trade(0), trade(500), trade(10000)];
    expect(computeMinIntervalSec(a)).toBeCloseTo(0.5, 5);
  });

  it('correctly identifies minimum among multiple', () => {
    const a = [trade(0), trade(3000), trade(5000), trade(15000)];
    // intervals: 3s, 2s, 10s → min = 2s
    expect(computeMinIntervalSec(a)).toBeCloseTo(2, 5);
  });
});

describe('computeBuyOnlyRatio', () => {
  it('returns 0.5 for empty', () => {
    expect(computeBuyOnlyRatio([])).toBe(0.5);
  });

  it('returns 1 when all BUY', () => {
    const a = [
      trade(1, 10, 10, 0.5, { side: 'BUY' }),
      trade(2, 10, 10, 0.5, { side: 'BUY' }),
    ];
    expect(computeBuyOnlyRatio(a)).toBe(1);
  });

  it('returns 1 when all SELL (dominant-side normalisation)', () => {
    const a = [
      trade(1, 10, 10, 0.5, { side: 'SELL' }),
      trade(2, 10, 10, 0.5, { side: 'SELL' }),
    ];
    expect(computeBuyOnlyRatio(a)).toBe(1);
  });

  it('returns 0.5 for perfectly balanced', () => {
    const a = [
      trade(1, 10, 10, 0.5, { side: 'BUY' }),
      trade(2, 10, 10, 0.5, { side: 'SELL' }),
    ];
    expect(computeBuyOnlyRatio(a)).toBe(0.5); // max(1,1)/2 = 0.5
  });

  it('returns dominant fraction for skewed mix', () => {
    const a = [
      trade(1, 10, 10, 0.5, { side: 'BUY' }),
      trade(2, 10, 10, 0.5, { side: 'BUY' }),
      trade(3, 10, 10, 0.5, { side: 'BUY' }),
      trade(4, 10, 10, 0.5, { side: 'SELL' }),
    ];
    expect(computeBuyOnlyRatio(a)).toBeCloseTo(0.75, 5);
  });
});

describe('computeWalletBotSignals', () => {
  it('fills all signal fields', () => {
    const a = [trade(1000, 50), trade(2000, 50, 50, 0.5, { conditionId: 'x' })];
    const s = computeWalletBotSignals(a, 60_000);
    expect(s).toMatchObject({
      intervalStdDev: expect.any(Number),
      preciseDecimalRatio: expect.any(Number),
      hourEntropy: expect.any(Number),
      tradeFrequencyPerDay: expect.any(Number),
      distinctMarketsInPeakWindow: expect.any(Number),
      marketsPerActiveDay: expect.any(Number),
      repeatUsdcTop1Share: expect.any(Number),
      weekdayEntropy: expect.any(Number),
      sideAlternationRate: expect.any(Number),
      burstRateBelow2s: expect.any(Number),
      minIntervalSec: expect.any(Number),
      buyOnlyRatio: expect.any(Number),
    });
  });
});

describe('computeExtendedBotComposite', () => {
  it('returns 0 when all extended dimensions are human-like', () => {
    const signals: WalletBotSignals = {
      intervalStdDev: 0,
      preciseDecimalRatio: 0,
      hourEntropy: 0,
      tradeFrequencyPerDay: 0,
      distinctMarketsInPeakWindow: 0,
      marketsPerActiveDay: 0,
      repeatUsdcTop1Share: 0,
      weekdayEntropy: 2.0,
      sideAlternationRate: 0,
      burstRateBelow2s: 0,
      minIntervalSec: 60,
      buyOnlyRatio: 0.55,
    };
    expect(computeExtendedBotComposite(signals, DEFAULT_WALLET_BOT_OPTIONS)).toBe(0);
  });

  it('returns 1 when all extended partials saturate (market-maker style)', () => {
    const signals: WalletBotSignals = {
      intervalStdDev: 0,
      preciseDecimalRatio: 0,
      hourEntropy: 0,
      tradeFrequencyPerDay: 0,
      distinctMarketsInPeakWindow: 5,
      marketsPerActiveDay: 15,
      repeatUsdcTop1Share: 0.6,
      weekdayEntropy: 2.9,
      sideAlternationRate: 0.95,
      burstRateBelow2s: 0.5,
      minIntervalSec: 0,
      buyOnlyRatio: 0.98,
    };
    expect(computeExtendedBotComposite(signals, DEFAULT_WALLET_BOT_OPTIONS)).toBe(1);
  });

  it('scores accumulator bot (100% buy, burst) highly even with zero alternation', () => {
    const signals: WalletBotSignals = {
      intervalStdDev: 500,
      preciseDecimalRatio: 0,
      hourEntropy: 3.5,
      tradeFrequencyPerDay: 5,
      distinctMarketsInPeakWindow: 0,
      marketsPerActiveDay: 0,
      repeatUsdcTop1Share: 0,
      weekdayEntropy: 2.0,
      sideAlternationRate: 0,   // 100% buy → no alternation
      burstRateBelow2s: 0.30,   // 30% burst
      minIntervalSec: 0,        // same-second trades
      buyOnlyRatio: 0.99,       // accumulator bot
    };
    const score = computeExtendedBotComposite(signals, DEFAULT_WALLET_BOT_OPTIONS);
    expect(score).toBeGreaterThan(0.4);
  });

  it('scores higher for buy-only accumulator than for neutral trader with same other signals', () => {
    const base: WalletBotSignals = {
      intervalStdDev: 0, preciseDecimalRatio: 0, hourEntropy: 0, tradeFrequencyPerDay: 0,
      distinctMarketsInPeakWindow: 0, marketsPerActiveDay: 0, repeatUsdcTop1Share: 0,
      weekdayEntropy: 2.0, sideAlternationRate: 0,
      burstRateBelow2s: 0.25, minIntervalSec: 0, buyOnlyRatio: 0.55,
    };
    const accumulator: WalletBotSignals = { ...base, buyOnlyRatio: 0.99 };
    expect(computeExtendedBotComposite(accumulator, DEFAULT_WALLET_BOT_OPTIONS))
      .toBeGreaterThan(computeExtendedBotComposite(base, DEFAULT_WALLET_BOT_OPTIONS));
  });
});

describe('mergeWalletBotFilterOptions', () => {
  it('returns defaults when partial is undefined', () => {
    const m = mergeWalletBotFilterOptions();
    expect(m).toEqual(DEFAULT_WALLET_BOT_OPTIONS);
  });

  it('resets repeat share range when cap <= low', () => {
    const m = mergeWalletBotFilterOptions({
      extendedRepeatTop1Low: 0.8,
      extendedRepeatTop1Cap: 0.2,
    });
    expect(m.extendedRepeatTop1Low).toBe(DEFAULT_WALLET_BOT_OPTIONS.extendedRepeatTop1Low);
    expect(m.extendedRepeatTop1Cap).toBe(DEFAULT_WALLET_BOT_OPTIONS.extendedRepeatTop1Cap);
  });

  it('clamps extendedBlendCore and replaces NaN with default', () => {
    expect(mergeWalletBotFilterOptions({ extendedBlendCore: 1.5 }).extendedBlendCore).toBe(1);
    expect(mergeWalletBotFilterOptions({ extendedBlendCore: -1 }).extendedBlendCore).toBe(0);
    expect(mergeWalletBotFilterOptions({ extendedBlendCore: Number.NaN }).extendedBlendCore).toBe(
      DEFAULT_WALLET_BOT_OPTIONS.extendedBlendCore
    );
  });

  it('forces positive caps used as divisors', () => {
    const m = mergeWalletBotFilterOptions({
      extendedCrossMarketCap: 0,
      extendedMarketsPerDayCap: -3,
    });
    expect(m.extendedCrossMarketCap).toBe(DEFAULT_WALLET_BOT_OPTIONS.extendedCrossMarketCap);
    expect(m.extendedMarketsPerDayCap).toBe(DEFAULT_WALLET_BOT_OPTIONS.extendedMarketsPerDayCap);
  });

  it('copyTradeFriendly preset raises scoreThreshold and disables extended', () => {
    const m = mergeWalletBotFilterOptions({ preset: 'copyTradeFriendly' });
    expect(m.scoreThreshold).toBe(WALLET_BOT_FILTER_PRESETS.copyTradeFriendly.scoreThreshold);
    expect(m.useExtendedSignals).toBe(false);
    expect(m.minSample).toBeGreaterThanOrEqual(28);
  });

  it('leaderboardStrict preset lowers scoreThreshold and enables extended', () => {
    const m = mergeWalletBotFilterOptions({ preset: 'leaderboardStrict' });
    expect(m.scoreThreshold).toBe(WALLET_BOT_FILTER_PRESETS.leaderboardStrict.scoreThreshold);
    expect(m.useExtendedSignals).toBe(true);
  });

  it('explicit fields override preset', () => {
    const m = mergeWalletBotFilterOptions({
      preset: 'leaderboardStrict',
      scoreThreshold: 0.61,
      useExtendedSignals: false,
    });
    expect(m.scoreThreshold).toBe(0.61);
    expect(m.useExtendedSignals).toBe(false);
  });
});

describe('computeBotScore', () => {
  const opts = mergeWalletBotFilterOptions();

  it('returns high score for bot-like signals', () => {
    const signals: WalletBotSignals = {
      intervalStdDev: 15,
      preciseDecimalRatio: 0.8,
      hourEntropy: 1.5,
      tradeFrequencyPerDay: 80,
      ...humanishExtended(),
    };
    const score = computeBotScore(signals, opts);
    expect(score).toBeGreaterThan(0.7);
    expect(score).toBeLessThanOrEqual(1);
  });

  it('returns low score for human-like signals', () => {
    const signals: WalletBotSignals = {
      intervalStdDev: 300,
      preciseDecimalRatio: 0.1,
      hourEntropy: 3.5,
      tradeFrequencyPerDay: 5,
      ...humanishExtended(),
    };
    const score = computeBotScore(signals, opts);
    expect(score).toBeLessThan(0.3);
  });

  it('isLikelyBot when score >= 0.6', () => {
    const signals: WalletBotSignals = {
      intervalStdDev: 20,
      preciseDecimalRatio: 0.75,
      hourEntropy: 1.8,
      tradeFrequencyPerDay: 60,
      ...humanishExtended(),
    };
    const score = computeBotScore(signals, opts);
    expect(score).toBeGreaterThanOrEqual(0.6);
  });

  it('with useExtendedSignals off ignores extreme extended bot pattern', () => {
    const core = {
      intervalStdDev: 300,
      preciseDecimalRatio: 0.1,
      hourEntropy: 3.5,
      tradeFrequencyPerDay: 5,
    };
    const humanExt = humanishExtended();
    const botExt = {
      distinctMarketsInPeakWindow: 5,
      marketsPerActiveDay: 15,
      repeatUsdcTop1Share: 0.6,
      weekdayEntropy: 2.9,
      sideAlternationRate: 0.95,
      burstRateBelow2s: 0.5,
      minIntervalSec: 0,
      buyOnlyRatio: 0.99,
    };
    const low = computeBotScore({ ...core, ...humanExt } as WalletBotSignals, opts);
    const withBotExt = computeBotScore({ ...core, ...botExt } as WalletBotSignals, {
      ...opts,
      useExtendedSignals: false,
    });
    expect(withBotExt).toBe(low);
  });

  it('with useExtendedSignals on raises score when extended is bot-like', () => {
    const core = {
      intervalStdDev: 300,
      preciseDecimalRatio: 0.1,
      hourEntropy: 3.5,
      tradeFrequencyPerDay: 5,
    };
    const botExt = {
      distinctMarketsInPeakWindow: 5,
      marketsPerActiveDay: 15,
      repeatUsdcTop1Share: 0.6,
      weekdayEntropy: 2.9,
      sideAlternationRate: 0.95,
      burstRateBelow2s: 0.5,
      minIntervalSec: 0,
      buyOnlyRatio: 0.99,
    };
    const off = computeBotScore({ ...core, ...humanishExtended() } as WalletBotSignals, opts);
    const on = computeBotScore({ ...core, ...botExt } as WalletBotSignals, {
      ...opts,
      useExtendedSignals: true,
    });
    expect(on).toBeGreaterThan(off);
  });

  it('with useExtendedSignals on and zero extended composite lowers vs core-only for positive core', () => {
    const core = {
      intervalStdDev: 20,
      preciseDecimalRatio: 0.75,
      hourEntropy: 1.8,
      tradeFrequencyPerDay: 60,
    };
    const zeroExt = {
      distinctMarketsInPeakWindow: 0,
      marketsPerActiveDay: 0,
      repeatUsdcTop1Share: 0,
      weekdayEntropy: 0,
      sideAlternationRate: 0,
      burstRateBelow2s: 0,
      minIntervalSec: 60,
      buyOnlyRatio: 0.55,
    };
    const coreOnly = computeBotScore({ ...core, ...zeroExt } as WalletBotSignals, opts);
    const blended = computeBotScore({ ...core, ...zeroExt } as WalletBotSignals, {
      ...opts,
      useExtendedSignals: true,
    });
    expect(blended).toBeCloseTo(coreOnly * opts.extendedBlendCore, 5);
  });
});
