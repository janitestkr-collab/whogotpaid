/**
 * WhoGotPaid — Solana Actions v2.1.3 Blink Endpoints
 * Implements GET /actions.json and OPTIONS/GET/POST /api/actions/stamp/:mint
 */

import {
  APP_META,
  SOLANA_CONSTANTS,
  FLAGSHIP_BY_MINT,
  FLAGSHIP_BY_SYMBOL,
  KNOWN_SOLANA_TICKERS,
  VERDICTS,
  InputValidationError,
  assertValidSolanaAddress,
  isValidSolanaAddress,
  safeDecodeParam,
  shortAddress,
  computeSha256Hex,
} from '../contracts/dossier-schema.mjs';
import {
  formatFactStampMemo,
  formatCounterClaimMemo,
  buildUnsignedFactStampTx,
} from '../solana/memo-tx.mjs';
import { deriveReferenceKey, getLatestBlockhash } from '../solana/rpc.mjs';

export const ACTIONS_CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids',
  'Access-Control-Expose-Headers': 'X-Action-Version, X-Blockchain-Ids',
  'X-Action-Version': SOLANA_CONSTANTS.ACTION_VERSION,
  'X-Blockchain-Ids': SOLANA_CONSTANTS.CAIP2_MAINNET,
});

function actionJson(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...ACTIONS_CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

async function loadComputedDossierSafe(request, env, mint) {
  // 1. Check Edge Cache for live /api/dossier/<mint> first (0 subrequests)
  try {
    const cacheMod = await import('../storage/cache-kv.mjs');
    if (typeof cacheMod.getEdgeCachedJson === 'function' && request?.url) {
      const origin = new URL(request.url).origin;
      const hit = await cacheMod.getEdgeCachedJson(`${origin}/api/dossier/${mint}`);
      if (hit) {
        return await hit.json();
      }
    }
  } catch {
    // ignore cache miss
  }

  // 2. If Analyst API key is configured, fetch live bundle and compute real metrics
  try {
    const hasKey = typeof env?.COINGECKO_API_KEY === 'string' && env.COINGECKO_API_KEY.trim().length > 0;
    if (hasKey) {
      const [{ fetchTokenBundle }, { assembleDossier }] = await Promise.all([
        import('../clients/coingecko.mjs'),
        import('../engine/forensics.mjs'),
      ]);
      const bundle = await fetchTokenBundle({ mint, env, subrequestCounter: { count: 0 } });
      return await assembleDossier({ mint, bundle, subrequests: 0, kvWrites: 0 });
    }
  } catch {
    // fall through to computed snapshot
  }

  // 3. Fallback: compute deterministic metrics from flagship snapshot (never return uncomputed 0/100!)
  try {
    const [flagMod, forMod] = await Promise.all([
      import('../engine/flagships.mjs'),
      import('../engine/forensics.mjs'),
    ]);
    const snap = typeof flagMod.getFlagshipSnapshot === 'function' ? flagMod.getFlagshipSnapshot(mint) : null;
    if (snap && typeof forMod.assembleDossier === 'function') {
      return await forMod.assembleDossier({
        mint,
        bundle: { ...snap, dataTier: 'SNAPSHOT_VERIFIED', fetchedAtUtc: snap.snapshotCapturedAtUtc },
      });
    }
    return snap;
  } catch {
    return null;
  }
}

function resolveMintParam(rawMintOrSymbol) {
  const clean = safeDecodeParam(rawMintOrSymbol).trim();
  if (!clean) {
    throw new InputValidationError('Missing Solana mint or flagship symbol.');
  }
  const upper = clean.replace(/^\$/, '').toUpperCase();
  const bySymbol = FLAGSHIP_BY_SYMBOL[upper];
  if (bySymbol) return { mint: bySymbol.mint, flagship: bySymbol };
  if (KNOWN_SOLANA_TICKERS[upper]) {
    const mint = KNOWN_SOLANA_TICKERS[upper];
    return { mint, flagship: FLAGSHIP_BY_MINT[mint] || null };
  }
  if (isValidSolanaAddress(clean)) {
    return { mint: clean, flagship: FLAGSHIP_BY_MINT[clean] || null };
  }
  throw new InputValidationError(
    `Invalid Solana mint or flagship symbol: "${clean.slice(0, 48)}".`
  );
}

function toPercent(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return n >= 0 && n <= 1 ? n * 100 : n;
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

async function resolveActionContext(request, env, mint, flagship, url) {
  const snapshot = await loadComputedDossierSafe(request, env, mint);
  const symbol =
    url.searchParams.get('symbol') ||
    snapshot?.token?.symbol ||
    flagship?.symbol ||
    shortAddress(mint, 4, 4);

  const rawVerdict = url.searchParams.get('verdict') || snapshot?.verdict?.code || '';
  const verdictMeta = VERDICTS[rawVerdict] || snapshot?.verdict || null;
  const verdictCode = verdictMeta?.code || (rawVerdict ? String(rawVerdict).toUpperCase() : 'LIVE_AUDIT');
  const verdictLabel = verdictMeta?.label || verdictCode.replace(/_/g, ' ');

  const hdsParam = url.searchParams.get('hds');
  const corParam = url.searchParams.get('cor');
  const hmoParam = url.searchParams.get('hmo');

  const hds = hdsParam != null ? Number(hdsParam) : Number(snapshot?.metrics?.hds ?? snapshot?.verdict?.hds ?? 0);
  const corPct = corParam != null ? toPercent(corParam, 0) : toPercent(snapshot?.metrics?.cor, 0);
  const hmoPct = hmoParam != null ? toPercent(hmoParam, 0) : toPercent(snapshot?.metrics?.hmo, 0);
  const slot = Number(url.searchParams.get('slot') || snapshot?.solanaAudit?.slot || 0) || 0;

  let sha12 = String(url.searchParams.get('sha') || snapshot?.digestSha256 || '')
    .replace(/[^a-fA-F0-9]/g, '')
    .slice(0, 12);
  if (!sha12) {
    const fallbackHash = await computeSha256Hex(`${mint}:${verdictCode}:${Math.round(hds)}:${slot}`);
    sha12 = fallbackHash.slice(0, 12);
  }

  return {
    symbol: String(symbol).replace(/^\$/, '').slice(0, 16),
    verdictCode,
    verdictLabel,
    hds: Number.isFinite(hds) ? hds : 0,
    corPct: Number.isFinite(corPct) ? corPct : 0,
    hmoPct: Number.isFinite(hmoPct) ? hmoPct : 0,
    slot,
    sha12,
  };
}

export function handleActionsJson(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: ACTIONS_CORS_HEADERS });
  }
  if (request.method !== 'GET') {
    return actionJson({ error: 'Method not allowed' }, 405);
  }
  return actionJson(
    {
      rules: [
        { pathPattern: '/api/actions/stamp/*', apiPath: '/api/actions/stamp/*' },
        { pathPattern: '/r/*', apiPath: '/api/actions/stamp/*' },
      ],
    },
    200,
    { 'Cache-Control': 'public, max-age=3600' }
  );
}

export async function handleStampAction(request, env, rawMintOrSymbol) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: ACTIONS_CORS_HEADERS });
  }

  try {
    const url = new URL(request.url);
    const baseUrl = resolveBaseUrl(request, env);
    const { mint, flagship } = resolveMintParam(rawMintOrSymbol);
    const ctx = await resolveActionContext(request, env, mint, flagship, url);

    if (request.method === 'GET') {
      const description =
        `Verdict: ${ctx.verdictLabel} (HDS ${Math.round(ctx.hds)}/100 · COR ${Math.round(ctx.corPct)}% · HMO ${Math.round(ctx.hmoPct)}%). ` +
        `Stamp a verifiable SPL Memo proof or file a signed counter-claim on Solana. ${APP_META.attributionText}.`;

      return actionJson({
        type: 'action',
        icon: `${baseUrl}/og/static-fallback.png`,
        title: `WhoGotPaid: $${ctx.symbol} Forensic Receipt`,
        description,
        label: 'Stamp Receipt',
        links: {
          actions: [
            {
              type: 'transaction',
              label: 'Stamp Forensic Receipt',
              href: `/api/actions/stamp/${mint}?mode=stamp`,
            },
            {
              type: 'transaction',
              label: 'File Signed Counter-Claim',
              href: `/api/actions/stamp/${mint}?mode=counter&note={note}`,
              parameters: [
                {
                  name: 'note',
                  label: 'Counter-claim note (max 80 chars)',
                  required: true,
                },
              ],
            },
          ],
        },
      });
    }

    if (request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return actionJson({ error: 'Invalid JSON request body.' }, 400);
      }

      const account = assertValidSolanaAddress(body?.account, 'account');
      const mode = (url.searchParams.get('mode') || 'stamp').toLowerCase();
      const rawNote = url.searchParams.get('note') ?? body?.data?.note ?? '';

      const [bh, referenceKey] = await Promise.all([
        getLatestBlockhash({ env }),
        deriveReferenceKey(mint),
      ]);

      const effectiveSlot = ctx.slot || bh.slot || 0;
      let memoText;
      if (mode === 'counter') {
        const trimmedNote = String(rawNote || '').trim();
        if (!trimmedNote) {
          return actionJson({ error: 'Counter-claim note is required.' }, 400);
        }
        memoText = formatCounterClaimMemo({ mint, note: trimmedNote, slot: effectiveSlot });
      } else {
        memoText = formatFactStampMemo({
          mint,
          verdictCode: ctx.verdictCode,
          hds: ctx.hds,
          corPct: ctx.corPct,
          hmoPct: ctx.hmoPct,
          slot: effectiveSlot,
          sha12: ctx.sha12,
        });
      }

      const tx = buildUnsignedFactStampTx({
        payerPublicKey: account,
        referencePublicKey: referenceKey,
        memoText,
        recentBlockhash: bh.blockhash,
      });

      return actionJson({
        type: 'transaction',
        transaction: tx.unsignedTxBase64,
        message:
          mode === 'counter'
            ? `Signed counter-claim prepared for $${ctx.symbol} on Solana (SPL Memo v2, 0 SOL protocol fee).`
            : `Forensic receipt prepared for $${ctx.symbol} [${ctx.verdictLabel}] on Solana (SPL Memo v2, 0 SOL protocol fee).`,
      });
    }

    return actionJson({ error: 'Method not allowed' }, 405);
  } catch (err) {
    if (err instanceof InputValidationError) {
      return actionJson({ error: err.message, code: err.code }, err.status || 400);
    }
    return actionJson({ error: 'Failed to prepare Solana Action transaction.' }, 500);
  }
}
