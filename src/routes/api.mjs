/**
 * WhoGotPaid — Core JSON API Route Handlers
 * Coordinates CoinGecko Analyst/Public client, Forensic Engine, Solana RPC Hygiene & Edge/KV Cache.
 */

import {
  APP_META,
  SOLANA_CONSTANTS,
  BUDGET_LIMITS,
  FLAGSHIP_BY_MINT,
  FLAGSHIP_BY_SYMBOL,
  KNOWN_SOLANA_TICKERS,
  InputValidationError,
  assertValidSolanaAddress,
  isValidSolanaAddress,
  safeDecodeParam,
  computeSha256Hex,
} from '../contracts/dossier-schema.mjs';
import {
  fetchTokenBundle,
  fetchWalletPedigree,
  fetchWalletPaystub,
} from '../clients/coingecko.mjs';
import { assembleDossier } from '../engine/forensics.mjs';
import { listFlagshipSummaries } from '../engine/flagships.mjs';
import {
  getEdgeCachedJson,
  putEdgeCachedJson,
  putKvPublishedSnapshot,
} from '../storage/cache-kv.mjs';
import {
  auditMintOnChain,
  filterHolderAccountsOnChain,
  fetchOnChainReceipts,
  getWalletSolSummary,
} from '../solana/rpc.mjs';
import { base64ToBytes } from '../solana/memo-tx.mjs';
import { validateEvidencePng } from './media.mjs';

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      ...extraHeaders,
    },
  });
}

function resolveBaseUrl(request, env) {
  try {
    const origin = new URL(request.url).origin;
    if (origin && origin !== 'null') return origin;
  } catch {
    // ignore
  }
  return env?.PUBLIC_BASE_URL || APP_META.publicBaseUrl;
}

function resolveMintOrSymbol(raw) {
  const clean = safeDecodeParam(raw).trim();
  if (!clean) {
    throw new InputValidationError('Missing Solana mint address or flagship symbol.');
  }
  const upper = clean.replace(/^\$/, '').toUpperCase();
  const flagship = FLAGSHIP_BY_SYMBOL[upper];
  if (flagship) return flagship.mint;
  if (KNOWN_SOLANA_TICKERS[upper]) return KNOWN_SOLANA_TICKERS[upper];
  return assertValidSolanaAddress(clean, 'mint');
}

function extractCandidateHolderWallets(bundle) {
  const lists = [bundle?.topHolders, bundle?.holders, bundle?.capTable];
  const wallets = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const addr =
        typeof item === 'string'
          ? item
          : item?.wallet || item?.address || item?.owner || item?.attributes?.address || '';
      const clean = String(addr || '').trim();
      if (clean && isValidSolanaAddress(clean) && !seen.has(clean)) {
        seen.add(clean);
        wallets.push(clean);
        if (wallets.length >= 40) return wallets;
      }
    }
  }
  return wallets;
}

function cacheInBackground(ctx, promise) {
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(promise.catch(() => {}));
  } else {
    promise.catch(() => {});
  }
}

export function handleHealth(request, env) {
  const hasAnalystKey = Boolean(
    typeof env?.COINGECKO_API_KEY === 'string' && env.COINGECKO_API_KEY.trim().length > 0
  );
  return jsonResponse(
    {
      ok: true,
      service: 'whogotpaid',
      version: APP_META.version,
      dataTierConfigured: hasAnalystKey ? 'ANALYST' : 'PUBLIC_FALLBACK',
      rpcPrimary: env?.SOLANA_MAINNET_RPC || SOLANA_CONSTANTS.MAINNET_RPCS[0],
      attribution: APP_META.attributionText,
      timestamp: new Date().toISOString(),
    },
    200,
    { 'Cache-Control': 'no-store' }
  );
}

export function handleFlagships() {
  return jsonResponse(
    {
      flagships: listFlagshipSummaries(),
      attribution: APP_META.attributionText,
    },
    200,
    { 'Cache-Control': 'public, max-age=300' }
  );
}

export async function handleDossier(request, env, ctx, rawMintOrSymbol) {
  const mint = resolveMintOrSymbol(rawMintOrSymbol);
  const url = new URL(request.url);
  const bypassCache = url.searchParams.get('fresh') === '1' || url.searchParams.get('refresh') === '1';

  if (!bypassCache) {
    const cached = await getEdgeCachedJson(request);
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set('X-WGP-Cache', 'HIT');
      return new Response(cached.body, { status: cached.status, headers });
    }
  }

  const subrequestCounter = { count: 0 };

  const [bundle, mintAudit, receiptsData] = await Promise.all([
    fetchTokenBundle({ mint, env, subrequestCounter }).catch(error => ({ error })),
    auditMintOnChain({ mint, env, subrequestCounter }).catch((err) => ({
      slot: null,
      rpcUrl: null,
      exists: false,
      program: 'unknown',
      isToken2022: false,
      supplyRaw: null,
      supplyUi: null,
      decimals: null,
      mintAuthority: null,
      freezeAuthority: null,
      extensions: [],
      finePrintBadges: [],
      error: 'Solana RPC audit unavailable',
    })),
    fetchOnChainReceipts({ mint, env, subrequestCounter }).catch(() => ({
      referenceKey: null,
      rpcUrl: null,
      receipts: [],
    })),
  ]);

  if (bundle.error) {
    if (mintAudit.exists && mintAudit.owner === '11111111111111111111111111111111') {
      return jsonResponse({ code: 'WALLET_ACCOUNT', error: 'This address is a wallet.' }, 422);
    }
    throw bundle.error;
  }
  const candidateWallets = bundle.dataTier === 'SNAPSHOT_VERIFIED' ? [] : extractCandidateHolderWallets(bundle);
  const holderFilter =
    candidateWallets.length > 0
      ? await filterHolderAccountsOnChain({
          wallets: candidateWallets,
          env,
          subrequestCounter,
        }).catch(() => ({ slot: null, accountTypes: {}, excludedAccounts: [] }))
      : { slot: null, accountTypes: {}, excludedAccounts: [] };

  const holderSupplyByWallet = new Map();
  if (Array.isArray(bundle?.topHolders)) {
    for (const h of bundle.topHolders) {
      const addr = String(h?.wallet || h?.address || '').trim();
      if (addr) holderSupplyByWallet.set(addr, Number(h?.supplyPct ?? h?.percentage ?? 0) || 0);
    }
  }

  const enrichedExcluded = (Array.isArray(holderFilter.excludedAccounts)
    ? holderFilter.excludedAccounts
    : []
  ).map((ex) => ({
    ...ex,
    supplyPct: ex.supplyPct ?? holderSupplyByWallet.get(ex.wallet) ?? 0,
  }));

  const enrichedBundle =
    bundle && Array.isArray(bundle.topHolders)
      ? {
          ...bundle,
          topHolders: bundle.topHolders.map((h) => {
            const addr = String(h?.wallet || h?.address || '').trim();
            const detected = addr ? holderFilter.accountTypes?.[addr] : null;
            return detected ? { ...h, accountType: detected } : h;
          }),
        }
      : bundle;

  const solanaAudit = {
    ...mintAudit,
    slot: mintAudit.slot ?? holderFilter.slot ?? null,
    referenceKey: receiptsData.referenceKey || null,
    onChainReceipts: Array.isArray(receiptsData.receipts) ? receiptsData.receipts : [],
    accountTypes: holderFilter.accountTypes || {},
    excludedAccounts: enrichedExcluded,
  };

  const dossier = await assembleDossier({
    mint,
    bundle: enrichedBundle,
    solanaAudit,
    subrequests: subrequestCounter.count,
    kvWrites: 0,
  });

  // A complete historical analysis can outlive a quote. Never cache an outage as a report.
  const ttl = dossier.liveMarket ? 60 : dossier.marketLive ? BUDGET_LIMITS.EDGE_CACHE_TTL_SECONDS : 0;
  const response = jsonResponse(dossier, 200, {
    'Cache-Control': ttl && !bypassCache ? `public, max-age=30, s-maxage=${ttl}` : 'no-store',
    'X-WGP-Cache': 'MISS',
  });
  if (!bypassCache && ttl) {
    cacheInBackground(ctx, putEdgeCachedJson(request, response.clone(), ttl));
  }
  return response;
}

export async function handlePedigree(request, env, ctx, rawWallet) {
  const wallet = assertValidSolanaAddress(safeDecodeParam(rawWallet), 'wallet');
  const url = new URL(request.url);
  const bypassCache = url.searchParams.get('fresh') === '1' || url.searchParams.get('refresh') === '1';

  if (!bypassCache) {
    const cached = await getEdgeCachedJson(request);
    if (cached) return cached;
  }

  const subrequestCounter = { count: 0 };
  const pedigree = await fetchWalletPedigree({ wallet, env, subrequestCounter });

  const response = jsonResponse(
    {
      ...pedigree,
      wallet,
      subrequests: subrequestCounter.count,
      attribution: APP_META.attributionText,
    },
    200,
    { 'Cache-Control': `public, max-age=120, s-maxage=${BUDGET_LIMITS.EDGE_CACHE_TTL_SECONDS}` }
  );

  if (!bypassCache) {
    cacheInBackground(
      ctx,
      putEdgeCachedJson(request, response.clone(), BUDGET_LIMITS.EDGE_CACHE_TTL_SECONDS)
    );
  }
  return response;
}

export async function handleWallet(request, env, rawWallet) {
  const wallet = assertValidSolanaAddress(safeDecodeParam(rawWallet), 'wallet');
  const url = new URL(request.url);
  const rawMint = url.searchParams.get('mint');
  const mint = rawMint ? resolveMintOrSymbol(rawMint) : null;

  const subrequestCounter = { count: 0 };
  const [paystub, solanaSummary] = await Promise.all([
    fetchWalletPaystub({ wallet, mint, env, subrequestCounter }),
    getWalletSolSummary({ wallet, env, subrequestCounter }).catch(() => ({
      wallet,
      slot: null,
      lamports: null,
      solBalance: null,
      accountType: 'EOA',
      recentTxCount: null,
      latestSignature: null,
      latestBlockTime: null,
    })),
  ]);

  return jsonResponse(
    {
      ...paystub,
      wallet,
      mint: mint || paystub?.mint || null,
      solBalance: solanaSummary.solBalance,
      lamports: solanaSummary.lamports,
      recentTxCount: solanaSummary.recentTxCount,
      solanaSummary,
      subrequests: subrequestCounter.count,
      attribution: APP_META.attributionText,
    },
    200,
    { 'Cache-Control': 'public, max-age=120' }
  );
}

export async function handlePublish(request, env) {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' }, 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    throw new InputValidationError('Invalid JSON request body.');
  }

  const mint = resolveMintOrSymbol(body?.mint);
  const rawPng = typeof body?.pngBase64 === 'string' ? body.pngBase64.trim() : '';
  if (!rawPng) {
    throw new InputValidationError('Missing required field: pngBase64.', 'INVALID_PNG', 400);
  }

  const cleanBase64 = rawPng.replace(/^data:image\/png;base64,/i, '').trim();
  const pngBytes = base64ToBytes(cleanBase64);
  validateEvidencePng(pngBytes);

  const dossierSummary =
    body?.dossierSummary && typeof body.dossierSummary === 'object' ? body.dossierSummary : {};
  const rawSymbol =
    dossierSummary.symbol ||
    dossierSummary.token?.symbol ||
    FLAGSHIP_BY_MINT[mint]?.symbol ||
    mint.slice(0, 6);
  const symbolSlug =
    String(rawSymbol)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 12) || 'token';

  // Bind deduplication to the entire submitted image, not just the PNG header.
  const hashSeed = `${mint}:${String(dossierSummary.digestSha256 || '')}:${cleanBase64}`;
  const sha8 = (await computeSha256Hex(hashSeed)).slice(0, 8);
  const slug = `${symbolSlug}-${sha8}`;

  const stored = await putKvPublishedSnapshot(env, {
    slug,
    dossierSummary: { ...dossierSummary, mint, slug },
    pngBase64: cleanBase64,
    mint,
  });

  if (stored?.blocked) {
    return jsonResponse(
      {
        error: 'Daily KV publish budget reached. Permalink publishing resets at UTC midnight.',
        code: stored.reason || 'DAILY_KV_WRITE_BUDGET_REACHED',
      },
      429
    );
  }

  const baseUrl = resolveBaseUrl(request, env);
  const deduped = Boolean(stored?.deduplicated ?? stored?.deduped);
  return jsonResponse({
    slug,
    permalinkUrl: `${baseUrl}/r/${slug}`,
    ogImageUrl: `${baseUrl}/og/${slug}.png`,
    deduped,
    kvWrites: Number(stored?.kvWrites ?? (deduped ? 0 : 1)),
  });
}
