/**
 * Dump wallet TRADE activities to local JSON files (for later bot analysis).
 *
 * Usage examples:
 *   pnpm exec tsx scripts/smart-money/09-dump-wallet-trades.ts --addresses 0xabc,0xdef
 *   pnpm exec tsx scripts/smart-money/09-dump-wallet-trades.ts --input .tmp/wallets.json
 *
 * Input JSON supports:
 *   1) ["0x...", "0x..."]
 *   2) [{ "address": "0x..." }, ...]  // e.g. 08-screen output
 *
 * Optional env:
 *   $env:HTTPS_PROXY = "http://127.0.0.1:7890"
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PolymarketSDK } from '../../src/index.js';
import type { WalletActivitySummary } from '../../src/index.js';

type CliOptions = {
  addressesCsv?: string;
  inputPath?: string;
  days: number;
  maxItems: number;
  outDir: string;
  pauseMs: number;
  proxy?: string;
  noProxy?: boolean;
};

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    days: 60,
    maxItems: 2000,
    outDir: path.join('.tmp', 'wallet-trade-dumps'),
    pauseMs: 120,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--addresses' && next) {
      opts.addressesCsv = next;
      i++;
      continue;
    }
    if (a === '--input' && next) {
      opts.inputPath = next;
      i++;
      continue;
    }
    if (a === '--days' && next) {
      opts.days = Number(next);
      i++;
      continue;
    }
    if (a === '--max-items' && next) {
      opts.maxItems = Number(next);
      i++;
      continue;
    }
    if (a === '--out-dir' && next) {
      opts.outDir = next;
      i++;
      continue;
    }
    if (a === '--pause-ms' && next) {
      opts.pauseMs = Number(next);
      i++;
      continue;
    }
    if (a === '--proxy' && next) {
      opts.proxy = next;
      i++;
      continue;
    }
    if (a === '--no-proxy') {
      opts.noProxy = true;
      continue;
    }
  }

  return opts;
}

function setProxy(proxy?: string): void {
  if (!proxy) {
    delete process.env.HTTPS_PROXY;
    delete process.env.HTTP_PROXY;
    return;
  }
  process.env.HTTPS_PROXY = proxy;
  process.env.HTTP_PROXY = proxy;
}

function resolveInitialProxy(opts: CliOptions): string | undefined {
  if (opts.noProxy) return undefined;
  // Priority: --proxy > existing env. Do NOT force a default proxy.
  return opts.proxy || process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
}

function formatErr(err: unknown): string {
  if (err instanceof Error) {
    const msg = err.message || String(err);
    const cause = (err as { cause?: unknown }).cause;
    const causeMsg =
      cause instanceof Error
        ? cause.message
        : typeof cause === 'string'
          ? cause
          : cause
            ? JSON.stringify(cause)
            : '';
    return causeMsg ? `${msg} | cause: ${causeMsg}` : msg;
  }
  return String(err);
}

async function createSdkWithAutoFallback(initialProxy?: string): Promise<{
  sdk: PolymarketSDK;
  activeProxy?: string;
}> {
  let proxy = initialProxy;
  setProxy(proxy);
  let sdk = new PolymarketSDK();
  try {
    await sdk.wallets.getLeaderboardByPeriod('day', 1);
    return { sdk, activeProxy: proxy };
  } catch (firstErr) {
    // If proxy path is unhealthy, retry once with direct connection.
    if (proxy) {
      console.warn(`[proxy] preflight failed via ${proxy}: ${formatErr(firstErr)}; retrying direct...`);
      proxy = undefined;
      setProxy(undefined);
      sdk = new PolymarketSDK();
      await sdk.wallets.getLeaderboardByPeriod('day', 1);
      return { sdk, activeProxy: undefined };
    }
    throw firstErr;
  }
}

async function readAddressesFromFile(filePath: string): Promise<string[]> {
  const raw = await readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw) as unknown;

  if (!Array.isArray(parsed)) {
    throw new Error(`Input JSON must be an array: ${filePath}`);
  }

  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item === 'string') {
      out.push(item.trim());
      continue;
    }
    if (item && typeof item === 'object' && 'address' in item) {
      const addr = (item as { address?: unknown }).address;
      if (typeof addr === 'string') out.push(addr.trim());
    }
  }
  return out;
}

function normalizeAddresses(input: string[]): string[] {
  const uniq = new Set<string>();
  for (const raw of input) {
    const a = raw.trim().toLowerCase();
    if (a.startsWith('0x') && a.length === 42) uniq.add(a);
  }
  return [...uniq];
}

function parseAddressesCsv(csv?: string): string[] {
  if (!csv) return [];
  return csv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const initialProxy = resolveInitialProxy(opts);
  const { sdk, activeProxy } = await createSdkWithAutoFallback(initialProxy);

  const fromCsv = parseAddressesCsv(opts.addressesCsv);
  const fromFile = opts.inputPath ? await readAddressesFromFile(opts.inputPath) : [];
  const addresses = normalizeAddresses([...fromCsv, ...fromFile]);

  if (addresses.length === 0) {
    throw new Error(
      'No valid addresses found. Pass --addresses 0x...,0x... or --input <json file>.'
    );
  }

  const outRoot = path.join(opts.outDir, new Date().toISOString().replace(/[:.]/g, '-'));
  await mkdir(outRoot, { recursive: true });

  const startSec = Math.floor(Date.now() / 1000) - Math.floor(opts.days * 24 * 60 * 60);
  const records: Array<{
    address: string;
    file: string;
    tradeCount: number;
    earliest?: string;
    latest?: string;
  }> = [];

  console.log(`Addresses: ${addresses.length}`);
  console.log(`Window: last ${opts.days} days (start unix sec ${startSec})`);
  console.log(`Max items per wallet: ${opts.maxItems}`);
  console.log(`Proxy: ${activeProxy ?? 'none'}`);
  console.log(`Output dir: ${outRoot}\n`);

  for (let i = 0; i < addresses.length; i++) {
    const address = addresses[i];
    process.stdout.write(`[${i + 1}/${addresses.length}] ${address} ... `);

    let summary: WalletActivitySummary;
    try {
      summary = await sdk.wallets.getWalletActivity(address, {
        fetchAll: true,
        type: 'TRADE',
        start: startSec,
        maxItems: opts.maxItems,
      });
    } catch (err) {
      const errorFile = `${address}.error.json`;
      await writeFile(
        path.join(outRoot, errorFile),
        JSON.stringify(
          {
            address,
            error: formatErr(err),
            options: { start: startSec, maxItems: opts.maxItems, type: 'TRADE' },
          },
          null,
          2
        ),
        'utf8'
      );
      console.log(`ERROR -> ${errorFile}`);
      continue;
    }

    const file = `${address}.trades.json`;
    await writeFile(path.join(outRoot, file), JSON.stringify(summary, null, 2), 'utf8');
    records.push({
      address,
      file,
      tradeCount: summary.activities.length,
      earliest: summary.timeRange?.earliest?.toISOString?.(),
      latest: summary.timeRange?.latest?.toISOString?.(),
    });
    console.log(`OK (${summary.activities.length} trades)`);
    if (opts.pauseMs > 0) await sleep(opts.pauseMs);
  }

  const indexPath = path.join(outRoot, 'index.json');
  await writeFile(
    indexPath,
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        input: {
          addressesCount: addresses.length,
          days: opts.days,
          startSec,
          maxItems: opts.maxItems,
          inputPath: opts.inputPath,
        },
        wallets: records,
      },
      null,
      2
    ),
    'utf8'
  );

  console.log(`\nDone. Wrote ${records.length}/${addresses.length} wallet dumps.`);
  console.log(`Index: ${indexPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

