/**
 * Wallet Bot Filter — Bot likelihood scoring for copy-trading.
 *
 * Core signals (Activity TRADE only):
 * - intervalStdDev, preciseDecimalRatio, hourEntropy, tradeFrequencyPerDay
 *
 * Optional extended signals (`useExtendedSignals: true`):
 * - distinctMarketsInPeakWindow, marketsPerActiveDay, repeatUsdcTop1Share,
 *   weekdayEntropy, sideAlternationRate
 *
 * @see docs/smart-money-filter.md
 */

import type { Activity } from '../clients/data-api.js';

// ─── Types ─────────────────────────────────────────────────────────────────

/**
 * Named tuning profiles for bot scoring (merge on top of defaults; explicit options override preset).
 *
 * - **balanced** — legacy default (single threshold 0.6, core-only).
 * - **copyTradeFriendly** — higher `scoreThreshold`, looser core gates, no extended: fewer false rejects for follow targets.
 * - **leaderboardStrict** — lower threshold, tighter core, extended on: more aggressive for ranking screens.
 */
export type WalletBotFilterPreset = 'balanced' | 'copyTradeFriendly' | 'leaderboardStrict';

/** Options after {@link mergeWalletBotFilterOptions} (`preset` field stripped). */
export type WalletBotFilterResolved = Required<Omit<WalletBotFilterOptions, 'preset'>>;

export interface WalletBotLikelihood {
  address: string;
  botScore: number;
  isLikelyBot: boolean;
  insufficientData?: boolean;
  signals: WalletBotSignals;
}

export interface WalletBotSignals {
  intervalStdDev: number;
  preciseDecimalRatio: number;
  hourEntropy: number;
  tradeFrequencyPerDay: number;
  /**
   * Max distinct `conditionId` in any sliding time window of `crossMarketWindowMs`
   * (chronological trades only; entries without `conditionId` skipped).
   */
  distinctMarketsInPeakWindow: number;
  /** Unique markets ÷ unique UTC calendar days among trades. */
  marketsPerActiveDay: number;
  /** Fraction of trades whose rounded USDC notional equals the mode. */
  repeatUsdcTop1Share: number;
  /** Shannon entropy over UTC weekday buckets 0–6 (Sun–Sat). */
  weekdayEntropy: number;
  /**
   * Among trades sorted newest-first, fraction of adjacent pairs with opposite `side`.
   * High values suggest market-making style alternation.
   */
  sideAlternationRate: number;
  /**
   * Fraction of inter-trade intervals shorter than 2 seconds.
   * High values indicate machine-gun burst execution impossible for humans.
   */
  burstRateBelow2s: number;
  /**
   * Minimum inter-trade interval in seconds across all consecutive trade pairs.
   * Near-zero (< 1s) indicates same-second batch execution — a definitive bot signal.
   */
  minIntervalSec: number;
  /**
   * Fraction of trades that are BUY (or SELL — uses dominant side).
   * Values ≥ 0.95 indicate a one-sided accumulator bot that never exits via this address.
   */
  buyOnlyRatio: number;
}

export interface WalletBotFilterOptions {
  /**
   * Apply a built-in threshold + sensitivity profile before other fields in this object.
   * Omitted or `balanced` = classic defaults only.
   */
  preset?: WalletBotFilterPreset;
  activityLimit?: number;
  scoreThreshold?: number;
  intervalStdDevMax?: number;
  preciseDecimalRatioMax?: number;
  hourEntropyMin?: number;
  tradesPerDayMax?: number;
  minSample?: number;
  /**
   * When true, blends in extended signals (see `extendedBlendCore`).
   * Default false preserves legacy scores for the same core behavior.
   */
  useExtendedSignals?: boolean;
  /** Weight on core (4-signal) score when `useExtendedSignals`; extended gets `1 - this`. Default 0.65. */
  extendedBlendCore?: number;
  /** Sliding window (ms) for `distinctMarketsInPeakWindow`. Default 120_000 (2 min). */
  crossMarketWindowMs?: number;
  /** At this peak distinct count, extended partial for cross-market hits 1. Default 5. */
  extendedCrossMarketCap?: number;
  /** At this markets-per-active-day ratio, extended partial hits 1. Default 15. */
  extendedMarketsPerDayCap?: number;
  /** Below this repeat top-1 share, extended partial for repeat is 0. Default 0.25. */
  extendedRepeatTop1Low?: number;
  /** At or above this top-1 share, extended partial is 1. Default 0.6. */
  extendedRepeatTop1Cap?: number;
  /** Weekday entropy at or below → human-like (weekend dip); extended partial 0. Default 2.0. */
  extendedWeekdayEntropyMin?: number;
  /** Weekday entropy at or above → bot-like (uniform 7d); extended partial 1. Default 2.85 (~log2(7)). */
  extendedWeekdayEntropyUpper?: number;
  /** Side alternation rate at or below → 0 partial. Default 0.52. */
  extendedSideAltLow?: number;
  /** Side alternation rate at or above → 1 partial. Default 0.9. */
  extendedSideAltHigh?: number;
  /** When `useExtendedSignals`, fetch at least this many activities. Default 200. */
  activityLimitExtendedMin?: number;
  /**
   * Burst rate (fraction of intervals < 2s) below this value → burst partial = 0. Default 0.05.
   */
  extendedBurstRateLow?: number;
  /**
   * Burst rate at or above this value → burst partial = 1. Default 0.20.
   */
  extendedBurstRateCap?: number;
  /**
   * Min interval (seconds) at or below → minInterval partial = 1; at or above `extendedMinIntervalCapSec` → 0.
   * Default 2. Use with burst to catch same-second batch bots.
   */
  extendedMinIntervalCapSec?: number;
  /**
   * Dominant-side ratio at or above this → buy-only partial = 1 (accumulator bot).
   * Applied to max(buyRatio, 1-buyRatio) so it catches sell-only bots too. Default 0.95.
   */
  extendedBuyOnlyThreshold?: number;
}

export const DEFAULT_WALLET_BOT_OPTIONS: WalletBotFilterResolved = {
  activityLimit: 100,
  scoreThreshold: 0.6,
  intervalStdDevMax: 120,
  preciseDecimalRatioMax: 0.3,
  hourEntropyMin: 2.0,
  tradesPerDayMax: 50,
  minSample: 20,
  useExtendedSignals: false,
  extendedBlendCore: 0.65,
  crossMarketWindowMs: 120_000,
  extendedCrossMarketCap: 5,
  extendedMarketsPerDayCap: 15,
  extendedRepeatTop1Low: 0.25,
  extendedRepeatTop1Cap: 0.6,
  extendedWeekdayEntropyMin: 2.0,
  extendedWeekdayEntropyUpper: 2.85,
  extendedSideAltLow: 0.52,
  extendedSideAltHigh: 0.9,
  activityLimitExtendedMin: 200,
  extendedBurstRateLow: 0.05,
  extendedBurstRateCap: 0.20,
  extendedMinIntervalCapSec: 2,
  extendedBuyOnlyThreshold: 0.95,
};

/**
 * Partial options layered as: `defaults` ← `preset` ← **your** fields (your fields win).
 * Use with {@link mergeWalletBotFilterOptions}.
 */
export const WALLET_BOT_FILTER_PRESETS: Record<WalletBotFilterPreset, WalletBotFilterOptions> = {
  balanced: {},
  /** 少误杀跟单目标：提高判定线、略抬高「像 bot」门槛、更多样本再判、不开扩展维。 */
  copyTradeFriendly: {
    scoreThreshold: 0.74,
    minSample: 28,
    activityLimit: 140,
    intervalStdDevMax: 95,
    tradesPerDayMax: 72,
    hourEntropyMin: 1.65,
    preciseDecimalRatioMax: 0.38,
    useExtendedSignals: false,
  },
  /** 月榜尽量干净：略降判定线、略放宽间隔门限 + 略收紧高频门限、打开扩展五维并略提高扩展权重。 */
  leaderboardStrict: {
    scoreThreshold: 0.5,
    minSample: 16,
    activityLimit: 220,
    intervalStdDevMax: 128,
    tradesPerDayMax: 38,
    hourEntropyMin: 2.12,
    preciseDecimalRatioMax: 0.26,
    useExtendedSignals: true,
    extendedBlendCore: 0.52,
    extendedCrossMarketCap: 4,
    activityLimitExtendedMin: 260,
  },
};

// ─── Options merge (single entry for service + tests) ──────────────────────

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.min(1, Math.max(0, x));
}

function positiveOrDefault(x: number, fallback: number): number {
  if (!Number.isFinite(x) || x <= 0) return fallback;
  return x;
}

function intAtLeast1(x: number, fallback: number): number {
  if (!Number.isFinite(x)) return fallback;
  return Math.max(1, Math.floor(x));
}

/**
 * Merge partial options with defaults and sanitize numeric fields so scoring never sees NaN/∞
 * or degenerate ranges (e.g. cap 0 → division issues).
 *
 * Merge order: **defaults** → **preset layer** (`WALLET_BOT_FILTER_PRESETS[preset]`) → **partial** (without `preset`).
 */
export function mergeWalletBotFilterOptions(partial?: WalletBotFilterOptions): WalletBotFilterResolved {
  const d = DEFAULT_WALLET_BOT_OPTIONS;
  const presetRaw = partial?.preset;
  const preset: WalletBotFilterPreset =
    presetRaw === 'copyTradeFriendly' || presetRaw === 'leaderboardStrict' || presetRaw === 'balanced'
      ? presetRaw
      : 'balanced';
  const { preset: _p, ...rest } = partial ?? {};
  const presetLayer = WALLET_BOT_FILTER_PRESETS[preset];
  const o = { ...d, ...presetLayer, ...rest } as WalletBotFilterResolved;

  o.scoreThreshold = clamp01(Number.isFinite(o.scoreThreshold) ? o.scoreThreshold : d.scoreThreshold);
  o.extendedBlendCore = clamp01(Number.isFinite(o.extendedBlendCore) ? o.extendedBlendCore : d.extendedBlendCore);

  o.activityLimit = intAtLeast1(o.activityLimit, d.activityLimit);
  o.activityLimitExtendedMin = intAtLeast1(o.activityLimitExtendedMin, d.activityLimitExtendedMin);
  o.minSample = intAtLeast1(o.minSample, d.minSample);

  o.intervalStdDevMax = positiveOrDefault(o.intervalStdDevMax, d.intervalStdDevMax);
  o.preciseDecimalRatioMax = clamp01(
    Number.isFinite(o.preciseDecimalRatioMax) ? o.preciseDecimalRatioMax : d.preciseDecimalRatioMax
  );
  o.hourEntropyMin = positiveOrDefault(o.hourEntropyMin, d.hourEntropyMin);
  o.tradesPerDayMax = positiveOrDefault(o.tradesPerDayMax, d.tradesPerDayMax);

  o.crossMarketWindowMs = positiveOrDefault(o.crossMarketWindowMs, d.crossMarketWindowMs);
  o.extendedCrossMarketCap = positiveOrDefault(o.extendedCrossMarketCap, d.extendedCrossMarketCap);
  o.extendedMarketsPerDayCap = positiveOrDefault(o.extendedMarketsPerDayCap, d.extendedMarketsPerDayCap);

  let low = Number.isFinite(o.extendedRepeatTop1Low) ? clamp01(o.extendedRepeatTop1Low) : d.extendedRepeatTop1Low;
  let cap = Number.isFinite(o.extendedRepeatTop1Cap) ? clamp01(o.extendedRepeatTop1Cap) : d.extendedRepeatTop1Cap;
  if (cap <= low) {
    low = d.extendedRepeatTop1Low;
    cap = d.extendedRepeatTop1Cap;
  }
  o.extendedRepeatTop1Low = low;
  o.extendedRepeatTop1Cap = cap;

  let emin = Number.isFinite(o.extendedWeekdayEntropyMin) ? o.extendedWeekdayEntropyMin : d.extendedWeekdayEntropyMin;
  let eupper = Number.isFinite(o.extendedWeekdayEntropyUpper)
    ? o.extendedWeekdayEntropyUpper
    : d.extendedWeekdayEntropyUpper;
  if (eupper <= emin) {
    emin = d.extendedWeekdayEntropyMin;
    eupper = d.extendedWeekdayEntropyUpper;
  }
  o.extendedWeekdayEntropyMin = emin;
  o.extendedWeekdayEntropyUpper = eupper;

  let sal = Number.isFinite(o.extendedSideAltLow) ? clamp01(o.extendedSideAltLow) : d.extendedSideAltLow;
  let sah = Number.isFinite(o.extendedSideAltHigh) ? clamp01(o.extendedSideAltHigh) : d.extendedSideAltHigh;
  if (sah <= sal) {
    sal = d.extendedSideAltLow;
    sah = d.extendedSideAltHigh;
  }
  o.extendedSideAltLow = sal;
  o.extendedSideAltHigh = sah;

  let brl = Number.isFinite(o.extendedBurstRateLow) ? clamp01(o.extendedBurstRateLow) : d.extendedBurstRateLow;
  let brc = Number.isFinite(o.extendedBurstRateCap) ? clamp01(o.extendedBurstRateCap) : d.extendedBurstRateCap;
  if (brc <= brl) {
    brl = d.extendedBurstRateLow;
    brc = d.extendedBurstRateCap;
  }
  o.extendedBurstRateLow = brl;
  o.extendedBurstRateCap = brc;

  o.extendedMinIntervalCapSec = positiveOrDefault(o.extendedMinIntervalCapSec, d.extendedMinIntervalCapSec);

  let bot = Number.isFinite(o.extendedBuyOnlyThreshold) ? clamp01(o.extendedBuyOnlyThreshold) : d.extendedBuyOnlyThreshold;
  if (bot <= 0.5) bot = d.extendedBuyOnlyThreshold;
  o.extendedBuyOnlyThreshold = bot;

  o.useExtendedSignals = Boolean(o.useExtendedSignals);

  return o;
}

// ─── Internal helpers (trades + notional) ───────────────────────────────────

function filterTrades(activities: Activity[]): Activity[] {
  return activities.filter((a) => a.type === 'TRADE');
}

/** Positive finite USDC notional for a trade, or null if unusable. */
function tradeUsdcNotional(a: Activity): number | null {
  const usdc = a.usdcSize ?? a.size * a.price;
  if (!Number.isFinite(usdc) || usdc <= 0) return null;
  return usdc;
}

// ─── Per-signal computation (pure) ─────────────────────────────────────────

/**
 * Max distinct `conditionId` inside any sliding window of length `windowMs` (by trade timestamp).
 */
export function computeDistinctMarketsInPeakWindow(activities: Activity[], windowMs: number): number {
  const trades = filterTrades(activities)
    .filter((a) => a.conditionId)
    .sort((a, b) => a.timestamp - b.timestamp);
  if (trades.length === 0) return 0;

  let maxDistinct = 1;
  const counts = new Map<string, number>();
  let left = 0;
  for (let right = 0; right < trades.length; right++) {
    const id = trades[right].conditionId!;
    counts.set(id, (counts.get(id) ?? 0) + 1);
    while (trades[right].timestamp - trades[left].timestamp > windowMs) {
      const lid = trades[left].conditionId!;
      const c = (counts.get(lid) ?? 1) - 1;
      if (c <= 0) counts.delete(lid);
      else counts.set(lid, c);
      left++;
    }
    maxDistinct = Math.max(maxDistinct, counts.size);
  }
  return maxDistinct;
}

/**
 * Unique `conditionId` count divided by unique UTC calendar days spanned by trades.
 */
export function computeMarketsPerActiveDay(activities: Activity[]): number {
  const trades = filterTrades(activities).filter((a) => a.conditionId);
  if (trades.length === 0) return 0;
  const marketIds = new Set(trades.map((t) => t.conditionId!));
  const days = new Set(
    trades.map((t) => {
      const d = new Date(t.timestamp);
      return `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
    })
  );
  return marketIds.size / Math.max(1, days.size);
}

/**
 * Share of trades whose rounded-cent USDC notional equals the most common bucket.
 */
export function computeRepeatUsdcTop1Share(activities: Activity[]): number {
  const trades = filterTrades(activities);
  if (trades.length === 0) return 0;

  const bucketCounts = new Map<number, number>();
  let valid = 0;
  for (const a of trades) {
    const usdc = tradeUsdcNotional(a);
    if (usdc == null) continue;
    valid++;
    const cents = Math.round(usdc * 100);
    bucketCounts.set(cents, (bucketCounts.get(cents) ?? 0) + 1);
  }
  if (valid === 0) return 0;

  let maxBucket = 0;
  for (const c of bucketCounts.values()) maxBucket = Math.max(maxBucket, c);
  return maxBucket / valid;
}

/**
 * Shannon entropy over UTC weekday (0=Sunday … 6=Saturday).
 */
export function computeWeekdayEntropy(activities: Activity[]): number {
  const trades = filterTrades(activities);
  if (trades.length === 0) return 0;

  const counts = new Array<number>(7).fill(0);
  for (const a of trades) {
    counts[new Date(a.timestamp).getUTCDay()]++;
  }
  let entropy = 0;
  const n = trades.length;
  for (const c of counts) {
    if (c > 0) {
      const p = c / n;
      entropy -= p * Math.log2(p);
    }
  }
  return entropy;
}

/**
 * Trades sorted newest-first: fraction of consecutive pairs with different `side`.
 */
export function computeSideAlternationRate(activities: Activity[]): number {
  const trades = filterTrades(activities).sort((a, b) => b.timestamp - a.timestamp);
  if (trades.length < 2) return 0;

  let alt = 0;
  for (let i = 1; i < trades.length; i++) {
    if (trades[i].side !== trades[i - 1].side) alt++;
  }
  return alt / (trades.length - 1);
}

/**
 * Fraction of consecutive inter-trade intervals shorter than 2 seconds (2000 ms).
 * High burst rate indicates machine-gun batch execution characteristic of bots.
 */
export function computeBurstRateBelow2s(activities: Activity[]): number {
  const trades = filterTrades(activities).sort((a, b) => a.timestamp - b.timestamp);
  if (trades.length < 2) return 0;

  let burst = 0;
  for (let i = 1; i < trades.length; i++) {
    if (trades[i].timestamp - trades[i - 1].timestamp < 2000) burst++;
  }
  return burst / (trades.length - 1);
}

/**
 * Minimum inter-trade interval in seconds across all chronological trade pairs.
 * Returns 0 if two or more trades share the same timestamp (same-second batch).
 * Returns `Infinity` when fewer than 2 trades.
 */
export function computeMinIntervalSec(activities: Activity[]): number {
  const trades = filterTrades(activities).sort((a, b) => a.timestamp - b.timestamp);
  if (trades.length < 2) return Infinity;

  let min = Infinity;
  for (let i = 1; i < trades.length; i++) {
    const delta = (trades[i].timestamp - trades[i - 1].timestamp) / 1000;
    if (delta < min) min = delta;
  }
  return min;
}

/**
 * Dominant-side ratio: max(buyCount, sellCount) / total trades.
 * Returns the fraction for the *majority* side so the result is always ≥ 0.5.
 * A value near 1 indicates a one-sided accumulator bot (all BUY or all SELL).
 */
export function computeBuyOnlyRatio(activities: Activity[]): number {
  const trades = filterTrades(activities);
  if (trades.length === 0) return 0.5;

  const buys = trades.filter((a) => a.side === 'BUY').length;
  return Math.max(buys, trades.length - buys) / trades.length;
}

/**
 * Standard deviation of inter-trade intervals (seconds), chronological pairs in **newest-first** order.
 * Low stddev → metronome-like (bot); high → irregular (human).
 */
export function computeIntervalStdDev(activities: Activity[]): number {
  const trades = filterTrades(activities).sort((a, b) => b.timestamp - a.timestamp);
  if (trades.length < 2) return 0;

  const deltas: number[] = [];
  for (let i = 0; i < trades.length - 1; i++) {
    deltas.push((trades[i].timestamp - trades[i + 1].timestamp) / 1000);
  }
  const mean = deltas.reduce((s, d) => s + d, 0) / deltas.length;
  const variance = deltas.reduce((s, d) => s + (d - mean) ** 2, 0) / deltas.length;
  return Math.sqrt(variance);
}

/**
 * Ratio of trades with precise decimal USDC sizes (≥2 decimal places, non-round).
 */
export function computePreciseDecimalRatio(activities: Activity[]): number {
  const trades = filterTrades(activities);
  if (trades.length === 0) return 0;

  let precise = 0;
  let valid = 0;
  for (const a of trades) {
    const usdc = tradeUsdcNotional(a);
    if (usdc == null) continue;
    valid++;
    const decimals = countDecimalPlaces(usdc);
    if (decimals >= 2 && !isRoundNumber(usdc)) precise++;
  }
  return valid > 0 ? precise / valid : 0;
}

function countDecimalPlaces(n: number): number {
  const s = n.toFixed(8).replace(/\.?0+$/, '');
  const i = s.indexOf('.');
  return i >= 0 ? s.length - i - 1 : 0;
}

function isRoundNumber(n: number): boolean {
  const rounded = Math.round(n);
  return Math.abs(n - rounded) < 1e-6;
}

/**
 * Shannon entropy of hour-of-day distribution (0–23, UTC).
 */
export function computeHourEntropy(activities: Activity[]): number {
  const trades = filterTrades(activities);
  if (trades.length === 0) return 0;

  const counts = new Array<number>(24).fill(0);
  for (const a of trades) {
    counts[new Date(a.timestamp).getUTCHours()]++;
  }
  let entropy = 0;
  const n = trades.length;
  for (const c of counts) {
    if (c > 0) {
      const p = c / n;
      entropy -= p * Math.log2(p);
    }
  }
  return entropy;
}

/**
 * Trades per day over the span from earliest to latest trade timestamp (min 1 day).
 */
export function computeTradesPerDay(activities: Activity[]): number {
  const trades = filterTrades(activities);
  if (trades.length === 0) return 0;

  const ts = trades.map((a) => a.timestamp);
  const minTs = Math.min(...ts);
  const maxTs = Math.max(...ts);
  const spanMs = maxTs - minTs;
  const activeDays = Math.max(1, spanMs / (24 * 60 * 60 * 1000));
  return trades.length / activeDays;
}

/**
 * Full signal vector from raw activities (for diagnostics and scoring).
 */
export function computeWalletBotSignals(
  activities: Activity[],
  crossMarketWindowMs: number = DEFAULT_WALLET_BOT_OPTIONS.crossMarketWindowMs
): WalletBotSignals {
  const wMs = positiveOrDefault(crossMarketWindowMs, DEFAULT_WALLET_BOT_OPTIONS.crossMarketWindowMs);
  return {
    intervalStdDev: computeIntervalStdDev(activities),
    preciseDecimalRatio: computePreciseDecimalRatio(activities),
    hourEntropy: computeHourEntropy(activities),
    tradeFrequencyPerDay: computeTradesPerDay(activities),
    distinctMarketsInPeakWindow: computeDistinctMarketsInPeakWindow(activities, wMs),
    marketsPerActiveDay: computeMarketsPerActiveDay(activities),
    repeatUsdcTop1Share: computeRepeatUsdcTop1Share(activities),
    weekdayEntropy: computeWeekdayEntropy(activities),
    sideAlternationRate: computeSideAlternationRate(activities),
    burstRateBelow2s: computeBurstRateBelow2s(activities),
    minIntervalSec: computeMinIntervalSec(activities),
    buyOnlyRatio: computeBuyOnlyRatio(activities),
  };
}

// ─── Scoring ───────────────────────────────────────────────────────────────

const BOT_INTERVAL_THRESHOLD_SEC = 30;
const PRECISE_RATIO_CEIL = 0.7;
const HOUR_ENTROPY_CEIL = 4;
const TRADES_PER_DAY_FLOOR = 10;

function computeBotScoreCoreFour(signals: WalletBotSignals, opts: WalletBotFilterResolved): number {
  let score = 0;

  // 1) Interval regularity
  if (signals.intervalStdDev <= opts.intervalStdDevMax) {
    const t = opts.intervalStdDevMax;
    if (signals.intervalStdDev <= BOT_INTERVAL_THRESHOLD_SEC) {
      score += 0.25;
    } else {
      const denom = t - BOT_INTERVAL_THRESHOLD_SEC;
      if (denom > 0) {
        score +=
          0.25 *
          Math.max(0, 1 - (signals.intervalStdDev - BOT_INTERVAL_THRESHOLD_SEC) / denom);
      }
    }
  }

  // 2) Precise decimal notionals
  const ratioMin = opts.preciseDecimalRatioMax;
  if (signals.preciseDecimalRatio >= PRECISE_RATIO_CEIL) {
    score += 0.25;
  } else if (signals.preciseDecimalRatio > ratioMin && PRECISE_RATIO_CEIL > ratioMin) {
    score += 0.25 * ((signals.preciseDecimalRatio - ratioMin) / (PRECISE_RATIO_CEIL - ratioMin));
  }

  // 3) Hour-of-day concentration (low entropy → bot)
  const entropyMin = opts.hourEntropyMin;
  if (signals.hourEntropy < entropyMin) {
    score += 0.25;
  } else if (signals.hourEntropy < HOUR_ENTROPY_CEIL && HOUR_ENTROPY_CEIL > entropyMin) {
    score += 0.25 * (1 - (signals.hourEntropy - entropyMin) / (HOUR_ENTROPY_CEIL - entropyMin));
  }

  // 4) Trade frequency
  const freqMax = opts.tradesPerDayMax;
  if (signals.tradeFrequencyPerDay >= freqMax) {
    score += 0.25;
  } else if (
    signals.tradeFrequencyPerDay > TRADES_PER_DAY_FLOOR &&
    freqMax > TRADES_PER_DAY_FLOOR
  ) {
    score +=
      0.25 *
      ((signals.tradeFrequencyPerDay - TRADES_PER_DAY_FLOOR) / (freqMax - TRADES_PER_DAY_FLOOR));
  }

  return clamp01(score);
}

/**
 * Extended composite in [0,1]: average of seven bot-like partials (high = more bot-like).
 *
 * Partials:
 *   p1 — cross-market burst (distinctMarketsInPeakWindow)
 *   p2 — markets per active day
 *   p3 — repeat USDC size concentration
 *   p4 — weekday entropy (uniform 7d = bot)
 *   p5 — side imbalance: max(market-maker alternation, accumulator buy-only)
 *   p6 — burst rate below 2 seconds  [NEW]
 *   p7 — minimum interval proximity to 0  [NEW]
 *
 * Expects `opts` from {@link mergeWalletBotFilterOptions} so denominators are safe.
 */
export function computeExtendedBotComposite(
  signals: WalletBotSignals,
  opts: WalletBotFilterResolved
): number {
  const p1 = Math.min(1, signals.distinctMarketsInPeakWindow / opts.extendedCrossMarketCap);
  const p2 = Math.min(1, signals.marketsPerActiveDay / opts.extendedMarketsPerDayCap);

  const r = signals.repeatUsdcTop1Share;
  const low = opts.extendedRepeatTop1Low;
  const cap = opts.extendedRepeatTop1Cap;
  const p3 = r <= low ? 0 : r >= cap ? 1 : (r - low) / (cap - low);

  const e = signals.weekdayEntropy;
  const emin = opts.extendedWeekdayEntropyMin;
  const eupper = opts.extendedWeekdayEntropyUpper;
  const p4 = e <= emin ? 0 : e >= eupper ? 1 : (e - emin) / (eupper - emin);

  // p5: side imbalance — captures BOTH market-maker (high alternation) and
  // accumulator bots (near-100% one-sided). Takes the max so neither pattern
  // is penalised by the other.
  const a = signals.sideAlternationRate;
  const al = opts.extendedSideAltLow;
  const ah = opts.extendedSideAltHigh;
  const p5_alt = a <= al ? 0 : a >= ah ? 1 : (a - al) / (ah - al);
  const botThresh = opts.extendedBuyOnlyThreshold;
  const dominantSide = signals.buyOnlyRatio; // already max(buy,sell)/total
  const p5_oneside = dominantSide >= botThresh ? 1 : dominantSide <= 0.8 ? 0 : (dominantSide - 0.8) / (botThresh - 0.8);
  const p5 = Math.max(p5_alt, p5_oneside);

  // p6: burst rate — fraction of intervals < 2s
  const b = signals.burstRateBelow2s;
  const blow = opts.extendedBurstRateLow;
  const bcap = opts.extendedBurstRateCap;
  const p6 = b <= blow ? 0 : b >= bcap ? 1 : (b - blow) / (bcap - blow);

  // p7: minimum interval (inverted — low min interval = high bot score)
  const mi = Number.isFinite(signals.minIntervalSec) ? signals.minIntervalSec : opts.extendedMinIntervalCapSec;
  const micap = opts.extendedMinIntervalCapSec;
  const p7 = mi <= 0 ? 1 : mi >= micap ? 0 : 1 - mi / micap;

  return clamp01((p1 + p2 + p3 + p4 + p5 + p6 + p7) / 7);
}

/**
 * Map signals to botScore in [0, 1].
 * Default: core four dimensions only. With `useExtendedSignals`, blends with extended composite.
 */
export function computeBotScore(
  signals: WalletBotSignals,
  opts: WalletBotFilterResolved
): number {
  const core = computeBotScoreCoreFour(signals, opts);
  if (!opts.useExtendedSignals) {
    return core;
  }
  const ext = computeExtendedBotComposite(signals, opts);
  const w = opts.extendedBlendCore;
  return clamp01(core * w + ext * (1 - w));
}
