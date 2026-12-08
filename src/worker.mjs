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
  handleWalletPage,
  handleOgImage,
  handleWidgetSvg,
  handleEmbedPage,
} from './routes/media.mjs';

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
  const method = request.method.toUpperCase();
  const isActionRoute =
    pathname === API_ROUTES.ACTIONS_JSON || pathname.startsWith(API_ROUTES.ACTION_STAMP_PREFIX);

  try {
    // 0. Prevent 404 console/network noise on direct browser /favicon.ico probes
    if (pathname === '/favicon.ico' && (method === 'GET' || method === 'HEAD')) {
      return new Response(null, {
        status: 204,
        headers: { 'Cache-Control': 'public, max-age=86400' },
      });
    }

    // 1. Solana Actions v2.1.3 Blink routes
    if (pathname === API_ROUTES.ACTIONS_JSON) {
      return handleActionsJson(request, env);
    }
    if (pathname.startsWith(API_ROUTES.ACTION_STAMP_PREFIX)) {
      const mintParam = pathname.slice(API_ROUTES.ACTION_STAMP_PREFIX.length).replace(/\/+$/, '');
      return await handleStampAction(request, env, mintParam);
    }

    // 2. API CORS preflight
    if (method === 'OPTIONS' && pathname.startsWith('/api/')) {
      return handleApiPreflight();
    }

    // 3. Core JSON & SVG API routes
    if (pathname === API_ROUTES.HEALTH && method === 'GET') {
      return handleHealth(request, env);
    }
    if (pathname === API_ROUTES.FLAGSHIPS && method === 'GET') {
      return handleFlagships(request, env);
    }
    if (pathname.startsWith(API_ROUTES.DOSSIER_PREFIX) && method === 'GET') {
      const mintParam = pathname.slice(API_ROUTES.DOSSIER_PREFIX.length).replace(/\/+$/, '');
      return await handleDossier(request, env, ctx, mintParam);
    }
    if (pathname.startsWith(API_ROUTES.PEDIGREE_PREFIX) && method === 'GET') {
      const walletParam = pathname.slice(API_ROUTES.PEDIGREE_PREFIX.length).replace(/\/+$/, '');
      return await handlePedigree(request, env, ctx, walletParam);
    }
    if (pathname.startsWith(API_ROUTES.WALLET_PREFIX) && method === 'GET') {
      const walletParam = pathname.slice(API_ROUTES.WALLET_PREFIX.length).replace(/\/+$/, '');
      return await handleWallet(request, env, walletParam);
    }
    if (pathname === API_ROUTES.PUBLISH && method === 'POST') {
      return await handlePublish(request, env);
    }
    if (pathname.startsWith(API_ROUTES.WIDGET_PREFIX) && method === 'GET') {
      const mintSvgParam = pathname.slice(API_ROUTES.WIDGET_PREFIX.length).replace(/\/+$/, '');
      if (!mintSvgParam.endsWith('.svg')) {
        return errorJson('Widget route requires .svg extension.', 'NOT_FOUND', 404);
      }
      return await handleWidgetSvg(request, env, mintSvgParam.slice(0, -4));
    }

    // Unknown /api/* route -> 404 JSON
    if (pathname.startsWith('/api/')) {
      return errorJson('API endpoint not found.', 'NOT_FOUND', 404);
    }

    // 4. Dynamic Media, Permalink, Wallet & Embed pages
    if (pathname.startsWith(API_ROUTES.PERMALINK_PREFIX) && method === 'GET') {
      const slug = pathname.slice(API_ROUTES.PERMALINK_PREFIX.length).replace(/\/+$/, '');
      if (slug) return await handlePermalinkPage(request, env, slug);
    }
    if (pathname.startsWith(API_ROUTES.WALLET_PAGE_PREFIX) && method === 'GET') {
      const wallet = pathname.slice(API_ROUTES.WALLET_PAGE_PREFIX.length).replace(/\/+$/, '');
      if (wallet) return await handleWalletPage(request, env, wallet);
    }
    if (pathname.startsWith(API_ROUTES.OG_IMAGE_PREFIX) && method === 'GET') {
      const file = pathname.slice(API_ROUTES.OG_IMAGE_PREFIX.length).replace(/\/+$/, '');
      if (file.endsWith('.png')) {
        return await handleOgImage(request, env, file);
      }
    }
    if (pathname.startsWith(API_ROUTES.EMBED_PREFIX) && method === 'GET') {
      const mintParam = pathname.slice(API_ROUTES.EMBED_PREFIX.length).replace(/\/+$/, '');
      if (mintParam) return await handleEmbedPage(request, env, mintParam);
    }

    // 5. Static asset fallback (/ -> index.html, CSS/JS/static OG images)
    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return await env.ASSETS.fetch(request);
    }
    return errorJson('Resource not found.', 'NOT_FOUND', 404);
  } catch (err) {
    const extra = isActionRoute ? ACTIONS_CORS_HEADERS : {};
    if (err instanceof InputValidationError) {
      return errorJson(err.message, err.code || 'INVALID_INPUT', err.status || 400, extra);
    }
    return errorJson('Internal server error.', 'INTERNAL_ERROR', 500, extra);
  }
}

export default {
  async fetch(request, env, ctx) {
    return routeRequest(request, env, ctx);
  },
};
