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
  InputValidationError,
  assertValidSolanaAddress,
  isValidSolanaAddress,
  safeDecodeParam,
  shortAddress,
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

async function resolveActionContext(request, env, mint, flagship) {
  // A URL can select a mint, but it cannot supply a verdict or signer's evidence.
  const snapshot = await loadComputedDossierSafe(request, env, mint);
  const example = snapshot?.dataTier === 'SNAPSHOT_VERIFIED';
  const scored = snapshot?.mint === mint && snapshot?.scoreAvailable === true && snapshot?.metrics?.hds != null;
  const symbol = snapshot?.token?.symbol || flagship?.symbol ||
    Object.keys(KNOWN_SOLANA_TICKERS).find(k => KNOWN_SOLANA_TICKERS[k] === mint) || shortAddress(mint, 4, 4);
  return {
    symbol: String(symbol).replace(/^\$/, '').slice(0, 16),
    scored,
    example,
    verdictCode: scored ? (example ? 'EXAMPLE_' : '') + snapshot.verdict.code : 'MARKET_PREVIEW',
    verdictLabel: scored ? (example ? 'Illustrative example · ' : '') + snapshot.verdict.label : 'Market preview',
    hds: scored ? snapshot.metrics.hds : null,
    corPct: scored ? toPercent(snapshot.metrics.cor) : null,
    hmoPct: scored ? toPercent(snapshot.metrics.hmo) : null,
    slot: snapshot?.solanaAudit?.slot || null,
    sha12: String(snapshot?.digestSha256 || '').slice(0, 12),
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
    const ctx = await resolveActionContext(request, env, mint, flagship);

    if (request.method === 'GET') {
      const description = (ctx.scored
        ? `${ctx.verdictLabel} (HDS ${Math.round(ctx.hds)}/100 · COR ${Math.round(ctx.corPct)}% · HMO ${Math.round(ctx.hmoPct)}%). `
        : 'Market preview only. No wallet score is available. ') +
        `Create a Solana memo or a counter-claim. ${APP_META.attributionText}.`;
      return actionJson({
        type: 'action',
        icon: `${baseUrl}/og/static-fallback.png`,
        title: `WhoGotPaid: $${ctx.symbol} ${ctx.example ? 'Example ' : ''}Receipt`,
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
      if (!['stamp', 'counter'].includes(mode)) return actionJson({ error: 'Invalid memo mode.' }, 400);
      const expected = url.searchParams.get('sha');
      if (expected && expected !== ctx.sha12) {
        return actionJson({ error: 'This report changed. Refresh it before preparing a receipt.' }, 409);
      }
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
      } else if (!ctx.scored) {
        memoText = `WGP1|${mint.slice(0, 8)}|MARKET_PREVIEW|SLOT:${effectiveSlot}`;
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
            ? `Unsigned counter-claim prepared for $${ctx.symbol} on Solana (SPL Memo v2, 0 SOL protocol fee).`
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
