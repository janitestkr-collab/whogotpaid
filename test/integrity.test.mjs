import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';
import { assembleDossier } from '../src/engine/forensics.mjs';
import { fetchTokenBundle, summarizePoolFlow } from '../src/clients/coingecko.mjs';
import { getFlagshipSnapshot } from '../src/engine/flagships.mjs';
import { renderWidgetSvg } from '../src/routes/media.mjs';

const mint = getFlagshipSnapshot('TRUMP').token.mint;

test('an outage labels the example and never advertises live data', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  const bundle = await fetchTokenBundle({ mint });
  assert.equal(bundle.dataTier, 'SNAPSHOT_VERIFIED');
  assert.equal(bundle.marketLive, false);
  assert.ok(bundle.flags.includes('ILLUSTRATIVE_SAMPLE'));
  assert.match(bundle.tierNote, /illustrative|example/i);
  assert.equal(bundle.fetchedAtUtc, getFlagshipSnapshot('TRUMP').snapshotCapturedAtUtc);
});

test('fresh quotes must not change dates, holdings or outcomes in example histories', async t => {
  const sample = getFlagshipSnapshot('TRUMP');
  const candle = [1893456000, 1, 2, 0.5, 1, 1];
  t.mock.method(globalThis, 'fetch', async url => Response.json({ data: { attributes: {
    address: mint, price_usd: '123', ohlcv_list: [candle, [candle[0] - 86400, ...candle.slice(1)]]
  } } }));
  const bundle = await fetchTokenBundle({ mint });
  assert.deepEqual(bundle.holdersChart, sample.holdersChart);
  assert.deepEqual(bundle.topHolders, sample.topHolders);
  assert.deepEqual(bundle.ohlcv, sample.ohlcv);
  assert.equal(bundle.marketLive, true);
  assert.equal(bundle.liveMarket.priceUsd, 123);
});

test('unknown mints cannot get an invented zero-price audit after a rate limit', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  await assert.rejects(() => fetchTokenBundle({ mint: '11111111111111111111111111111111' }),
    error => error.status === 503 && error.code === 'MARKET_UNAVAILABLE');
});

test('widgets visibly distinguish illustrative figures from market evidence', () => {
  const svg = renderWidgetSvg({ symbol: '<x>', dataTier: 'SNAPSHOT_VERIFIED', hds: 82, corPct: 0.5 });
  assert.match(svg, /example|illustrative/i);
  assert.doesNotMatch(svg, /<x>/);
  assert.match(svg, />0\.5%<|>0\.50%<|>0\.5 %</);
});

test('the main page and HEAD enforce the same browser protections', async () => {
  const env = { ASSETS: { fetch: async () => new Response('<main></main>', {
    headers: { 'content-type': 'text/html' }
  }) } };
  for (const method of ['GET', 'HEAD']) {
    const res = await worker.fetch(new Request('https://local.test/', { method }), env, {});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.has('referrer-policy'));
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
    if (method === 'HEAD') assert.equal(await res.text(), '');
  }
});

test('pool flow uses the requested side of a swap, its time and unique trade ID', () => {
  const row = (id, from, to, value) => ({ id, attributes: {
    kind: 'buy', from_token_address: from, to_token_address: to, volume_in_usd: value,
    block_timestamp: '2026-12-07T12:00:00Z'
  } });
  const flow = summarizePoolFlow({ data: [
    row('1', 'A', mint, 25.75), row('2', mint, 'A', 10), row('2', mint, 'A', 10),
    row('3', 'Z', 'Y', 300), row('4', mint, mint, 2000), row('5', mint, 'B', -5)
  ] }, mint);
  assert.equal(flow.buys, 1);
  assert.equal(flow.sells, 1);
  assert.equal(flow.netUsd, 15.75);
  assert.equal(summarizePoolFlow({}, mint), null);
});

test('a public quote alone cannot establish a lifetime wallet score', async () => {
  const dossier = await assembleDossier({ mint, bundle: {
    dataTier: 'PUBLIC_FALLBACK', token: { mint, symbol: 'TEST', priceUsd: 1 }, marketLive: true,
  } });
  assert.equal(dossier.scoreAvailable, false);
  assert.equal(dossier.metrics.hds, null);
  assert.equal(dossier.verdict.code, 'INSUFFICIENT_DATA');
  assert.deepEqual(dossier.citations, []);
});

test('receipt metadata uses the computed example even if URL fields claim a different score', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Must work offline'); });
  const url = 'https://local.test/api/actions/stamp/' + mint + '?symbol=WRONG&verdict=FAKE&hds=999&cor=333';
  const res = await worker.fetch(new Request(url), {}, {});
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.match(data.title, /TRUMP/);
  assert.match(data.description, /example|illustrative/i);
  assert.doesNotMatch(data.description, /999|333|FAKE/);
});

test('a rate-limited pool can use a timestamped CoinGecko quote without inventing trade flow', async t => {
  const hosts = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const host = new URL(url).hostname;
    hosts.push(host);
    if (host === 'api.geckoterminal.com') return new Response(null, { status: 429, headers: { 'Retry-After': '75' } });
    return Response.json({ [mint]: { usd: 0.75, usd_24h_change: -3, last_updated_at: Math.floor(Date.now() / 1000) } });
  });
  for (let i = 0; i < 2; i++) {
    const b = await fetchTokenBundle({ mint });
    assert.equal(b.marketLive, true);
    assert.equal(b.liveMarket.priceUsd, 0.75);
    assert.equal(b.liveMarket.priceChange24hPct, -3);
    assert.equal(b.liveMarket.flow, null);
    assert.equal(b.liveMarket.source, 'CoinGecko');
  }
  assert.deepEqual(hosts, ['api.geckoterminal.com', 'api.coingecko.com']);
});

test('the secondary quote must match the exact mint and have a recent update', async t => {
  t.mock.method(globalThis, 'fetch', async url => new URL(url).hostname === 'api.geckoterminal.com'
    ? new Response(null, { status: 503 }) : Response.json({
      [mint]: { usd: 1, last_updated_at: 1 }, wrong: { usd: 2, last_updated_at: Math.floor(Date.now() / 1000) }
    }));
  const b = await fetchTokenBundle({ mint });
  assert.equal(b.marketLive, false);
  assert.equal(b.liveMarket, null);
});

test('every case names the illustration in its standalone headline and cites recoverable cost', async () => {
  for (const symbol of ['TRUMP', 'FARTCOIN', 'CLAUDIA', 'SPX', 'WIF', 'JUP']) {
    const sample = getFlagshipSnapshot(symbol);
    const d = await assembleDossier({ mint: sample.token.mint, bundle: { ...sample, dataTier: 'SNAPSHOT_VERIFIED' } });
    assert.match(d.headline.text, /^Example\b/);
    assert.equal(d.headline.text, d.headline.segments.map(s => s.value).join(''));
    assert.doesNotMatch(JSON.stringify([d.headline, d.citations]), /risk-free|zero downside/i);
    assert.equal(d.citations[1].displayValue, Math.round(d.metrics.hmo * 100) + '% cost coverage');
  }
});

test('empty cost records do not qualify an otherwise complete Analyst response for scoring', async () => {
  const d = await assembleDossier({ mint, bundle: {
    token: { mint, symbol: 'TEST', priceUsd: 1 }, dataTier: 'ANALYST',
    topHolders: [{ balanceTokens: 10, avgBuyUsd: null }], topTraders: [{ realizedUsd: 12 }]
  } });
  assert.equal(d.scoreAvailable, false);
  assert.equal(d.verdict.hds, null);
  assert.equal(d.metrics.cor, null);
});

test('local preview runs the Worker without credentials and serves only public assets', async t => {
  const { startPreview } = await import('../src/local.mjs');
  const { origin, server } = await startPreview(0);
  t.after(() => server.close());
  const r = await fetch(origin);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await r.text(), /app\.js/);
  assert.equal((await fetch(origin + '/api/health')).status, 200);
  assert.equal((await fetch(origin + '/app.js')).status, 200);
  for (const path of ['/package.json', '/.env.example', '/src/worker.mjs', '/%2e%2e%2f.env']) {
    assert.equal((await fetch(origin + path)).status, 404);
  }
  const offsite = await fetch(origin + '/', { method: 'POST', headers: { Origin: 'https://unknown.invalid' } });
  assert.equal(offsite.status, 403);
});

test('flat holder growth (<0.5%) suppresses awkward Holders 0% and surfaces 30d price or bot share', async () => {
  const { generateEditorialHeadline } = await import('../src/engine/headlines.mjs');
  const cites = [
    { id: 'c1', index: 1, metricKey: 'cor' },
    { id: 'c2', index: 2, metricKey: 'hmo' },
    { id: 'c3', index: 3, metricKey: 'holderGrowthPct' },
    { id: 'c4', index: 4, metricKey: 'uws' },
  ];
  const hlPrice = generateEditorialHeadline({
    token: { symbol: 'TRUMP', priceUsd: 0.74, holderCountCurrent: 694318 },
    verdict: { code: 'CROWD_HARVESTED' },
    metrics: {
      cor: 0.9019, hmo: 1, uws: 0.7659, top20RealizedUsd: 416279519.77,
      holderGrowthPct: -0.02, priceReturnPct: -21.5, botVolumeShare: 0.9279,
      auditedDexWhales: 14, cexVaultsExcluded: 38, hftBotsExcluded: 24,
    },
    citations: cites,
    example: false,
  });
  assert.doesNotMatch(hlPrice.text, /Holders 0%/i);
  assert.match(hlPrice.text, /\$416\.3M/);
  assert.match(hlPrice.text, /90\.2%/);
  assert.match(hlPrice.text, /30d price slid -21%/i);
  assert.match(hlPrice.subhead, /38 CEX vaults and 24 HFT bots/);
  assert.ok(hlPrice.wordCount <= 45);

  const hlBot = generateEditorialHeadline({
    token: { symbol: 'FLAT', priceUsd: 1.0 },
    verdict: { code: 'CROWD_HARVESTED' },
    metrics: {
      cor: 0.88, hmo: 0.9, uws: 0.4, top20RealizedUsd: 5200000,
      holderGrowthPct: 0.1, priceReturnPct: 0.2, botVolumeShare: 0.82,
      auditedDexWhales: 10, cexVaultsExcluded: 0, hftBotsExcluded: 1,
    },
    citations: cites,
    example: false,
  });
  assert.doesNotMatch(hlBot.text, /Holders 0%/i);
  assert.match(hlBot.text, /82% bot volume stripped/i);
  assert.match(hlBot.subhead, /1 HFT bot\b/);
});

test('public index ships semantic h1, 1-click wallet presets, and <=4 top action controls', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<h1 class="hero-headline" id="heroHeadline">/);
  assert.match(html, /id="btnPinWhale"[^>]*data-preset-pin="whale"/);
  assert.match(html, /id="btnPinRetail"[^>]*data-preset-pin="retail"/);
  assert.match(html, /Compare Avg Holder Cost/);
  assert.match(html, /Compare Top Whale Exit/);
  assert.doesNotMatch(html, /YOU BOUGHT HERE|Pin Late Retail Buyer/);
  assert.match(html, /id="shareMenuPopover"[^>]*popover="auto"/);
  assert.doesNotMatch(html, /id="btnTogglePlotWallet"/);
});

test('unverified firstBuyDate renders horizontal AVG COST line only and never fabricates a dated pin', async () => {
  const { resolveWalletOverlayPlot } = await import('../public/canyon-chart.js');
  const points = [
    { date: '2026-12-01', priceUsd: 3.1 },
    { date: '2026-12-05', priceUsd: 2.78 },
    { date: '2026-12-10', priceUsd: 2.2 },
  ];

  for (const badDate of [null, undefined, '', 'unknown']) {
    const unverified = resolveWalletOverlayPlot({ avgBuyUsd: 2.782, firstBuyDate: badDate }, points);
    assert.equal(unverified.active, true);
    assert.equal(unverified.mode, 'horizontal-avg-cost');
    assert.equal(unverified.datedPinIndex, null);
    assert.equal(unverified.pinTag, null);
    assert.equal(unverified.bandLabel, 'AVG COST $2.782');
    assert.doesNotMatch(unverified.bandLabel, /YOU BOUGHT/i);
  }

  const verifiedInRange = resolveWalletOverlayPlot({ avgBuyUsd: 2.782, firstBuyDate: '2026-12-05' }, points);
  assert.equal(verifiedInRange.mode, 'dated-pin');
  assert.equal(verifiedInRange.datedPinIndex, 1);
  assert.match(verifiedInRange.pinTag, /VERIFIED BUY/i);

  const verifiedOutOfRange = resolveWalletOverlayPlot({ avgBuyUsd: 2.782, firstBuyDate: '2025-01-18' }, points);
  assert.equal(verifiedOutOfRange.mode, 'horizontal-avg-cost');
  assert.equal(verifiedOutOfRange.datedPinIndex, null);
});

test('holder direction wording stays consistent across headline, verdict summary, and 1200x630 card for negative/flat/positive deltas', async () => {
  const { computeForensicMetrics } = await import('../src/engine/forensics.mjs');
  const { generateEditorialHeadline } = await import('../src/engine/headlines.mjs');
  const { buildEvidenceCardModel } = await import('../public/evidence-canvas.js');

  const baseTraders = Array.from({ length: 16 }, (_, i) => ({
    wallet: `WinnerWallet${String(i + 1).padStart(2, '0')}11111111111111111111`,
    boughtTokens: 1000,
    soldTokens: 900,
    boughtUsd: 1000,
    soldUsd: 4000,
    realizedUsd: 3000 + i * 100,
    unrealizedUsd: 100,
    avgBuyUsd: 1.0,
    avgSellUsd: 4.44,
  }));
  const baseHolders = Array.from({ length: 12 }, (_, i) => ({
    wallet: `HolderWallet${String(i + 1).padStart(2, '0')}11111111111111111111`,
    balanceTokens: 500,
    avgBuyUsd: i < 8 ? 2.5 : 0.8,
    realizedUsd: 1500,
  }));
  const ohlcv = [
    { date: '2026-11-15', timestamp: 1794700800, close: 1.5 },
    { date: '2026-12-01', timestamp: 1796083200, close: 1.2 },
    { date: '2026-12-13', timestamp: 1797120000, close: 1.0 },
  ];

  const cases = [
    {
      name: 'negative (-0.88%)',
      holders: [
        { date: '2026-11-15', timestamp: 1794700800, holderCount: 100000 },
        { date: '2026-12-01', timestamp: 1796083200, holderCount: 102000 },
        { date: '2026-12-13', timestamp: 1797120000, holderCount: 99120 },
      ],
      expectDir: 'fell',
      headlineRe: /holders fell -0\.9%/i,
      summaryRe: /holder count fell/i,
      forbiddenRe: /holder count rose|crowd inflow/i,
      cardSubRe: /Holders fell/i,
    },
    {
      name: 'flat (-0.02%)',
      holders: [
        { date: '2026-11-15', timestamp: 1794700800, holderCount: 100000 },
        { date: '2026-12-01', timestamp: 1796083200, holderCount: 102000 },
        { date: '2026-12-13', timestamp: 1797120000, holderCount: 99980 },
      ],
      expectDir: 'flat',
      headlineRe: /30d price slid -33%/i,
      summaryRe: /holder count held flat/i,
      forbiddenRe: /holder count rose|holder count fell|Holders 0%/i,
      cardSubRe: /Holders held flat/i,
    },
    {
      name: 'positive (+14.0%)',
      holders: [
        { date: '2026-11-15', timestamp: 1794700800, holderCount: 100000 },
        { date: '2026-12-01', timestamp: 1796083200, holderCount: 107000 },
        { date: '2026-12-13', timestamp: 1797120000, holderCount: 114000 },
      ],
      expectDir: 'rose',
      headlineRe: /holders rose \+14%/i,
      summaryRe: /holder count rose/i,
      forbiddenRe: /holder count fell|holder count held flat/i,
      cardSubRe: /Holders rose/i,
    },
  ];

  for (const tc of cases) {
    const res = computeForensicMetrics({
      token: { symbol: 'FARTCOIN', name: 'Fartcoin', mint, priceUsd: 1.0 },
      topTraders: baseTraders,
      topHolders: baseHolders,
      holdersChart: tc.holders,
      ohlcv,
      dataTier: 'ANALYST',
    });
    assert.equal(res.metrics.positiveWinnerCount, 16, `${tc.name}: expected 16 profitable wallets`);
    const hl = generateEditorialHeadline({
      token: { symbol: 'FARTCOIN', priceUsd: 1.0 },
      verdict: res.verdict,
      metrics: res.metrics,
      flags: res.flags,
      citations: res.citations,
      example: false,
    });
    const card = buildEvidenceCardModel({
      dataTier: 'ANALYST',
      verdict: res.verdict,
      metrics: res.metrics,
      flags: res.flags,
      paystub: res.paystub,
    });

    assert.equal(card.holderDirection, tc.expectDir, tc.name);
    assert.match(hl.text, tc.headlineRe, `${tc.name} headline: ${hl.text}`);
    assert.match(res.verdict.summary, tc.summaryRe, `${tc.name} verdict.summary: ${res.verdict.summary}`);
    assert.match(card.subhead, tc.summaryRe, `${tc.name} card.subhead: ${card.subhead}`);
    assert.match(card.kpis[3].sub, tc.cardSubRe, `${tc.name} card KPI4: ${card.kpis[3].sub}`);
    assert.doesNotMatch(`${hl.text} ${res.verdict.summary} ${card.subhead} ${JSON.stringify(card.kpis)}`, tc.forbiddenRe, tc.name);

    // Dynamic <20 wallet count check (zero hardcoded Top-20)
    assert.equal(card.winnerCount, 16);
    assert.equal(card.kpis[0].sub, '16 profitable wallets exited');
    assert.equal(card.kpis[2].label, 'REALIZED PROFIT (16 WALLETS)');
    assert.match(card.kpis[1].sub, /^\d+ audited DEX whales$/);
    assert.doesNotMatch(JSON.stringify(card), /Top-20|TOP-20/i);
  }
});

test('2026-02-30 never rolls into a March BUY pin', async () => {
  const { resolveWalletOverlayPlot, verifiedBuyDate } = await import('../public/canyon-chart.js');
  const points = ['2026-02-28', '2026-03-01', '2026-03-02'].map(date => ({ date }));
  for (const firstBuyDate of ['2026-02-30', '2026-02-30T00:00:00Z', '2026-02-29', '2026-04-31', '2026-02-28junk']) {
    const plot = resolveWalletOverlayPlot({ firstBuyDate, avgBuyUsd: 2.782 }, points);
    assert.equal(plot.mode, 'horizontal-avg-cost');
    assert.equal(plot.verifiedDate, null);
    assert.equal(plot.pinTag, null);
    assert.equal(plot.bandLabel, 'AVG COST $2.782');
  }
  assert.equal(verifiedBuyDate('2024-02-29T12:23:00Z'), '2024-02-29');
});

test('CLAUDIA +213.75% and all independent price/holder states match dossier and PNG', async () => {
  const { buildEvidenceCardModel } = await import('../public/evidence-canvas.js');
  const sample = getFlagshipSnapshot('CLAUDIA');
  const stamps = ['2026-11-14', '2026-12-12', '2026-12-13'].map(date => ({
    date, timestamp: Date.parse(date) / 1000,
  }));
  for (const [price, move] of [[213.75, 'surged'], [5, 'rose'], [0, 'flat'], [-15, 'slid'], [null, 'unknown']]) {
    for (const [holders, dir] of [[5727, 'rose'], [0, 'flat'], [-100, 'fell'], [null, 'unknown']]) {
      const d = await assembleDossier({ mint: sample.token.mint, bundle: {
        ...sample, dataTier: 'ANALYST', flags: [],
        token: { ...sample.token, priceUsd: 1 },
        topTraders: [{ wallet: '11111111111111111111111111111112', boughtTokens: 100, soldTokens: 62,
          boughtUsd: 40, soldUsd: 62, realizedUsd: 37, unrealizedUsd: 11, avgBuyUsd: 0.4, avgSellUsd: 1 }],
        topHolders: [{ wallet: '11111111111111111111111111111115', balanceTokens: 1000, avgBuyUsd: 0.8, realizedUsd: 0 }],
        holdersChart: holders === null ? [] : [{ ...stamps[0], holderCount: 10000 }, { ...stamps[1], holderCount: 10000 + holders }],
        ohlcv: price === null ? [] : [
          { date: '2026-11-13', timestamp: stamps[0].timestamp - 86400, close: 0.1 },
          { ...stamps[0], close: 0.0041449 }, { ...stamps[2], close: 0.0041449 * (1 + price / 100) }],
      } });
      const card = buildEvidenceCardModel(d);
      assert.equal(d.metrics.priceReturnPct, price);
      assert.equal(card.priceDirection, move);
      assert.equal(card.holderDirection, dir);
      assert.ok(d.verdict.summary.endsWith(card.subhead));
      assert.ok(card.subhead.includes('price ' + ({ flat: 'held flat', unknown: 'change unknown' }[move] || move)));
      assert.ok(card.subhead.includes(dir === 'unknown' ? 'Holder change unknown' : 'Holder count ' + (dir === 'flat' ? 'held flat' : dir)));
      if (move !== 'slid') {
        assert.notEqual(d.verdict.code, 'SILENT_DISTRIBUTION');
        assert.doesNotMatch(JSON.stringify([d.headline, d.verdict, card]), /price slid/i);
      }
      if (price === 213.75) assert.match(d.headline.text, /price surged/);
    }
  }
});
