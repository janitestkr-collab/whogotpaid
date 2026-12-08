/**
 * WhoGotPaid — Forensic Math, CoinGecko Client, Headlines, Flagships & KV Guard Test Suite
 * Run with: node test/forensics.test.mjs
 */

import assert from 'node:assert/strict';
import {
  BUDGET_LIMITS,
  DATA_TIERS,
  DOSSIER_SCHEMA_VERSION,
  FLAGSHIPS,
  FLAGSHIP_BY_SYMBOL,
  SOLANA_CONSTANTS,
  VERDICT_CODES,
  isValidSolanaAddress,
} from '../src/contracts/dossier-schema.mjs';
import {
  fetchTokenBundle,
  fetchWalletPaystub,
  fetchWalletPedigree,
  parseHoldersChart,
  parseTopTraders,
  parseWalletPnlAttributes,
} from '../src/clients/coingecko.mjs';
import { getFlagshipSnapshot, listFlagshipSummaries } from '../src/engine/flagships.mjs';
import { assembleDossier, classifyBotTrader, computeForensicMetrics } from '../src/engine/forensics.mjs';
import { generateEditorialHeadline } from '../src/engine/headlines.mjs';
import {
  getEdgeCachedJson,
  getKvCachedDossier,
  getKvPublishedSnapshot,
  putEdgeCachedJson,
  putKvCachedDossier,
  putKvPublishedSnapshot,
} from '../src/storage/cache-kv.mjs';

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error('       ', err?.stack || err);
  }
}

function assertNoNaNOrInfinity(obj, path = 'root') {
  if (typeof obj === 'number') {
    assert.ok(Number.isFinite(obj), `Non-finite number at ${path}: ${obj}`);
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => assertNoNaNOrInfinity(v, `${path}[${i}]`));
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      assertNoNaNOrInfinity(v, `${path}.${k}`);
    }
  }
}

function makeMockKv(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries));
  let putCount = 0;
  return {
    store,
    get putCount() {
      return putCount;
    },
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      putCount += 1;
      store.set(key, String(value));
    },
  };
}

console.log('\nWhoGotPaid — W1 Forensics & CoinGecko Test Suite\n');

// ---------------------------------------------------------------------------
// 1. Forensic Math Edge Cases
// ---------------------------------------------------------------------------
await runTest('1a. Exact COR, HMO, WSM, LCAS, PHD, UWS, HDS math verification', () => {
  const res = computeForensicMetrics({
    token: {
      symbol: 'TEST',
      name: 'Test Token',
      mint: FLAGSHIP_BY_SYMBOL.TRUMP.mint,
      priceUsd: 2.0,
    },
    topTraders: [
      // Trader 1: bought 100 @ $1, sold 90 @ $3 -> realized = 90*(3-1) = $180, liq = 0.9
      {
        wallet: '11111111111111111111111111111112',
        boughtTokens: 100,
        soldTokens: 90,
        boughtUsd: 100,
        soldUsd: 270,
        realizedUsd: 180,
        unrealizedUsd: 10,
        avgBuyUsd: 1.0,
        avgSellUsd: 3.0,
      },
      // Trader 2: no token quantities provided -> fallback R/(R+max(U,0)) = 100/(100+100) = 0.5
      {
        wallet: '11111111111111111111111111111113',
        boughtTokens: 0,
        soldTokens: 0,
        boughtUsd: 100,
        soldUsd: 200,
        realizedUsd: 100,
        unrealizedUsd: 100,
        avgBuyUsd: 1.0,
        avgSellUsd: 3.0,
      },
      // Labeled MEV bot -> excluded from COR numerator
      {
        wallet: '11111111111111111111111111111114',
        label: 'Jito MEV Arb Bot',
        boughtTokens: 50,
        soldTokens: 50,
        boughtUsd: 100,
        soldUsd: 101,
        realizedUsd: 1,
        unrealizedUsd: 0,
        avgBuyUsd: 2.0,
        avgSellUsd: 2.02,
      },
    ],
    topHolders: [
      // Holder 1: 100 tokens @ avgBuy $1, V=$200, C_rem=$100, realized=$100 -> PRR = 1.0, not underwater
      {
        wallet: '11111111111111111111111111111115',
        balanceTokens: 100,
        avgBuyUsd: 1.0,
        realizedUsd: 100,
      },
      // Holder 2: 100 tokens @ avgBuy $4, V=$200, C_rem=$400, realized=$0 -> PRR = 0.0, underwater
      {
        wallet: '11111111111111111111111111111116',
        balanceTokens: 100,
        avgBuyUsd: 4.0,
        realizedUsd: 0,
      },
      // LP Vault -> must be excluded from HMO & UWS!
      {
        wallet: '11111111111111111111111111111117',
        label: 'Raydium AMM LP Vault',
        balanceTokens: 1000,
        avgBuyUsd: 0.1,
        realizedUsd: 999999,
      },
    ],
    holdersChart: [
      { date: '2026-12-01', timestamp: 1796083200, holderCount: 1000 },
      { date: '2026-12-02', timestamp: 1796169600, holderCount: 1200 }, // C=3.0 >= 0.85*3.0 (late!)
      { date: '2026-12-03', timestamp: 1796256000, holderCount: 1500 }, // C=2.0 < 0.85*3.0 (late!)
    ],
    ohlcv: [
      { date: '2026-12-01', timestamp: 1796083200, close: 2.5 },
      { date: '2026-12-02', timestamp: 1796169600, close: 3.0 },
      { date: '2026-12-03', timestamp: 1796256000, close: 2.0 },
    ],
    dataTier: DATA_TIERS.ANALYST,
  });

  // COR = (180*0.9 + 100*0.5) / (180 + 100) = 212 / 280 = 0.75714...
  assert.ok(Math.abs(res.metrics.cor - 212 / 280) < 0.001, `Unexpected COR: ${res.metrics.cor}`);
  // Verified DEX cost-basis cohort includes Holder 1 ($200, PRR=1), Holder 2 ($200, PRR=0), + retained Trader 1 (10 tok @ $2=$20, PRR=1)
  // HMO = (200*1 + 200*0 + 20*1) / 420 = 220 / 420 = 0.5238
  assert.equal(res.metrics.hmo, 0.5238);
  // UWS = 200 / 420 = 0.4762; top40AvgCost = (100*1 + 100*4 + 10*1)/210 = 2.42857
  assert.equal(res.metrics.uws, 0.4762);
  assert.ok(Math.abs(res.metrics.top40AvgCostUsd - 510 / 210) < 0.001, `Unexpected top40AvgCostUsd: ${res.metrics.top40AvgCostUsd}`);
  // WSM = 3.0 / 1.0 = 3.0
  assert.equal(res.metrics.wsm, 3);
  // LCAS = (200 + 300) / 500 = 1.0
  assert.equal(res.metrics.lcas, 1);
  // g_H = (1500 - 1000)/1000 = 0.5; r_P = (2.0 - 2.5)/2.5 = -0.2; PHD = (0.5 - (-0.2))/(1 + 0.2) = 0.5833
  assert.ok(Math.abs(res.metrics.phd - 0.7 / 1.2) < 0.001, `Unexpected PHD: ${res.metrics.phd}`);
  // HDS = 100*(0.35*0.75714 + 0.25*0.5238 + 0.25*1.0 + 0.15*0.58333) = 73.35 -> 73.3
  assert.ok(res.metrics.hds >= 72.5 && res.metrics.hds <= 74.0, `Unexpected HDS: ${res.metrics.hds}`);
  assert.equal(res.verdict.code, VERDICT_CODES.CROWD_HARVESTED);
  // LP vault & labeled bot must appear in excludedAccounts and not in capTable
  assert.equal(res.paystub.capTable.length, 3);
  assert.equal(res.paystub.capTableMeta.fromTopHolders, 2);
  assert.equal(res.paystub.capTableMeta.fromTopTraders, 1);
  assert.ok(res.paystub.excludedAccounts.some((e) => e.wallet === '11111111111111111111111111111117'));
  assert.ok(res.paystub.excludedAccounts.some((e) => e.wallet === '11111111111111111111111111111114'));
  assertNoNaNOrInfinity(res);
});

await runTest('1b. SHORT_HISTORY renormalization when holdersChart.length < 2', () => {
  const res = computeForensicMetrics({
    token: { symbol: 'NEW', name: 'New Launch', mint: FLAGSHIP_BY_SYMBOL.FARTCOIN.mint, priceUsd: 1.0 },
    topTraders: [
      {
        wallet: '11111111111111111111111111111112',
        boughtTokens: 100,
        soldTokens: 80,
        boughtUsd: 50,
        soldUsd: 120,
        realizedUsd: 80,
        unrealizedUsd: 10,
        avgBuyUsd: 0.5,
        avgSellUsd: 1.5,
      },
    ],
    topHolders: [
      { wallet: '11111111111111111111111111111115', balanceTokens: 100, avgBuyUsd: 0.5, realizedUsd: 50 },
      { wallet: '11111111111111111111111111111116', balanceTokens: 100, avgBuyUsd: 2.0, realizedUsd: 0 },
    ],
    holdersChart: [{ date: '2026-12-08', timestamp: 1796688000, holderCount: 420 }], // < 2 points!
    ohlcv: [{ date: '2026-12-08', timestamp: 1796688000, close: 1.0 }],
  });

  assert.ok(res.flags.includes('SHORT_HISTORY'), 'Expected SHORT_HISTORY flag');
  assert.equal(res.metrics.lcas, 0);
  assert.equal(res.metrics.phd, 0);
  // COR = 0.8, HMO = 120/220 = 0.5455, UWS = 100/220 = 0.4545 -> HDS = 100*(0.45*0.8 + 0.30*0.5455 + 0.25*0.4545) = 63.7
  assert.equal(res.metrics.hds, 63.7);
  assert.ok(res.citations.find((c) => c.metricKey === 'hds').formula.includes('SHORT_HISTORY'));
  assertNoNaNOrInfinity(res);
});

await runTest('1c. PRE_2023_BASE_ASSET guard handles empty topTraders cleanly without NaN', () => {
  const res = computeForensicMetrics({
    token: {
      symbol: 'USDC',
      name: 'USD Coin',
      mint: SOLANA_CONSTANTS.BASE_ASSET_MINTS[1],
      priceUsd: 1.0,
    },
    topTraders: [],
    topHolders: [],
    holdersChart: [],
    ohlcv: [],
  });
  assert.ok(res.flags.includes('PRE_2023_BASE_ASSET'));
  assert.ok(res.flags.includes('SHORT_HISTORY'));
  assert.equal(res.metrics.cor, 0);
  assert.equal(res.metrics.hds, 0);
  assertNoNaNOrInfinity(res);
});

// ---------------------------------------------------------------------------
// 2. All 6 Verdicts + Headline Word Count <= 45 + Citation Binding
// ---------------------------------------------------------------------------
await runTest('2. All 6 verdicts fire deterministically with <=45-word cited headlines', () => {
  const cases = [
    {
      expected: VERDICT_CODES.CROWD_HARVESTED,
      input: {
        token: { symbol: 'HARV', mint: FLAGSHIP_BY_SYMBOL.TRUMP.mint, priceUsd: 1.0 },
        topTraders: [{ wallet: '11111111111111111111111111111112', boughtTokens: 100, soldTokens: 92, boughtUsd: 20, soldUsd: 184, realizedUsd: 165, unrealizedUsd: 6, avgBuyUsd: 0.2, avgSellUsd: 2.0 }],
        topHolders: [{ wallet: '11111111111111111111111111111115', balanceTokens: 100, avgBuyUsd: 0.3, realizedUsd: 40 }],
        holdersChart: [
          { date: '2026-12-01', timestamp: 1796083200, holderCount: 1000 },
          { date: '2026-12-08', timestamp: 1796688000, holderCount: 1800 },
        ],
        ohlcv: [
          { date: '2026-12-01', timestamp: 1796083200, close: 2.2 },
          { date: '2026-12-08', timestamp: 1796688000, close: 1.0 },
        ],
      },
    },
    {
      expected: VERDICT_CODES.HOUSE_MONEY_OVERHANG,
      input: {
        token: { symbol: 'HMO', mint: FLAGSHIP_BY_SYMBOL.FARTCOIN.mint, priceUsd: 1.0 },
        topTraders: [{ wallet: '11111111111111111111111111111112', boughtTokens: 100, soldTokens: 60, boughtUsd: 20, soldUsd: 90, realizedUsd: 78, unrealizedUsd: 32, avgBuyUsd: 0.2, avgSellUsd: 1.5 }],
        topHolders: [{ wallet: '11111111111111111111111111111115', balanceTokens: 100, avgBuyUsd: 0.25, realizedUsd: 50 }],
        holdersChart: [
          { date: '2026-12-01', timestamp: 1796083200, holderCount: 1000 },
          { date: '2026-12-08', timestamp: 1796688000, holderCount: 1050 },
        ],
        ohlcv: [
          { date: '2026-12-01', timestamp: 1796083200, close: 1.0 },
          { date: '2026-12-08', timestamp: 1796688000, close: 1.0 },
        ],
      },
    },
    {
      expected: VERDICT_CODES.SILENT_DISTRIBUTION,
      input: {
        token: { symbol: 'SLNT', mint: FLAGSHIP_BY_SYMBOL.CLAUDIA.mint, priceUsd: 0.7 },
        topTraders: [{ wallet: '11111111111111111111111111111112', boughtTokens: 100, soldTokens: 62, boughtUsd: 40, soldUsd: 62, realizedUsd: 37, unrealizedUsd: 11, avgBuyUsd: 0.4, avgSellUsd: 1.0 }],
        topHolders: [{ wallet: '11111111111111111111111111111115', balanceTokens: 100, avgBuyUsd: 0.9, realizedUsd: 15 }],
        holdersChart: [
          { date: '2026-12-01', timestamp: 1796083200, holderCount: 1000 },
          { date: '2026-12-08', timestamp: 1796688000, holderCount: 1300 },
        ],
        ohlcv: [
          { date: '2026-12-01', timestamp: 1796083200, close: 1.0 },
          { date: '2026-12-08', timestamp: 1796688000, close: 0.7 },
        ],
      },
    },
    {
      expected: VERDICT_CODES.UNDERWATER_STANDOFF,
      input: {
        token: { symbol: 'WATR', mint: FLAGSHIP_BY_SYMBOL.WIF.mint, priceUsd: 0.5 },
        topTraders: [{ wallet: '11111111111111111111111111111112', boughtTokens: 100, soldTokens: 42, boughtUsd: 30, soldUsd: 42, realizedUsd: 29, unrealizedUsd: 12, avgBuyUsd: 0.3, avgSellUsd: 1.0 }],
        topHolders: [
          { wallet: '11111111111111111111111111111115', balanceTokens: 80, avgBuyUsd: 1.4, realizedUsd: 5 },
          { wallet: '11111111111111111111111111111116', balanceTokens: 20, avgBuyUsd: 0.4, realizedUsd: 2 },
        ],
        holdersChart: [
          { date: '2026-12-01', timestamp: 1796083200, holderCount: 1000 },
          { date: '2026-12-08', timestamp: 1796688000, holderCount: 1020 },
        ],
        ohlcv: [
          { date: '2026-12-01', timestamp: 1796083200, close: 0.55 },
          { date: '2026-12-08', timestamp: 1796688000, close: 0.5 },
        ],
      },
    },
    {
      expected: VERDICT_CODES.CONVICTION_ACCUMULATION,
      input: {
        token: { symbol: 'CONV', mint: FLAGSHIP_BY_SYMBOL.JUP.mint, priceUsd: 1.2 },
        topTraders: [{ wallet: '11111111111111111111111111111112', boughtTokens: 100, soldTokens: 22, boughtUsd: 80, soldUsd: 28, realizedUsd: 10, unrealizedUsd: 31, avgBuyUsd: 0.8, avgSellUsd: 1.27 }],
        topHolders: [{ wallet: '11111111111111111111111111111115', balanceTokens: 100, avgBuyUsd: 0.9, realizedUsd: 12 }],
        holdersChart: [
          { date: '2026-12-01', timestamp: 1796083200, holderCount: 1000 },
          { date: '2026-12-08', timestamp: 1796688000, holderCount: 1060 },
        ],
        ohlcv: [
          { date: '2026-12-01', timestamp: 1796083200, close: 1.0 },
          { date: '2026-12-08', timestamp: 1796688000, close: 1.2 },
        ],
      },
    },
    {
      expected: VERDICT_CODES.BOT_MEV_CHURN,
      input: {
        token: { symbol: 'BOTS', mint: FLAGSHIP_BY_SYMBOL.JUP.mint, priceUsd: 1.0 },
        topTraders: [
          { wallet: '11111111111111111111111111111112', label: 'Sandwich MEV Bot', boughtTokens: 500000, soldTokens: 500000, boughtUsd: 500000, soldUsd: 500200, realizedUsd: 200, unrealizedUsd: 0, avgBuyUsd: 1.0, avgSellUsd: 1.0004, buyCount: 200, sellCount: 200 },
          { wallet: '11111111111111111111111111111113', boughtTokens: 50000, soldTokens: 10000, boughtUsd: 40000, soldUsd: 12000, realizedUsd: 4000, unrealizedUsd: 8000, avgBuyUsd: 0.8, avgSellUsd: 1.2 },
        ],
        topHolders: [{ wallet: '11111111111111111111111111111115', balanceTokens: 100, avgBuyUsd: 1.2, realizedUsd: 0 }],
        holdersChart: [
          { date: '2026-12-01', timestamp: 1796083200, holderCount: 1000 },
          { date: '2026-12-08', timestamp: 1796688000, holderCount: 1010 },
        ],
        ohlcv: [
          { date: '2026-12-01', timestamp: 1796083200, close: 1.0 },
          { date: '2026-12-08', timestamp: 1796688000, close: 1.0 },
        ],
      },
    },
  ];

  for (const tc of cases) {
    const f = computeForensicMetrics(tc.input);
    assert.equal(f.verdict.code, tc.expected, `Expected ${tc.expected} for ${tc.input.token.symbol}, got ${f.verdict.code}`);
    const hl = generateEditorialHeadline({
      token: tc.input.token,
      verdict: f.verdict,
      metrics: f.metrics,
      flags: f.flags,
      citations: f.citations,
    });
    assert.ok(hl.wordCount > 5 && hl.wordCount <= 45, `Headline wordCount out of bounds (${hl.wordCount}): ${hl.text}`);
    assert.ok(hl.subhead.length > 20, 'Subhead must be informative');
    const citeSegs = hl.segments.filter((s) => s.type === 'cite');
    assert.ok(citeSegs.length >= 1, `Expected >=1 citation segment in ${tc.expected}`);
    let prevIdx = 0;
    for (const seg of citeSegs) {
      const match = f.citations.find((c) => c.id === seg.citeId && c.index === seg.index);
      assert.ok(match, `Citation ${seg.citeId} not found in citations[]`);
      assert.ok(seg.index > prevIdx, `Citations must appear in ascending left-to-right order in ${tc.expected}: got [${seg.index}] after [${prevIdx}]`);
      prevIdx = seg.index;
    }
  }
});

// ---------------------------------------------------------------------------
// 3. All 6 Flagship Snapshots Produce Valid Complete Dossiers
// ---------------------------------------------------------------------------
await runTest('3. All 6 flagship snapshots produce valid dossiers with SHA-256 and zero NaN', async () => {
  const summaries = listFlagshipSummaries();
  assert.equal(summaries.length, 6);

  const seenVerdicts = new Set();
  for (const f of FLAGSHIPS) {
    const snap = getFlagshipSnapshot(f.mint);
    assert.ok(snap, `Missing snapshot for ${f.symbol}`);
    assert.ok(isValidSolanaAddress(snap.token.topPoolAddress), `Invalid pool address for ${f.symbol}`);
    for (const t of snap.topTraders) {
      assert.ok(isValidSolanaAddress(t.wallet), `Invalid trader wallet for ${f.symbol}: ${t.wallet}`);
    }
    for (const h of snap.topHolders) {
      assert.ok(isValidSolanaAddress(h.wallet), `Invalid holder wallet for ${f.symbol}: ${h.wallet}`);
    }

    const dossier = await assembleDossier({
      mint: f.mint,
      bundle: {
        ...snap,
        dataTier: DATA_TIERS.SNAPSHOT_VERIFIED,
        tierNote: 'Pre-verified flagship forensic snapshot.',
        fetchedAtUtc: snap.snapshotCapturedAtUtc,
      },
      subrequests: 0,
      kvWrites: 0,
    });

    assert.equal(dossier.schemaVersion, DOSSIER_SCHEMA_VERSION);
    assert.equal(dossier.verdict.code, snap.expectedVerdict, `${f.symbol} expected ${snap.expectedVerdict}, got ${dossier.verdict.code}`);
    seenVerdicts.add(dossier.verdict.code);
    assert.match(dossier.digestSha256, /^[0-9a-f]{64}$/);
    assert.ok(dossier.headline.wordCount <= 45);
    assert.ok(dossier.citations.length >= 6);
    assert.equal(dossier.series.canyon.length, 30);
    if (f.symbol === 'FARTCOIN' || f.symbol === 'CLAUDIA') {
      assert.ok(dossier.series.liquidityEvents.length >= 2);
      assert.ok(dossier.citations.some((c) => c.metricKey === 'liquidityEvents'));
    }
    assertNoNaNOrInfinity(dossier);
  }
  assert.ok(seenVerdicts.size >= 4, `Expected >=4 distinct flagship verdicts, got ${seenVerdicts.size}`);
});

// ---------------------------------------------------------------------------
// 4. Live Public GeckoTerminal Fetch for JUP + Keyless Pedigree/Paystub
// ---------------------------------------------------------------------------
await runTest('4a. Live GeckoTerminal public fetch for JUP (subrequests <= 8, kvWrites <= 1, price > 0)', async () => {
  const jupMint = FLAGSHIP_BY_SYMBOL.JUP.mint;
  const subrequestCounter = { count: 0 };
  const bundle = await fetchTokenBundle({
    mint: jupMint,
    env: { COINGECKO_TIER: 'public' },
    subrequestCounter,
  });

  assert.ok(subrequestCounter.count >= 1 && subrequestCounter.count <= 6, `Unexpected CoinGecko subrequests: ${subrequestCounter.count}`);
  assert.ok(bundle.token.priceUsd > 0, `Expected live JUP price > 0, got ${bundle.token.priceUsd}`);
  assert.equal(bundle.dataTier, DATA_TIERS.SNAPSHOT_VERIFIED);
  assert.ok(bundle.flags.includes('SNAPSHOT_BACKED'));

  const dossier = await assembleDossier({
    mint: jupMint,
    bundle,
    subrequests: subrequestCounter.count,
    kvWrites: 0,
  });
  assert.ok(dossier.telemetry.subrequests <= 8);
  assert.ok(dossier.telemetry.kvWrites <= 1);
  assert.match(dossier.digestSha256, /^[0-9a-f]{64}$/);
  assertNoNaNOrInfinity(dossier);
});

await runTest('4b. Keyless wallet pedigree & paystub (flagship winner + arbitrary wallet)', async () => {
  const trumpSnap = getFlagshipSnapshot('TRUMP');
  const winnerWallet = trumpSnap.topTraders[0].wallet;

  const ped = await fetchWalletPedigree({ wallet: winnerWallet, env: {} });
  assert.equal(ped.dataTier, DATA_TIERS.SNAPSHOT_VERIFIED);
  assert.equal(ped.classification, 'SINGLE-TOKEN SNIPER');
  assert.ok(ped.realizedUsd >= 500000);

  const paystub = await fetchWalletPaystub({
    wallet: winnerWallet,
    mint: FLAGSHIP_BY_SYMBOL.TRUMP.mint,
    env: {},
  });
  assert.equal(paystub.dataTier, DATA_TIERS.SNAPSHOT_VERIFIED);
  assert.equal(paystub.persona, 'SERIAL HARVESTER');
  assert.ok(paystub.tokenOverlay && paystub.tokenOverlay.hasPosition === true);

  // Arbitrary unknown wallet -> honest PUBLIC_FALLBACK without fabricated PnL
  const randomWallet = 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg';
  const pubPed = await fetchWalletPedigree({ wallet: randomWallet, env: {} });
  assert.equal(pubPed.dataTier, DATA_TIERS.PUBLIC_FALLBACK);
  assert.equal(pubPed.realizedUsd, null);
  assert.ok(pubPed.tierNote.includes('Analyst API key required'));

  const pubStub = await fetchWalletPaystub({
    wallet: randomWallet,
    mint: FLAGSHIP_BY_SYMBOL.JUP.mint,
    env: {},
  });
  assert.equal(pubStub.dataTier, DATA_TIERS.PUBLIC_FALLBACK);
  assert.equal(pubStub.realizedUsd, null);
  assert.equal(pubStub.tokenOverlay.hasPosition, false);
});

await runTest('4c. Analyst mode gated liquidity_events (pumpswap=6 calls, raydium=5 calls) & 429 fallback', async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls = [];
  const testMint = FLAGSHIP_BY_SYMBOL.FARTCOIN.mint;
  const mockJsonResponse = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  try {
    // Case A: PumpSwap -> calls liquidity_events (total 6 calls)
    globalThis.fetch = async (url, opts) => {
      requestedUrls.push(String(url));
      assert.equal(opts?.headers?.['x-cg-pro-api-key'], 'test-key-never-logged');
      if (String(url).includes('?include=top_pools')) {
        return mockJsonResponse({
          data: { attributes: { symbol: 'FART', name: 'Fartcoin', address: testMint, price_usd: '0.06' } },
          included: [{ type: 'pool', attributes: { address: 'Bzc9NZfMqkXR6fz1DBph7BDf9BroyEf6pnzESP7v5iiw' }, relationships: { dex: { data: { id: 'pumpswap' } } } }],
        });
      }
      if (String(url).includes('/top_holders')) return mockJsonResponse({ data: { attributes: { holders: [] } } });
      if (String(url).includes('/top_traders')) return mockJsonResponse({ data: { attributes: { traders: [] } } });
      if (String(url).includes('/holders_chart')) return mockJsonResponse({ data: { attributes: { token_holders_list: [[1796601600, 100], [1796688000, 120]] } } });
      if (String(url).includes('/ohlcv/day')) return mockJsonResponse({ data: { attributes: { ohlcv_list: [[1796688000, 0.05, 0.07, 0.05, 0.06, 10000]] } } });
      if (String(url).includes('/liquidity_events')) return mockJsonResponse({ data: [{ attributes: { event_type: 'remove', volume_in_usd: '50000', block_timestamp: '2026-12-08T00:00:00Z', tx_hash: 'tx1' } }] });
      return mockJsonResponse({}, 404);
    };

    const c1 = { count: 0 };
    const b1 = await fetchTokenBundle({ mint: testMint, env: { COINGECKO_API_KEY: 'test-key-never-logged' }, subrequestCounter: c1 });
    assert.equal(b1.dataTier, DATA_TIERS.ANALYST);
    assert.equal(c1.count, 6);
    assert.equal(b1.liquidityEvents.length, 1);
    assert.ok(b1.flags.includes('PRE_2023_BASE_ASSET'), 'Empty top_traders should trigger PRE_2023_BASE_ASSET guard');

    // Case B: Raydium -> must NOT call liquidity_events (total 5 calls)
    requestedUrls.length = 0;
    globalThis.fetch = async (url) => {
      requestedUrls.push(String(url));
      if (String(url).includes('?include=top_pools')) {
        return mockJsonResponse({
          data: { attributes: { symbol: 'RAYT', name: 'Ray Token', address: testMint, price_usd: '1.0' } },
          included: [{ type: 'pool', attributes: { address: 'Bzc9NZfMqkXR6fz1DBph7BDf9BroyEf6pnzESP7v5iiw' }, relationships: { dex: { data: { id: 'raydium' } } } }],
        });
      }
      return mockJsonResponse({ data: { attributes: {} } });
    };
    const c2 = { count: 0 };
    await fetchTokenBundle({ mint: testMint, env: { COINGECKO_API_KEY: 'test-key-never-logged' }, subrequestCounter: c2 });
    assert.equal(c2.count, 5);
    assert.ok(!requestedUrls.some((u) => u.includes('/liquidity_events')), 'Raydium must not call liquidity_events');

    // Case C: Analyst 429 falls back cleanly to SNAPSHOT_VERIFIED for flagship
    globalThis.fetch = async (url) => {
      if (String(url).includes('pro-api.coingecko.com')) {
        return mockJsonResponse({ status: { error_code: 429 } }, 429);
      }
      return mockJsonResponse({ data: { attributes: { symbol: 'FARTCOIN', price_usd: '0.061' } }, included: [] }, 200);
    };
    const c3 = { count: 0 };
    const b3 = await fetchTokenBundle({ mint: testMint, env: { COINGECKO_API_KEY: 'test-key-never-logged' }, subrequestCounter: c3 });
    assert.equal(b3.dataTier, DATA_TIERS.SNAPSHOT_VERIFIED);
    assert.ok(b3.tierNote.includes('429'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------------------------------------------------------------------------
// 5. KV Daily Write Soft Breaker (>= 850) & Node-Safe Edge Cache
// ---------------------------------------------------------------------------
await runTest('5. KV 850/day soft breaker blocks writes cleanly + 30m deduplication + safe Node edge cache', async () => {
  // Edge cache is safe no-op in Node
  const edgeMiss = await getEdgeCachedJson('https://example.com/api/health');
  assert.equal(edgeMiss, null);
  const edgePut = await putEdgeCachedJson('https://example.com/api/health', { ok: true }, 60);
  assert.equal(edgePut, false);

  const fixedNow = new Date('2026-12-08T12:00:00.000Z');
  const dayKey = 'meta:kv-writes:2026-12-08';

  // Normal write + deduplication
  const kv = makeMockKv();
  const env = { WHOGOTPAID_KV: kv };
  const first = await putKvPublishedSnapshot(env, {
    slug: 'trump-20261208',
    mint: FLAGSHIP_BY_SYMBOL.TRUMP.mint,
    dossierSummary: { digestSha256: 'abc123', verdict: 'CROWD_HARVESTED' },
    pngBase64: 'iVBORw0KGgo=',
    now: fixedNow,
  });
  assert.equal(first.ok, true);
  assert.equal(first.written, true);
  assert.equal(first.kvWrites, 1);

  const loaded = await getKvPublishedSnapshot(env, 'trump-20261208');
  assert.equal(loaded.slug, 'trump-20261208');
  assert.equal(loaded.dossierSummary.digestSha256, 'abc123');

  // Same slug within 30m window -> deduplicated with 0 KV writes
  const putsBeforeDedup = kv.putCount;
  const dup = await putKvPublishedSnapshot(env, {
    slug: 'trump-20261208',
    mint: FLAGSHIP_BY_SYMBOL.TRUMP.mint,
    dossierSummary: { digestSha256: 'abc123', verdict: 'CROWD_HARVESTED' },
    pngBase64: 'iVBORw0KGgo=',
    now: new Date('2026-12-08T12:10:00.000Z'),
  });
  assert.equal(dup.ok, true);
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.kvWrites, 0);
  assert.equal(kv.putCount, putsBeforeDedup);

  // Soft breaker at >= 850 blocks both snapshot & dossier writes with 0 puts
  const cappedKv = makeMockKv({ [dayKey]: String(BUDGET_LIMITS.MAX_KV_WRITES_PER_DAY) });
  const cappedEnv = { WHOGOTPAID_KV: cappedKv };

  const blockedSnap = await putKvPublishedSnapshot(cappedEnv, {
    slug: 'new-slug-blocked',
    mint: FLAGSHIP_BY_SYMBOL.JUP.mint,
    dossierSummary: { digestSha256: 'def456' },
    now: fixedNow,
  });
  assert.equal(blockedSnap.ok, false);
  assert.equal(blockedSnap.blocked, true);
  assert.equal(blockedSnap.kvWrites, 0);
  assert.equal(cappedKv.putCount, 0);

  const blockedDossier = await putKvCachedDossier(
    cappedEnv,
    FLAGSHIP_BY_SYMBOL.JUP.mint,
    { digestSha256: 'xyz789', fetchedAtUtc: fixedNow.toISOString() },
    { now: fixedNow }
  );
  assert.equal(blockedDossier.ok, false);
  assert.equal(blockedDossier.blocked, true);
  assert.equal(cappedKv.putCount, 0);

  // Undefined KV env is safe
  assert.equal(await getKvCachedDossier({}, FLAGSHIP_BY_SYMBOL.JUP.mint), null);
  const noKv = await putKvCachedDossier({}, FLAGSHIP_BY_SYMBOL.JUP.mint, { digestSha256: 'x' });
  assert.equal(noKv.ok, false);
});

// ---------------------------------------------------------------------------
// 6. G3 Live Analyst Regression Tests (ISO-8601, Behavioral HFT, CEX Null PnL, Wallets PnL)
// ---------------------------------------------------------------------------
await runTest('6a. parseHoldersChart parses CoinGecko Analyst ISO-8601 timestamp arrays cleanly', () => {
  const payload = {
    data: {
      attributes: {
        token_holders_list: [
          ['2026-11-08T00:00:00Z', 189131],
          ['2026-11-09T00:00:00Z', '191420'],
          ['2026-11-10T00:00:00.000Z', 194880],
        ],
      },
    },
  };
  const parsed = parseHoldersChart(payload);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].date, '2026-11-08');
  assert.equal(parsed[0].holderCount, 189131);
  assert.equal(parsed[1].holderCount, 191420);
  assert.equal(parsed[2].date, '2026-11-10');
  assert.equal(parsed[2].holderCount, 194880);
  assert.ok(parsed[0].timestamp > 1700000000 && parsed[2].timestamp > parsed[0].timestamp);
});

await runTest('6b. Behavioral HFT/MEV bot filter strips unlabeled routers into excludedAccounts without corrupting human winners', () => {
  const parsedTraders = parseTopTraders(
    {
      data: {
        attributes: {
          traders: [
            // Unlabeled HFT router (185k buys + 268k sells, tight spread, null balance)
            {
              address: '4GQeEya6ZTwvXre4Br6ZfDyfe2WQMkcDz2QbkJZazVqS',
              label: null,
              type: null,
              total_buy_count: 185280,
              total_sell_count: 268114,
              total_buy_usd: 218084283,
              total_sell_usd: 303949457,
              realized_pnl_usd: 85865173,
              unrealized_pnl_usd: null,
              token_balance: null,
              average_buy_price_usd: 0.8199,
              average_sell_price_usd: 0.8076,
            },
            // Unlabeled tight-spread MEV bot (< 1.03 ratio, 40 buys / 40 sells)
            {
              address: 'MfDuWeqSHEqTFVYZ7LoexgAK9dxk7cy4DFJWjWMGVWa',
              label: null,
              type: null,
              total_buy_count: 45,
              total_sell_count: 45,
              total_buy_usd: 5000000,
              total_sell_usd: 5080000,
              realized_pnl_usd: 80000,
              unrealized_pnl_usd: 0,
              token_balance: 0,
              average_buy_price_usd: 0.5745,
              average_sell_price_usd: 0.5858,
            },
            // Unlabeled unbalanced router (null token_balance, sellCount > 1.15 * buyCount, buyCount >= 50)
            {
              address: '7rhxnLV8C77o6d8oz26AgK8x8m5ePsdeRawjqvojbjnQ',
              label: null,
              type: null,
              total_buy_count: 80,
              total_sell_count: 140,
              total_buy_usd: 800000,
              total_sell_usd: 1100000,
              realized_pnl_usd: 300000,
              unrealized_pnl_usd: null,
              token_balance: null,
              average_buy_price_usd: 0.5,
              average_sell_price_usd: 0.8,
            },
            // 3 Genuine directional human winners
            {
              address: '5Fc7o7MexBkAxw5QgiAe1fsjo8NM2UaYJzcuA3QpwRJz',
              label: null,
              total_buy_count: 12,
              total_sell_count: 18,
              total_buy_token_amount: 10000000,
              total_sell_token_amount: 7000000,
              total_buy_usd: 985000,
              total_sell_usd: 8267000,
              realized_pnl_usd: 6595569,
              unrealized_pnl_usd: 200000,
              token_balance: 3000000,
              average_buy_price_usd: 0.0985,
              average_sell_price_usd: 1.1811,
            },
            {
              address: '6Fc7o7MexBkAxw5QgiAe1fsjo8NM2UaYJzcuA3QpwRJa',
              label: null,
              total_buy_count: 8,
              total_sell_count: 10,
              total_buy_token_amount: 5000000,
              total_sell_token_amount: 3000000,
              total_buy_usd: 500000,
              total_sell_usd: 3000000,
              realized_pnl_usd: 2700000,
              unrealized_pnl_usd: 100000,
              token_balance: 2000000,
              average_buy_price_usd: 0.10,
              average_sell_price_usd: 1.0,
            },
            {
              address: '7Fc7o7MexBkAxw5QgiAe1fsjo8NM2UaYJzcuA3QpwRJb',
              label: null,
              total_buy_count: 6,
              total_sell_count: 9,
              total_buy_token_amount: 4000000,
              total_sell_token_amount: 2500000,
              total_buy_usd: 440000,
              total_sell_usd: 2500000,
              realized_pnl_usd: 2225000,
              unrealized_pnl_usd: 80000,
              token_balance: 1500000,
              average_buy_price_usd: 0.11,
              average_sell_price_usd: 1.0,
            },
          ],
        },
      },
    },
    0.15
  );

  assert.equal(classifyBotTrader(parsedTraders[0]).reason, 'HFT_HIGH_FREQUENCY');
  assert.equal(classifyBotTrader(parsedTraders[1]).reason, 'HFT_TIGHT_SPREAD');
  assert.equal(classifyBotTrader(parsedTraders[2]).reason, 'HFT_ROUTER_UNBALANCED');
  assert.equal(classifyBotTrader(parsedTraders[3]).isBot, false);

  const res = computeForensicMetrics({
    token: { symbol: 'FARTCOIN', mint: FLAGSHIP_BY_SYMBOL.FARTCOIN.mint, priceUsd: 0.15 },
    topTraders: parsedTraders,
    topHolders: [],
    holdersChart: [
      { date: '2026-11-08', timestamp: 1794096000, holderCount: 160000 },
      { date: '2026-12-08', timestamp: 1796688000, holderCount: 165000 },
    ],
    ohlcv: [
      { date: '2026-11-08', timestamp: 1794096000, close: 0.2 },
      { date: '2026-12-08', timestamp: 1796688000, close: 0.15 },
    ],
    dataTier: DATA_TIERS.ANALYST,
  });

  // All 3 HFT/MEV bots must be stripped from human winners & reported in excludedAccounts
  assert.equal(res.metrics.hftBotsExcluded, 3);
  assert.equal(res.paystub.topWinners.length, 3);
  assert.ok(res.paystub.topWinners.every((w) => !w.isBot));
  assert.ok(res.paystub.excludedAccounts.some((e) => e.wallet === '4GQeEya6ZTwvXre4Br6ZfDyfe2WQMkcDz2QbkJZazVqS'));
  assert.ok(res.metrics.botVolumeShare > 0.9);
  // Real human directional winners remain -> NOT forced into BOT_MEV_CHURN
  assert.notEqual(res.verdict.code, VERDICT_CODES.BOT_MEV_CHURN);

  // If ONLY HFT/MEV bots exist -> MUST classify honestly as BOT_MEV_CHURN
  const allBotsRes = computeForensicMetrics({
    token: { symbol: 'CHURN', mint: FLAGSHIP_BY_SYMBOL.JUP.mint, priceUsd: 0.5 },
    topTraders: parsedTraders.slice(0, 3),
    topHolders: [],
    dataTier: DATA_TIERS.ANALYST,
  });
  assert.equal(allBotsRes.verdict.code, VERDICT_CODES.BOT_MEV_CHURN);
});

await runTest('6c. Null-PnL CEX/transfer vaults excluded cleanly from HMO/UWS cohort + retained traders augmented', () => {
  const res = computeForensicMetrics({
    token: { symbol: 'TRUMP', mint: FLAGSHIP_BY_SYMBOL.TRUMP.mint, priceUsd: 1.0 },
    topHolders: [
      // 2 CEX cold wallets with null avgBuyUsd -> MUST NOT dilute HMO/UWS to 0%
      { wallet: '11111111111111111111111111111121', balanceTokens: 50000000, valueUsd: 50000000, avgBuyUsd: null, realizedUsd: 0 },
      { wallet: '11111111111111111111111111111122', balanceTokens: 30000000, valueUsd: 30000000, avgBuyUsd: null, realizedUsd: 0 },
      // 1 DEX whale in top_holders (underwater at $2.0, PRR = 0)
      { wallet: '11111111111111111111111111111123', balanceTokens: 100000, valueUsd: 100000, avgBuyUsd: 2.0, realizedUsd: 0 },
    ],
    topTraders: [
      // 1 retained non-bot winner (100k remaining @ $0.25 avg buy, $100k realized -> PRR = 1.0, not underwater)
      {
        wallet: '11111111111111111111111111111124',
        boughtTokens: 200000,
        soldTokens: 100000,
        remainingTokens: 100000,
        boughtUsd: 50000,
        soldUsd: 125000,
        realizedUsd: 100000,
        unrealizedUsd: 75000,
        avgBuyUsd: 0.25,
        avgSellUsd: 1.25,
        buyCount: 5,
        sellCount: 10,
      },
    ],
    dataTier: DATA_TIERS.ANALYST,
  });

  // Cohort has exactly 2 DEX whales ($100k underwater PRR=0 + $100k house-money PRR=1) -> HMO=0.5, UWS=0.5 (NOT 0%!)
  assert.equal(res.paystub.capTableMeta.auditedDexWhales, 2);
  assert.equal(res.paystub.capTableMeta.fromTopHolders, 1);
  assert.equal(res.paystub.capTableMeta.fromTopTraders, 1);
  assert.equal(res.paystub.capTableMeta.cexTransferVaultsExcluded, 2);
  assert.equal(res.metrics.hmo, 0.5);
  assert.equal(res.metrics.uws, 0.5);
  assert.ok(res.citations.find((c) => c.metricKey === 'hmo').notes.includes('2 DEX cost-basis whales audited'));
  assert.ok(res.citations.find((c) => c.metricKey === 'hmo').notes.includes('2 CEX/transfer vaults excluded'));
});

await runTest('6d. parseWalletPnlAttributes matches real CoinGecko Analyst wallets/pnl token_stats schema', () => {
  const realShape = {
    data: {
      attributes: {
        wallet_address: '5Fc7o7MexBkAxw5QgiAe1fsjo8NM2UaYJzcuA3QpwRJz',
        total_realized_pnl_usd: 7881088.19,
        total_unrealized_pnl_usd: -2520588.06,
        total_tokens: 228,
        networks: ['solana'],
        token_stats: [
          {
            network: 'solana',
            address: '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump',
            name: 'Fartcoin',
            symbol: 'Fartcoin',
            decimals: 6,
            realized_pnl_usd: 6595569.3,
            unrealized_pnl_usd: -108750.19,
            average_buy_price_usd: 0.09846957542165855,
            average_sell_price_usd: 1.1810886296675212,
            total_buy_count: 107,
            total_sell_count: 112,
            total_buy_token_amount: 8976463.9,
            total_buy_usd: 883908.6,
            total_sell_usd: 7195469.05,
          },
        ],
      },
    },
  };
  const parsed = parseWalletPnlAttributes(realShape, '5Fc7o7MexBkAxw5QgiAe1fsjo8NM2UaYJzcuA3QpwRJz');
  assert.equal(parsed.realizedUsd, 7881088.19);
  assert.equal(parsed.unrealizedUsd, -2520588.06);
  assert.equal(parsed.tokensTraded, 228);
  assert.equal(parsed.tokenStats.length, 1);
  assert.equal(parsed.tokenStats[0].mint, '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump');
  assert.equal(parsed.tokenStats[0].decimals, 6);
  assert.ok(Math.abs(parsed.tokenStats[0].avgBuyUsd - 0.09847) < 0.0001);
  assert.ok(Math.abs(parsed.tokenStats[0].avgSellUsd - 1.18109) < 0.0001);
  assert.equal(parsed.boughtUsd, 883908.6);
  assert.equal(parsed.soldUsd, 7195469.05);
});

console.log(`\nResults: ${passed} passed, ${failed} failed\n`);
if (failed > 0) {
  process.exit(1);
}
