/**
 * WhoGotPaid — Evidence PNG Validation, Dynamic OG Permalinks, Embeds & Zero-WASM SVG Widgets
 */

import {
  APP_META,
  BUDGET_LIMITS,
  FLAGSHIP_BY_MINT,
  FLAGSHIP_BY_SYMBOL,
  KNOWN_SOLANA_TICKERS,
  VERDICTS,
  InputValidationError,
  isValidSolanaAddress,
  safeDecodeParam,
  shortAddress,
} from '../contracts/dossier-schema.mjs';
import { base64ToBytes } from '../solana/memo-tx.mjs';

const PNG_MAGIC = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IHDR_TYPE = Uint8Array.from([0x49, 0x48, 0x44, 0x52]); // 'IHDR'

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function percent(value, scale = 1) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  return Math.round(Math.max(0, Math.min(100, Number(value) * scale)) * 100) / 100;
}

function mediaTitle(info) {
  const status = info.hds == null ? 'Market preview' : `${info.verdict.label} (HDS ${info.hds}/100)`;
  return `WhoGotPaid — $${info.symbol} · ${info.sourceLabel} · ${status}`;
}

function mediaDescription(info) {
  const metrics = info.corPct == null || info.hmoPct == null ? '' : ` COR ${info.corPct}% · HMO ${info.hmoPct}%.`;
  return `${info.sourceLabel}. ${info.headline}${metrics} ${APP_META.attributionText}.`;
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

  // 2. If Analyst API key is active, fetch live Analyst dossier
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

  // 3. Fallback: compute deterministic metrics from flagship snapshot (never return uncomputed 0/100)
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

async function loadKvPublishedSnapshotSafe(env, slug) {
  try {
    const mod = await import('../storage/cache-kv.mjs');
    return typeof mod.getKvPublishedSnapshot === 'function'
      ? await mod.getKvPublishedSnapshot(env, slug)
      : null;
  } catch {
    return null;
  }
}

/**
 * Strictly verifies PNG magic bytes, IHDR 1200x630 dimensions, and <= 140KB size budget.
 */
export function validateEvidencePng(input) {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : null;

  if (!bytes || bytes.byteLength < 33) {
    throw new InputValidationError(
      'Invalid PNG payload: file is empty or truncated.',
      'INVALID_PNG',
      400
    );
  }

  if (bytes.byteLength > BUDGET_LIMITS.MAX_PNG_BYTES) {
    throw new InputValidationError(
      `PNG size (${bytes.byteLength} bytes) exceeds ${Math.round(BUDGET_LIMITS.MAX_PNG_BYTES / 1024)}KB limit (${BUDGET_LIMITS.MAX_PNG_BYTES} bytes).`,
      'PNG_TOO_LARGE',
      400
    );
  }

  for (let i = 0; i < PNG_MAGIC.length; i++) {
    if (bytes[i] !== PNG_MAGIC[i]) {
      throw new InputValidationError('Invalid PNG signature (magic bytes mismatch).', 'INVALID_PNG', 400);
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrLen = view.getUint32(8, false);
  if (ihdrLen !== 13) {
    throw new InputValidationError(`Invalid PNG IHDR chunk length: ${ihdrLen}.`, 'INVALID_PNG', 400);
  }

  for (let i = 0; i < IHDR_TYPE.length; i++) {
    if (bytes[12 + i] !== IHDR_TYPE[i]) {
      throw new InputValidationError('Missing PNG IHDR header chunk.', 'INVALID_PNG', 400);
    }
  }

  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width !== BUDGET_LIMITS.OG_WIDTH || height !== BUDGET_LIMITS.OG_HEIGHT) {
    throw new InputValidationError(
      `Invalid PNG dimensions (${width}x${height}): must be exactly ${BUDGET_LIMITS.OG_WIDTH}x${BUDGET_LIMITS.OG_HEIGHT}.`,
      'INVALID_PNG_DIMENSIONS',
      400
    );
  }

  return { valid: true, width, height, byteLength: bytes.byteLength };
}

function normalizeSummaryForMedia(mint, snapshot, flagship) {
  const symbol = String(
    snapshot?.token?.symbol || snapshot?.symbol || flagship?.symbol || shortAddress(mint, 4, 4)
  ).replace(/^\$/, '');
  const name = String(snapshot?.token?.name || snapshot?.name || flagship?.name || symbol);
  const dataTier = snapshot?.dataTier || (flagship ? 'SNAPSHOT_VERIFIED' : 'PUBLIC_FALLBACK');
  const sourceLabel = dataTier === 'SNAPSHOT_VERIFIED' ? 'Illustrative example'
    : snapshot?.slug ? 'Shared receipt' : dataTier === 'ANALYST' ? 'CoinGecko Analyst' : 'Public market';
  const verdictCode = snapshot?.verdict?.code || snapshot?.verdictCode;
  const hasScore = dataTier !== 'PUBLIC_FALLBACK' && snapshot?.scoreAvailable !== false &&
    (snapshot?.metrics?.hds ?? snapshot?.hds) != null;
  const verdict = (hasScore && Object.hasOwn(VERDICTS, verdictCode) && VERDICTS[verdictCode]) || {
    code: 'INSUFFICIENT_DATA', label: 'Market preview',
    color: '#141413', bg: '#F2ECE3', border: '#DDD6C9',
  };
  const hds = hasScore ? percent(snapshot?.metrics?.hds ?? snapshot?.hds) : null;
  const corPct = hasScore ? percent(snapshot?.metrics?.cor ?? snapshot?.cor, 100) : null;
  const hmoPct = hasScore ? percent(snapshot?.metrics?.hmo ?? snapshot?.hmo, 100) : null;
  const headline = String(
    snapshot?.headline?.text ||
      snapshot?.headline ||
      flagship?.tagline ||
      `Solana Harvest & Cost-Basis Audit for $${symbol}`
  );

  return { mint, symbol, name, verdict, hds, corPct, hmoPct, headline, dataTier, sourceLabel };
}

/**
 * Pure string-template SVG widget (480x180, warm newsprint broadsheet, 0ms WASM, <3ms CPU).
 */
export function renderWidgetSvg(summary) {
  const symbol = escapeHtml(summary?.symbol || 'SOL');
  const name = escapeHtml(String(summary?.name || symbol).slice(0, 28));
  const verdict = summary?.verdict || { label: 'Market preview' };
  const verdictLabel = escapeHtml(verdict.label || 'FORENSIC AUDIT');
  const accent = escapeHtml(verdict.color || '#C42B2B');
  const stampBg = escapeHtml(verdict.bg || '#FCEAEA');
  const stampBorder = escapeHtml(verdict.border || '#E8B3B3');
  const hds = percent(summary?.hds);
  const corPct = percent(summary?.corPct) ?? percent(summary?.cor, 100);
  const hmoPct = percent(summary?.hmoPct) ?? percent(summary?.hmo, 100);
  const source = summary?.dataTier === 'SNAPSHOT_VERIFIED' ? 'ILLUSTRATIVE EXAMPLE'
    : summary?.dataTier === 'ANALYST' ? 'COINGECKO ANALYST' : 'MARKET PREVIEW';
  const attribution = escapeHtml(APP_META.attributionText);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="180" viewBox="0 0 480 180" role="img" aria-label="WhoGotPaid $${symbol} Forensic Receipt">
  <rect x="0.5" y="0.5" width="479" height="179" rx="6" fill="#FBF8F3" stroke="#DDD6C9"/>
  <rect x="0" y="0" width="480" height="5" rx="2" fill="${accent}"/>
  <text x="18" y="27" font-family="Georgia, serif" font-size="12" font-weight="700" letter-spacing="1.4" fill="#6B655D">WHOGOTPAID · ${source}</text>
  <text x="18" y="54" font-family="Georgia, serif" font-size="23" font-weight="700" fill="#141413">$${symbol}</text>
  <text x="18" y="71" font-family="system-ui, -apple-system, sans-serif" font-size="12" fill="#5C564E">${name}</text>
  <g transform="translate(274, 24) rotate(-2)">
    <rect x="0" y="0" width="188" height="32" rx="3" fill="${stampBg}" stroke="${stampBorder}" stroke-width="1.5"/>
    <text x="94" y="20" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, monospace" font-size="12" font-weight="700" fill="${accent}">${verdictLabel}</text>
  </g>
  <line x1="18" y1="84" x2="462" y2="84" stroke="#DDD6C9" stroke-width="1"/>
  <rect x="18" y="94" width="138" height="50" rx="4" fill="#FFFFFF" stroke="#E6DFD3"/>
  <text x="28" y="111" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="#6B655D">HARVEST SCORE</text>
  <text x="28" y="134" font-family="ui-monospace, SFMono-Regular, monospace" font-size="19" font-weight="700" fill="${accent}">${hds == null ? '—' : hds + '/100'}</text>
  <rect x="171" y="94" width="138" height="50" rx="4" fill="#FFFFFF" stroke="#E6DFD3"/>
  <text x="181" y="111" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="#6B655D">CASHED OUT</text>
  <text x="181" y="134" font-family="ui-monospace, SFMono-Regular, monospace" font-size="19" font-weight="700" fill="#141413">${corPct == null ? '—' : corPct + '%'}</text>
  <rect x="324" y="94" width="138" height="50" rx="4" fill="#FFFFFF" stroke="#E6DFD3"/>
  <text x="334" y="111" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="#6B655D">HOUSE MONEY</text>
  <text x="334" y="134" font-family="ui-monospace, SFMono-Regular, monospace" font-size="19" font-weight="700" fill="#141413">${hmoPct == null ? '—' : hmoPct + '%'}</text>
  <text x="18" y="166" font-family="ui-monospace, SFMono-Regular, monospace" font-size="12" fill="#6B655D">whogotpaid · Solana</text>
  <text x="462" y="166" text-anchor="end" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="#5C564E">${attribution}</text>
</svg>`;
}

function buildMetaTagsHtml({ title, description, ogImage, url, initialMint, initialWallet, slug }) {
  const tags = [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<meta property="og:type" content="article">`,
    `<meta property="og:site_name" content="${escapeHtml(APP_META.name)}">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    `<meta property="og:image" content="${escapeHtml(ogImage)}">`,
    `<meta property="og:image:width" content="${BUDGET_LIMITS.OG_WIDTH}">`,
    `<meta property="og:image:height" content="${BUDGET_LIMITS.OG_HEIGHT}">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
    `<meta name="twitter:image" content="${escapeHtml(ogImage)}">`,
  ];
  if (initialMint) {
    tags.push(`<meta name="wgp-initial-mint" content="${escapeHtml(initialMint)}">`);
  }
  if (initialWallet) {
    tags.push(`<meta name="wgp-initial-wallet" content="${escapeHtml(initialWallet)}">`);
  }
  if (slug) {
    tags.push(`<meta name="wgp-slug" content="${escapeHtml(slug)}">`);
  }
  return tags.join('\n    ');
}

async function fetchIndexHtmlResponse(request, env) {
  if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
    const assetReq = new Request(new URL('/index.html', request.url), { method: 'GET' });
    const res = await env.ASSETS.fetch(assetReq);
    if (res.ok) return res;
  }
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(APP_META.name)}</title></head><body><div id="app"></div></body></html>`,
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

async function injectMetaIntoHtml(baseResponse, metaOpts) {
  const metaBlock = buildMetaTagsHtml(metaOpts);

  if (typeof HTMLRewriter !== 'undefined') {
    const rewriter = new HTMLRewriter()
      .on('title', {
        element(el) {
          el.remove();
        },
      })
      .on('meta[property^="og:"], meta[name^="twitter:"], meta[name^="wgp-"], meta[name="description"]', {
        element(el) {
          el.remove();
        },
      })
      .on('head', {
        element(el) {
          el.append(`\n    ${metaBlock}\n  `, { html: true });
        },
      });
    const transformed = rewriter.transform(baseResponse);
    const headers = new Headers(transformed.headers);
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Cache-Control', 'public, max-age=300');
    return new Response(transformed.body, { status: 200, headers });
  }

  let html = await baseResponse.text();
  html = html.replace(/<title>[\s\S]*?<\/title>/i, '');
  html = html.replace(/<meta\s+(?:property="og:[^"]*"|name="(?:twitter:[^"]*|wgp-[^"]*|description)")[^>]*>/gi, '');
  if (/<\/head>/i.test(html)) {
    html = html.replace(/<\/head>/i, `    ${metaBlock}\n  </head>`);
  } else {
    html = `${metaBlock}\n${html}`;
  }

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}

function resolveMintOrFlagship(raw) {
  const clean = safeDecodeParam(raw).replace(/\.svg$/i, '').trim();
  const upper = clean.replace(/^\$/, '').toUpperCase();
  const bySym = FLAGSHIP_BY_SYMBOL[upper];
  if (bySym) return { mint: bySym.mint, flagship: bySym };
  if (KNOWN_SOLANA_TICKERS[upper]) {
    const mint = KNOWN_SOLANA_TICKERS[upper];
    return { mint, flagship: FLAGSHIP_BY_MINT[mint] || null };
  }
  if (isValidSolanaAddress(clean)) {
    return { mint: clean, flagship: FLAGSHIP_BY_MINT[clean] || null };
  }
  return { mint: '', flagship: null };
}

export async function handleTokenPage(request, env, rawMintOrSymbol) {
  const { mint, flagship } = resolveMintOrFlagship(rawMintOrSymbol);
  if (!mint) {
    throw new InputValidationError('Invalid Solana token mint or ticker symbol.');
  }
  const baseUrl = resolveBaseUrl(request, env);
  const summarySource = await loadComputedDossierSafe(request, env, mint);
  const info = normalizeSummaryForMedia(mint, summarySource, flagship);
  const title = mediaTitle(info);
  const description = mediaDescription(info);
  const baseRes = await fetchIndexHtmlResponse(request, env);

  return injectMetaIntoHtml(baseRes, {
    title,
    description,
    ogImage: `${baseUrl}/og/static-fallback.png`,
    url: `${baseUrl}/t/${mint}`,
    initialMint: mint,
  });
}

export async function handlePermalinkPage(request, env, rawSlug) {
  const slug = safeDecodeParam(rawSlug).trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const baseUrl = resolveBaseUrl(request, env);
  const kvSnap = slug ? await loadKvPublishedSnapshotSafe(env, slug) : null;

  let mint = kvSnap?.mint || kvSnap?.dossierSummary?.mint || '';
  let summarySource = kvSnap?.dossierSummary || null;
  let flagship = mint ? FLAGSHIP_BY_MINT[mint] || null : null;

  if (!summarySource) {
    const resolved = resolveMintOrFlagship(slug);
    if (resolved.mint) {
      mint = resolved.mint;
      flagship = resolved.flagship;
      summarySource = await loadComputedDossierSafe(request, env, mint);
    }
  }

  if (!mint) {
    return new Response('This receipt is unavailable. Check the link or return to WhoGotPaid.', {
      status: 404, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  const info = normalizeSummaryForMedia(mint, summarySource, flagship);
  const hasKvPng = Boolean(kvSnap?.pngBase64);
  const ogImage = hasKvPng
    ? `${baseUrl}/og/${slug}.png`
    : `${baseUrl}/og/static-fallback.png`;

  const title = mint
    ? mediaTitle(info)
    : `${APP_META.name} — ${APP_META.subtitle}`;
  const description = mint
    ? mediaDescription(info)
    : `${APP_META.subtitle}. ${APP_META.attributionText}.`;

  const baseRes = await fetchIndexHtmlResponse(request, env);
  return injectMetaIntoHtml(baseRes, {
    title,
    description,
    ogImage,
    url: `${baseUrl}/r/${slug}`,
    initialMint: mint,
    slug,
  });
}

export async function handleWalletPage(request, env, rawWallet) {
  const wallet = safeDecodeParam(rawWallet).trim();
  if (!isValidSolanaAddress(wallet)) {
    throw new InputValidationError('Invalid Solana wallet address.');
  }
  const baseUrl = resolveBaseUrl(request, env);
  const short = shortAddress(wallet, 4, 4);
  const title = `WhoGotPaid — Solana Wallet Paystub ${short}`;
  const description = `Forensic realized vs. unrealized PnL paystub and cost-basis audit for Solana wallet ${short}. ${APP_META.attributionText}.`;
  const baseRes = await fetchIndexHtmlResponse(request, env);

  return injectMetaIntoHtml(baseRes, {
    title,
    description,
    ogImage: `${baseUrl}/og/static-fallback.png`,
    url: `${baseUrl}/w/${wallet}`,
    initialWallet: wallet,
  });
}

export async function handleOgImage(request, env, rawSlug) {
  const cleanFile = safeDecodeParam(rawSlug).trim();
  const slug = cleanFile.replace(/\.png$/i, '');

  if (slug.startsWith('static-') && env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
    return env.ASSETS.fetch(request);
  }

  if (slug) {
    const kvSnap = await loadKvPublishedSnapshotSafe(env, slug);
    if (kvSnap?.pngBase64) {
      try {
        const bytes = base64ToBytes(kvSnap.pngBase64);
        return new Response(bytes, {
          status: 200,
          headers: {
            'Content-Type': 'image/png',
            'Cache-Control': 'public, max-age=86400',
          },
        });
      } catch {
        // fall through to static fallback
      }
    }
  }

  if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
    return env.ASSETS.fetch(new Request(new URL('/og/static-fallback.png', request.url)));
  }
  return new Response('OG image not found', { status: 404 });
}

export async function handleWidgetSvg(request, env, rawMintOrSymbol) {
  const { mint, flagship } = resolveMintOrFlagship(rawMintOrSymbol);
  if (!mint) {
    throw new InputValidationError('Invalid Solana mint or flagship symbol for SVG widget.');
  }
  const snapshot = await loadComputedDossierSafe(request, env, mint);
  const info = normalizeSummaryForMedia(mint, snapshot, flagship);
  const svg = renderWidgetSvg(info);

  return new Response(svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=600',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

export async function handleEmbedPage(request, env, rawMintOrSymbol) {
  const { mint, flagship } = resolveMintOrFlagship(rawMintOrSymbol);
  if (!mint) {
    throw new InputValidationError('Invalid Solana mint or flagship symbol for embed card.');
  }
  const baseUrl = resolveBaseUrl(request, env);
  const snapshot = await loadComputedDossierSafe(request, env, mint);
  const info = normalizeSummaryForMedia(mint, snapshot, flagship);
  const reportUrl = `${baseUrl}/?mint=${encodeURIComponent(mint)}`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>WhoGotPaid Embed — $${escapeHtml(info.symbol)}</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{background:#FBF8F3;color:#141413;font-family:system-ui,-apple-system,sans-serif;padding:14px}
    .card{border:1px solid #DDD6C9;border-top:5px solid ${escapeHtml(info.verdict.color)};border-radius:6px;background:#FBF8F3;padding:14px 16px;max-width:520px}
    .top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:10px}
    .kicker{font-family:Georgia,serif;font-size:12px;font-weight:700;letter-spacing:.12em;color:#6B655D;text-transform:uppercase}
    .sym{font-family:Georgia,serif;font-size:22px;font-weight:700;margin-top:2px}
    .stamp{font-family:ui-monospace,SFMono-Regular,monospace;font-size:12px;font-weight:700;padding:5px 9px;border-radius:3px;border:1.5px solid ${escapeHtml(info.verdict.border)};background:${escapeHtml(info.verdict.bg)};color:${escapeHtml(info.verdict.color)};transform:rotate(-2deg);white-space:nowrap}
    .lead{font-family:Georgia,serif;font-size:13.5px;line-height:1.4;color:#2A2825;margin-bottom:12px}
    .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px}
    .box{background:#FFFFFF;border:1px solid #E6DFD3;border-radius:4px;padding:8px}
    .lbl{font-size:9.5px;font-weight:600;color:#6B655D;text-transform:uppercase}
    .val{font-family:ui-monospace,SFMono-Regular,monospace;font-size:17px;font-weight:700;margin-top:2px}
    .foot{display:flex;justify-content:space-between;align-items:center;border-top:1px solid #DDD6C9;padding-top:8px;font-size:12px;color:#5C564E;gap:8px;flex-wrap:wrap}
    a{color:#1D4ED8;text-decoration:none;font-weight:600}
    a:hover{text-decoration:underline}
  </style>
</head>
<body>
  <article class="card">
    <div class="top">
      <div>
        <div class="kicker">WhoGotPaid · ${escapeHtml(info.sourceLabel)}</div>
        <div class="sym">$${escapeHtml(info.symbol)} <span style="font-size:13px;font-weight:400;color:#6B655D">${escapeHtml(info.name)}</span></div>
      </div>
      <div class="stamp">${escapeHtml(info.verdict.label)}</div>
    </div>
    <p class="lead">${escapeHtml(info.headline)}</p>
    <div class="grid">
      <div class="box"><div class="lbl">Harvest Score</div><div class="val" style="color:${escapeHtml(info.verdict.color)}">${info.hds == null ? '—' : info.hds + '/100'}</div></div>
      <div class="box"><div class="lbl">Winner Cash-Out</div><div class="val">${info.corPct == null ? '—' : info.corPct + '%'}</div></div>
      <div class="box"><div class="lbl">House Money</div><div class="val">${info.hmoPct == null ? '—' : info.hmoPct + '%'}</div></div>
    </div>
    <div class="foot">
      <a href="${escapeHtml(reportUrl)}" target="_blank" rel="noopener noreferrer">Open Full Forensic Dossier &rarr;</a>
      <a href="${escapeHtml(APP_META.attributionUrl)}" target="_blank" rel="noopener noreferrer" style="color:#5C564E">${escapeHtml(APP_META.attributionText)}</a>
    </div>
  </article>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=600',
    },
  });
}
