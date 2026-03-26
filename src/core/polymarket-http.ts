/**
 * Polymarket Data API fetch wrapper with:
 *  1. Longer connect timeout (env: POLY_HTTP_CONNECT_TIMEOUT_MS, default 60s)
 *  2. Automatic HTTP proxy support via env vars HTTPS_PROXY / HTTP_PROXY
 *
 * Node v20's globalThis.fetch does NOT auto-read HTTPS_PROXY.
 * This module wires in undici ProxyAgent / EnvHttpProxyAgent when available.
 *
 * Priority:
 *   undici available → ProxyAgent(explicit) | EnvHttpProxyAgent(auto) | Agent
 *   undici missing   → globalThis.fetch (no proxy, 10s connect timeout)
 *
 * Usage (PowerShell before running script):
 *   $env:HTTPS_PROXY = "http://127.0.0.1:7890"
 *   pnpm exec tsx scripts/smart-money/08-screen-high-win-rate-2m.ts
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

type UndiciModule = {
  Agent: new (opts?: { connectTimeout?: number }) => object;
  ProxyAgent: new (
    proxyUrl: string | { uri: string; token?: string },
    opts?: { connectTimeout?: number }
  ) => object;
  EnvHttpProxyAgent: new (opts?: { connectTimeout?: number }) => object;
  fetch: typeof globalThis.fetch;
};

function readConnectTimeoutMs(): number {
  const raw = process.env.POLY_HTTP_CONNECT_TIMEOUT_MS;
  if (raw === undefined || raw === '') return 60_000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1000 ? n : 60_000;
}

function readProxyUrl(): string | undefined {
  return (
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    undefined
  );
}

function buildFetch(): typeof globalThis.fetch {
  const proxyUrl = readProxyUrl();
  const connectTimeout = readConnectTimeoutMs();

  let undici: UndiciModule | null = null;
  try {
    undici = require('undici') as UndiciModule;
  } catch {
    if (proxyUrl) {
      console.warn(
        `[polymarket-http] HTTPS_PROXY is set (${proxyUrl}) but undici is not installed. ` +
          'Run "pnpm install" (with proxy) so ProxyAgent can be used. Falling back to global fetch.'
      );
    } else {
      console.warn(
        '[polymarket-http] undici not loadable; using global fetch (~10s connect timeout). ' +
          'Run "pnpm install" to enable proxy support and longer timeouts.'
      );
    }
    return globalThis.fetch.bind(globalThis);
  }

  let dispatcher: object;

  if (proxyUrl) {
    // Explicit proxy env var set → use ProxyAgent
    dispatcher = new undici.ProxyAgent(proxyUrl, { connectTimeout });
    console.log(`[polymarket-http] Using proxy: ${proxyUrl} (connectTimeout: ${connectTimeout}ms)`);
  } else if (typeof undici.EnvHttpProxyAgent === 'function') {
    // Auto-read HTTPS_PROXY / HTTP_PROXY / NO_PROXY from env (undici >=6.18)
    dispatcher = new undici.EnvHttpProxyAgent({ connectTimeout });
  } else {
    // No proxy: plain Agent with longer connect timeout
    dispatcher = new undici.Agent({ connectTimeout });
  }

  return (input, init) =>
    undici!.fetch(input, { ...(init as object), dispatcher } as RequestInit);
}

export const polymarketDataApiFetch = buildFetch();
