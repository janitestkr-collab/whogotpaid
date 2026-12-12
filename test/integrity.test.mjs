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
