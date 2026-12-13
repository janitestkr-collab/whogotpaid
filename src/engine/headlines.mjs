/**
 * WhoGotPaid — Deterministic Broadsheet Headline & Subhead Generator
 * Rule-based templates; max 45 words; structured citation segments bound to CitationRecord[].
 */

import { priceDirection } from '../../public/directions.js';
import { VERDICT_CODES, describeHolderDirection } from '../contracts/dossier-schema.mjs';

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

function formatPct(ratio, { signed = false, decimals = 1 } = {}) {
  const raw = Number(ratio || 0) * 100;
  if (!Number.isFinite(raw)) return '0%';
  const rounded = decimals > 0 ? Number(raw.toFixed(decimals)) : Math.round(raw);
  const str = Number.isInteger(rounded) || Math.abs(rounded) >= 99.95
    ? `${Math.round(rounded)}%`
    : `${rounded.toFixed(decimals)}%`;
  if (signed && rounded > 0) return `+${str}`;
  return str;
}

function formatSignedPctPoints(pctPoints) {
  const v = Math.round(Number(pctPoints || 0));
  return v > 0 ? `+${v}%` : `${v}%`;
}

function formatSignedHolderPct(pctPoints) {
  const n = Number(pctPoints || 0);
  if (!Number.isFinite(n)) return '0%';
  if (Math.abs(n) < 10) {
    const rounded = Number(n.toFixed(1));
    const str = Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
    return rounded > 0 ? `+${str}` : str;
  }
  return formatSignedPctPoints(n);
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

function buildHygieneSubhead({ token = {}, metrics = {}, example = false, fallback }) {
  const cex = Math.max(0, Math.round(Number(metrics.cexVaultsExcluded || 0)));
  const bots = Math.max(0, Math.round(Number(metrics.hftBotsExcluded || 0)));
  const whales = Math.max(0, Math.round(Number(metrics.auditedDexWhales || 0)));
  const botShare = Number(metrics.botVolumeShare || 0);
  const holders = Math.max(0, Math.round(Number(token?.holderCountCurrent || 0)));

  const strippedParts = [];
  if (cex > 0) strippedParts.push(`${cex} CEX ${cex === 1 ? 'vault' : 'vaults'}`);
  if (bots > 0) {
    const botDetail = botShare >= 0.05 ? ` (${formatPct(botShare)} bot volume)` : '';
    strippedParts.push(`${bots} HFT ${bots === 1 ? 'bot' : 'bots'}${botDetail}`);
  }

  if (strippedParts.length > 0) {
    const scopePrefix = example ? 'Stripped' : 'CoinGecko Analyst forensics stripped';
    const tail = holders > 0
      ? ` across ${holders.toLocaleString('en-US')} Solana holders.`
      : whales > 0
        ? ` across ${whales} audited DEX whales.`
        : ' to isolate directional exits.';
    return `${scopePrefix} ${strippedParts.join(' and ')}${tail}`;
  }
  return fallback;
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
  const holderGrowthNum = metrics.holderGrowthPct;
  const priceReturnNum = metrics.priceReturnPct;
  const holderDir = describeHolderDirection(holderGrowthNum, { shortHistory: flagSet.has('SHORT_HISTORY') });
  const holderDeltaStr = formatSignedHolderPct(holderGrowthNum);
  const priceDeltaStr = formatSignedPctPoints(priceReturnNum);
  const avgCostStr = formatPriceUsd(metrics.top40AvgCostUsd);
  const currentPriceStr = formatPriceUsd(token?.priceUsd);
  const auditedWhales = Math.max(0, Math.round(Number(metrics.auditedDexWhales || 0)));

  const exits = `${symbol} winners extracted ${realizedStr} (${corPct} cashed out)`;
  const coverage = auditedWhales > 0
    ? `${hmoPct} cost covered across ${auditedWhales} DEX whales`
    : `${hmoPct} of remaining cost covered`;
  const belowCost = `${uwsPct} of tracked DEX whale value sits below cost`;
  const costs = `Weighted DEX purchase cost was ${avgCostStr} versus ${currentPriceStr} spot.`;

  // Suppress awkward "Holders 0%[3]." clause whenever |holderGrowthPct| < 0.5%
  function buildThirdClause() {
    if (priceReturnNum > 0 && (verdictCode === VERDICT_CODES.MIXED_EXITS || priceReturnNum >= 100)) {
      return [txt(', 30d price ' + priceDirection(priceReturnNum) + ' ' + priceDeltaStr), cCrowd, txt('.')];
    }
    if (holderDir.state === 'rose' || holderDir.state === 'fell') {
      return [txt(`, holders ${holderDir.verb} ${holderDeltaStr}`), cCrowd, txt('.')];
    }
    if (Math.abs(priceReturnNum) >= 1) {
      const verb = priceDirection(priceReturnNum);
      return [txt(`, 30d price ${verb} ${priceDeltaStr}`), cCrowd, txt('.')];
    }
    if (Number(metrics.botVolumeShare || 0) >= 0.1) {
      return [txt(`, ${botPct} bot volume stripped`), cCrowd, txt('.')];
    }
    return null;
  }

  if (flagSet.has('PRE_2023_BASE_ASSET') && verdictCode === VERDICT_CODES.UNDERWATER_STANDOFF) {
    return headline(
      [txt(`${symbol}: ${hmoPct} of remaining DEX whale cost covered`), cHmo, txt(`, while ${belowCost}`), cUws, txt('.')],
      'Older pre-2023 swap histories are partial. ' + costs
    );
  }

  switch (verdictCode) {
    case VERDICT_CODES.BOT_MEV_CHURN:
      return headline(
        [
          txt(`Automated HFT & MEV bots drove ${botPct} of tracked ${symbol} volume`), cCor,
          txt(`, while ${belowCost}`), cUws, txt('.'),
        ],
        buildHygieneSubhead({
          token,
          metrics,
          example,
          fallback: 'High-frequency routers and tight-spread MEV bots are stripped from directional cash-out ratios.',
        })
      );
    case VERDICT_CODES.CROWD_HARVESTED: {
      const third = buildThirdClause();
      const segments = third
        ? [txt(exits), cCor, txt(`, ${coverage}`), cHmo, ...third]
        : [txt(exits), cCor, txt(`, ${coverage}`), cHmo, txt('.')];
      return headline(
        segments,
        buildHygieneSubhead({
          token,
          metrics,
          example,
          fallback: 'Profit-weighted exit share isolates realized whale extraction from CEX vaults and automated churn.',
        })
      );
    }
    case VERDICT_CODES.HOUSE_MONEY_OVERHANG:
      return headline(
        [txt(exits), cCor, txt(`, ${coverage}`), cHmo, txt('.')],
        buildHygieneSubhead({
          token,
          metrics,
          example,
          fallback: 'Realized profits already cover most remaining purchase cost across audited DEX whales.',
        })
      );
    case VERDICT_CODES.MIXED_EXITS:
    case VERDICT_CODES.SILENT_DISTRIBUTION: {
      const third = buildThirdClause();
      const segments = third
        ? [txt(exits), cCor, txt(`, ${coverage}`), cHmo, ...third]
        : [txt(exits), cCor, txt(`, ${coverage}`), cHmo, txt('.')];
      return headline(
        segments,
        buildHygieneSubhead({
          token,
          metrics,
          example,
          fallback: 'Cash-out share weights each audited winner by realized profit.',
        })
      );
    }
    case VERDICT_CODES.UNDERWATER_STANDOFF:
      return headline(
        [txt(exits), cCor, txt(`, while ${belowCost}`), cUws, txt('.')],
        buildHygieneSubhead({
          token,
          metrics,
          example,
          fallback: costs,
        })
      );
    default:
      return headline(
        [txt(exits), cCor, txt(`, ${coverage}`), cHmo, txt('.')],
        buildHygieneSubhead({
          token,
          metrics,
          example,
          fallback: 'Top directional winners retain majority position size with restrained realized extraction.',
        })
      );
  }
}
