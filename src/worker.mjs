/**
 * WhoGotPaid — Cloudflare Workers Entry Router
 * Zero dependencies; routes API, Solana Actions v2.1.3 Blinks, Dynamic OG Permalinks, Embeds & Static Assets.
 */

import { API_ROUTES, InputValidationError } from './contracts/dossier-schema.mjs';
import {
  ACTIONS_CORS_HEADERS,
  handleActionsJson,
  handleStampAction,
} from './routes/actions.mjs';
import {
  handleHealth,
  handleFlagships,
  handleDossier,
  handlePedigree,
  handleWallet,
  handlePublish,
} from './routes/api.mjs';
import {
  handlePermalinkPage,
  handleTokenPage,
  handleWalletPage,
  handleOgImage,
  handleWidgetSvg,
  handleEmbedPage,
} from './routes/media.mjs';

const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
});

function withSecurityHeaders(response, embed = false) {
  if (!response) return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  // The dedicated read-only card is designed to be framed. Keep script and form restrictions.
  if (embed && response.ok && headers.get('content-type')?.includes('text/html')) {
    headers.delete('X-Frame-Options');
    headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors https: 'self'");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function errorJson(message, code, status, extraHeaders = {}) {
  return new Response(JSON.stringify({ error: message, code }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      ...extraHeaders,
    },
  });
}

function handleApiPreflight() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}

export async function routeRequest(request, env = {}, ctx = null) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const rawMethod = request.method.toUpperCase();
  const isHead = rawMethod === 'HEAD';
  const method = isHead ? 'GET' : rawMethod;
  const effRequest = isHead
    ? new Request(request.url, { method: 'GET', headers: request.headers })
    : request;
  const isActionRoute =
    pathname === API_ROUTES.ACTIONS_JSON || pathname.startsWith(API_ROUTES.ACTION_STAMP_PREFIX);

  const finalize = (res) => {
    const secured = withSecurityHeaders(res, pathname.startsWith(API_ROUTES.EMBED_PREFIX));
    if (!isHead || !secured) return secured;
    return new Response(null, {
      status: secured.status,
      statusText: secured.statusText,
      headers: secured.headers,
    });
  };

  try {
    // 0. Prevent 404 console/network noise on direct browser /favicon.ico probes
    if (pathname === '/favicon.ico' && method === 'GET') {
      return finalize(
        new Response(null, {
          status: 204,
          headers: { 'Cache-Control': 'public, max-age=86400' },
        })
      );
    }

    // 1. Solana Actions v2.1.3 Blink routes
    if (pathname === API_ROUTES.ACTIONS_JSON) {
      return finalize(handleActionsJson(effRequest, env));
    }
    if (pathname.startsWith(API_ROUTES.ACTION_STAMP_PREFIX)) {
      const mintParam = pathname.slice(API_ROUTES.ACTION_STAMP_PREFIX.length).replace(/\/+$/, '');
      return finalize(await handleStampAction(effRequest, env, mintParam));
    }

    // 2. API CORS preflight
    if (rawMethod === 'OPTIONS' && pathname.startsWith('/api/')) {
      return finalize(handleApiPreflight());
    }

    // 3. Core JSON & SVG API routes
    if (pathname === API_ROUTES.HEALTH && method === 'GET') {
      return finalize(handleHealth(effRequest, env));
    }
    if (pathname === API_ROUTES.FLAGSHIPS && method === 'GET') {
      return finalize(handleFlagships(effRequest, env));
    }
    if (pathname.startsWith(API_ROUTES.DOSSIER_PREFIX) && method === 'GET') {
      const mintParam = pathname.slice(API_ROUTES.DOSSIER_PREFIX.length).replace(/\/+$/, '');
      return finalize(await handleDossier(effRequest, env, ctx, mintParam));
    }
    if (pathname.startsWith(API_ROUTES.PEDIGREE_PREFIX) && method === 'GET') {
      const walletParam = pathname.slice(API_ROUTES.PEDIGREE_PREFIX.length).replace(/\/+$/, '');
      return finalize(await handlePedigree(effRequest, env, ctx, walletParam));
    }
    if (pathname.startsWith(API_ROUTES.WALLET_PREFIX) && method === 'GET') {
      const walletParam = pathname.slice(API_ROUTES.WALLET_PREFIX.length).replace(/\/+$/, '');
      return finalize(await handleWallet(effRequest, env, walletParam));
    }
    if (pathname === API_ROUTES.PUBLISH && rawMethod === 'POST') {
      return finalize(await handlePublish(request, env));
    }
    if (pathname.startsWith(API_ROUTES.WIDGET_PREFIX) && method === 'GET') {
      const mintSvgParam = pathname.slice(API_ROUTES.WIDGET_PREFIX.length).replace(/\/+$/, '');
      if (!mintSvgParam.endsWith('.svg')) {
        return finalize(errorJson('Widget route requires .svg extension.', 'NOT_FOUND', 404));
      }
      return finalize(await handleWidgetSvg(effRequest, env, mintSvgParam.slice(0, -4)));
    }

    // Unknown /api/* route -> 404 JSON
    if (pathname.startsWith('/api/')) {
      return finalize(errorJson('API endpoint not found.', 'NOT_FOUND', 404));
    }

    // 4. Dynamic Media, Token, Permalink, Wallet & Embed pages
    if (pathname.startsWith(API_ROUTES.TOKEN_PAGE_PREFIX) && method === 'GET') {
      const mint = pathname.slice(API_ROUTES.TOKEN_PAGE_PREFIX.length).replace(/\/+$/, '');
      if (mint) return finalize(await handleTokenPage(effRequest, env, mint));
    }
    if (pathname.startsWith(API_ROUTES.PERMALINK_PREFIX) && method === 'GET') {
      const slug = pathname.slice(API_ROUTES.PERMALINK_PREFIX.length).replace(/\/+$/, '');
      if (slug) return finalize(await handlePermalinkPage(effRequest, env, slug));
    }
    if (pathname.startsWith(API_ROUTES.WALLET_PAGE_PREFIX) && method === 'GET') {
      const wallet = pathname.slice(API_ROUTES.WALLET_PAGE_PREFIX.length).replace(/\/+$/, '');
      if (wallet) return finalize(await handleWalletPage(effRequest, env, wallet));
    }
    if (pathname.startsWith(API_ROUTES.OG_IMAGE_PREFIX) && method === 'GET') {
      const file = pathname.slice(API_ROUTES.OG_IMAGE_PREFIX.length).replace(/\/+$/, '');
      if (file.endsWith('.png')) {
        return finalize(await handleOgImage(effRequest, env, file));
      }
    }
    if (pathname.startsWith(API_ROUTES.EMBED_PREFIX) && method === 'GET') {
      const mintParam = pathname.slice(API_ROUTES.EMBED_PREFIX.length).replace(/\/+$/, '');
      if (mintParam) return finalize(await handleEmbedPage(effRequest, env, mintParam));
    }

    // 5. Static asset fallback (/ -> index.html, CSS/JS/static OG images)
    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return finalize(await env.ASSETS.fetch(effRequest));
    }
    return finalize(errorJson('Resource not found.', 'NOT_FOUND', 404));
  } catch (err) {
    const extra = isActionRoute ? ACTIONS_CORS_HEADERS : {};
    if (err instanceof InputValidationError) {
      return finalize(errorJson(err.message, err.code || 'INVALID_INPUT', err.status || 400, {
        ...extra, 'Cache-Control': 'no-store', ...(err.status === 503 ? { 'Retry-After': '60' } : {}),
      }));
    }
    return finalize(errorJson('Internal server error.', 'INTERNAL_ERROR', 500, extra));
  }
}

export default {
  async fetch(request, env, ctx) {
    return routeRequest(request, env, ctx);
  },
};
