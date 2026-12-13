/**
 * WhoGotPaid — Deterministic Forensic Math Engine (§5-1)
 * Computes COR, HMO, WSM, LCAS, PHD, UCG/UWS, HDS, Directional verdict classification,
 * provenance CitationRecord[], and canonical Dossier assembly with SHA-256 digest.
 */

import {
  APP_META,
  DATA_TIERS,
  DOSSIER_SCHEMA_VERSION,
  SOLANA_CONSTANTS,
  VERDICTS,
  VERDICT_CODES,
  buildVerdictSummary,
  clamp,
  computeSha256Hex,
  createCitation,
  roundTo,
  shortAddress,
} from '../contracts/dossier-schema.mjs';
import { generateEditorialHeadline } from './headlines.mjs';

const EPS = 1e-9;

const BOT_LABEL_RE =
  /\b(mev|arb|arbitrage|bot|sandwich|jito|amm|pool|router|vault|market\s*maker|mm|flashloan|aggregator)\b/i;

const EXCLUDED_HOLDER_LABEL_RE =
  /\b(pool|vault|lp|liquidity|burn|incinerator|raydium|orca|meteora|pumpswap|pump\.fun|bonding\s*curve|authority|program|escrow)\b/i;

const EXCLUDED_ACCOUNT_TYPES = new Set([
  'LP_VAULT',
  'DEX_POOL',
  'DEX_LP_VAULT',
  'BURN',
  'BURN_INCINERATOR',
  'PDA',
  'PROGRAM',
  'LOCKED_TREASURY_PDA',
]);

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function formatUsdShort(v) {
  const n = num(v, 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}k`;
  return `${sign}$${abs.toFixed(2)}`;
}

function formatPrice(v) {
  const n = num(v, 0);
  if (n <= 0) return '$0';
  if (n >= 100) return `$${n.toFixed(2)}`;
  if (n >= 1) return `$${n.toFixed(4)}`;
  if (n >= 0.001) return `$${n.toFixed(5)}`;
  return `$${n.toExponential(2)}`;
}

export function classifyBotTrader(t) {
  if (t.isBot === true) {
    return {
      isBot: true,
      reason: 'EXPLICIT_BOT_TAG',
      label: t.label || 'Labeled Bot / MEV',
    };
  }
  const text = `${t.label || ''} ${t.name || ''} ${t.type || ''}`.trim();
  if (text && BOT_LABEL_RE.test(text)) {
    return {
      isBot: true,
      reason: 'LABELED_MEV_AMM',
      label: text,
    };
  }

  const buyCount = num(t.buyCount ?? t.totalBuyCount, 0);
  const sellCount = num(t.sellCount ?? t.totalSellCount, 0);
  const totalTrades = buyCount + sellCount;
  const boughtUsd = num(t.boughtUsd ?? t.totalBuyUsd, 0);
  const soldUsd = num(t.soldUsd ?? t.totalSellUsd, 0);
  const avgBuy = num(t.avgBuyUsd, 0);
  const avgSell = num(t.avgSellUsd, 0);
  const realized = num(t.realizedUsd, 0);
  const totalVol = boughtUsd + soldUsd;
  const tokenBalanceNull = t.tokenBalanceNull === true;

  // Behavioral Rule 1: Ultra-high-frequency bot/router churn (>= 500 lifetime trades on one token)
  if (totalTrades >= 500) {
    return {
      isBot: true,
      reason: 'HFT_HIGH_FREQUENCY',
      label: `Unlabeled HFT/MEV (${totalTrades.toLocaleString('en-US')} trades)`,
    };
  }

  // Behavioral Rule 2: Tight-spread two-sided HFT/MEV (< 3% gross spread over >= 30 buys & >= 30 sells)
  if (buyCount >= 30 && sellCount >= 30 && avgBuy > 0 && avgSell > 0 && avgSell / avgBuy < 1.03) {
    return {
      isBot: true,
      reason: 'HFT_TIGHT_SPREAD',
      label: `Unlabeled HFT/MEV (${(avgSell / avgBuy).toFixed(3)}x spread, ${totalTrades} trades)`,
    };
  }

  // Behavioral Rule 3: Unbalanced router/arb account (null token_balance + heavy sell-skewed churn)
  if (tokenBalanceNull && sellCount > buyCount * 1.15 && buyCount >= 50) {
    return {
      isBot: true,
      reason: 'HFT_ROUTER_UNBALANCED',
      label: `Unlabeled Router/MEV (${buyCount}B/${sellCount}S, null balance)`,
    };
  }

  // Behavioral Rule 4: Zero-spread high-frequency wash / churn loop heuristic
  if (
    totalTrades >= 40 &&
    boughtUsd >= 10000 &&
    soldUsd >= 10000 &&
    avgBuy > 0 &&
    Math.abs(avgSell - avgBuy) / Math.max(avgBuy, EPS) <= 0.005 &&
    Math.abs(realized) / Math.max(totalVol, EPS) <= 0.0025
  ) {
    return {
      isBot: true,
      reason: 'ZERO_SPREAD_CHURN',
      label: `Zero-Spread Wash Loop (${totalTrades} trades)`,
    };
  }

  return { isBot: false, reason: null, label: null };
}

function isBotTrader(t) {
  return classifyBotTrader(t).isBot;
}

function isExcludedHolder(holder, excludedSet) {
  const wallet = String(holder.wallet || holder.address || '').trim();
  if (!wallet) return { excluded: true, reason: 'INVALID_ADDRESS', programName: 'Unknown' };
  if (excludedSet.has(wallet)) {
    return { excluded: true, reason: 'RPC_HYGIENE_FILTER', programName: excludedSet.get(wallet).programName || 'Solana Program' };
  }
  if (SOLANA_CONSTANTS.KNOWN_DEX_PROGRAMS[wallet]) {
    return {
      excluded: true,
      reason: 'KNOWN_DEX_PROGRAM',
      programName: SOLANA_CONSTANTS.KNOWN_DEX_PROGRAMS[wallet],
    };
  }
  const accType = String(holder.accountType || '').toUpperCase();
  if (EXCLUDED_ACCOUNT_TYPES.has(accType)) {
    return {
      excluded: true,
      reason: accType,
      programName: holder.label || accType,
    };
  }
  const label = String(holder.label || '').trim();
  if (label && EXCLUDED_HOLDER_LABEL_RE.test(label)) {
    return {
      excluded: true,
      reason: 'LABELED_POOL_OR_VAULT',
      programName: label,
    };
  }
  return { excluded: false };
}

function normalizeDateKey(tsOrDate) {
  if (typeof tsOrDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(tsOrDate)) {
    return tsOrDate.slice(0, 10);
  }
  const n = Number(tsOrDate);
  if (!Number.isFinite(n)) return '';
  const ms = n > 1e12 ? n : n * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Deterministic Directional verdict classifier matching §5-1.
 */
export function classifyVerdict({
  hds,
  cor,
  hmo,
  uws,
  holderGrowthRatio,
  priceReturnRatio,
  botVolumeShare,
  humanWinnerCount = null,
  botTraderCount = 0,
  totalTraderCount = 0,
}) {
  const allBots = totalTraderCount > 0 && botTraderCount > 0 && humanWinnerCount === 0;
  const botDominated =
    botVolumeShare >= 0.5 &&
    (humanWinnerCount == null ||
      humanWinnerCount < 3 ||
      (totalTraderCount > 0 && botTraderCount / totalTraderCount >= 0.75 && botVolumeShare >= 0.85));

  if (allBots || botDominated) {
    return VERDICT_CODES.BOT_MEV_CHURN;
  }
  if (hds >= 72 && cor >= 0.75) {
    return VERDICT_CODES.CROWD_HARVESTED;
  }
  if (hmo >= 0.55 && cor < 0.75) {
    return VERDICT_CODES.HOUSE_MONEY_OVERHANG;
  }
  if (holderGrowthRatio > 0.15 && priceReturnRatio < -0.1 && cor >= 0.55) {
    return VERDICT_CODES.SILENT_DISTRIBUTION;
  }
  if (uws >= 0.6 && cor < 0.55) {
    return VERDICT_CODES.UNDERWATER_STANDOFF;
  }
  if (cor < 0.4 && hmo < 0.35) {
    return VERDICT_CODES.CONVICTION_ACCUMULATION;
  }

  // Deterministic boundary tie-breaker when inputs fall between primary bands
  if (hds >= 68) return VERDICT_CODES.CROWD_HARVESTED;
  if (hmo >= 0.45) return VERDICT_CODES.HOUSE_MONEY_OVERHANG;
  if (uws >= 0.5) return VERDICT_CODES.UNDERWATER_STANDOFF;
  if (cor >= 0.5) {
    return priceReturnRatio != null && roundTo(priceReturnRatio * 100, 2) < 0 ? VERDICT_CODES.SILENT_DISTRIBUTION : VERDICT_CODES.MIXED_EXITS;
  }
  return VERDICT_CODES.CONVICTION_ACCUMULATION;
}

/**
 * Core deterministic forensic calculation engine (§5-1).
 */
export function computeForensicMetrics({
  token = {},
  topHolders = [],
  topTraders = [],
  holdersChart = [],
  ohlcv = [],
  liquidityEvents = [],
  excludedAccounts = [],
  dataTier = DATA_TIERS.PUBLIC_FALLBACK,
  flags = [],
  solanaAudit = null,
  fetchedAtUtc = new Date().toISOString(),
}) {
  const flagSet = new Set(Array.isArray(flags) ? flags : []);
  const mint = String(token?.mint || '').trim();
  const currentPriceUsd = Math.max(0, num(token?.priceUsd, 0));

  // Pre-2023 / Base asset guard
  if (SOLANA_CONSTANTS.BASE_ASSET_MINTS.includes(mint)) {
    flagSet.add('PRE_2023_BASE_ASSET');
  }

  // ---------------------------------------------------------------------------
  // 1. Top Traders -> Behavioral HFT/MEV Filter, Bot Volume Share, COR, WSM
  // ---------------------------------------------------------------------------
  const rawTraders = Array.isArray(topTraders) ? topTraders : [];
  let totalTraderVolumeUsd = 0;
  let botTraderVolumeUsd = 0;
  const botExcludedTraders = [];

  const normalizedTraders = rawTraders.map((t) => {
    const wallet = String(t.wallet || t.address || '').trim();
    const boughtTokens = Math.max(0, num(t.boughtTokens ?? t.totalBuyTokenAmount, 0));
    const soldTokens = Math.max(0, num(t.soldTokens ?? t.totalSellTokenAmount, 0));
    const boughtUsd = Math.max(0, num(t.boughtUsd ?? t.totalBuyUsd, 0));
    const soldUsd = Math.max(0, num(t.soldUsd ?? t.totalSellUsd, 0));
    const realizedUsd = num(t.realizedUsd, 0);
    const unrealizedUsd = num(t.unrealizedUsd, 0);
    const buyCount = num(t.buyCount ?? t.totalBuyCount, 0);
    const sellCount = num(t.sellCount ?? t.totalSellCount, 0);
    const tokenBalanceNull = t.tokenBalanceNull === true;
    const avgBuyUsd = Math.max(0, num(t.avgBuyUsd, boughtTokens > 0 ? boughtUsd / boughtTokens : 0));
    const avgSellUsd = Math.max(0, num(t.avgSellUsd, soldTokens > 0 ? soldUsd / soldTokens : 0));
    const remainingTokens = tokenBalanceNull
      ? 0
      : Math.max(0, num(t.remainingTokens, boughtTokens - soldTokens));
    const remainingUsd = Math.max(
      0,
      num(t.remainingUsd, remainingTokens > 0 && currentPriceUsd > 0 ? remainingTokens * currentPriceUsd : 0)
    );
    const botInfo = classifyBotTrader({
      ...t,
      buyCount,
      sellCount,
      tokenBalanceNull,
      boughtUsd,
      soldUsd,
      avgBuyUsd,
      avgSellUsd,
      realizedUsd,
    });
    const bot = botInfo.isBot;

    const vol = boughtUsd + soldUsd;
    totalTraderVolumeUsd += vol;
    if (bot) {
      botTraderVolumeUsd += vol;
      if (wallet) {
        botExcludedTraders.push({
          wallet,
          shortWallet: t.shortWallet || shortAddress(wallet),
          reason: botInfo.reason || 'HFT_MEV_BOT',
          programName: botInfo.label || 'Behavioral HFT/MEV Filter',
          supplyPct: 0,
          category: 'HFT_MEV_BOT',
        });
      }
    }

    let liquidatedRatio = 0;
    if (boughtTokens > 0 || soldTokens > 0) {
      liquidatedRatio = clamp(soldTokens / Math.max(boughtTokens, soldTokens, EPS), 0, 1);
    } else if (realizedUsd > 0) {
      liquidatedRatio = clamp(realizedUsd / (realizedUsd + Math.max(unrealizedUsd, 0) + EPS), 0, 1);
    }

    return {
      wallet,
      shortWallet: t.shortWallet || shortAddress(wallet),
      label: t.label || t.name || null,
      isBot: bot,
      botReason: botInfo.reason,
      realizedUsd: roundTo(realizedUsd, 2),
      unrealizedUsd: roundTo(unrealizedUsd, 2),
      totalPnlUsd: roundTo(realizedUsd + unrealizedUsd, 2),
      boughtUsd: roundTo(boughtUsd, 2),
      soldUsd: roundTo(soldUsd, 2),
      buyCount,
      sellCount,
      liquidatedRatio: roundTo(liquidatedRatio, 4),
      avgBuyUsd,
      avgSellUsd,
      remainingTokens,
      remainingUsd: roundTo(remainingUsd, 2),
      _boughtTokens: boughtTokens,
      _soldTokens: soldTokens,
    };
  });

  const botVolumeShare =
    totalTraderVolumeUsd > 0 ? clamp(botTraderVolumeUsd / totalTraderVolumeUsd, 0, 1) : 0;
  const botTraderCount = normalizedTraders.filter((t) => t.isBot).length;

  // Top <=20 non-bot positive-realized directional human winners
  const positiveWinners = normalizedTraders
    .filter((t) => !t.isBot && t.realizedUsd > 0)
    .sort((a, b) => b.realizedUsd - a.realizedUsd)
    .slice(0, 20);

  let sumR = 0;
  let sumRLiq = 0;
  let top20UnrealizedUsd = 0;
  let weightedBuyNum = 0;
  let weightedBuyDen = 0;
  let weightedSellNum = 0;
  let weightedSellDen = 0;

  for (const w of positiveWinners) {
    sumR += w.realizedUsd;
    sumRLiq += w.realizedUsd * w.liquidatedRatio;
    top20UnrealizedUsd += w.unrealizedUsd;
    if (w.avgBuyUsd > 0) {
      const weight = w.boughtUsd > 0 ? w.boughtUsd : w.realizedUsd;
      weightedBuyNum += w.avgBuyUsd * weight;
      weightedBuyDen += weight;
    }
    if (w.avgSellUsd > 0) {
      const weight = w.soldUsd > 0 ? w.soldUsd : w.realizedUsd;
      weightedSellNum += w.avgSellUsd * weight;
      weightedSellDen += weight;
    }
  }

  const cor = sumR > 0 ? clamp(sumRLiq / sumR, 0, 1) : 0;
  const top20RealizedUsd = roundTo(sumR, 2);
  const winnerAvgBuyUsd = weightedBuyDen > 0 ? weightedBuyNum / weightedBuyDen : 0;
  const winnerAvgSellUsd = weightedSellDen > 0 ? weightedSellNum / weightedSellDen : 0;
  const wsm = winnerAvgBuyUsd > 0 && winnerAvgSellUsd > 0 ? winnerAvgSellUsd / winnerAvgBuyUsd : 0;

  // Build paystub.topWinners: prioritize non-bot directional human winners (keep bots transparently if 0 humans)
  const humanTradersSorted = normalizedTraders
    .filter((t) => !t.isBot)
    .sort((a, b) => b.realizedUsd - a.realizedUsd);
  const topWinnersOut = (humanTradersSorted.length > 0 ? humanTradersSorted : normalizedTraders.slice().sort((a, b) => b.realizedUsd - a.realizedUsd))
    .slice(0, 20)
    .map(({ _boughtTokens, _soldTokens, ...rest }) => rest);

  // ---------------------------------------------------------------------------
  // 2. Top Holders + Retained Winners -> Verified DEX Cost-Basis Cohort (HMO, UCG, UWS)
  // ---------------------------------------------------------------------------
  const excludedMap = new Map();
  const initialExcluded = [
    ...(Array.isArray(excludedAccounts) ? excludedAccounts : []),
    ...(Array.isArray(solanaAudit?.excludedAccounts) ? solanaAudit.excludedAccounts : []),
  ];
  for (const ex of initialExcluded) {
    const w = String(ex?.wallet || ex?.address || '').trim();
    if (!w) continue;
    if (!excludedMap.has(w)) {
      excludedMap.set(w, {
        wallet: w,
        shortWallet: ex.shortWallet || shortAddress(w),
        reason: ex.reason || 'RPC_HYGIENE_FILTER',
        programName: ex.programName || 'Solana Program',
        supplyPct: roundTo(num(ex.supplyPct, 0), 3),
        category: ex.category || 'LP_PDA',
      });
    }
  }

  const rawHolders = Array.isArray(topHolders) ? topHolders : [];
  const holdersWithCost = [];
  const seenCostWallets = new Set();
  let cexTransferVaultsExcluded = 0;

  for (const h of rawHolders) {
    const wallet = String(h.wallet || h.address || '').trim();
    const check = isExcludedHolder(h, excludedMap);
    if (check.excluded) {
      if (wallet && !excludedMap.has(wallet)) {
        excludedMap.set(wallet, {
          wallet,
          shortWallet: h.shortWallet || shortAddress(wallet),
          reason: check.reason,
          programName: check.programName,
          supplyPct: roundTo(num(h.supplyPct ?? h.percentage, 0), 3),
          category: 'LP_PDA',
        });
      }
      continue;
    }

    const balanceTokens = Math.max(0, num(h.balanceTokens ?? h.amount, 0));
    const avgBuyUsd =
      h.avgBuyUsd == null || h.avgBuyUsd === '' ? null : Math.max(0, num(h.avgBuyUsd, 0));

    // Exclude CEX cold wallets / transfer vaults with null/zero DEX cost basis from HMO & UWS dilution
    if (avgBuyUsd == null || avgBuyUsd <= 0) {
      cexTransferVaultsExcluded += 1;
      continue;
    }

    const valueUsd =
      balanceTokens > 0 && currentPriceUsd > 0
        ? balanceTokens * currentPriceUsd
        : Math.max(0, num(h.valueUsd ?? h.value, 0));
    const realizedUsd = num(h.realizedUsd, 0);
    const unrealizedUsd =
      h.unrealizedUsd != null && Number.isFinite(Number(h.unrealizedUsd))
        ? Number(h.unrealizedUsd)
        : balanceTokens > 0 && currentPriceUsd > 0
          ? balanceTokens * (currentPriceUsd - avgBuyUsd)
          : 0;

    let prr = 0;
    if (balanceTokens > 0) {
      const remCostUsd = balanceTokens * avgBuyUsd;
      prr = clamp(Math.max(realizedUsd, 0) / Math.max(remCostUsd, EPS), 0, 1);
    } else if (realizedUsd > 0 && valueUsd > 0) {
      prr = clamp(realizedUsd / Math.max(valueUsd, EPS), 0, 1);
    }

    const underwater = Boolean(currentPriceUsd > 0 && avgBuyUsd > currentPriceUsd);

    seenCostWallets.add(wallet);
    holdersWithCost.push({
      wallet,
      shortWallet: h.shortWallet || shortAddress(wallet),
      label: h.label || null,
      balanceTokens,
      valueUsd: roundTo(valueUsd, 2),
      supplyPct: roundTo(num(h.supplyPct ?? h.percentage, 0), 3),
      avgBuyUsd,
      realizedUsd: roundTo(realizedUsd, 2),
      unrealizedUsd: roundTo(unrealizedUsd, 2),
      prr: roundTo(prr, 4),
      underwater,
      accountType: h.accountType || 'EOA',
      source: 'top_holders',
    });
  }

  // Augment DEX cost-basis cohort with deduplicated non-bot top_traders still holding tokens (token_balance > 0 && avgBuyUsd > 0)
  const lpExcludedCount = excludedMap.size;
  const traderWhales = [];
  for (const t of normalizedTraders) {
    if (t.isBot || !t.wallet) continue;
    if (seenCostWallets.has(t.wallet) || excludedMap.has(t.wallet)) continue;
    if (t.remainingTokens <= 0 || t.avgBuyUsd <= 0) continue;

    const valueUsd =
      currentPriceUsd > 0 ? t.remainingTokens * currentPriceUsd : Math.max(0, t.remainingUsd);
    if (valueUsd <= 0) continue;

    const remCostUsd = t.remainingTokens * t.avgBuyUsd;
    const prr = clamp(Math.max(t.realizedUsd, 0) / Math.max(remCostUsd, EPS), 0, 1);
    const underwater = Boolean(currentPriceUsd > 0 && t.avgBuyUsd > currentPriceUsd);

    seenCostWallets.add(t.wallet);
    traderWhales.push({
      wallet: t.wallet,
      shortWallet: t.shortWallet,
      label: t.label || 'Retained Winner',
      balanceTokens: t.remainingTokens,
      valueUsd: roundTo(valueUsd, 2),
      supplyPct: 0,
      avgBuyUsd: t.avgBuyUsd,
      realizedUsd: roundTo(t.realizedUsd, 2),
      unrealizedUsd: roundTo(t.unrealizedUsd, 2),
      prr: roundTo(prr, 4),
      underwater,
      accountType: 'EOA',
      source: 'top_traders',
    });
  }

  // Append behavioral/labeled HFT & MEV bots to excludedMap for Fact-Check Drawer transparency
  for (const botEx of botExcludedTraders) {
    if (!excludedMap.has(botEx.wallet)) {
      excludedMap.set(botEx.wallet, botEx);
    }
  }

  const capTable = [...holdersWithCost, ...traderWhales]
    .sort((a, b) => b.valueUsd - a.valueUsd)
    .slice(0, 40);

  const capTableMeta = {
    auditedDexWhales: capTable.length,
    fromTopHolders: holdersWithCost.length,
    fromTopTraders: traderWhales.length,
    cexTransferVaultsExcluded,
    lpPdaExcluded: lpExcludedCount,
    hftBotsExcluded: botExcludedTraders.length,
  };

  let sumV = 0;
  let sumVPrr = 0;
  let sumVUnderwater = 0;
  let sumQCost = 0;
  let sumQ = 0;

  for (const h of capTable) {
    sumV += h.valueUsd;
    sumVPrr += h.valueUsd * h.prr;
    if (h.underwater) {
      sumVUnderwater += h.valueUsd;
    }
    if (h.avgBuyUsd != null && h.avgBuyUsd > 0 && h.balanceTokens > 0) {
      sumQCost += h.balanceTokens * h.avgBuyUsd;
      sumQ += h.balanceTokens;
    }
  }

  const hmo = sumV > 0 ? clamp(sumVPrr / sumV, 0, 1) : 0;
  const uws = sumV > 0 ? clamp(sumVUnderwater / sumV, 0, 1) : 0;
  const top40AvgCostUsd = sumQ > 0 ? sumQCost / sumQ : 0;
  const ucg = uws;

  // ---------------------------------------------------------------------------
  // 3. Holders Chart + OHLCV Alignment -> LCAS, PHD, Canyon Series
  // ---------------------------------------------------------------------------
  const sortedOhlcv = (Array.isArray(ohlcv) ? ohlcv : [])
    .map((c) => {
      const ts = Number(c.timestamp ?? c[0] ?? 0);
      const sec = ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts);
      const date = c.date || normalizeDateKey(sec);
      const close = Math.max(0, num(c.close ?? c[4], 0));
      return {
        timestamp: sec,
        date,
        open: Math.max(0, num(c.open ?? c[1], close)),
        high: Math.max(0, num(c.high ?? c[2], close)),
        low: Math.max(0, num(c.low ?? c[3], close)),
        close,
        volumeUsd: Math.max(0, num(c.volumeUsd ?? c[5], 0)),
        isInactivePool: Boolean(c.isInactivePool),
      };
    })
    .filter((c) => c.date && c.close > 0)
    .sort((a, b) => a.timestamp - b.timestamp);

  const sortedHolders = (Array.isArray(holdersChart) ? holdersChart : [])
    .map((h) => {
      const ts = Number(h.timestamp ?? h[0] ?? 0);
      const sec = ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts);
      const date = h.date || normalizeDateKey(sec);
      const holderCount = Math.max(0, Math.round(num(h.holderCount ?? h.value ?? h[1], 0)));
      return { timestamp: sec, date, holderCount };
    })
    .filter((h) => h.date && h.holderCount > 0)
    .sort((a, b) => a.timestamp - b.timestamp);

  const normalizedLiqEvents = (Array.isArray(liquidityEvents) ? liquidityEvents : [])
    .map((ev) => {
      const ts = Number(ev.timestamp || (ev.date ? Date.parse(ev.date) / 1000 : 0));
      const sec = ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts);
      return {
        date: ev.date || normalizeDateKey(sec),
        timestamp: sec,
        type: String(ev.type || 'remove').toLowerCase(),
        amountUsd: roundTo(Math.max(0, num(ev.amountUsd, 0)), 2),
        txHash: String(ev.txHash || ''),
        dexId: String(ev.dexId || token?.topPoolDexId || ''),
      };
    })
    .filter((ev) => ev.date);

  const liqByDate = new Map();
  for (const ev of normalizedLiqEvents) {
    if (!liqByDate.has(ev.date) || ev.amountUsd > liqByDate.get(ev.date).amountUsd) {
      liqByDate.set(ev.date, ev);
    }
  }

  const priceByDate = new Map();
  for (const c of sortedOhlcv) {
    priceByDate.set(c.date, c);
  }
  const holderByDate = new Map();
  for (const h of sortedHolders) {
    holderByDate.set(h.date, h);
  }

  const isShortHistory = sortedHolders.length < 2;
  if (isShortHistory) {
    flagSet.add('SHORT_HISTORY');
  }

  let lcas = 0;
  let phd = 0;
  let holderGrowthRatio = 0;
  let priceReturnRatio = null;

  // Analyst sends up to 90 daily candles for the chart. The report uses
  // the most recent 30 UTC calendar dates, including the latest close.
  const lastDay = Date.parse(sortedOhlcv.at(-1)?.date);
  const priceWindow = sortedOhlcv.filter(c => Date.parse(c.date) >= lastDay - 29 * 86400000);
  if (priceWindow.length >= 2) {
    const pFirst = priceWindow[0].close;
    const pLast = priceWindow.at(-1).close;
    if (pFirst > 0) {
      priceReturnRatio = (pLast - pFirst) / pFirst;
    }
  }

  if (!isShortHistory) {
    // Align holder points with closest OHLCV close on or before that date
    const aligned = [];
    let lastKnownPrice = sortedOhlcv[0]?.close || currentPriceUsd;
    for (const h of sortedHolders) {
      const exact = priceByDate.get(h.date);
      if (exact) {
        lastKnownPrice = exact.close;
      } else if (sortedOhlcv.length > 0) {
        for (const c of sortedOhlcv) {
          if (c.timestamp <= h.timestamp) lastKnownPrice = c.close;
        }
      }
      aligned.push({
        date: h.date,
        timestamp: h.timestamp,
        holderCount: h.holderCount,
        priceUsd: lastKnownPrice || currentPriceUsd,
      });
    }

    const pMax = aligned.reduce((m, pt) => Math.max(m, pt.priceUsd), 0);
    let totalPosDelta = 0;
    let lateCrowdDelta = 0;

    for (let i = 1; i < aligned.length; i++) {
      const dH = aligned[i].holderCount - aligned[i - 1].holderCount;
      if (dH > 0) {
        totalPosDelta += dH;
        const cD = aligned[i].priceUsd;
        const nearSellCeiling = winnerAvgSellUsd > 0 && cD >= 0.85 * winnerAvgSellUsd;
        const postPeakDrawdown = pMax > 0 && cD < 0.85 * pMax;
        if (nearSellCeiling || postPeakDrawdown) {
          lateCrowdDelta += dH;
        }
      }
    }

    lcas = totalPosDelta > 0 ? clamp(lateCrowdDelta / Math.max(totalPosDelta, 1), 0, 1) : 0;

    const first = aligned[0];
    const last = aligned[aligned.length - 1];
    holderGrowthRatio = (last.holderCount - first.holderCount) / Math.max(first.holderCount, 1);
    // Holder sampling must never change the OHLCV return window.
    if (priceReturnRatio !== null) phd = clamp((holderGrowthRatio - priceReturnRatio) / (1 + Math.abs(priceReturnRatio)), -1, 1);
  }

  // ---------------------------------------------------------------------------
  // 4. Composite HDS (with SHORT_HISTORY weight renormalization) & Verdict
  // ---------------------------------------------------------------------------
  let rawHds;
  if (isShortHistory) {
    // Auto-renormalize weights over (COR, HMO, UWS)
    rawHds = 100 * (0.45 * cor + 0.3 * hmo + 0.25 * uws);
  } else {
    rawHds = 100 * (0.35 * cor + 0.25 * hmo + 0.25 * lcas + 0.15 * Math.max(phd, 0));
  }
  const hds = roundTo(clamp(rawHds, 0, 100), 1);

  const verdictCode = classifyVerdict({
    hds,
    cor,
    hmo,
    uws,
    holderGrowthRatio,
    priceReturnRatio,
    botVolumeShare,
    humanWinnerCount: positiveWinners.length,
    botTraderCount,
    totalTraderCount: normalizedTraders.length,
  });

  const holderGrowthPct = isShortHistory ? null : roundTo(holderGrowthRatio * 100, 2);
  const priceReturnPct = priceReturnRatio === null ? null : roundTo(priceReturnRatio * 100, 2);
  const verdictBase = VERDICTS[verdictCode] || VERDICTS[VERDICT_CODES.CONVICTION_ACCUMULATION];
  const verdict = {
    ...verdictBase,
    summary: buildVerdictSummary(verdictCode, {
      holderGrowthPct,
      priceReturnPct,
      shortHistory: isShortHistory,
    }),
    hds,
  };

  // ---------------------------------------------------------------------------
  // 5. Extraction Canyon Series Assembly
  // ---------------------------------------------------------------------------
  const allDates = Array.from(
    new Set([...sortedOhlcv.map((c) => c.date), ...sortedHolders.map((h) => h.date)])
  ).sort();

  const canyon = [];
  let rollingPrice = sortedOhlcv[0]?.close || currentPriceUsd;
  let rollingHolders = null;

  for (const d of allDates) {
    const c = priceByDate.get(d);
    const h = holderByDate.get(d);
    if (c) rollingPrice = c.close;
    if (h) rollingHolders = h.holderCount;
    const ts = c?.timestamp || h?.timestamp || Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000);
    canyon.push({
      date: d,
      timestamp: ts,
      priceUsd: rollingPrice,
      holderCount: h ? h.holderCount : rollingHolders,
      isInactivePool: Boolean(c?.isInactivePool),
      liquidityEvent: liqByDate.get(d) || null,
    });
  }

  const metrics = {
    cor: roundTo(cor, 4),
    hmo: roundTo(hmo, 4),
    lcas: roundTo(lcas, 4),
    phd: roundTo(phd, 4),
    ucg: roundTo(ucg, 4),
    uws: roundTo(uws, 4),
    wsm: roundTo(wsm, 2),
    hds,
    top20RealizedUsd,
    top20UnrealizedUsd: roundTo(top20UnrealizedUsd, 2),
    positiveWinnerCount: positiveWinners.length,
    winnerAvgBuyUsd: winnerAvgBuyUsd > 0 ? Number(winnerAvgBuyUsd.toPrecision(6)) : 0,
    winnerAvgSellUsd: winnerAvgSellUsd > 0 ? Number(winnerAvgSellUsd.toPrecision(6)) : 0,
    top40AvgCostUsd: top40AvgCostUsd > 0 ? Number(top40AvgCostUsd.toPrecision(6)) : 0,
    holderGrowthPct,
    priceReturnPct,
    botVolumeShare: roundTo(botVolumeShare, 4),
    auditedDexWhales: capTableMeta.auditedDexWhales,
    cexVaultsExcluded: capTableMeta.cexTransferVaultsExcluded,
    hftBotsExcluded: capTableMeta.hftBotsExcluded,
  };

  // ---------------------------------------------------------------------------
  // 6. Provenance Citations [1..6+] (Strict left-to-right broadsheet & KPI order)
  // ---------------------------------------------------------------------------
  const slot = solanaAudit?.slot ?? null;
  const cgTokenUrl = mint ? `https://www.geckoterminal.com/solana/tokens/${mint}` : 'https://www.coingecko.com/en/api';
  const solscanTokenUrl = mint ? `https://solscan.io/token/${mint}` : 'https://solscan.io';
  const sourceLabel =
    dataTier === DATA_TIERS.ANALYST
      ? 'CoinGecko Analyst API'
      : dataTier === DATA_TIERS.SNAPSHOT_VERIFIED
        ? 'Illustrative case • synthetic wallets'
        : 'GeckoTerminal Public API';
  const cohortSummary = `${capTableMeta.auditedDexWhales} DEX cost-basis whales audited (${capTableMeta.fromTopHolders} top_holders + ${capTableMeta.fromTopTraders} retained winners) · ${capTableMeta.cexTransferVaultsExcluded} CEX/transfer vaults excluded`;

  const citations = [
    createCitation({
      id: 'c1',
      index: 1,
      metricKey: 'cor',
      label: 'Top-Trader Cash-Out Ratio (COR) & Realized Profit',
      displayValue: `${Math.round(metrics.cor * 100)}% weighted cash-out ratio (${formatUsdShort(metrics.top20RealizedUsd)} profit)`,
      formula: 'COR = sum(R_i * Liquidated_i) / sum(R_i), Liquidated_i = S_i / max(B_i, S_i, eps)',
      substitution: flagSet.has('PRE_2023_BASE_ASSET')
        ? 'PRE_2023_BASE_ASSET guard active: top_traders empty => COR = 0, top20RealizedUsd = $0'
        : `${positiveWinners.length} non-bot directional winners (${botExcludedTraders.length} HFT/MEV bots stripped); sum(R_i) = ${formatUsdShort(sumR)}; sum(R_i*Liq_i) = ${formatUsdShort(sumRLiq)} => COR = ${metrics.cor} (botVolShare = ${Math.round(metrics.botVolumeShare * 100)}%)`,
      endpoint:
        dataTier === DATA_TIERS.ANALYST
          ? `/onchain/networks/solana/tokens/${mint}/top_traders?traders=50&sort=realized_pnl_usd_desc&include_address_label=true`
          : `/networks/solana/pools/${token?.topPoolAddress || 'top_pool'}/trades`,
      fetchedAtUtc,
      slot,
      source: sourceLabel,
      externalUrl: cgTokenUrl,
      notes:
        metrics.wsm > 0
          ? `Winner Spread Multiple (WSM) = ${metrics.wsm}x across ${positiveWinners.length} profitable wallets (weighted avg buy ${formatPrice(metrics.winnerAvgBuyUsd)} -> weighted avg sell ${formatPrice(metrics.winnerAvgSellUsd)}). ${botExcludedTraders.length} labeled/behavioral HFT & MEV accounts excluded.`
          : `${botExcludedTraders.length} labeled/behavioral HFT, MEV, and zero-spread churn accounts excluded from COR numerator.`,
    }),
    createCitation({
      id: 'c2',
      index: 2,
      metricKey: 'hmo',
      label: 'House-Money Overhang (HMO) · cost covered by realized profit',
      displayValue: `${Math.round(metrics.hmo * 100)}% cost coverage`,
      formula: 'PRR_j = clip(max(r_j, 0) / max(q_j * avgBuy_j, eps), 0, 1); HMO = sum(V_j * PRR_j) / sum(V_j)',
      substitution: `${capTable.length} DEX cost-basis whales; sum(V_j) = ${formatUsdShort(sumV)}; sum(V_j*PRR_j) = ${formatUsdShort(sumVPrr)} => HMO = ${metrics.hmo}`,
      endpoint:
        dataTier === DATA_TIERS.ANALYST
          ? `/onchain/networks/solana/tokens/${mint}/top_holders?holders=40&include_pnl_details=true`
          : `/networks/solana/tokens/${mint}?include=top_pools`,
      fetchedAtUtc,
      slot,
      source: sourceLabel,
      externalUrl: cgTokenUrl,
      notes: `${cohortSummary}. ${lpExcludedCount} liquidity, burn or program accounts excluded. Coverage is capped per wallet. Holdings can still lose value.`,
    }),
    createCitation({
      id: 'c3',
      index: 3,
      metricKey: 'holderGrowthPct',
      label: '30-Day Holder Wave & Late-Crowd Arrival (LCAS / PHD)',
      displayValue: isShortHistory
        ? 'SHORT HISTORY'
        : `${metrics.holderGrowthPct >= 0 ? '+' : ''}${metrics.holderGrowthPct}% holders · LCAS ${Math.round(metrics.lcas * 100)}%`,
      formula: 'LCAS = sum(dH > 0 at C >= 0.85*P_sell or C < 0.85*P_max) / sum(dH > 0); PHD = clip((g_H - r_P)/(1 + |r_P|), -1, 1)',
      substitution: isShortHistory
        ? `holders_chart points = ${sortedHolders.length} (< 2); LCAS = 0, PHD = 0 (SHORT_HISTORY renormalized)`
        : `g_H = ${roundTo(holderGrowthRatio, 4)}, r_P = ${priceReturnRatio === null ? 'unknown' : roundTo(priceReturnRatio, 4)} => PHD = ${metrics.phd}; LCAS = ${metrics.lcas}`,
      endpoint:
        dataTier === DATA_TIERS.ANALYST
          ? `/onchain/networks/solana/tokens/${mint}/holders_chart?days=30`
          : `/networks/solana/tokens/${mint}?include=top_pools`,
      fetchedAtUtc,
      slot,
      source: sourceLabel,
      externalUrl: cgTokenUrl,
      notes: isShortHistory
        ? 'Fewer than 2 historical holder points available; HDS weights automatically renormalized.'
        : `Aligned across ${sortedHolders.length} daily holder points and ${sortedOhlcv.length} OHLCV candles.`,
    }),
    createCitation({
      id: 'c4',
      index: 4,
      metricKey: 'uws',
      label: 'Underwater Cap-Table Gravity (UWS & Audited DEX Cost Basis)',
      displayValue: `${Math.round(metrics.uws * 100)}% underwater · avg cost ${formatPrice(metrics.top40AvgCostUsd)}`,
      formula: 'C_40 = sum(q_j * c_j) / sum(q_j); UWS = sum(V_j where c_j > P_now) / sum(V_j)',
      substitution: `P_now = ${formatPrice(currentPriceUsd)}, C_40 = ${formatPrice(metrics.top40AvgCostUsd)}; underwater V = ${formatUsdShort(sumVUnderwater)} / ${formatUsdShort(sumV)} => UWS = ${metrics.uws}`,
      endpoint:
        dataTier === DATA_TIERS.ANALYST
          ? `/onchain/networks/solana/tokens/${mint}/top_holders?holders=40&include_pnl_details=true`
          : `/networks/solana/tokens/${mint}?include=top_pools`,
      fetchedAtUtc,
      slot,
      source: sourceLabel,
      externalUrl: solscanTokenUrl,
      notes: `${cohortSummary}. Measures share of verified DEX cost-basis whale value sitting below weighted entry price.`,
    }),
    createCitation({
      id: 'c5',
      index: 5,
      metricKey: 'solanaAudit',
      label: 'Solana On-Chain Fine-Print & LP/HFT/MEV Hygiene Audit',
      displayValue: solanaAudit
        ? `${solanaAudit.isToken2022 ? 'Token-2022' : 'SPL Token'} · Slot #${solanaAudit.slot ?? 'N/A'}`
        : `${excludedMap.size} LP/PDA/HFT excluded`,
      formula: 'getAccountInfo(mint, jsonParsed) + getMultipleAccounts(topHolderOwners) + behavioral HFT filter',
      substitution: solanaAudit
        ? `program = ${solanaAudit.program || 'spl-token'}, mintAuth = ${solanaAudit.mintAuthority ? 'LIVE' : 'revoked'}, freezeAuth = ${solanaAudit.freezeAuthority ? 'LIVE' : 'revoked'}, excludedLP = ${lpExcludedCount}, excludedHFT = ${botExcludedTraders.length}`
        : `excludedAccounts = ${excludedMap.size} (${lpExcludedCount} LP/PDA + ${botExcludedTraders.length} HFT/MEV bots)`,
      endpoint: 'rpc:getAccountInfo(jsonParsed)+getMultipleAccounts',
      fetchedAtUtc,
      slot,
      source: 'Solana Mainnet RPC',
      externalUrl: solscanTokenUrl,
      notes: 'Uses jsonParsed mint inspection and owner-program lookup exclusively via allowlisted public RPC methods.',
    }),
    createCitation({
      id: 'c6',
      index: 6,
      metricKey: 'hds',
      label: 'Composite Harvest Divergence Score (HDS) & Zero-DB Ledger',
      displayValue: `${metrics.hds} / 100 (${verdict.label})`,
      formula: isShortHistory
        ? 'HDS = 100 * (0.45*COR + 0.30*HMO + 0.25*UWS) [SHORT_HISTORY renormalized]'
        : 'HDS = 100 * (0.35*COR + 0.25*HMO + 0.25*LCAS + 0.15*max(PHD, 0))',
      substitution: isShortHistory
        ? `100 * (0.45*${metrics.cor} + 0.30*${metrics.hmo} + 0.25*${metrics.uws}) = ${metrics.hds}`
        : `100 * (0.35*${metrics.cor} + 0.25*${metrics.hmo} + 0.25*${metrics.lcas} + 0.15*${roundTo(Math.max(metrics.phd, 0), 4)}) = ${metrics.hds}`,
      endpoint: `/api/dossier/${mint}`,
      fetchedAtUtc,
      slot,
      source: 'WhoGotPaid Forensic Engine',
      externalUrl: cgTokenUrl,
      notes: APP_META.customMetricDisclaimer,
    }),
  ];

  if (normalizedLiqEvents.length > 0) {
    const totalRemoved = normalizedLiqEvents
      .filter((e) => e.type.includes('remove') || e.type.includes('withdraw'))
      .reduce((acc, e) => acc + e.amountUsd, 0);
    citations.push(
      createCitation({
        id: 'c7',
        index: 7,
        metricKey: 'liquidityEvents',
        label: 'Pool Liquidity Events (Gated DEX Tape)',
        displayValue: `${normalizedLiqEvents.length} events (${formatUsdShort(totalRemoved)} removed)`,
        formula: 'Gated fetch when topPoolDexId in {pumpswap, meteora-damm-v2}',
        substitution: `${normalizedLiqEvents.length} liquidity events recorded on ${token?.topPoolDexId || 'supported DEX'}`,
        endpoint: `/onchain/networks/solana/pools/${token?.topPoolAddress || 'pool'}/liquidity_events`,
        fetchedAtUtc,
        slot,
        source: sourceLabel,
        externalUrl: cgTokenUrl,
        notes: 'Only queried for CoinGecko-supported Solana liquidity_events DEX IDs.',
      })
    );
  }

  return {
    verdict,
    metrics,
    flags: Array.from(flagSet),
    series: {
      canyon,
      bands: {
        winnerAvgBuyUsd: metrics.winnerAvgBuyUsd,
        winnerAvgSellUsd: metrics.winnerAvgSellUsd,
        top40AvgCostUsd: metrics.top40AvgCostUsd,
        currentPriceUsd,
      },
      liquidityEvents: normalizedLiqEvents,
    },
    paystub: {
      topWinners: topWinnersOut,
      capTable,
      capTableMeta,
      excludedAccounts: Array.from(excludedMap.values()),
    },
    citations,
  };
}

/**
 * Assembles the full canonical WhoGotPaid Dossier matching `src/contracts/dossier-schema.mjs`.
 */
export async function assembleDossier({
  mint,
  bundle,
  solanaAudit = null,
  subrequests = 0,
  kvWrites = 0,
}) {
  const fetchedAtUtc = bundle?.fetchedAtUtc || new Date().toISOString();
  const dataTier = bundle?.dataTier || DATA_TIERS.PUBLIC_FALLBACK;
  const token = {
    symbol: bundle?.token?.symbol || 'UNKNOWN',
    name: bundle?.token?.name || 'Unknown Solana Token',
    mint: mint || bundle?.token?.mint || '',
    priceUsd: num(bundle?.token?.priceUsd, 0),
    fdvUsd: num(bundle?.token?.fdvUsd, 0),
    marketCapUsd: num(bundle?.token?.marketCapUsd, 0),
    volume24hUsd: num(bundle?.token?.volume24hUsd, 0),
    priceChange24hPct: roundTo(num(bundle?.token?.priceChange24hPct, 0), 2),
    topPoolAddress: bundle?.token?.topPoolAddress || null,
    topPoolDexId: bundle?.token?.topPoolDexId || null,
    imageUrl: bundle?.token?.imageUrl || null,
    holderCountCurrent:
      bundle?.token?.holderCountCurrent != null
        ? Math.round(num(bundle.token.holderCountCurrent, 0))
        : null,
  };

  const forensic = computeForensicMetrics({
    token,
    topHolders: bundle?.topHolders || [],
    topTraders: bundle?.topTraders || [],
    holdersChart: bundle?.holdersChart || [],
    ohlcv: bundle?.ohlcv || [],
    liquidityEvents: bundle?.liquidityEvents || [],
    excludedAccounts: bundle?.excludedAccounts || [],
    dataTier,
    flags: bundle?.flags || [],
    solanaAudit,
    fetchedAtUtc,
  });

  // Backfill holderCountCurrent from latest holdersChart point if absent
  if (token.holderCountCurrent == null && forensic.series.canyon.length > 0) {
    const lastWithHolders = [...forensic.series.canyon].reverse().find((p) => p.holderCount != null);
    if (lastWithHolders) token.holderCountCurrent = lastWithHolders.holderCount;
  }

  const example = dataTier === DATA_TIERS.SNAPSHOT_VERIFIED;
  const scoreAvailable = example || (dataTier === DATA_TIERS.ANALYST &&
    Boolean(token.priceUsd > 0 && bundle?.topHolders?.length && bundle?.topTraders?.length &&
      forensic.paystub.capTable.some(h => h.avgBuyUsd > 0 && h.balanceTokens > 0) &&
      forensic.paystub.topWinners.length));
  if (!scoreAvailable) {
    forensic.verdict = { code: 'INSUFFICIENT_DATA', label: 'Market preview', tone: 'slate', hds: null };
    forensic.metrics = Object.fromEntries(Object.keys(forensic.metrics).map(key => [key, null]));
    forensic.citations = [];
  } else if (example) {
    forensic.citations = forensic.citations.map(c => ({
      ...c, endpoint: 'Illustrative case inputs', slot: null, externalUrl: null,
      source: 'Example wallet history', notes: 'Illustrative inputs. ' + (c.notes || ''),
    }));
  }
  const headline = !scoreAvailable ? {
    text: 'Wallet history is incomplete. A pool trade alone cannot show who profited.',
    segments: [],
  } : generateEditorialHeadline({
    token,
    example,
    verdict: forensic.verdict,
    metrics: forensic.metrics,
    flags: forensic.flags,
    citations: forensic.citations,
  });

  const normalizedSolanaAudit = solanaAudit || {
    slot: null,
    rpcUrl: null,
    program: 'spl-token',
    isToken2022: false,
    supplyRaw: null,
    supplyUi: null,
    decimals: null,
    mintAuthority: null,
    freezeAuthority: null,
    extensions: [],
    finePrintBadges: [],
    referenceKey: null,
    onChainReceipts: [],
  };

  const digestPayload = {
    schemaVersion: DOSSIER_SCHEMA_VERSION,
    mint: token.mint,
    dataTier,
    fetchedAtUtc,
    verdictCode: forensic.verdict.code,
    metrics: forensic.metrics,
    slot: example ? null : normalizedSolanaAudit.slot ?? null,
  };
  const digestSha256 = await computeSha256Hex(digestPayload);

  return {
    schemaVersion: DOSSIER_SCHEMA_VERSION,
    mint: token.mint,
    token,
    dataTier,
    scoreAvailable,
    marketLive: bundle?.marketLive ?? dataTier === DATA_TIERS.ANALYST,
    liveMarket: bundle?.liveMarket ?? null,
    tierNote:
      bundle?.tierNote ||
      (dataTier === DATA_TIERS.ANALYST
        ? 'Live CoinGecko Analyst API + Solana Mainnet RPC.'
        : dataTier === DATA_TIERS.SNAPSHOT_VERIFIED
          ? 'Illustrative wallet history. Market data is shown separately.'
          : 'Public GeckoTerminal live market preview; connect CoinGecko Analyst for lifetime wallet PnL and 30-day holder curves.'),
    flags: forensic.flags,
    fetchedAtUtc,
    verdict: forensic.verdict,
    metrics: forensic.metrics,
    headline,
    series: forensic.series,
    paystub: forensic.paystub,
    solanaAudit: normalizedSolanaAudit,
    citations: forensic.citations,
    digestSha256,
    telemetry: {
      subrequests: Math.max(0, Math.round(num(subrequests, 0))),
      kvWrites: Math.max(0, Math.round(num(kvWrites, 0))),
      cpuNote: 'Deterministic JavaScript calculations',
    },
    attribution: {
      text: APP_META.attributionText,
      url: APP_META.attributionUrl,
      customMetricDisclaimer: APP_META.customMetricDisclaimer,
    },
  };
}
