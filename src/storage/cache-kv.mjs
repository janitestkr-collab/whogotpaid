/**
 * WhoGotPaid — Cloudflare Edge Cache & KV Storage Guard
 * Enforces the 850 physical KV writes/day soft breaker (below Cloudflare's 1,000/day free cap),
 * 30-minute deduplication windows, and zero-crash operation in Node.js test environments.
 */

import { BUDGET_LIMITS } from '../contracts/dossier-schema.mjs';

const THIRTY_MINUTES_MS = 30 * 60 * 1000;
const COUNTER_TTL_SECONDS = 48 * 60 * 60; // 48 hours

function getDefaultCache() {
  try {
    if (typeof globalThis.caches !== 'undefined' && globalThis.caches?.default) {
      return globalThis.caches.default;
    }
  } catch {
    // Node.js or restricted runtime without Cloudflare Cache API
  }
  return null;
}

function toCacheKey(request) {
  const raw = typeof request === 'string' ? request : request?.url;
  if (typeof raw !== 'string') return null;
  const url = new URL(raw);
  // Keep old dossiers computed over all chart candles out of 30-day reports.
  if (url.pathname.startsWith('/api/dossier/')) url.searchParams.set('_calc', '30d-v2');
  return new Request(url, { method: 'GET' });
}

/**
 * Looks up a cached JSON Response in Cloudflare's Edge Cache (`caches.default`).
 * Returns a Response on HIT, or null on MISS / unavailable runtime.
 */
export async function getEdgeCachedJson(request) {
  const cache = getDefaultCache();
  if (!cache) return null;
  const key = toCacheKey(request);
  if (!key) return null;
  try {
    const match = await cache.match(key);
    return match || null;
  } catch {
    return null;
  }
}

/**
 * Stores a JSON Response (or plain JSON-serializable object) in Cloudflare Edge Cache.
 * Safe no-op in Node.js environments. Returns true if cached, false otherwise.
 */
export async function putEdgeCachedJson(
  request,
  response,
  ttlSeconds = BUDGET_LIMITS.EDGE_CACHE_TTL_SECONDS
) {
  const cache = getDefaultCache();
  if (!cache) return false;
  const key = toCacheKey(request);
  if (!key) return false;

  const ttl = Math.max(1, Math.floor(Number(ttlSeconds) || BUDGET_LIMITS.EDGE_CACHE_TTL_SECONDS));
  let toStore;
  if (typeof Response !== 'undefined' && response instanceof Response) {
    const headers = new Headers(response.headers);
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json; charset=utf-8');
    }
    headers.set('Cache-Control', `public, max-age=${ttl}, stale-while-revalidate=${ttl}`);
    toStore = new Response(response.clone().body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } else {
    toStore = new Response(JSON.stringify(response), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${ttl}, stale-while-revalidate=${ttl}`,
      },
    });
  }

  try {
    await cache.put(key, toStore);
    return true;
  } catch {
    return false;
  }
}

function getUtcDateString(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  return d.toISOString().slice(0, 10);
}

function getDailyCounterKey(now = new Date()) {
  return `meta:kv-writes:${getUtcDateString(now)}`;
}

async function readDailyKvWriteCount(kv, now = new Date()) {
  const raw = await kv.get(getDailyCounterKey(now));
  const parsed = Number.parseInt(raw || '0', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

async function incrementDailyKvWriteCount(kv, currentCount, delta, now = new Date()) {
  const next = currentCount + delta;
  await kv.put(getDailyCounterKey(now), String(next), {
    expirationTtl: COUNTER_TTL_SECONDS,
  });
  return next;
}

/**
 * Fetches a published permalink snapshot (`snap:<slug>`) from KV.
 */
export async function getKvPublishedSnapshot(env, slug) {
  const kv = env?.WHOGOTPAID_KV;
  if (!kv || !slug) return null;
  try {
    const raw = await kv.get(`snap:${String(slug).trim()}`);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Stores a published permalink snapshot (summary JSON + optional 1200x630 PNG base64)
 * as a single KV key `snap:<slug>` with 30-day TTL, deduplication by slug/30m window,
 * and strict enforcement of `BUDGET_LIMITS.MAX_KV_WRITES_PER_DAY` (850).
 */
export async function putKvPublishedSnapshot(
  env,
  { slug, dossierSummary, pngBase64 = null, mint = '', now = new Date() }
) {
  const kv = env?.WHOGOTPAID_KV;
  if (!kv) {
    return { ok: false, written: false, reason: 'KV_UNAVAILABLE', kvWrites: 0 };
  }

  const cleanSlug = String(slug || '').trim();
  if (!cleanSlug) {
    return { ok: false, written: false, reason: 'INVALID_SLUG', kvWrites: 0 };
  }

  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const key = `snap:${cleanSlug}`;

  // Deduplicate existing slug within 30m window or identical digest
  try {
    const existingRaw = await kv.get(key);
    if (existingRaw) {
      const existing = JSON.parse(existingRaw);
      const existingMs = Date.parse(existing.publishedAtUtc || '') || 0;
      const sameDigest =
        dossierSummary?.digestSha256 &&
        existing?.dossierSummary?.digestSha256 &&
        existing.dossierSummary.digestSha256 === dossierSummary.digestSha256;
      const withinWindow = existingMs > 0 && nowMs - existingMs < THIRTY_MINUTES_MS;
      const sameMint = !mint || existing.mint === mint;
      if (sameMint && (sameDigest || withinWindow)) {
        return {
          ok: true,
          written: false,
          deduplicated: true,
          slug: cleanSlug,
          kvWrites: 0,
        };
      }
    }
  } catch {
    // Proceed to overwrite corrupt JSON if needed
  }

  // Enforce 850/day soft breaker on physical KV writes
  const currentCount = await readDailyKvWriteCount(kv, now);
  if (currentCount >= BUDGET_LIMITS.MAX_KV_WRITES_PER_DAY) {
    return {
      ok: false,
      written: false,
      blocked: true,
      reason: 'DAILY_KV_WRITE_BUDGET_REACHED',
      count: currentCount,
      limit: BUDGET_LIMITS.MAX_KV_WRITES_PER_DAY,
      kvWrites: 0,
    };
  }

  const payload = {
    slug: cleanSlug,
    mint: mint || dossierSummary?.mint || '',
    publishedAtUtc: new Date(nowMs).toISOString(),
    dossierSummary: dossierSummary || null,
    pngBase64: pngBase64 || null,
  };

  await kv.put(key, JSON.stringify(payload), {
    expirationTtl: BUDGET_LIMITS.PUBLISH_KV_TTL_SECONDS,
  });
  // Count 2 physical KV writes (1 payload + 1 daily counter) so physical puts stay <= 850/day
  const nextCount = await incrementDailyKvWriteCount(kv, currentCount, 2, now);

  return {
    ok: true,
    written: true,
    deduplicated: false,
    slug: cleanSlug,
    count: nextCount,
    limit: BUDGET_LIMITS.MAX_KV_WRITES_PER_DAY,
    kvWrites: 1,
  };
}

/**
 * Fetches a rolling cached dossier (`dossier:<mint>`) from KV.
 */
export async function getKvCachedDossier(env, mint) {
  const kv = env?.WHOGOTPAID_KV;
  if (!kv || !mint) return null;
  try {
    const raw = await kv.get(`dossier:${String(mint).trim()}`);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Caches a rolling dossier in KV (`dossier:<mint>`) subject to 30m/digest deduplication
 * and the 850/day KV write soft breaker.
 */
export async function putKvCachedDossier(env, mint, dossier, { ttlSeconds = 3600, now = new Date() } = {}) {
  const kv = env?.WHOGOTPAID_KV;
  if (!kv || !mint || !dossier) {
    return { ok: false, written: false, reason: 'KV_UNAVAILABLE', kvWrites: 0 };
  }

  const cleanMint = String(mint).trim();
  const key = `dossier:${cleanMint}`;
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();

  try {
    const existingRaw = await kv.get(key);
    if (existingRaw) {
      const existing = JSON.parse(existingRaw);
      const existingMs = Date.parse(existing.fetchedAtUtc || '') || 0;
      const sameDigest =
        dossier.digestSha256 &&
        existing.digestSha256 &&
        existing.digestSha256 === dossier.digestSha256;
      const withinWindow = existingMs > 0 && nowMs - existingMs < THIRTY_MINUTES_MS;
      if (sameDigest || withinWindow) {
        return { ok: true, written: false, deduplicated: true, kvWrites: 0 };
      }
    }
  } catch {
    // Ignore parse error and overwrite
  }

  const currentCount = await readDailyKvWriteCount(kv, now);
  if (currentCount >= BUDGET_LIMITS.MAX_KV_WRITES_PER_DAY) {
    return {
      ok: false,
      written: false,
      blocked: true,
      reason: 'DAILY_KV_WRITE_BUDGET_REACHED',
      count: currentCount,
      limit: BUDGET_LIMITS.MAX_KV_WRITES_PER_DAY,
      kvWrites: 0,
    };
  }

  await kv.put(key, JSON.stringify(dossier), {
    expirationTtl: Math.max(60, Math.floor(ttlSeconds)),
  });
  const nextCount = await incrementDailyKvWriteCount(kv, currentCount, 2, now);

  return {
    ok: true,
    written: true,
    deduplicated: false,
    count: nextCount,
    limit: BUDGET_LIMITS.MAX_KV_WRITES_PER_DAY,
    kvWrites: 1,
  };
}
