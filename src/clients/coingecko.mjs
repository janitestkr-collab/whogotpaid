/**
 * WhoGotPaid — CoinGecko Analyst v3 & GeckoTerminal Public v2 Client
 * Auto-promotes to CoinGecko Analyst (`pro-api.coingecko.com/api/v3`) when `env.COINGECKO_API_KEY`
 * is present and `env.COINGECKO_TIER !== 'public'`. Falls back cleanly to GeckoTerminal Public API
 * + curated flagship snapshots on keyless runtimes or 429/5xx without leaking keys or fabricating PnL.
 */

import {
  DATA_TIERS,
  FLAGSHIPS,
  KNOWN_SOLANA_TICKERS,
  InputValidationError,
  SOLANA_CONSTANTS,
  assertValidSolanaAddress,
  roundTo,
  shortAddress,
} from '../contracts/dossier-schema.mjs';
import { findFlagshipWallet, getFlagshipSnapshot } from '../engine/flagships.mjs';

const PRO_API_BASE = 'https://pro-api.coingecko.com/api/v3';
const GECKO_PUBLIC_BASE = 'https://api.geckoterminal.com/api/v2';

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function parseTimestampSec(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return 0;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) {
        return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
      }
    }
    const parsedMs = Date.parse(trimmed);
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      return Math.floor(parsedMs / 1000);
    }
  }
  return 0;
}

function shouldUseAnalyst(env) {
  const key = typeof env?.COINGECKO_API_KEY === 'string' ? env.COINGECKO_API_KEY.trim() : '';
  const tier = typeof env?.COINGECKO_TIER === 'string' ? env.COINGECKO_TIER.trim().toLowerCase() : 'auto';
  return Boolean(key) && tier !== 'public';
}

function bumpCounter(counter) {
  if (counter && typeof counter === 'object') {
    counter.count = (Number(counter.count) || 0) + 1;
  }
}

async function fetchJson(url, { headers = {}, subrequestCounter, timeoutMs = 9000 } = {}) {
  bumpCounter(subrequestCounter);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...headers,
      },
      signal: controller ? controller.signal : undefined,
    });
    const status = res.status;
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { ok: res.ok, status, body, retryAfter: res.headers?.get('retry-after') };
  } catch (err) {
    return { ok: false, status: 0, body: null, error: err?.message || 'FETCH_ERROR' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Only cache public JSON. Never mix a keyed request or paid response into this cache.
const publicClients = new WeakMap();
async function publicJson(url, options) {
  let client = publicClients.get(fetch);
  if (!client) {
    client = { quota: new Map(), cache: new Map() };
    publicClients.set(fetch, client);
  }
  const host = new URL(url).hostname;
  const cached = client.cache.get(url);
  if (cached?.expiresAt > Date.now()) return cached.response;
  if (client.quota.get(host) > Date.now()) return { ok: false, status: 429 };
  const response = await fetchJson(url, { ...options, timeoutMs: 4800 });
  if (response.status === 429) {
    const retry = response.retryAfter;
    const pause = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
    client.quota.set(host, Date.now() + (Number.isFinite(pause) && pause > 0 ? pause : 30000));
  }
  if (response.ok && response.body) {
    if (client.cache.size >= 48) client.cache.delete(client.cache.keys().next().value);
    response.fetchedAtUtc = new Date().toISOString();
    client.cache.set(url, { response, expiresAt: Date.now() + 30000 });
  }
  return response;
}

const publicMints = [...new Set([...FLAGSHIPS.map(f => f.mint), ...Object.values(KNOWN_SOLANA_TICKERS)])];
async function publicQuote(mint, subrequestCounter) {
  if (!publicMints.includes(mint)) return null;
  const params = new URLSearchParams({
    contract_addresses: publicMints.join(','), vs_currencies: 'usd',
    include_24hr_change: 'true', include_last_updated_at: 'true',
  });
  const res = await publicJson('https://api.coingecko.com/api/v3/simple/token_price/solana?' + params, { subrequestCounter });
  const row = res.ok ? res.body?.[mint] : null;
  const time = parseTimestampSec(row?.last_updated_at) * 1000;
  if (!(num(row?.usd) > 0) || !time || time < Date.now() - 600000 || time > Date.now() + 30000) return null;
  const asset = FLAGSHIPS.find(f => f.mint === mint);
  const symbol = asset?.symbol || Object.keys(KNOWN_SOLANA_TICKERS).find(k => KNOWN_SOLANA_TICKERS[k] === mint);
  return {
    mint, symbol, name: asset?.name || symbol, priceUsd: num(row.usd),
    priceChange24hPct: row.usd_24h_change == null ? null : num(row.usd_24h_change, null),
    source: 'CoinGecko', fetchedAtUtc: new Date(time).toISOString(),
  };
}

function parseTokenAndTopPool(payload, fallbackMint) {
  const attrs = payload?.data?.attributes || {};
  const included = Array.isArray(payload?.included) ? payload.included : [];
  const pools = included.filter((item) => item?.type === 'pool');

  // Prefer the first pool in included (GeckoTerminal orders top_pools by liquidity/volume)
  const topPool = pools[0] || null;
  const poolAttrs = topPool?.attributes || {};
  const dexId = topPool?.relationships?.dex?.data?.id || null;

  const base = topPool?.relationships?.base_token?.data?.id?.replace(/^solana_/, '');
  const isBase = base === (attrs.address || fallbackMint);
  const priceUsd = num(attrs.price_usd ?? (isBase ? poolAttrs.base_token_price_usd : null), 0);
  const fdvUsd = num(attrs.fdv_usd ?? poolAttrs.fdv_usd, 0);
  const marketCapUsd = num(attrs.market_cap_usd ?? poolAttrs.market_cap_usd, 0);
  const volume24hUsd = num(attrs.volume_usd?.h24 ?? poolAttrs.volume_usd?.h24, 0);
  const priceChange24hPct = !isBase || poolAttrs.price_change_percentage?.h24 == null ? null : num(poolAttrs.price_change_percentage.h24, null);

  return {
    symbol: attrs.symbol || 'UNKNOWN',
    name: attrs.name || attrs.symbol || 'Unknown Solana Token',
    mint: attrs.address || fallbackMint,
    priceUsd,
    fdvUsd,
    marketCapUsd,
    volume24hUsd,
    priceChange24hPct,
    topPoolAddress: poolAttrs.address || (topPool?.id ? String(topPool.id).replace(/^solana_/, '') : null),
    topPoolDexId: dexId ? String(dexId).toLowerCase() : null,
    imageUrl: attrs.image_url || null,
    holderCountCurrent:
      attrs.holders?.count != null ? Math.round(num(attrs.holders.count, 0)) : null,
  };
}

function parseOhlcvList(payload, { markInactiveEarly = false } = {}) {
  const list = payload?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list)) return [];
  const parsed = list
    .map((row) => {
      if (!Array.isArray(row) || row.length < 5) return null;
      const ts = parseTimestampSec(row[0]);
      const close = num(row[4], 0);
      if (!ts || close <= 0) return null;
      return {
        timestamp: ts,
        date: new Date(ts * 1000).toISOString().slice(0, 10),
        open: num(row[1], close),
        high: num(row[2], close),
        low: num(row[3], close),
        close,
        volumeUsd: num(row[5], 0),
        isInactivePool: false,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.timestamp - b.timestamp);

  // If inactive pool metadata is present in meta, tag pre-migration candles
  if (markInactiveEarly && payload?.meta?.inactive_pool_until) {
    const cutoff = parseTimestampSec(payload.meta.inactive_pool_until);
    for (const c of parsed) {
      if (cutoff > 0 && c.timestamp <= cutoff) c.isInactivePool = true;
    }
  }
  return parsed;
}

export function parseHoldersChart(payload) {
  const attrs = payload?.data?.attributes || {};
  const list =
    attrs.token_holders_list ||
    attrs.holder_count_list ||
    attrs.holders_list ||
    attrs.holders ||
    (Array.isArray(payload?.data) ? payload.data : []);
  if (!Array.isArray(list)) return [];

  const byDate = new Map();
  for (const item of list) {
    let sec = 0;
    let count = 0;
    let dateStr = '';

    if (Array.isArray(item) && item.length >= 2) {
      sec = parseTimestampSec(item[0]);
      count = Math.round(num(item[1], 0));
      if (sec > 0) {
        dateStr = new Date(sec * 1000).toISOString().slice(0, 10);
      }
    } else if (item && typeof item === 'object') {
      sec = parseTimestampSec(item.timestamp ?? item.time ?? item.date ?? 0);
      count = Math.round(num(item.value ?? item.holders ?? item.holder_count ?? item.count, 0));
      if (sec > 0) {
        dateStr = item.date && /^\d{4}-\d{2}-\d{2}/.test(String(item.date))
          ? String(item.date).slice(0, 10)
          : new Date(sec * 1000).toISOString().slice(0, 10);
      }
    }

    if (!sec || !dateStr || count <= 0) continue;
    const prev = byDate.get(dateStr);
    if (!prev || sec >= prev.timestamp) {
      byDate.set(dateStr, {
        timestamp: sec,
        date: dateStr,
        holderCount: count,
      });
    }
  }

  return Array.from(byDate.values()).sort((a, b) => a.timestamp - b.timestamp);
}

function parseTopHolders(payload, currentPriceUsd) {
  const holders = payload?.data?.attributes?.holders || (Array.isArray(payload?.data) ? payload.data : []);
  if (!Array.isArray(holders)) return [];
  return holders
    .map((h) => {
      const a = h?.attributes || h || {};
      const wallet = String(a.address || a.wallet || '').trim();
      if (!wallet) return null;
      const balanceTokens = Math.max(0, num(a.amount ?? a.balance, 0));
      const valueUsd = num(a.value ?? a.value_usd, balanceTokens * currentPriceUsd);
      const avgBuyUsd =
        a.average_buy_price_usd != null && a.average_buy_price_usd !== ''
          ? Math.max(0, num(a.average_buy_price_usd, 0))
          : null;
      const realizedUsd = num(a.realized_pnl_usd, 0);
      const unrealizedUsd =
        a.unrealized_pnl_usd != null && a.unrealized_pnl_usd !== ''
          ? num(a.unrealized_pnl_usd, 0)
          : null;
      return {
        wallet,
        shortWallet: shortAddress(wallet),
        label: a.label || a.name || null,
        balanceTokens,
        valueUsd,
        supplyPct: num(a.percentage ?? a.supply_percentage, 0),
        avgBuyUsd,
        realizedUsd,
        unrealizedUsd,
        buyCount: num(a.total_buy_count, 0),
        sellCount: num(a.total_sell_count, 0),
        accountType: 'EOA',
      };
    })
    .filter(Boolean);
}

export function parseTopTraders(payload, currentPriceUsd) {
  const traders = payload?.data?.attributes?.traders || (Array.isArray(payload?.data) ? payload.data : []);
  if (!Array.isArray(traders)) return [];
  return traders
    .map((t) => {
      const a = t?.attributes || t || {};
      const wallet = String(a.address || a.wallet || '').trim();
      if (!wallet) return null;
      const boughtTokens = Math.max(0, num(a.total_buy_token_amount, 0));
      const soldTokens = Math.max(0, num(a.total_sell_token_amount, 0));
      const boughtUsd = Math.max(0, num(a.total_buy_usd, 0));
      const soldUsd = Math.max(0, num(a.total_sell_usd, 0));
      const realizedUsd = num(a.realized_pnl_usd, 0);
      const unrealizedNull = a.unrealized_pnl_usd === null || a.unrealized_pnl_usd === undefined || a.unrealized_pnl_usd === '';
      const unrealizedUsd = unrealizedNull ? 0 : num(a.unrealized_pnl_usd, 0);
      const tokenBalanceNull = a.token_balance === null || a.token_balance === '';
      const hasExplicitBalance = a.token_balance !== undefined;
      const remainingTokens = tokenBalanceNull
        ? 0
        : hasExplicitBalance
          ? Math.max(0, num(a.token_balance, 0))
          : Math.max(0, boughtTokens - soldTokens);
      return {
        wallet,
        shortWallet: shortAddress(wallet),
        label: a.label || a.name || null,
        type: a.type || null,
        boughtTokens,
        soldTokens,
        boughtUsd,
        soldUsd,
        realizedUsd,
        unrealizedUsd,
        unrealizedNull,
        tokenBalanceNull,
        avgBuyUsd: Math.max(0, num(a.average_buy_price_usd, boughtTokens > 0 ? boughtUsd / boughtTokens : 0)),
        avgSellUsd: Math.max(0, num(a.average_sell_price_usd, soldTokens > 0 ? soldUsd / soldTokens : 0)),
        remainingTokens,
        remainingUsd: remainingTokens * currentPriceUsd,
        buyCount: num(a.total_buy_count, 0),
        sellCount: num(a.total_sell_count, 0),
      };
    })
    .filter(Boolean);
}

function parseLiquidityEvents(payload, dexId) {
  const events = Array.isArray(payload?.data) ? payload.data : [];
  return events
    .map((ev) => {
      const a = ev?.attributes || ev || {};
      const tsStr = a.block_timestamp || a.timestamp;
      const tsMs = typeof tsStr === 'number' ? (tsStr > 1e12 ? tsStr : tsStr * 1000) : Date.parse(tsStr || '');
      if (!Number.isFinite(tsMs) || tsMs <= 0) return null;
      const sec = Math.floor(tsMs / 1000);
      return {
        date: new Date(tsMs).toISOString().slice(0, 10),
        timestamp: sec,
        type: String(a.event_type || a.kind || a.type || 'remove').toLowerCase(),
        amountUsd: Math.max(0, num(a.volume_in_usd ?? a.amount_usd, 0)),
        txHash: String(a.tx_hash || ''),
        dexId: String(dexId || ''),
      };
    })
    .filter(Boolean);
}

// Summarize actual swaps, never trading profits. Direction is relative to the requested
// mint, which can be the quote side of a pool. A transaction may contain several swaps.
export function summarizePoolFlow(body, mint) {
  const seen = new Set();
  let buys = 0, sells = 0, buyUsd = 0, sellUsd = 0, start = Infinity, end = 0;
  for (const row of (Array.isArray(body?.data) ? body.data : []).slice(0, 300)) {
    const a = row?.attributes;
    if (!a || (row.id && seen.has(row.id))) continue;
    const buy = a.to_token_address === mint;
    const sell = a.from_token_address === mint;
    const amount = num(a.volume_in_usd, 0);
    const stamp = Date.parse(a.block_timestamp);
    if (buy === sell || amount <= 0 || !Number.isFinite(stamp)) continue;
    if (row.id) seen.add(row.id);
    if (buy) { buys++; buyUsd += amount; }
    else { sells++; sellUsd += amount; }
    start = Math.min(start, stamp);
    end = Math.max(end, stamp);
  }
  if (!buys && !sells) return null;
  return {
    buys, sells, buyUsd: roundTo(buyUsd, 2), sellUsd: roundTo(sellUsd, 2),
    netUsd: roundTo(buyUsd - sellUsd, 2),
    startUtc: new Date(start).toISOString(), endUtc: new Date(end).toISOString(),
  };
}

async function fetchPublicOrSnapshotBundle({ mint, subrequestCounter, fallbackReason = null }) {
  const example = getFlagshipSnapshot(mint);
  const tokenRes = await publicJson(
    `${GECKO_PUBLIC_BASE}/networks/solana/tokens/${mint}?include=top_pools`,
    { subrequestCounter }
  );
  let token = tokenRes.ok && tokenRes.body ? parseTokenAndTopPool(tokenRes.body, mint) : null;
  if (token?.mint !== mint || !(token?.priceUsd > 0)) token = await publicQuote(mint, subrequestCounter);
  const marketLive = Boolean(token?.mint === mint && token.priceUsd > 0);
  if (!example && !marketLive) {
    throw new InputValidationError(
      'No market quote for this mint. Check the address or retry in a minute.',
      'MARKET_UNAVAILABLE', 503
    );
  }

  const fetchedAtUtc = token?.fetchedAtUtc || tokenRes.fetchedAtUtc || new Date().toISOString();
  const pool = marketLive && token.topPoolAddress;
  const poolUrl = pool && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool)
    ? `${GECKO_PUBLIC_BASE}/networks/solana/pools/${pool}` : null;
  const [trades, candles] = poolUrl ? await Promise.all([
    publicJson(`${poolUrl}/trades`, { subrequestCounter }),
    example ? null : publicJson(`${poolUrl}/ohlcv/day?limit=30`, { subrequestCounter }),
  ]) : [];
  const flow = trades?.ok ? summarizePoolFlow(trades.body, mint) : null;
  const liveMarket = marketLive ? { ...token, source: token.source || 'GeckoTerminal', fetchedAtUtc, flow } : null;
  const detail = fallbackReason ? ` (${fallbackReason})` : '';
  if (example) {
    // SNAPSHOT_VERIFIED is the legacy API enum. Keep every input, date and
    // outcome of the illustration frozen. Today's pool is a separate observation.
    return {
      ...example, marketLive, liveMarket,
      dataTier: DATA_TIERS.SNAPSHOT_VERIFIED,
      tierNote: 'Illustrative wallet history. Market quotes and recent pool trades are separate.' + detail,
      flags: [...new Set([...(example.flags || []), 'SNAPSHOT_BACKED', 'ILLUSTRATIVE_SAMPLE'])],
      fetchedAtUtc: example.snapshotCapturedAtUtc,
    };
  }

  const flags = ['RECENT_300_PREVIEW', 'SHORT_HISTORY'];
  if (SOLANA_CONSTANTS.BASE_ASSET_MINTS.includes(mint)) flags.push('PRE_2023_BASE_ASSET');
  return {
    token, marketLive, liveMarket,
    topHolders: [], topTraders: [], holdersChart: [],
    ohlcv: candles?.ok && candles.body ? parseOhlcvList(candles.body) : [],
    liquidityEvents: [], excludedAccounts: [],
    dataTier: DATA_TIERS.PUBLIC_FALLBACK,
    tierNote: 'Public market preview. Recent pool trades cannot establish lifetime wallet returns.' + detail,
    flags, fetchedAtUtc,
  };
}

/**
 * Fetches full forensic token bundle via CoinGecko Analyst API (<=6 fetches)
 * or falls back cleanly to GeckoTerminal Public API / illustrative flagship cases.
 */
export async function fetchTokenBundle({ mint, env = {}, subrequestCounter = { count: 0 } }) {
  const cleanMint = assertValidSolanaAddress(mint, 'token mint');

  if (!shouldUseAnalyst(env)) {
    return fetchPublicOrSnapshotBundle({ mint: cleanMint, subrequestCounter });
  }

  const headers = { 'x-cg-pro-api-key': env.COINGECKO_API_KEY.trim() };
  const fetchedAtUtc = new Date().toISOString();

  // Call 1: Token metadata + top_pools
  const tokenRes = await fetchJson(
    `${PRO_API_BASE}/onchain/networks/solana/tokens/${cleanMint}?include=top_pools`,
    { headers, subrequestCounter }
  );

  // Clean fallback on rate limit, auth error, or upstream 5xx
  if (!tokenRes.ok || [401, 403, 429].includes(tokenRes.status) || tokenRes.status >= 500) {
    return fetchPublicOrSnapshotBundle({
      mint: cleanMint,
      subrequestCounter,
      fallbackReason: `Analyst API returned HTTP ${tokenRes.status || 'ERR'}; degraded safely to public tier`,
    });
  }

  const token = parseTokenAndTopPool(tokenRes.body, cleanMint);
  if (token.mint !== cleanMint || !(token.priceUsd > 0)) {
    return fetchPublicOrSnapshotBundle({ mint: cleanMint, subrequestCounter, fallbackReason: 'Missing token price' });
  }
  const flags = [];
  const isBaseAsset = SOLANA_CONSTANTS.BASE_ASSET_MINTS.includes(cleanMint);
  if (isBaseAsset) {
    flags.push('PRE_2023_BASE_ASSET');
  }

  const canFetchLiqEvents =
    Boolean(token.topPoolAddress) &&
    SOLANA_CONSTANTS.LIQUIDITY_EVENT_DEX_IDS.includes(String(token.topPoolDexId || '').toLowerCase());

  // Calls 2..5 (+ gated Call 6) in parallel — total CoinGecko fetches <= 6
  const [holdersRes, initialTradersRes, holdersChartRes, ohlcvRes, liqRes] = await Promise.all([
    fetchJson(
      `${PRO_API_BASE}/onchain/networks/solana/tokens/${cleanMint}/top_holders?holders=40&include_pnl_details=true`,
      { headers, subrequestCounter }
    ),
    fetchJson(
      `${PRO_API_BASE}/onchain/networks/solana/tokens/${cleanMint}/top_traders?traders=50&sort=realized_pnl_usd_desc&include_address_label=true`,
      { headers, subrequestCounter }
    ),
    fetchJson(
      `${PRO_API_BASE}/onchain/networks/solana/tokens/${cleanMint}/holders_chart?days=30`,
      { headers, subrequestCounter }
    ),
    fetchJson(
      `${PRO_API_BASE}/onchain/networks/solana/tokens/${cleanMint}/ohlcv/day?limit=90&include_inactive_source=true`,
      { headers, subrequestCounter }
    ),
    canFetchLiqEvents
      ? fetchJson(
          `${PRO_API_BASE}/onchain/networks/solana/pools/${token.topPoolAddress}/liquidity_events`,
          { headers, subrequestCounter }
        )
      : Promise.resolve(null),
  ]);

  let tradersRes = initialTradersRes;
  if (!tradersRes.ok && (tradersRes.status === 400 || tradersRes.status === 422)) {
    tradersRes = await fetchJson(
      `${PRO_API_BASE}/onchain/networks/solana/tokens/${cleanMint}/top_traders?traders=20&sort=realized_pnl_usd_desc&include_address_label=true`,
      { headers, subrequestCounter }
    );
  }

  // If rate-limited mid-burst, degrade cleanly rather than returning partial garbage
  const criticalStatuses = [holdersRes.status, tradersRes.status, holdersChartRes.status, ohlcvRes.status];
  if (criticalStatuses.some((s) => !s || s === 429 || s === 401 || s === 403 || s >= 500)) {
    return fetchPublicOrSnapshotBundle({
      mint: cleanMint,
      subrequestCounter,
      fallbackReason: 'Incomplete Analyst response, switched to public data',
    });
  }

  const topHolders = holdersRes.ok ? parseTopHolders(holdersRes.body, token.priceUsd) : [];
  let topTraders = [];
  if (tradersRes.ok) {
    topTraders = parseTopTraders(tradersRes.body, token.priceUsd);
    if (topTraders.length === 0) {
      flags.push('PRE_2023_BASE_ASSET');
    }
  } else if (tradersRes.status === 404 || tradersRes.status === 400 || isBaseAsset) {
    // Expected on pre-2023 tokens or base assets (SOL/USDC/USDT)
    flags.push('PRE_2023_BASE_ASSET');
  }

  const holdersChart = holdersChartRes.ok ? parseHoldersChart(holdersChartRes.body) : [];
  const ohlcv = ohlcvRes.ok ? parseOhlcvList(ohlcvRes.body, { markInactiveEarly: true }) : [];
  const liquidityEvents = liqRes && liqRes.ok ? parseLiquidityEvents(liqRes.body, token.topPoolDexId) : [];

  if (holdersChart.length < 2) {
    flags.push('SHORT_HISTORY');
  }

  if (token.holderCountCurrent == null && holdersChart.length > 0) {
    token.holderCountCurrent = holdersChart[holdersChart.length - 1].holderCount;
  }

  return {
    token,
    topHolders,
    topTraders,
    holdersChart,
    ohlcv,
    liquidityEvents,
    excludedAccounts: [],
    dataTier: DATA_TIERS.ANALYST,
    tierNote:
      'Live CoinGecko Analyst API (top_holders PnL, top_traders labels, 30-day holders_chart, inactive-pool OHLCV) + Solana Mainnet RPC.',
    flags: Array.from(new Set(flags)),
    fetchedAtUtc,
  };
}

function classifyPedigree({ tokensTraded, realizedUsd, unrealizedUsd, winRatePct }) {
  if (tokensTraded <= 2 && realizedUsd >= 500000) {
    return 'SINGLE-TOKEN SNIPER';
  }
  if (tokensTraded >= 3 && realizedUsd >= 250000 && winRatePct >= 55) {
    return 'SERIAL HARVESTER';
  }
  if (realizedUsd + unrealizedUsd < 0) {
    return 'UNDERWATER TRADER';
  }
  return 'ACTIVE ROTATOR';
}

function classifyWalletPersona({ realizedUsd, unrealizedUsd }) {
  const net = realizedUsd + unrealizedUsd;
  if (net < 0) return 'PAID THE WINNERS';
  if (unrealizedUsd > 0 && unrealizedUsd > 2 * Math.max(realizedUsd, 0)) {
    return 'PAPER MILLIONAIRE';
  }
  if (realizedUsd > 0 && realizedUsd > Math.max(unrealizedUsd, 0)) {
    return 'SERIAL HARVESTER';
  }
  return 'EARLY ACCUMULATOR';
}

export function parseWalletPnlAttributes(payload, wallet) {
  const attrs = payload?.data?.attributes || {};
  const tokenStatsRaw = Array.isArray(attrs.token_stats) ? attrs.token_stats : [];
  const tokenStats = tokenStatsRaw.map((ts) => {
    const boughtTokens = Math.max(0, num(ts.total_buy_token_amount, 0));
    const soldTokens = Math.max(0, num(ts.total_sell_token_amount, 0));
    const avgBuyUsd = num(ts.average_buy_price_usd, 0);
    const avgSellUsd = num(ts.average_sell_price_usd, 0);
    const boughtUsd = num(ts.total_buy_usd, boughtTokens > 0 && avgBuyUsd > 0 ? boughtTokens * avgBuyUsd : 0);
    const soldUsd = num(ts.total_sell_usd, soldTokens > 0 && avgSellUsd > 0 ? soldTokens * avgSellUsd : 0);
    return {
      network: ts.network || 'solana',
      mint: ts.address || '',
      symbol: ts.symbol || 'UNKNOWN',
      name: ts.name || ts.symbol || 'Unknown',
      decimals: Number.isInteger(ts.decimals) ? ts.decimals : null,
      realizedUsd: roundTo(num(ts.realized_pnl_usd, 0), 2),
      unrealizedUsd: roundTo(num(ts.unrealized_pnl_usd, 0), 2),
      avgBuyUsd,
      avgSellUsd,
      boughtTokens,
      soldTokens,
      boughtUsd: roundTo(boughtUsd, 2),
      soldUsd: roundTo(soldUsd, 2),
      buyCount: num(ts.total_buy_count, 0),
      sellCount: num(ts.total_sell_count, 0),
    };
  });

  const realizedUsd = roundTo(num(attrs.total_realized_pnl_usd, 0), 2);
  const unrealizedUsd = roundTo(num(attrs.total_unrealized_pnl_usd, 0), 2);
  const tokensTraded = Math.max(
    Math.round(num(attrs.total_tokens, tokenStats.length)),
    tokenStats.length
  );
  const judged = tokenStats.filter((s) => s.realizedUsd !== 0 || s.unrealizedUsd !== 0);
  const wins = judged.filter((s) => s.realizedUsd + s.unrealizedUsd > 0).length;
  const winRatePct = judged.length > 0 ? roundTo((wins / judged.length) * 100, 1) : realizedUsd > 0 ? 100 : 0;
  const totalBoughtUsd = roundTo(tokenStats.reduce((sum, s) => sum + num(s.boughtUsd, 0), 0), 2);
  const totalSoldUsd = roundTo(tokenStats.reduce((sum, s) => sum + num(s.soldUsd, 0), 0), 2);

  return {
    wallet: attrs.wallet_address || wallet,
    shortWallet: shortAddress(attrs.wallet_address || wallet),
    networks: Array.isArray(attrs.networks) ? attrs.networks : ['solana'],
    realizedUsd,
    unrealizedUsd,
    totalPnlUsd: roundTo(realizedUsd + unrealizedUsd, 2),
    boughtUsd: totalBoughtUsd,
    soldUsd: totalSoldUsd,
    tokensTraded,
    winRatePct,
    tokenStats,
  };
}

/**
 * On-demand Cross-Token Winner Pedigree Check (`/api/pedigree/:wallet`).
 */
export async function fetchWalletPedigree({ wallet, env = {}, subrequestCounter = { count: 0 } }) {
  const cleanWallet = assertValidSolanaAddress(wallet, 'wallet address');
  const fetchedAtUtc = new Date().toISOString();

  if (shouldUseAnalyst(env)) {
    const headers = { 'x-cg-pro-api-key': env.COINGECKO_API_KEY.trim() };
    const res = await fetchJson(
      `${PRO_API_BASE}/onchain/wallets/${cleanWallet}/pnl?networks=solana`,
      { headers, subrequestCounter }
    );
    if (res.ok && res.body) {
      const parsed = parseWalletPnlAttributes(res.body, cleanWallet);
      const classification = classifyPedigree(parsed);
      return {
        ...parsed,
        classification,
        dataTier: DATA_TIERS.ANALYST,
        tierNote: 'Live CoinGecko Analyst cross-token Solana wallet PnL.',
        endpoint: `/onchain/wallets/${cleanWallet}/pnl?networks=solana`,
        fetchedAtUtc,
      };
    }
  }

  // Keyless / fallback: check curated flagship snapshots first
  const snapshotPositions = findFlagshipWallet(cleanWallet);
  if (snapshotPositions) {
    const withPedigree = snapshotPositions.find((p) => p.trader?.pedigree);
    const totalRealized = snapshotPositions.reduce(
      (s, p) => s + num(p.trader?.realizedUsd ?? p.holder?.realizedUsd, 0),
      0
    );
    const totalUnrealized = snapshotPositions.reduce(
      (s, p) => s + num(p.trader?.unrealizedUsd ?? p.holder?.unrealizedUsd, 0),
      0
    );
    const tokensTraded = withPedigree?.trader?.pedigree?.tokensTraded ?? snapshotPositions.length;
    const realizedUsd = roundTo(withPedigree?.trader?.pedigree?.realizedUsd ?? totalRealized, 2);
    const unrealizedUsd = roundTo(withPedigree?.trader?.pedigree?.unrealizedUsd ?? totalUnrealized, 2);
    const winRatePct = withPedigree?.trader?.pedigree?.winRatePct ?? (realizedUsd > 0 ? 100 : 0);
    const classification =
      withPedigree?.trader?.pedigree?.classification ||
      classifyPedigree({ tokensTraded, realizedUsd, unrealizedUsd, winRatePct });

    return {
      wallet: cleanWallet,
      shortWallet: shortAddress(cleanWallet),
      realizedUsd,
      unrealizedUsd,
      totalPnlUsd: roundTo(realizedUsd + unrealizedUsd, 2),
      tokensTraded,
      winRatePct,
      classification,
      dataTier: DATA_TIERS.SNAPSHOT_VERIFIED,
      tierNote:
        'Illustrative wallet activity from the example.',
      endpoint: `/api/pedigree/${cleanWallet}`,
      fetchedAtUtc,
    };
  }

  return {
    wallet: cleanWallet,
    shortWallet: shortAddress(cleanWallet),
    realizedUsd: null,
    unrealizedUsd: null,
    totalPnlUsd: null,
    tokensTraded: null,
    winRatePct: null,
    classification: 'ANALYST_KEY_REQUIRED',
    dataTier: DATA_TIERS.PUBLIC_FALLBACK,
    tierNote: 'Analyst API key required for cross-token lifetime USD PnL.',
    endpoint: `/api/pedigree/${cleanWallet}`,
    fetchedAtUtc,
  };
}

/**
 * Personal Wallet Paystub & "Plot My Wallet" Token Overlay (`/api/wallet/:wallet`).
 */
export async function fetchWalletPaystub({
  wallet,
  mint = null,
  env = {},
  subrequestCounter = { count: 0 },
}) {
  const cleanWallet = assertValidSolanaAddress(wallet, 'wallet address');
  const cleanMint = mint ? assertValidSolanaAddress(mint, 'token mint') : null;
  const fetchedAtUtc = new Date().toISOString();

  if (shouldUseAnalyst(env)) {
    const headers = { 'x-cg-pro-api-key': env.COINGECKO_API_KEY.trim() };
    const [pnlRes, tradesRes] = await Promise.all([
      fetchJson(`${PRO_API_BASE}/onchain/wallets/${cleanWallet}/pnl?networks=solana`, {
        headers,
        subrequestCounter,
      }),
      cleanMint
        ? fetchJson(`${PRO_API_BASE}/onchain/networks/solana/wallets/${cleanWallet}/trades`, {
            headers,
            subrequestCounter,
          })
        : Promise.resolve(null),
    ]);

    if (pnlRes.ok && pnlRes.body) {
      const parsed = parseWalletPnlAttributes(pnlRes.body, cleanWallet);
      const persona = classifyWalletPersona(parsed);
      let tokenOverlay = null;

      if (cleanMint) {
        const stat = parsed.tokenStats.find((s) => s.mint === cleanMint);
        if (stat) {
          tokenOverlay = {
            mint: cleanMint,
            symbol: stat.symbol,
            avgBuyUsd: stat.avgBuyUsd,
            avgSellUsd: stat.avgSellUsd,
            realizedUsd: stat.realizedUsd,
            unrealizedUsd: stat.unrealizedUsd,
            boughtUsd: stat.boughtUsd,
            soldUsd: stat.soldUsd,
            buyCount: stat.buyCount,
            sellCount: stat.sellCount,
            hasPosition: true,
          };
        } else if (tradesRes?.ok && Array.isArray(tradesRes.body?.data)) {
          // Derive mint-specific entry pin from wallet's recent trades if absent from top token_stats
          const matching = tradesRes.body.data.filter((tr) => {
            const a = tr?.attributes || {};
            return a.from_token_address === cleanMint || a.to_token_address === cleanMint;
          });
          if (matching.length > 0) {
            let bTok = 0;
            let bUsd = 0;
            let sTok = 0;
            let sUsd = 0;
            let bCnt = 0;
            let sCnt = 0;
            for (const tr of matching) {
              const a = tr?.attributes || {};
              const vol = Math.max(0, num(a.volume_in_usd, 0));
              if (a.to_token_address === cleanMint) {
                bTok += Math.max(0, num(a.to_token_amount, 0));
                bUsd += vol;
                bCnt += 1;
              } else if (a.from_token_address === cleanMint) {
                sTok += Math.max(0, num(a.from_token_amount, 0));
                sUsd += vol;
                sCnt += 1;
              }
            }
            tokenOverlay = {
              mint: cleanMint,
              symbol: null,
              avgBuyUsd: bTok > 0 ? bUsd / bTok : 0,
              avgSellUsd: sTok > 0 ? sUsd / sTok : 0,
              realizedUsd: 0,
              unrealizedUsd: 0,
              boughtUsd: roundTo(bUsd, 2),
              soldUsd: roundTo(sUsd, 2),
              buyCount: bCnt,
              sellCount: sCnt,
              hasPosition: true,
            };
          }
        }
      }

      return {
        ...parsed,
        persona,
        tokenOverlay,
        dataTier: DATA_TIERS.ANALYST,
        tierNote: 'Live CoinGecko Analyst wallet PnL and Solana trade history.',
        endpoint: `/onchain/wallets/${cleanWallet}/pnl?networks=solana`,
        fetchedAtUtc,
      };
    }
  }

  // Keyless / fallback: check flagship snapshot wallets
  const snapshotPositions = findFlagshipWallet(cleanWallet);
  if (snapshotPositions) {
    const tokenStats = snapshotPositions.map((p) => {
      const t = p.trader;
      const h = p.holder;
      return {
        network: 'solana',
        mint: p.mint,
        symbol: p.symbol,
        name: p.name,
        realizedUsd: roundTo(num(t?.realizedUsd ?? h?.realizedUsd, 0), 2),
        unrealizedUsd: roundTo(num(t?.unrealizedUsd ?? h?.unrealizedUsd, 0), 2),
        avgBuyUsd: num(t?.avgBuyUsd ?? h?.avgBuyUsd, 0),
        avgSellUsd: num(t?.avgSellUsd, 0),
        boughtUsd: roundTo(num(t?.boughtUsd, h ? h.balanceTokens * num(h.avgBuyUsd, 0) : 0), 2),
        soldUsd: roundTo(num(t?.soldUsd, 0), 2),
        buyCount: num(t?.buyCount ?? h?.buyCount, 1),
        sellCount: num(t?.sellCount ?? h?.sellCount, 0),
      };
    });

    const primary = snapshotPositions.find((p) => p.trader?.pedigree)?.trader?.pedigree;
    const realizedUsd = roundTo(
      primary?.realizedUsd ?? tokenStats.reduce((s, x) => s + x.realizedUsd, 0),
      2
    );
    const unrealizedUsd = roundTo(
      primary?.unrealizedUsd ?? tokenStats.reduce((s, x) => s + x.unrealizedUsd, 0),
      2
    );
    const tokensTraded = primary?.tokensTraded ?? tokenStats.length;
    const persona = classifyWalletPersona({ realizedUsd, unrealizedUsd });

    let tokenOverlay = null;
    if (cleanMint) {
      const matched = tokenStats.find((s) => s.mint === cleanMint);
      if (matched) {
        tokenOverlay = {
          mint: cleanMint,
          symbol: matched.symbol,
          avgBuyUsd: matched.avgBuyUsd,
          avgSellUsd: matched.avgSellUsd,
          realizedUsd: matched.realizedUsd,
          unrealizedUsd: matched.unrealizedUsd,
          boughtUsd: matched.boughtUsd,
          soldUsd: matched.soldUsd,
          buyCount: matched.buyCount,
          sellCount: matched.sellCount,
          hasPosition: true,
        };
      }
    }

    return {
      wallet: cleanWallet,
      shortWallet: shortAddress(cleanWallet),
      realizedUsd,
      unrealizedUsd,
      totalPnlUsd: roundTo(realizedUsd + unrealizedUsd, 2),
      tokensTraded,
      winRatePct: primary?.winRatePct ?? (realizedUsd > 0 ? 100 : 0),
      persona,
      tokenStats,
      tokenOverlay,
      dataTier: DATA_TIERS.SNAPSHOT_VERIFIED,
      tierNote:
        'Illustrative wallet balances from the example.',
      endpoint: `/api/wallet/${cleanWallet}`,
      fetchedAtUtc,
    };
  }

  // Honest public fallback structure (W2 enriches with live Solana RPC SOL balance & tx count)
  return {
    wallet: cleanWallet,
    shortWallet: shortAddress(cleanWallet),
    realizedUsd: null,
    unrealizedUsd: null,
    totalPnlUsd: null,
    tokensTraded: null,
    winRatePct: null,
    persona: 'PUBLIC_RPC_PREVIEW',
    tokenStats: [],
    tokenOverlay: cleanMint
      ? {
          mint: cleanMint,
          symbol: null,
          avgBuyUsd: null,
          avgSellUsd: null,
          realizedUsd: null,
          unrealizedUsd: null,
          boughtUsd: null,
          soldUsd: null,
          buyCount: 0,
          sellCount: 0,
          hasPosition: false,
        }
      : null,
    dataTier: DATA_TIERS.PUBLIC_FALLBACK,
    tierNote:
      'Analyst API key required for cross-token lifetime USD PnL and cost-basis pin overlay; live Solana RPC balance and recent transaction history remain available.',
    endpoint: `/api/wallet/${cleanWallet}`,
    fetchedAtUtc,
  };
}
