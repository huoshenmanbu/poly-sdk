/**
 * Unit tests for WalletService.getHighWinRateWalletsFromLeaderboard
 *
 * All external dependencies (DataApiClient, SubgraphClient, cache) are mocked
 * via vi.fn() so no network calls are made.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WalletService } from './wallet-service.js';

// ── Minimal mock factories ────────────────────────────────────────────────────

function makeMockDataApi() {
  return {
    fetchLeaderboard: vi.fn(),
    getClosedPositions: vi.fn(),
    getActivity: vi.fn(),
  };
}

function makeMockSubgraph() {
  return { getOrderFilledEvents: vi.fn() };
}

function makeMockCache() {
  return { get: vi.fn().mockReturnValue(undefined), set: vi.fn() };
}

// Helper: build a minimal PeriodLeaderboardEntry shape returned by fetchLeaderboard
function leaderboardEntry(address: string, pnl = 1000, volume = 5000) {
  return { address, rank: 1, pnl, volume, tradeCount: 10, buyCount: 5, sellCount: 5,
    buyVolume: 2500, sellVolume: 2500, makerVolume: 0, takerVolume: 0,
    totalPnl: pnl, realizedPnl: pnl, unrealizedPnl: 0 };
}

// Helper: build a closed-position with positive PnL
function closedPosition(realizedPnl: number) {
  return { realizedPnl, timestamp: Date.now() };
}

// Helper: minimal TRADE activity for bot scorer
function tradeActivity(ts: number, usdcSize = 50) {
  return { type: 'TRADE', side: 'BUY', size: 100, price: 0.5, usdcSize,
    asset: '0x', conditionId: '0x', outcome: 'Yes',
    timestamp: ts, transactionHash: '0x' };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('getHighWinRateWalletsFromLeaderboard', () => {
  let dataApi: ReturnType<typeof makeMockDataApi>;
  let service: WalletService;

  const ADDR_A = '0xAAAA';
  const ADDR_B = '0xBBBB';

  beforeEach(() => {
    dataApi = makeMockDataApi();
    service = new WalletService(
      dataApi as never,
      makeMockSubgraph() as never,
      makeMockCache() as never
    );

    // Default leaderboard: two addresses
    dataApi.fetchLeaderboard.mockResolvedValue({
      entries: [leaderboardEntry(ADDR_A), leaderboardEntry(ADDR_B)],
    });

  // Both have 30 profitable closed positions (< 50 per page → stops pagination).
  // winRate = 1.0, totalClosed = 30.
  dataApi.getClosedPositions.mockResolvedValue(
    Array.from({ length: 30 }, () => closedPosition(10))
  );

    // Sufficient trade activity (irregular / human-like) for bot scorer.
    // Multipliers are fixed to avoid flaky test results from Math.random().
    const JITTER = [1.1, 2.3, 1.7, 3.1, 1.4, 2.8, 1.2, 3.5, 1.9, 2.1,
                    1.6, 3.3, 1.3, 2.6, 1.8, 3.0, 1.5, 2.4, 1.0, 2.9,
                    1.2, 3.2, 1.7, 2.0, 1.4];
    const now = Date.now();
    dataApi.getActivity.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) =>
        tradeActivity(now - i * 60_000 * JITTER[i], 50) // round amounts, varied intervals
      )
    );
  });

  // ── botMode: include ─────────────────────────────────────────────────────

  it('include mode — returns all qualified wallets without bot fields', async () => {
    const result = await service.getHighWinRateWalletsFromLeaderboard({
      botMode: 'include',
      minWinRate: 0.5,
      minClosedPositions: 20, // default mock returns 30 items
    });

    expect(result.mode).toBe('include');
    if (result.mode !== 'include') return;

    expect(result.wallets).toHaveLength(2);
    expect(result.wallets[0].address).toBe(ADDR_A);
    // bot fields should NOT be present in include mode
    expect(result.wallets[0].isLikelyBot).toBeUndefined();
    expect(result.wallets[0].botScore).toBeUndefined();
  });

  it('include mode — does not call getActivity (no bot scoring)', async () => {
    await service.getHighWinRateWalletsFromLeaderboard({ botMode: 'include' });
    expect(dataApi.getActivity).not.toHaveBeenCalled();
  });

  // ── win-rate / closed-position filter ───────────────────────────────────

  it('filters out wallets below minWinRate', async () => {
    // Return < 50 items per address so pagination stops after first call.
    // ADDR_A: 20 profitable / 20 total = 1.0
    // ADDR_B: 10 profitable + 10 losing / 20 total = 0.5 → filtered out at minWinRate=0.6
    dataApi.getClosedPositions
      .mockResolvedValueOnce(Array.from({ length: 20 }, () => closedPosition(10)))  // ADDR_A
      .mockResolvedValueOnce([
        ...Array.from({ length: 10 }, () => closedPosition(10)),
        ...Array.from({ length: 10 }, () => closedPosition(-5)),
      ]); // ADDR_B

    const result = await service.getHighWinRateWalletsFromLeaderboard({
      botMode: 'include',
      minWinRate: 0.6,
      minClosedPositions: 1,
    });

    if (result.mode !== 'include') throw new Error('unexpected mode');
    expect(result.wallets.map((w) => w.address)).toEqual([ADDR_A]);
  });

  it('filters out wallets below minClosedPositions', async () => {
    // ADDR_A: 3 closed positions (< 10 min) — too few
    // ADDR_B: 20 closed positions — OK
    dataApi.getClosedPositions
      .mockResolvedValueOnce(Array.from({ length: 3 }, () => closedPosition(10)))   // ADDR_A — too few
      .mockResolvedValueOnce(Array.from({ length: 20 }, () => closedPosition(10))); // ADDR_B — OK

    const result = await service.getHighWinRateWalletsFromLeaderboard({
      botMode: 'include',
      minClosedPositions: 10,
      minWinRate: 0,
    });

    if (result.mode !== 'include') throw new Error('unexpected mode');
    expect(result.wallets.map((w) => w.address)).toEqual([ADDR_B]);
  });

  // ── botMode: exclude ─────────────────────────────────────────────────────

  it('exclude mode — removes isLikelyBot entries and returns HighWinRateWalletEntryScored', async () => {
    // ADDR_A: very regular trading (bot-like) — 1-second intervals, precise decimals
    // ADDR_B: irregular human-like trading — varied intervals, round amounts
    const now = Date.now();
    const botTrades = Array.from({ length: 25 }, (_, i) =>
      tradeActivity(now - i * 1000, 47.83) // 1s intervals, non-round amount → high bot score
    );
    const HUMAN_JITTER = [1.1, 2.3, 1.7, 3.1, 1.4, 2.8, 1.2, 3.5, 1.9, 2.1,
                          1.6, 3.3, 1.3, 2.6, 1.8, 3.0, 1.5, 2.4, 1.0, 2.9,
                          1.2, 3.2, 1.7, 2.0, 1.4];
    const humanTrades = Array.from({ length: 25 }, (_, i) =>
      tradeActivity(now - i * 300_000 * HUMAN_JITTER[i], 50) // varied intervals, round amount
    );

    // Address-based mock: runConcurrent interleaves API calls; Once-order is unreliable.
    dataApi.getActivity.mockImplementation((address: string) => {
      if (address === ADDR_A) return Promise.resolve(botTrades);
      if (address === ADDR_B) return Promise.resolve(humanTrades);
      return Promise.resolve([]);
    });

    const result = await service.getHighWinRateWalletsFromLeaderboard({
      botMode: 'exclude',
      botFilterPreset: 'balanced', // isolate bot/human split from default leaderboardStrict + extended
      botScoreThreshold: 0.3, // low threshold so bot-like patterns are caught
      minWinRate: 0.5,
      minClosedPositions: 1,
    });

    expect(result.mode).toBe('exclude');
    if (result.mode !== 'exclude') return;

    // Bot (ADDR_A) must be excluded; only ADDR_B should remain
    const returnedAddresses = result.wallets.map((w) => w.address);
    expect(returnedAddresses).not.toContain(ADDR_A);
    expect(returnedAddresses).toContain(ADDR_B);
    expect(result.wallets).toHaveLength(1);

    // All returned entries have scored fields and are classified as non-bot
    for (const w of result.wallets) {
      expect(typeof w.isLikelyBot).toBe('boolean');
      expect(typeof w.botScore).toBe('number');
      expect(w.isLikelyBot).toBe(false);
    }
  });

  // ── botMode: separate ────────────────────────────────────────────────────

  it('separate mode — splits into human and bot lists', async () => {
    const now = Date.now();
    const botTrades = Array.from({ length: 25 }, (_, i) =>
      tradeActivity(now - i * 1000, 47.83)
    );
    const SEP_JITTER = [1.1, 2.3, 1.7, 3.1, 1.4, 2.8, 1.2, 3.5, 1.9, 2.1,
                        1.6, 3.3, 1.3, 2.6, 1.8, 3.0, 1.5, 2.4, 1.0, 2.9,
                        1.2, 3.2, 1.7, 2.0, 1.4];
    const humanTrades = Array.from({ length: 25 }, (_, i) =>
      tradeActivity(now - i * 300_000 * SEP_JITTER[i], 50)
    );

    dataApi.getActivity.mockImplementation((address: string) => {
      if (address === ADDR_A) return Promise.resolve(botTrades);
      if (address === ADDR_B) return Promise.resolve(humanTrades);
      return Promise.resolve([]);
    });

    const result = await service.getHighWinRateWalletsFromLeaderboard({
      botMode: 'separate',
      botFilterPreset: 'balanced',
      botScoreThreshold: 0.3,
      minWinRate: 0.5,
      minClosedPositions: 1,
    });

    expect(result.mode).toBe('separate');
    if (result.mode !== 'separate') return;

    // human list has no bots; bot list has no humans
    for (const w of result.human) {
      expect(w.isLikelyBot).toBe(false);
    }
    for (const w of result.bot) {
      expect(w.isLikelyBot).toBe(true);
    }

    // Combined total equals qualified count
    expect(result.human.length + result.bot.length).toBe(2);
  });

  // ── PnL concentration filter ───────────────────────────────────────────────

  it('maxTop1PositiveShare filters one-hit-wonder wallets', async () => {
    dataApi.getClosedPositions.mockImplementation((address: string) => {
      if (address === ADDR_A) {
        // One huge win dominates positive PnL
        return Promise.resolve([
          ...Array.from({ length: 29 }, () => closedPosition(1)),
          closedPosition(100),
        ]);
      }
      if (address === ADDR_B) {
        return Promise.resolve(Array.from({ length: 30 }, () => closedPosition(10)));
      }
      return Promise.resolve([]);
    });

    const result = await service.getHighWinRateWalletsFromLeaderboard({
      botMode: 'include',
      minWinRate: 0,
      minClosedPositions: 1,
      maxTop1PositiveShare: 0.5,
    });

    if (result.mode !== 'include') throw new Error('unexpected mode');
    expect(result.wallets).toHaveLength(1);
    expect(result.wallets[0].address).toBe(ADDR_B);
    expect(result.wallets[0].pnlConcentration).toBeDefined();
  });

  // ── resilience ───────────────────────────────────────────────────────────

  it('skips addresses where quality stats fail, continues for others', async () => {
    dataApi.getClosedPositions
      .mockRejectedValueOnce(new Error('API error'))       // ADDR_A fails
      .mockResolvedValueOnce(Array.from({ length: 20 }, () => closedPosition(10))); // ADDR_B OK

    const result = await service.getHighWinRateWalletsFromLeaderboard({
      botMode: 'include',
      minWinRate: 0,
      minClosedPositions: 1,
    });

    if (result.mode !== 'include') throw new Error('unexpected mode');
    expect(result.wallets).toHaveLength(1);
    expect(result.wallets[0].address).toBe(ADDR_B);
  });

  it('returns empty wallets when no address passes filter', async () => {
    // All below minWinRate
    dataApi.getClosedPositions.mockResolvedValue([closedPosition(-1)]);

    const result = await service.getHighWinRateWalletsFromLeaderboard({
      botMode: 'include',
      minWinRate: 0.9,
      minClosedPositions: 1,
    });

    if (result.mode !== 'include') throw new Error('unexpected mode');
    expect(result.wallets).toHaveLength(0);
  });

  it('separate mode returns stable { human, bot } structure even when all are human', async () => {
    const result = await service.getHighWinRateWalletsFromLeaderboard({
      botMode: 'separate',
      minWinRate: 0,
      minClosedPositions: 1,
    });

    expect(result.mode).toBe('separate');
    if (result.mode !== 'separate') return;

    expect(Array.isArray(result.human)).toBe(true);
    expect(Array.isArray(result.bot)).toBe(true);
  });
});
