/**
 * WhoGotPaid — CoinGecko Analyst v3 & GeckoTerminal Public v2 Client
 * Auto-promotes to CoinGecko Analyst (`pro-api.coingecko.com/api/v3`) when `env.COINGECKO_API_KEY`
 * is present and `env.COINGECKO_TIER !== 'public'`. Falls back cleanly to GeckoTerminal Public API
 * + curated flagship snapshots on keyless runtimes or 429/5xx without leaking keys or fabricating PnL.
 */

import {
  DATA_TIERS,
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
    return { ok: res.ok, status, body };
  } catch (err) {
    return { ok: false, status: 0, body: null, error: err?.message || 'FETCH_ERROR' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function parseTokenAndTopPool(payload, fallbackMint) {
  const attrs = payload?.data?.attributes || {};
  const included = Array.isArray(payload?.included) ? payload.included : [];
  const pools = included.filter((item) => item?.type === 'pool');

  // Prefer the first pool in included (GeckoTerminal orders top_pools by liquidity/volume)
  const topPool = pools[0] || null;
  const poolAttrs = topPool?.attributes || {};
  const dexId = topPool?.relationships?.dex?.data?.id || null;

  const priceUsd = num(attrs.price_usd ?? poolAttrs.base_token_price_usd ?? poolAttrs.token_price_usd, 0);
  const fdvUsd = num(attrs.fdv_usd ?? poolAttrs.fdv_usd, 0);
  const marketCapUsd = num(attrs.market_cap_usd ?? poolAttrs.market_cap_usd, 0);
  const volume24hUsd = num(attrs.volume_usd?.h24 ?? poolAttrs.volume_usd?.h24, 0);
  const priceChange24hPct = num(poolAttrs.price_change_percentage?.h24, 0);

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

/**
 * Derives honest short-window preview trader flows from up to 300 live GeckoTerminal trades.
 * Never fabricates lifetime PnL: realizedUsd is only computed on matched round-trip volume
 * within the 300-trade window.
 */
function derivePreviewTradersFromTrades(tradesPayload, mint, currentPriceUsd) {
  const items = Array.isArray(tradesPayload?.data) ? tradesPayload.data : [];
  const byWallet = new Map();

  for (const item of items) {
    const a = item?.attributes || {};
    const wallet = String(a.tx_from_address || '').trim();
    if (!wallet) continue;
    const kind = String(a.kind || '').toLowerCase();
    const volUsd = Math.max(0, num(a.volume_in_usd, 0));
    if (volUsd <= 0) continue;

    let entry = byWallet.get(wallet);
    if (!entry) {
      entry = {
        wallet,
        shortWallet: shortAddress(wallet),
        label: null,
        boughtTokens: 0,
        soldTokens: 0,
        boughtUsd: 0,
        soldUsd: 0,
        buyCount: 0,
        sellCount: 0,
      };
      byWallet.set(wallet, entry);
    }

    const fromAddr = String(a.from_token_address || '');
    const toAddr = String(a.to_token_address || '');
    const fromAmt = Math.max(0, num(a.from_token_amount, 0));
    const toAmt = Math.max(0, num(a.to_token_amount, 0));

    if (kind === 'buy' || toAddr === mint) {
      const tokAmt = toAddr === mint ? toAmt : currentPriceUsd > 0 ? volUsd / currentPriceUsd : 0;
      entry.boughtTokens += tokAmt;
      entry.boughtUsd += volUsd;
      entry.buyCount += 1;
    } else if (kind === 'sell' || fromAddr === mint) {
      const tokAmt = fromAddr === mint ? fromAmt : currentPriceUsd > 0 ? volUsd / currentPriceUsd : 0;
      entry.soldTokens += tokAmt;
      entry.soldUsd += volUsd;
      entry.sellCount += 1;
    }
  }

  return Array.from(byWallet.values())
    .map((e) => {
      const avgBuyUsd = e.boughtTokens > 0 ? e.boughtUsd / e.boughtTokens : 0;
      const avgSellUsd = e.soldTokens > 0 ? e.soldUsd / e.soldTokens : 0;
      // Only calculate matched intra-window realized profit (never fabricate lifetime cost basis)
      const matchedTokens = Math.min(e.boughtTokens, e.soldTokens);
      const realizedUsd =
        matchedTokens > 0 && avgBuyUsd > 0 && avgSellUsd > 0
          ? matchedTokens * (avgSellUsd - avgBuyUsd)
          : 0;
      const netRemainingTokens = Math.max(0, e.boughtTokens - e.soldTokens);
      const unrealizedUsd =
        netRemainingTokens > 0 && avgBuyUsd > 0 && currentPriceUsd > 0
          ? netRemainingTokens * (currentPriceUsd - avgBuyUsd)
          : 0;

      return {
        wallet: e.wallet,
        shortWallet: e.shortWallet,
        label: null,
        boughtTokens: e.boughtTokens,
        soldTokens: e.soldTokens,
        boughtUsd: roundTo(e.boughtUsd, 2),
        soldUsd: roundTo(e.soldUsd, 2),
        realizedUsd: roundTo(realizedUsd, 2),
        unrealizedUsd: roundTo(unrealizedUsd, 2),
        avgBuyUsd,
        avgSellUsd,
        remainingTokens: netRemainingTokens,
        remainingUsd: roundTo(netRemainingTokens * currentPriceUsd, 2),
        buyCount: e.buyCount,
        sellCount: e.sellCount,
      };
    })
    .sort((a, b) => b.boughtUsd + b.soldUsd - (a.boughtUsd + a.soldUsd))
    .slice(0, 20);
}

/**
 * Overlays live GeckoTerminal market data & OHLCV onto a curated flagship snapshot.
 */
function overlayLiveMarketOntoFlagship(snapshot, liveToken, liveOhlcv) {
  const token = {
    ...snapshot.token,
    ...(liveToken?.priceUsd > 0 ? { priceUsd: liveToken.priceUsd } : {}),
    ...(liveToken?.fdvUsd > 0 ? { fdvUsd: liveToken.fdvUsd } : {}),
    ...(liveToken?.marketCapUsd > 0 ? { marketCapUsd: liveToken.marketCapUsd } : {}),
    ...(liveToken?.volume24hUsd > 0 ? { volume24hUsd: liveToken.volume24hUsd } : {}),
    ...(liveToken?.priceChange24hPct ? { priceChange24hPct: liveToken.priceChange24hPct } : {}),
    ...(liveToken?.topPoolAddress ? { topPoolAddress: liveToken.topPoolAddress } : {}),
    ...(liveToken?.topPoolDexId ? { topPoolDexId: liveToken.topPoolDexId } : {}),
    ...(liveToken?.imageUrl ? { imageUrl: liveToken.imageUrl } : {}),
  };

  let ohlcv = snapshot.ohlcv;
  let holdersChart = snapshot.holdersChart;

  if (Array.isArray(liveOhlcv) && liveOhlcv.length >= 2) {
    ohlcv = liveOhlcv;
    // Align snapshot 30-day holder trajectory onto the exact live OHLCV dates
    const srcH = snapshot.holdersChart;
    if (srcH.length >= 2) {
      holdersChart = liveOhlcv.map((c, idx) => {
        const mappedIdx = Math.min(
          srcH.length - 1,
          Math.round((idx / Math.max(liveOhlcv.length - 1, 1)) * (srcH.length - 1))
        );
        return {
          timestamp: c.timestamp,
          date: c.date,
          holderCount: srcH[mappedIdx].holderCount,
        };
      });
    }
  }

  // Revalue holder balances at live spot price while keeping verified cost basis & realized PnL
  const topHolders = snapshot.topHolders.map((h) => ({
    ...h,
    valueUsd: h.balanceTokens * token.priceUsd,
    unrealizedUsd:
      h.avgBuyUsd != null ? h.balanceTokens * (token.priceUsd - h.avgBuyUsd) : h.unrealizedUsd,
  }));

  const flags = Array.from(new Set([...(snapshot.flags || []), 'SNAPSHOT_BACKED']));

  return {
    token,
    topHolders,
    topTraders: snapshot.topTraders,
    holdersChart,
    ohlcv,
    liquidityEvents: snapshot.liquidityEvents || [],
    excludedAccounts: snapshot.excludedAccounts || [],
    dataTier: DATA_TIERS.SNAPSHOT_VERIFIED,
    tierNote:
      'Live GeckoTerminal spot market data and 30-day OHLCV overlaid onto a pre-verified CoinGecko Analyst forensic snapshot (Analyst API key not active in this runtime).',
    flags,
    fetchedAtUtc: new Date().toISOString(),
  };
}

async function fetchPublicOrSnapshotBundle({ mint, subrequestCounter, fallbackReason = null }) {
  const fetchedAtUtc = new Date().toISOString();
  const flagshipSnap = getFlagshipSnapshot(mint);

  // 1. Live token + top_pools from GeckoTerminal Public API
  const tokenRes = await fetchJson(
    `${GECKO_PUBLIC_BASE}/networks/solana/tokens/${mint}?include=top_pools`,
    { subrequestCounter }
  );

  const liveToken = tokenRes.ok && tokenRes.body ? parseTokenAndTopPool(tokenRes.body, mint) : null;
  const topPool = liveToken?.topPoolAddress || flagshipSnap?.token?.topPoolAddress || null;

  // 2 & 3. Fetch 30-day OHLCV and (for non-flagships) 300 recent trades in parallel
  let liveOhlcv = [];
  let tradesBody = null;

  if (topPool) {
    const requests = [
      fetchJson(`${GECKO_PUBLIC_BASE}/networks/solana/pools/${topPool}/ohlcv/day?limit=30`, {
        subrequestCounter,
      }),
    ];
    if (!flagshipSnap) {
      requests.push(
        fetchJson(`${GECKO_PUBLIC_BASE}/networks/solana/pools/${topPool}/trades`, {
          subrequestCounter,
        })
      );
    }
    const [ohlcvRes, tradesRes] = await Promise.all(requests);
    if (ohlcvRes?.ok && ohlcvRes.body) {
      liveOhlcv = parseOhlcvList(ohlcvRes.body);
    }
    if (tradesRes?.ok && tradesRes.body) {
      tradesBody = tradesRes.body;
    }
  }

  // Flagship curated snapshot with live market overlay
  if (flagshipSnap) {
    const overlaid = overlayLiveMarketOntoFlagship(flagshipSnap, liveToken, liveOhlcv);
    if (fallbackReason) {
      overlaid.tierNote = `${overlaid.tierNote} (${fallbackReason})`;
    }
    return overlaid;
  }

  // Arbitrary non-flagship token in public keyless mode
  const token = liveToken || {
    symbol: 'UNKNOWN',
    name: 'Unknown Solana Token',
    mint,
    priceUsd: 0,
    fdvUsd: 0,
    marketCapUsd: 0,
    volume24hUsd: 0,
    priceChange24hPct: 0,
    topPoolAddress: null,
    topPoolDexId: null,
    imageUrl: null,
    holderCountCurrent: null,
  };

  const previewTraders = tradesBody
    ? derivePreviewTradersFromTrades(tradesBody, mint, token.priceUsd)
    : [];

  const flags = ['RECENT_300_PREVIEW', 'SHORT_HISTORY'];
  if (SOLANA_CONSTANTS.BASE_ASSET_MINTS.includes(mint)) {
    flags.push('PRE_2023_BASE_ASSET');
  }

  return {
    token,
    topHolders: [],
    topTraders: previewTraders,
    holdersChart: [],
    ohlcv: liveOhlcv,
    liquidityEvents: [],
    excludedAccounts: [],
    dataTier: DATA_TIERS.PUBLIC_FALLBACK,
    tierNote:
      (fallbackReason ? `${fallbackReason} — ` : '') +
      'Public keyless mode: live GeckoTerminal price, 30-day OHLCV, and 300-trade flow preview (no fabricated lifetime PnL). Configure COINGECKO_API_KEY for Analyst lifetime PnL, 30-day holder waves, and top-40 cost basis.',
    flags,
    fetchedAtUtc,
  };
}

/**
 * Fetches full forensic token bundle via CoinGecko Analyst API (<=6 fetches)
 * or falls back cleanly to GeckoTerminal Public API / Flagship Snapshot overlay.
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
  const criticalStatuses = [holdersRes.status, holdersChartRes.status, ohlcvRes.status];
  if (criticalStatuses.some((s) => s === 429 || s === 401 || s === 403)) {
    return fetchPublicOrSnapshotBundle({
      mint: cleanMint,
      subrequestCounter,
      fallbackReason: 'Analyst API rate-limited during bundle fetch; degraded safely to public tier',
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
        'Pre-verified flagship snapshot pedigree (Analyst API key not active in this runtime).',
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
        'Pre-verified flagship snapshot wallet paystub (Analyst API key not active in this runtime).',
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
