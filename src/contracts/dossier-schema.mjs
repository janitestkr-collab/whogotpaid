/**
 * WhoGotPaid — Shared Frozen Contract Schema (Step 0)
 * Zero external dependencies; pure ESM shared across W1 (Forensics), W2 (Solana/API), and W3 (UI/Media).
 */

export const APP_META = Object.freeze({
  name: 'WhoGotPaid',
  subtitle: 'The Solana Harvest & Cost-Basis Broadsheet',
  version: '1.0.0',
  publicBaseUrl: 'https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev',
  attributionText: 'Data provided by CoinGecko',
  attributionUrl: 'https://www.coingecko.com/en/api',
  customMetricDisclaimer:
    'Harvest Divergence Score (HDS), COR, HMO, LCAS, UWS, and editorial verdicts are proprietary WhoGotPaid forensic calculations derived from CoinGecko and Solana RPC data — not official CoinGecko fields.',
});

export const API_ROUTES = Object.freeze({
  HEALTH: '/api/health',
  FLAGSHIPS: '/api/flagships',
  DOSSIER_PREFIX: '/api/dossier/',
  PEDIGREE_PREFIX: '/api/pedigree/',
  WALLET_PREFIX: '/api/wallet/',
  PUBLISH: '/api/publish',
  WIDGET_PREFIX: '/api/widget/',
  ACTIONS_JSON: '/actions.json',
  ACTION_STAMP_PREFIX: '/api/actions/stamp/',
  PERMALINK_PREFIX: '/r/',
  TOKEN_PAGE_PREFIX: '/t/',
  OG_IMAGE_PREFIX: '/og/',
  EMBED_PREFIX: '/embed/',
  WALLET_PAGE_PREFIX: '/w/',
});

export const DATA_TIERS = Object.freeze({
  ANALYST: 'ANALYST',
  SNAPSHOT_VERIFIED: 'SNAPSHOT_VERIFIED',
  PUBLIC_FALLBACK: 'PUBLIC_FALLBACK',
});

export const VERDICT_CODES = Object.freeze({
  CROWD_HARVESTED: 'CROWD_HARVESTED',
  HOUSE_MONEY_OVERHANG: 'HOUSE_MONEY_OVERHANG',
  MIXED_EXITS: 'MIXED_EXITS',
  SILENT_DISTRIBUTION: 'SILENT_DISTRIBUTION',
  UNDERWATER_STANDOFF: 'UNDERWATER_STANDOFF',
  CONVICTION_ACCUMULATION: 'CONVICTION_ACCUMULATION',
  BOT_MEV_CHURN: 'BOT_MEV_CHURN',
});

export const VERDICTS = Object.freeze({
  [VERDICT_CODES.CROWD_HARVESTED]: Object.freeze({
    code: VERDICT_CODES.CROWD_HARVESTED,
    label: 'CROWD HARVESTED',
    tone: 'crimson',
    color: '#C42B2B',
    bg: '#FCEAEA',
    border: '#E8B3B3',
    archetypeSlug: 'crowd-harvested',
    summary: 'Realized cash-outs were high across audited winners.',
  }),
  [VERDICT_CODES.HOUSE_MONEY_OVERHANG]: Object.freeze({
    code: VERDICT_CODES.HOUSE_MONEY_OVERHANG,
    label: 'HOUSE-MONEY OVERHANG',
    tone: 'amber',
    color: '#93500A',
    bg: '#FDF3E7',
    border: '#E9CFA8',
    archetypeSlug: 'house-money-overhang',
    summary: 'Realized gains covered much of the remaining purchase cost.',
  }),
  [VERDICT_CODES.MIXED_EXITS]: Object.freeze({
    code: VERDICT_CODES.MIXED_EXITS,
    label: 'PARTIAL EXITS',
    tone: 'amber',
    color: '#93500A',
    bg: '#FDF3E7',
    border: '#E9CFA8',
    archetypeSlug: 'partial-exits',
    summary: 'The profit-weighted cash-out ratio reached at least half.',
  }),
  [VERDICT_CODES.SILENT_DISTRIBUTION]: Object.freeze({
    code: VERDICT_CODES.SILENT_DISTRIBUTION,
    label: 'SILENT DISTRIBUTION',
    tone: 'crimson',
    color: '#C42B2B',
    bg: '#FCEAEA',
    border: '#E8B3B3',
    archetypeSlug: 'silent-distribution',
    summary: 'Audited winners reduced their positions.',
  }),
  [VERDICT_CODES.UNDERWATER_STANDOFF]: Object.freeze({
    code: VERDICT_CODES.UNDERWATER_STANDOFF,
    label: 'UNDERWATER STANDOFF',
    tone: 'amber',
    color: '#93500A',
    bg: '#FDF3E7',
    border: '#E9CFA8',
    archetypeSlug: 'underwater-standoff',
    summary: 'Much of the value in the sample was below its purchase price.',
  }),
  [VERDICT_CODES.CONVICTION_ACCUMULATION]: Object.freeze({
    code: VERDICT_CODES.CONVICTION_ACCUMULATION,
    label: 'CONVICTION ACCUMULATION',
    tone: 'forest',
    color: '#1B6E4B',
    bg: '#E8F5EE',
    border: '#B1DBC4',
    archetypeSlug: 'conviction-accumulation',
    summary: 'Top winners retain majority exposure with low realized extraction.',
  }),
  [VERDICT_CODES.BOT_MEV_CHURN]: Object.freeze({
    code: VERDICT_CODES.BOT_MEV_CHURN,
    label: 'BOT / MEV CHURN',
    tone: 'slate',
    color: '#374151',
    bg: '#EEF0F3',
    border: '#CBD2DA',
    archetypeSlug: 'bot-mev-churn',
    summary: 'Top trader flow is dominated by labeled MEV, arbitrage, or zero-spread churn loops.',
  }),
});

/**
 * Single source of truth for 30-day holder direction wording across headlines,
 * dossier verdict summaries, UI strips, and exported 1200x630 forensic cards.
 */
export { describeHolderDirection } from '../../public/directions.js';
import { trendSummary } from '../../public/directions.js';

export function buildVerdictSummary(verdictCode, metrics = {}) {
  const base = VERDICTS[verdictCode] || VERDICTS[VERDICT_CODES.CONVICTION_ACCUMULATION];
  return base.summary + ' ' + trendSummary(metrics, metrics.shortHistory);
}

export const FLAGSHIPS = Object.freeze([
  Object.freeze({
    symbol: 'TRUMP',
    name: 'OFFICIAL TRUMP',
    mint: '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN',
    decimals: 6,
    launchEra: '2025-01',
    category: 'Political Mega-Launch',
    tagline: 'High cash-outs and rising holder counts',
  }),
  Object.freeze({
    symbol: 'FARTCOIN',
    name: 'Fartcoin',
    mint: '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump',
    decimals: 6,
    launchEra: '2024-10',
    category: 'Pump.fun Graduate',
    tagline: 'Bonding-curve winners vs. migrated DEX crowd',
  }),
  Object.freeze({
    symbol: 'CLAUDIA',
    name: 'Claudia',
    mint: '2j5SaS7xy776qCBpyPQbZjyQSAtKiFgrwjfErthnW2ZM',
    decimals: 6,
    launchEra: '2026-10',
    category: 'PumpSwap Long-Tail',
    tagline: 'PumpSwap liquidity events vs. silent holder-growth distribution',
  }),
  Object.freeze({
    symbol: 'SPX',
    name: 'SPX6900 (Wormhole)',
    mint: 'J3NKxxXZcnNiMjKw9hYb2K4LUxgwB6t1FtPtQVsv3KFr',
    decimals: 8,
    launchEra: '2024-09',
    category: 'Cycle Meme Benchmark',
    tagline: 'Deep DEX whale cost-basis wall & underwater standoff',
  }),
  Object.freeze({
    symbol: 'WIF',
    name: 'dogwifhat',
    mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    decimals: 6,
    launchEra: '2023-11',
    category: 'High-Turnover Meme',
    tagline: 'HFT/MEV router churn vs. directional whale exits',
  }),
  Object.freeze({
    symbol: 'JUP',
    name: 'Jupiter',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    decimals: 6,
    launchEra: '2024-01',
    category: 'Core DeFi Bluechip',
    tagline: 'Governance holder conviction vs. active rotation',
  }),
]);

export const FLAGSHIP_BY_MINT = Object.freeze(
  Object.fromEntries(FLAGSHIPS.map((f) => [f.mint, f]))
);

export const FLAGSHIP_BY_SYMBOL = Object.freeze(
  Object.fromEntries(FLAGSHIPS.map((f) => [f.symbol.toUpperCase(), f]))
);

export const SOLANA_CONSTANTS = Object.freeze({
  MAINNET_RPCS: Object.freeze([
    'https://api.zan.top/solana-mainnet',
    'https://solana-rpc.publicnode.com',
    'https://api.mainnet-beta.solana.com',
  ]),
  MEMO_PROGRAM_ID: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  SYSTEM_PROGRAM_ID: '11111111111111111111111111111111',
  TOKEN_PROGRAM_ID: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  TOKEN_2022_PROGRAM_ID: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  SQUADS_V3_PROGRAM_ID: 'SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu',
  SQUADS_V4_PROGRAM_ID: 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf',
  CAIP2_MAINNET: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  ACTION_VERSION: '2.1.3',
  LIQUIDITY_EVENT_DEX_IDS: Object.freeze(['pumpswap', 'meteora-damm-v2']),
  BASE_ASSET_MINTS: Object.freeze([
    'So11111111111111111111111111111111111111112',
    'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  ]),
  KNOWN_DEX_PROGRAMS: Object.freeze({
    '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'Raydium AMM v4',
    CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: 'Raydium CLMM',
    CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: 'Raydium CPMM',
    '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1': 'Raydium Authority',
    whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: 'Orca Whirlpool',
    LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: 'Meteora DLMM',
    Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: 'Meteora Pools',
    cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: 'Meteora DAMM v2',
    '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': 'Pump.fun',
    pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: 'PumpSwap AMM',
    PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY: 'Phoenix DEX',
    JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: 'Jupiter Aggregator',
    '1nc1nerator11111111111111111111111111111111': 'Burn Incinerator',
  }),
});

export const BUDGET_LIMITS = Object.freeze({
  MAX_KV_WRITES_PER_DAY: 850,
  EDGE_CACHE_TTL_SECONDS: 900,
  PUBLISH_KV_TTL_SECONDS: 2592000, // 30 days
  MAX_PNG_BYTES: 256 * 1024,
  OG_WIDTH: 1200,
  OG_HEIGHT: 630,
  MAX_COUNTER_CLAIM_CHARS: 80,
});

export class InputValidationError extends Error {
  constructor(message, code = 'INVALID_INPUT', status = 400) {
    super(message);
    this.name = 'InputValidationError';
    this.code = code;
    this.status = status;
  }
}

const BASE58_ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(value) {
  return typeof value === 'string' && BASE58_ADDR_RE.test(value.trim());
}

export function assertValidSolanaAddress(value, label = 'Solana address') {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!BASE58_ADDR_RE.test(clean)) {
    throw new InputValidationError(`Invalid ${label}: expected Base58 Solana public key (32-44 chars).`);
  }
  return clean;
}

export function shortAddress(addr, head = 4, tail = 4) {
  if (typeof addr !== 'string' || addr.length <= head + tail + 3) return String(addr || '');
  return `${addr.slice(0, head)}...${addr.slice(-tail)}`;
}

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function roundTo(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/**
 * Creates a standardized CitationRecord for Progressive Disclosure Fact-Check Drawer.
 */
export function createCitation({
  id,
  index,
  metricKey,
  label,
  displayValue,
  formula,
  substitution,
  endpoint,
  fetchedAtUtc,
  slot = null,
  source = 'CoinGecko',
  externalUrl = null,
  notes = '',
}) {
  return {
    id: id || `c${index}`,
    index: Number(index),
    metricKey: String(metricKey || ''),
    label: String(label || ''),
    displayValue: String(displayValue || ''),
    formula: String(formula || ''),
    substitution: String(substitution || ''),
    endpoint: String(endpoint || ''),
    fetchedAtUtc: fetchedAtUtc || new Date().toISOString(),
    slot: slot == null ? null : Number(slot),
    source: String(source || 'CoinGecko'),
    externalUrl: externalUrl || null,
    notes: String(notes || ''),
  };
}

/**
 * Pure WebCrypto SHA-256 hex digest (compatible with Node 20+/24 and Cloudflare Workers).
 */
export async function computeSha256Hex(input) {
  const bytes =
    input instanceof Uint8Array
      ? input
      : new TextEncoder().encode(typeof input === 'string' ? input : JSON.stringify(input));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Canonical Dossier shape contract documented for W1/W2/W3 alignment:
 * {
 *   schemaVersion: '1.0',
 *   mint: string,
 *   token: { symbol, name, mint, priceUsd, fdvUsd, marketCapUsd, volume24hUsd, priceChange24hPct, topPoolAddress, topPoolDexId, imageUrl, holderCountCurrent },
 *   dataTier: 'ANALYST' | 'SNAPSHOT_VERIFIED' | 'PUBLIC_FALLBACK',
 *   tierNote: string,
 *   flags: string[], // e.g. ['SHORT_HISTORY', 'PRE_2023_BASE_ASSET', 'RECENT_300_PREVIEW', 'SNAPSHOT_BACKED']
 *   fetchedAtUtc: string,
 *   verdict: { code, label, tone, color, bg, border, archetypeSlug, summary, hds },
 *   metrics: {
 *     cor, hmo, lcas, phd, ucg, uws, wsm, hds,
 *     top20RealizedUsd, top20UnrealizedUsd,
 *     winnerAvgBuyUsd, winnerAvgSellUsd, top40AvgCostUsd,
 *     holderGrowthPct, priceReturnPct, botVolumeShare
 *   },
 *   headline: { text, subhead, segments: [{ type: 'text'|'cite', value, citeId?, index? }], wordCount },
 *   series: {
 *     canyon: [{ date, timestamp, priceUsd, holderCount, isInactivePool, liquidityEvent }],
 *     bands: { winnerAvgBuyUsd, winnerAvgSellUsd, top40AvgCostUsd, currentPriceUsd },
 *     liquidityEvents: [{ date, timestamp, type, amountUsd, txHash, dexId }]
 *   },
 *   paystub: {
 *     topWinners: [{ wallet, shortWallet, label, isBot, realizedUsd, unrealizedUsd, totalPnlUsd, boughtUsd, soldUsd, liquidatedRatio, avgBuyUsd, avgSellUsd, remainingUsd }],
 *     capTable: [{ wallet, shortWallet, label, balanceTokens, valueUsd, supplyPct, avgBuyUsd, realizedUsd, unrealizedUsd, prr, underwater, accountType }],
 *     excludedAccounts: [{ wallet, shortWallet, reason, programName, supplyPct }]
 *   },
 *   solanaAudit: {
 *     slot, rpcUrl, program, isToken2022, supplyRaw, supplyUi, decimals,
 *     mintAuthority, freezeAuthority, extensions: [{ name, severity, summary }],
 *     finePrintBadges: [{ code, label, severity }],
 *     referenceKey,
 *     onChainReceipts: [{ signature, slot, blockTime, memo, kind, authorNote, solscanUrl }]
 *   },
 *   citations: CitationRecord[],
 *   digestSha256: string,
 *   telemetry: { subrequests, kvWrites, cpuNote },
 *   attribution: { text, url, customMetricDisclaimer }
 * }
 */
export const KNOWN_SOLANA_TICKERS = Object.freeze({
  SOL: 'So11111111111111111111111111111111111111112',
  WSOL: 'So11111111111111111111111111111111111111112',
  BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  PYUSD: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  RAY: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
  DRIFT: 'DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7',
  JTO: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
  POPCAT: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr',
  PENGU: '2zMMhcVQEXDtdECLnfKX75A13e8G5W5N7w1dJ4vBpump',
  MEW: 'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5',
  BOME: 'ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82',
  ORCA: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
  NVDAX: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
  TSLAX: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
  GLDX: 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re',
  AAPLX: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp',
});

export function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(String(raw ?? ''));
  } catch {
    throw new InputValidationError('Malformed URL-encoded parameter.', 'INVALID_PARAM', 400);
  }
}

export const DOSSIER_SCHEMA_VERSION = '1.0';
