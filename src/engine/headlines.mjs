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
  example = false,
}) {
  const symbol = token?.symbol ? `$${String(token.symbol).replace(/^\$/, '').toUpperCase()}` : '$TOKEN';
  const verdictCode = verdict?.code || VERDICT_CODES.CONVICTION_ACCUMULATION;
  const flagSet = new Set(Array.isArray(flags) ? flags : []);

  const cCor = findCite(citations, ['cor'], 1);
  const cHmo = findCite(citations, ['hmo'], 2);
  const cCrowd = findCite(citations, ['holderGrowthPct', 'lcas'], 3);
  const cUws = findCite(citations, ['uws', 'top40AvgCostUsd'], 4);
  const headline = (segments, subhead) =>
    buildResult(example ? [txt('Example · '), ...segments] : segments, subhead);

  const corPct = formatPct(metrics.cor);
  const hmoPct = formatPct(metrics.hmo);
  const uwsPct = formatPct(metrics.uws);
  const botPct = formatPct(metrics.botVolumeShare);
  const realizedStr = formatCompactUsd(metrics.top20RealizedUsd);
  const holderDeltaStr = formatSignedPctPoints(metrics.holderGrowthPct);
  const priceDeltaStr = formatSignedPctPoints(metrics.priceReturnPct);
  const avgCostStr = formatPriceUsd(metrics.top40AvgCostUsd);
  const currentPriceStr = formatPriceUsd(token?.priceUsd);
  const exits = `${symbol} winners realized ${realizedStr} in profit at a ${corPct} weighted cash-out ratio`;
  const coverage = `Profits covered ${hmoPct} of remaining costs, weighted by position value`;
  const belowCost = `${uwsPct} of the tracked value was below cost`;
  const costs = `The weighted purchase price was ${avgCostStr}. The price at the end of the sample was ${currentPriceStr}.`;

  if (flagSet.has('PRE_2023_BASE_ASSET') && verdictCode === VERDICT_CODES.UNDERWATER_STANDOFF) {
    return headline([txt(`${symbol} · ${coverage}`), cHmo, txt(`. ${belowCost}`), cUws, txt('.')],
      'Older trading records are incomplete. ' + costs);
  }

  switch (verdictCode) {
    case VERDICT_CODES.BOT_MEV_CHURN:
      return headline([
        txt(`Suspected automated trades made up ${botPct} of the tracked ${symbol} volume`), cCor,
        txt(`. ${belowCost}`), cUws, txt('.'),
      ], 'Labels and trading patterns help flag frequent, low-margin trades. These wallets are excluded from the cash-out ratio.');
    case VERDICT_CODES.CROWD_HARVESTED: {
      const segments = [txt(exits), cCor, txt(`. ${coverage}`), cHmo, txt('.')];
      if (!flagSet.has('SHORT_HISTORY')) segments.push(txt(` Holders ${holderDeltaStr}`), cCrowd, txt('.'));
      return headline(segments, 'The ratio weights selling by realized profit. Holder counts measure addresses, so one person can appear more than once.');
    }
    case VERDICT_CODES.HOUSE_MONEY_OVERHANG:
      return headline([txt(exits), cCor, txt(`. ${coverage}`), cHmo, txt('.')],
        'Each wallet gets credit up to its remaining cost. Its tokens can still fall in value.');
    case VERDICT_CODES.SILENT_DISTRIBUTION:
      return headline([
        txt(exits), cCor, txt(`. ${coverage}`), cHmo,
        txt(`. Holders ${holderDeltaStr}, price ${priceDeltaStr}`), cCrowd, txt('.'),
      ], 'The holder count tracks addresses. It cannot identify who bought from the profitable wallets.');
    case VERDICT_CODES.UNDERWATER_STANDOFF:
      return headline([txt(exits), cCor, txt(`. ${belowCost}`), cUws, txt('.')], costs);
    default:
      return headline([txt(exits), cCor, txt(`. ${coverage}`), cHmo, txt('.')],
        'A low cash-out ratio means profitable wallets sold a smaller share of their purchases over the observed period.');
  }
}
