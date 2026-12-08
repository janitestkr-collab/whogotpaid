/**
 * WhoGotPaid — Deterministic Broadsheet Headline & Subhead Generator
 * Zero LLM hallucination; max 45 words; structured citation segments bound to CitationRecord[].
 */

import { VERDICT_CODES } from '../contracts/dossier-schema.mjs';

function formatCompactUsd(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '$0';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}k`;
  return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
}

function formatPriceUsd(price) {
  const n = Number(price);
  if (!Number.isFinite(n) || n <= 0) return '$0';
  if (n >= 100) return `$${n.toFixed(2)}`;
  if (n >= 1) return `$${n.toFixed(3)}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  if (n >= 0.0001) return `$${n.toFixed(6)}`;
  return `$${n.toExponential(2)}`;
}

function formatPct(ratio, signed = false) {
  const pct = Math.round(Number(ratio || 0) * 100);
  if (signed && pct > 0) return `+${pct}%`;
  return `${pct}%`;
}

function formatSignedPctPoints(pctPoints) {
  const v = Math.round(Number(pctPoints || 0));
  return v > 0 ? `+${v}%` : `${v}%`;
}

function findCite(citations, preferredMetricKeys, fallbackIndex) {
  const list = Array.isArray(citations) ? citations : [];
  for (const key of preferredMetricKeys) {
    const hit = list.find((c) => c && c.metricKey === key);
    if (hit) {
      return { type: 'cite', value: `[${hit.index}]`, citeId: hit.id, index: hit.index };
    }
  }
  const byIdx = list.find((c) => c && c.index === fallbackIndex);
  if (byIdx) {
    return { type: 'cite', value: `[${byIdx.index}]`, citeId: byIdx.id, index: byIdx.index };
  }
  return { type: 'cite', value: `[${fallbackIndex}]`, citeId: `c${fallbackIndex}`, index: fallbackIndex };
}

function txt(value) {
  return { type: 'text', value: String(value) };
}

function buildResult(segments, subhead) {
  const cleaned = [];
  for (const seg of segments) {
    if (!seg || !seg.value) continue;
    cleaned.push(seg);
  }
  const text = cleaned.map((s) => s.value).join('');
  const wordCount = text
    .replace(/\[\d+\]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;

  return {
    text,
    subhead: String(subhead || '').trim(),
    segments: cleaned,
    wordCount,
  };
}

/**
 * Generates a deterministic editorial broadsheet headline (<= 45 words) with
 * inline citation tokens bound to `citations[]`.
 */
export function generateEditorialHeadline({
  token = {},
  verdict = {},
  metrics = {},
  flags = [],
  citations = [],
}) {
  const symbol = token?.symbol ? `$${String(token.symbol).replace(/^\$/, '').toUpperCase()}` : '$TOKEN';
  const verdictCode = verdict?.code || VERDICT_CODES.CONVICTION_ACCUMULATION;
  const flagSet = new Set(Array.isArray(flags) ? flags : []);

  const cCor = findCite(citations, ['cor'], 1);
  const cHmo = findCite(citations, ['hmo'], 2);
  const cCrowd = findCite(citations, ['holderGrowthPct', 'lcas'], 3);
  const cUws = findCite(citations, ['uws', 'top40AvgCostUsd'], 4);
  const cHds = findCite(citations, ['hds'], 6);

  const corPct = formatPct(metrics.cor);
  const hmoPct = formatPct(metrics.hmo);
  const uwsPct = formatPct(metrics.uws);
  const botPct = formatPct(metrics.botVolumeShare);
  const realizedStr = formatCompactUsd(metrics.top20RealizedUsd);
  const holderDeltaStr = formatSignedPctPoints(metrics.holderGrowthPct);
  const priceDeltaStr = formatSignedPctPoints(metrics.priceReturnPct);
  const avgCostStr = formatPriceUsd(metrics.top40AvgCostUsd);
  const currentPriceStr = formatPriceUsd(token?.priceUsd);
  const wsmVal = Number(metrics.wsm || 0);
  const wsmStr = wsmVal > 0 ? `${wsmVal.toFixed(1)}x` : null;

  // Special transparent headline for Pre-2023 / Base Asset guard (ascending [2] -> [4])
  if (flagSet.has('PRE_2023_BASE_ASSET') && verdictCode === VERDICT_CODES.UNDERWATER_STANDOFF) {
    const segments = [
      txt(`${symbol} is a pre-2023 asset with ${hmoPct} of audited whales on house money`),
      cHmo,
      txt(` and ${uwsPct} sitting underwater below ${avgCostStr} average cost`),
      cUws,
      txt('.'),
    ];
    const subhead = `Historical top-trader PnL is gated for pre-2023/base Solana assets; this audit focuses on DEX cost-basis whales (${avgCostStr} vs. ${currentPriceStr} spot), holder trends (${holderDeltaStr}), and live Solana RPC verification.`;
    return buildResult(segments, subhead);
  }

  // Special transparent headline for keyless recent-300-trades preview (ascending [1] -> [6])
  if (flagSet.has('RECENT_300_PREVIEW') && verdictCode !== VERDICT_CODES.BOT_MEV_CHURN) {
    const segments = [
      txt(`Recent 300-trade preview on ${symbol} shows ${corPct} sell-side flow bias`),
      cCor,
      txt(` at ${currentPriceStr} with a ${Math.round(Number(metrics.hds || 0))}/100 harvest score`),
      cHds,
      txt('.'),
    ];
    const subhead = `Running in public keyless preview mode from live GeckoTerminal trades and Solana RPC hygiene; connect CoinGecko Analyst for lifetime top-20 PnL, 30-day holder waves, and full DEX cost basis.`;
    return buildResult(segments, subhead);
  }

  switch (verdictCode) {
    case VERDICT_CODES.BOT_MEV_CHURN: {
      const segments = [
        txt(`HFT and MEV bots drive ${botPct} of ${symbol}'s top-trader volume`),
        cCor,
        txt(`, masking organic demand while ${uwsPct} of audited whales sit underwater`),
        cUws,
        txt('.'),
      ];
      const subhead = `Top-trader volume is dominated by labeled or behavioral HFT, MEV, and zero-spread churn bots. Strip away bot churn before reading headline turnover as organic conviction.`;
      return buildResult(segments, subhead);
    }

    case VERDICT_CODES.CROWD_HARVESTED: {
      const segments = [
        txt(`Top ${symbol} winners already cashed out ${corPct} (${realizedStr})`),
        cCor,
        txt(` and ${hmoPct} of audited whales sit on house money`),
        cHmo,
        txt(`, even as 30-day holders moved ${holderDeltaStr}`),
        cCrowd,
        txt('.'),
      ];
      const subhead = `Early directional winners banked profits${wsmStr ? ` at ${wsmStr} their buy floor` : ''} while retail crowd inflows absorbed peak distribution and remaining house-money supply.`;
      return buildResult(segments, subhead);
    }

    case VERDICT_CODES.HOUSE_MONEY_OVERHANG: {
      const segments = [
        txt(`Top ${symbol} winners already cashed out ${corPct} (${realizedStr})`),
        cCor,
        txt(`, leaving ${hmoPct} of audited DEX whale supply on risk-free house money`),
        cHmo,
        txt('.'),
      ];
      const subhead = `Audited DEX whales already recovered their initial principal through realized sales, meaning their remaining tokens carry zero downside risk and can be sold into any rally without taking a loss.`;
      return buildResult(segments, subhead);
    }

    case VERDICT_CODES.SILENT_DISTRIBUTION: {
      const segments = [
        txt(`Top ${symbol} winners quietly exited ${corPct} (${realizedStr})`),
        cCor,
        txt(` with ${hmoPct} whale house-money overhang`),
        cHmo,
        txt(`, while holders moved ${holderDeltaStr} as price slid ${priceDeltaStr}`),
        cCrowd,
        txt('.'),
      ];
      const subhead = `A rising or resilient holder count does not guarantee accumulation: price weakened while smaller wallets absorbed steady selling from top realized-profit traders.`;
      return buildResult(segments, subhead);
    }

    case VERDICT_CODES.UNDERWATER_STANDOFF: {
      const segments = [
        txt(`Top ${symbol} traders cashed out ${corPct} (${realizedStr})`),
        cCor,
        txt(`, leaving ${uwsPct} of audited DEX whale value underwater below ${avgCostStr}`),
        cUws,
        txt('.'),
      ];
      const subhead = `Spot price (${currentPriceStr}) trades below the audited DEX whale weighted entry (${avgCostStr}), creating heavy breakeven supply overhead until trapped holders capitulate or demand clears the cost wall.`;
      return buildResult(segments, subhead);
    }

    case VERDICT_CODES.CONVICTION_ACCUMULATION:
    default: {
      const retainedPct = formatPct(1 - Number(metrics.cor || 0));
      const segments = [
        txt(`${symbol} top winners still hold ${retainedPct} of their tokens with only ${corPct} cashed out`),
        cCor,
        txt(` and ${hmoPct} house-money overhang`),
        cHmo,
        txt('.'),
      ];
      const subhead = `Realized extraction stays low (${realizedStr} banked) alongside ${holderDeltaStr} 30-day holder change and disciplined DEX cost basis (${avgCostStr}), signaling net conviction rather than exit harvesting.`;
      return buildResult(segments, subhead);
    }
  }
}
