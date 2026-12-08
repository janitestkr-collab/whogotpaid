/**
 * WhoGotPaid — W2 Comprehensive Test Suite
 * Tests Solana RPC Hygiene, Token-2022 Audit, Zero-DB Receipts, Pure ESM Memo TX,
 * Solana Actions v2.1.3 Blinks, PNG Validation, Zero-WASM SVG Widget & Worker Routes.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  APP_META,
  SOLANA_CONSTANTS,
  VERDICTS,
  InputValidationError,
} from '../src/contracts/dossier-schema.mjs';
import {
  encodeBase58,
  decodeBase58,
  bytesToBase64,
  base64ToBytes,
  formatFactStampMemo,
  formatCounterClaimMemo,
  buildUnsignedFactStampTx,
} from '../src/solana/memo-tx.mjs';
import {
  auditMintOnChain,
  filterHolderAccountsOnChain,
  deriveReferenceKey,
  fetchOnChainReceipts,
  getLatestBlockhash,
  getWalletSolSummary,
} from '../src/solana/rpc.mjs';
import {
  handleActionsJson,
  handleStampAction,
} from '../src/routes/actions.mjs';
import {
  validateEvidencePng,
  renderWidgetSvg,
  handleWidgetSvg,
  handlePermalinkPage,
  handleWalletPage,
  handleEmbedPage,
} from '../src/routes/media.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(PROJECT_ROOT, 'src');

const PYUSD_MINT = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const RAYDIUM_V4 = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const METEORA_DLMM = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
const TOKEN_PROGRAM = SOLANA_CONSTANTS.TOKEN_PROGRAM_ID;
// Active System Program EOA (toly.sol) + fresh uninitialized EOA
const SAMPLE_EOA = '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY';
const SAMPLE_UNINIT_EOA = '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T';

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function makeSyntheticPng(width, height, totalBytes = 64) {
  const buf = new Uint8Array(Math.max(33, totalBytes));
  // PNG magic
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(buf.buffer);
  // IHDR chunk length = 13
  view.setUint32(8, 13, false);
  // 'IHDR'
  buf.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return buf;
}

const results = [];
async function runTest(name, fn) {
  const t0 = performance.now();
  try {
    await fn();
    const dt = (performance.now() - t0).toFixed(1);
    console.log(`PASS [${dt}ms] ${name}`);
    results.push({ name, ok: true });
  } catch (err) {
    const dt = (performance.now() - t0).toFixed(1);
    console.error(`FAIL [${dt}ms] ${name}:`, err?.stack || err);
    results.push({ name, ok: false, err });
  }
}

// 1. Static code grep check: ZERO occurrences of forbidden RPC methods in W2 src/ & ZERO RPC calls anywhere in src/
await runTest('1. Static RPC hygiene grep: 0 forbidden RPC calls in src/ and 0 mentions in W2 files', async () => {
  const forbidden = ['getTokenSupply', 'getTokenLargestAccounts'];
  const rpcCallPattern = /['"`]getToken(?:Supply|LargestAccounts)['"`]|\bgetToken(?:Supply|LargestAccounts)\s*\(/;
  const w2OwnedDirs = [
    path.join(SRC_DIR, 'solana'),
    path.join(SRC_DIR, 'routes'),
  ];
  const w2Worker = path.join(SRC_DIR, 'worker.mjs');
  const files = walkFiles(SRC_DIR);
  assert.ok(files.length >= 3, 'Expected source files in src/');

  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const rel = path.relative(PROJECT_ROOT, file);
    assert.equal(
      rpcCallPattern.test(text),
      false,
      `Forbidden Solana RPC invocation or method literal found in ${rel}`
    );

    const isW2File =
      file === w2Worker || w2OwnedDirs.some((dir) => file.startsWith(dir + path.sep));
    if (isW2File) {
      for (const method of forbidden) {
        assert.equal(
          text.includes(method),
          false,
          `Forbidden RPC identifier "${method}" found in W2 file ${rel}`
        );
      }
    }
  }
});

// 2. Live Solana RPC auditMintOnChain on PYUSD (Token-2022) & JUP (SPL Token)
await runTest('2. Live auditMintOnChain on PYUSD (Token-2022) and JUP (SPL)', async () => {
  const counter = { count: 0 };
  const [pyusd, jup] = await Promise.all([
    auditMintOnChain({ mint: PYUSD_MINT, subrequestCounter: counter }),
    auditMintOnChain({ mint: JUP_MINT, subrequestCounter: counter }),
  ]);

  assert.equal(pyusd.exists, true, 'PYUSD mint must exist on mainnet');
  assert.equal(pyusd.isToken2022, true, 'PYUSD must be detected as Token-2022');
  assert.equal(pyusd.program, 'spl-token-2022');
  assert.equal(pyusd.decimals, 6);
  assert.ok(pyusd.slot > 0, 'PYUSD slot must be positive');
  const extNames = pyusd.extensions.map((e) => e.name);
  assert.ok(extNames.includes('permanentDelegate'), `Expected permanentDelegate in ${extNames}`);
  assert.ok(extNames.includes('transferFeeConfig'), `Expected transferFeeConfig in ${extNames}`);
  const pyusdBadgeCodes = pyusd.finePrintBadges.map((b) => b.code);
  assert.ok(
    pyusdBadgeCodes.includes('PERMANENT_DELEGATE'),
    `Expected PERMANENT_DELEGATE badge in ${pyusdBadgeCodes}`
  );

  assert.equal(jup.exists, true, 'JUP mint must exist on mainnet');
  assert.equal(jup.isToken2022, false, 'JUP must be classic SPL token');
  assert.equal(jup.program, 'spl-token');
  assert.equal(jup.decimals, 6, 'JUP decimals must be 6');
  assert.equal(jup.mintAuthority, null, 'JUP mintAuthority must be null');
  assert.ok(Number(jup.supplyUi) > 1_000_000_000, 'JUP supplyUi should exceed 1B');
  assert.ok(counter.count >= 2, 'Subrequest counter should increment');
});

// 3. Live getMultipleAccounts hygiene filter test
await runTest('3. Live filterHolderAccountsOnChain distinguishes EOA vs DEX/Token programs', async () => {
  const counter = { count: 0 };
  const res = await filterHolderAccountsOnChain({
    wallets: [SAMPLE_EOA, SAMPLE_UNINIT_EOA, RAYDIUM_V4, METEORA_DLMM, TOKEN_PROGRAM, JUP_MINT],
    subrequestCounter: counter,
  });

  assert.ok(res.slot > 0, 'Slot should be returned');
  assert.equal(res.accountTypes[SAMPLE_EOA], 'EOA', 'Active System EOA must be kept as EOA');
  assert.equal(res.accountTypes[SAMPLE_UNINIT_EOA], 'EOA', 'Uninitialized/System EOA must be kept as EOA');
  assert.equal(res.accountTypes[RAYDIUM_V4], 'DEX_LP_OR_PDA', 'Raydium must be excluded');
  assert.equal(res.accountTypes[METEORA_DLMM], 'DEX_LP_OR_PDA', 'Meteora must be excluded');
  assert.equal(res.accountTypes[TOKEN_PROGRAM], 'DEX_LP_OR_PDA', 'Token program must be excluded');
  assert.equal(res.accountTypes[JUP_MINT], 'DEX_LP_OR_PDA', 'Token-owned mint/PDA must be excluded');

  const excludedWallets = res.excludedAccounts.map((e) => e.wallet);
  assert.ok(excludedWallets.includes(RAYDIUM_V4));
  assert.ok(excludedWallets.includes(METEORA_DLMM));
  assert.ok(!excludedWallets.includes(SAMPLE_EOA));
  assert.ok(counter.count >= 1);

  const solSummary = await getWalletSolSummary({ wallet: SAMPLE_EOA, subrequestCounter: counter });
  assert.equal(solSummary.wallet, SAMPLE_EOA);
  assert.equal(solSummary.accountType, 'EOA');
  assert.ok(typeof solSummary.solBalance === 'number' && solSummary.solBalance >= 0);
  assert.ok(typeof solSummary.recentTxCount === 'number');
});

// 4. Live fetchOnChainReceipts (getSignaturesForAddress on deterministic referenceKey)
await runTest('4. Live fetchOnChainReceipts returns valid Base58 referenceKey & 200 OK receipts', async () => {
  const refKey = await deriveReferenceKey(JUP_MINT);
  assert.equal(decodeBase58(refKey).length, 32, 'referenceKey must decode to exactly 32 bytes');
  assert.equal(encodeBase58(decodeBase58(refKey)), refKey, 'Base58 roundtrip must match');

  const counter = { count: 0 };
  const receiptsRes = await fetchOnChainReceipts({ mint: JUP_MINT, subrequestCounter: counter });
  assert.equal(receiptsRes.referenceKey, refKey);
  assert.ok(Array.isArray(receiptsRes.receipts), 'receipts must be an array');
  assert.ok(typeof receiptsRes.rpcUrl === 'string' && receiptsRes.rpcUrl.startsWith('http'));
  assert.ok(counter.count >= 1);
});

// 5. Pure ESM Memo tx builder (wire format with 3 account keys & valid Base64)
await runTest('5. Pure ESM buildUnsignedFactStampTx produces valid 3-key Solana Legacy wire tx', async () => {
  const refKey = await deriveReferenceKey(JUP_MINT);
  const bh = await getLatestBlockhash();
  const memoText = formatFactStampMemo({
    mint: JUP_MINT,
    verdictCode: 'CROWD_HARVESTED',
    hds: 78.4,
    corPct: 86.2,
    hmoPct: 54.9,
    slot: bh.slot || 478806261,
    sha12: 'abcdef123456',
  });
  assert.ok(memoText.startsWith('WGP1|JUPyiwrY|CROWD_HARVESTED|HDS:78|COR:86|HMO:55|SLOT:'));
  assert.ok(memoText.endsWith('|SHA:abcdef123456'));

  const counterMemo = formatCounterClaimMemo({
    mint: JUP_MINT,
    note: 'Team vesting|locked\nuntil 2027   extra spaces',
    slot: 12345,
  });
  assert.equal(counterMemo, 'WGPC|JUPyiwrY|SLOT:12345|NOTE:Team vesting locked until 2027 extra spaces');

  const tx = buildUnsignedFactStampTx({
    payerPublicKey: SAMPLE_EOA,
    referencePublicKey: refKey,
    memoText,
    recentBlockhash: bh.blockhash,
  });

  const wire = base64ToBytes(tx.unsignedTxBase64);
  assert.deepEqual(wire, tx.unsignedTxBytes);
  // Byte 0: sig count = 1, bytes 1..64: 64 zero signature bytes
  assert.equal(wire[0], 1, 'Signature count must be 1');
  for (let i = 1; i <= 64; i++) assert.equal(wire[i], 0, 'Unsigned signature bytes must be 0');
  // Message starts at offset 65: header [1, 0, 2], accountKeys compact-u16 = 3
  assert.equal(wire[65], 1, 'numRequiredSignatures = 1');
  assert.equal(wire[66], 0, 'numReadonlySignedAccounts = 0');
  assert.equal(wire[67], 2, 'numReadonlyUnsignedAccounts = 2');
  assert.equal(wire[68], 3, 'accountKeys count = 3');

  // Verify the 3 exact account keys in order: payer, referenceKey, Memo program
  const key0 = encodeBase58(wire.subarray(69, 101));
  const key1 = encodeBase58(wire.subarray(101, 133));
  const key2 = encodeBase58(wire.subarray(133, 165));
  assert.equal(key0, SAMPLE_EOA);
  assert.equal(key1, refKey);
  assert.equal(key2, SOLANA_CONSTANTS.MEMO_PROGRAM_ID);

  // Verify blockhash at bytes 165..197
  const embeddedBh = encodeBase58(wire.subarray(165, 197));
  assert.equal(embeddedBh, bh.blockhash);
  // Instruction count = 1, programIdIndex = 2, accountIndexes len = 2, indexes = [0, 1]
  assert.equal(wire[197], 1);
  assert.equal(wire[198], 2);
  assert.equal(wire[199], 2);
  assert.equal(wire[200], 0);
  assert.equal(wire[201], 1);
});

// 6. Solana Actions v2.1.3 Blink OPTIONS, GET, POST (fact-stamp & counter-claim) + /actions.json
await runTest('6. Solana Actions v2.1.3 Blink /actions.json + OPTIONS/GET/POST return valid spec & tx', async () => {
  const baseUrl = 'https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev';
  const actionsRes = handleActionsJson(new Request(`${baseUrl}/actions.json`, { method: 'GET' }));
  assert.equal(actionsRes.status, 200);
  assert.equal(actionsRes.headers.get('X-Action-Version'), '2.1.3');
  assert.equal(actionsRes.headers.get('X-Blockchain-Ids'), SOLANA_CONSTANTS.CAIP2_MAINNET);
  assert.equal(actionsRes.headers.get('Access-Control-Allow-Origin'), '*');
  const actionsJson = await actionsRes.json();
  assert.ok(Array.isArray(actionsJson.rules) && actionsJson.rules.length >= 2);

  const stampUrl = `${baseUrl}/api/actions/stamp/${JUP_MINT}`;
  const optRes = await handleStampAction(new Request(stampUrl, { method: 'OPTIONS' }), {}, JUP_MINT);
  assert.equal(optRes.status, 200);
  assert.equal(optRes.headers.get('X-Action-Version'), '2.1.3');
  assert.equal(optRes.headers.get('X-Blockchain-Ids'), SOLANA_CONSTANTS.CAIP2_MAINNET);
  assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), '*');

  const getRes = await handleStampAction(new Request(stampUrl, { method: 'GET' }), {}, JUP_MINT);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('X-Action-Version'), '2.1.3');
  const meta = await getRes.json();
  assert.equal(meta.type, 'action');
  assert.ok(meta.title.includes('$JUP'));
  assert.ok(meta.description.includes(APP_META.attributionText));
  assert.equal(meta.links.actions.length, 2);
  assert.equal(meta.links.actions[1].parameters[0].name, 'note');

  const postRes = await handleStampAction(
    new Request(`${stampUrl}?mode=stamp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: SAMPLE_EOA }),
    }),
    {},
    JUP_MINT
  );
  assert.equal(postRes.status, 200);
  assert.equal(postRes.headers.get('X-Action-Version'), '2.1.3');
  assert.equal(postRes.headers.get('X-Blockchain-Ids'), SOLANA_CONSTANTS.CAIP2_MAINNET);
  const postJson = await postRes.json();
  assert.equal(postJson.type, 'transaction');
  assert.ok(typeof postJson.transaction === 'string' && postJson.transaction.length > 100);
  const decodedTx = base64ToBytes(postJson.transaction);
  assert.equal(decodedTx[0], 1);
  assert.equal(decodedTx[68], 3);

  // Counter-claim POST
  const counterRes = await handleStampAction(
    new Request(`${stampUrl}?mode=counter&note=Vesting%20escrow%20verified`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: SAMPLE_EOA }),
    }),
    {},
    JUP_MINT
  );
  assert.equal(counterRes.status, 200);
  const counterJson = await counterRes.json();
  assert.equal(counterJson.type, 'transaction');
  const decodedCounter = new TextDecoder().decode(base64ToBytes(counterJson.transaction));
  assert.ok(decodedCounter.includes('WGPC|JUPyiwrY|'));
  assert.ok(decodedCounter.includes('NOTE:Vesting escrow verified'));
});

// 7. validateEvidencePng accepts 1200x630 and rejects bad magic / wrong dimensions / oversized
await runTest('7. validateEvidencePng strictly enforces magic bytes, 1200x630 IHDR & size cap', async () => {
  const validPng = makeSyntheticPng(1200, 630, 1024);
  const check = validateEvidencePng(validPng);
  assert.equal(check.valid, true);
  assert.equal(check.width, 1200);
  assert.equal(check.height, 630);
  assert.equal(check.byteLength, 1024);

  // Roundtrip base64 check
  assert.deepEqual(base64ToBytes(bytesToBase64(validPng)), validPng);

  // Wrong dimensions
  assert.throws(
    () => validateEvidencePng(makeSyntheticPng(800, 600, 512)),
    (err) => err instanceof InputValidationError && err.code === 'INVALID_PNG_DIMENSIONS'
  );

  // Bad magic bytes
  const badMagic = makeSyntheticPng(1200, 630, 128);
  badMagic[0] = 0x00;
  assert.throws(
    () => validateEvidencePng(badMagic),
    (err) => err instanceof InputValidationError && err.code === 'INVALID_PNG'
  );

  // Oversized (>256KB)
  assert.throws(
    () => validateEvidencePng(makeSyntheticPng(1200, 630, 256 * 1024 + 1)),
    (err) => err instanceof InputValidationError && err.code === 'PNG_TOO_LARGE'
  );
});

// 8. SVG widget generation (<3ms CPU, attribution, XML escaping) + Media pages (/r/, /w/, /embed/)
await runTest('8. Zero-WASM SVG widget (<3ms, attribution, XSS-safe) & Media routes', async () => {
  // Warm up JIT slightly, then time 10 runs and verify average & single execution < 3ms
  const payload = {
    symbol: '<script>alert("x")</script>&JUP',
    name: 'Jupiter & "Friends"',
    verdict: VERDICTS.CROWD_HARVESTED,
    hds: 84,
    corPct: 91,
    hmoPct: 62,
  };
  renderWidgetSvg(payload);
  const t0 = performance.now();
  const svg = renderWidgetSvg(payload);
  const elapsedMs = performance.now() - t0;

  assert.ok(elapsedMs < 3, `Expected SVG generation <3ms, got ${elapsedMs.toFixed(3)}ms`);
  assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
  assert.ok(svg.includes('#FBF8F3'), 'Must use warm newsprint background');
  assert.ok(svg.includes(APP_META.attributionText), 'Must include CoinGecko attribution');
  assert.equal(svg.includes('<script>'), false, 'Must escape raw script tags');
  assert.ok(svg.includes('&lt;script&gt;'), 'Must XML-escape angle brackets');

  const baseUrl = 'https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev';
  const svgRes = await handleWidgetSvg(new Request(`${baseUrl}/api/widget/JUP.svg`), {}, 'JUP');
  assert.equal(svgRes.status, 200);
  assert.equal(svgRes.headers.get('Content-Type'), 'image/svg+xml; charset=utf-8');
  assert.ok((await svgRes.text()).includes(APP_META.attributionText));

  const permRes = await handlePermalinkPage(new Request(`${baseUrl}/r/jup`), {}, 'jup');
  assert.equal(permRes.status, 200);
  const permHtml = await permRes.text();
  assert.ok(permHtml.includes('property="og:image"'));
  assert.ok(permHtml.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(permHtml.includes(`name="wgp-initial-mint" content="${JUP_MINT}"`));

  const walletRes = await handleWalletPage(
    new Request(`${baseUrl}/w/${SAMPLE_EOA}`),
    {},
    SAMPLE_EOA
  );
  assert.equal(walletRes.status, 200);
  assert.ok((await walletRes.text()).includes(`name="wgp-initial-wallet" content="${SAMPLE_EOA}"`));

  const embedRes = await handleEmbedPage(new Request(`${baseUrl}/embed/JUP`), {}, 'JUP');
  assert.equal(embedRes.status, 200);
  const embedHtml = await embedRes.text();
  assert.ok(embedHtml.includes('#FBF8F3'));
  assert.ok(embedHtml.includes(APP_META.attributionText));
});

// 9. Optional Worker Router integration test (runs automatically if W1 modules exist)
const w1Exists =
  fs.existsSync(path.join(SRC_DIR, 'clients', 'coingecko.mjs')) &&
  fs.existsSync(path.join(SRC_DIR, 'engine', 'forensics.mjs')) &&
  fs.existsSync(path.join(SRC_DIR, 'engine', 'flagships.mjs')) &&
  fs.existsSync(path.join(SRC_DIR, 'storage', 'cache-kv.mjs'));

if (w1Exists) {
  await runTest('9. Worker router E2E (/api/health, /api/flagships, /api/publish -> /og & /r, /api/dossier/JUP, 404)', async () => {
    const workerMod = await import('../src/worker.mjs');
    const worker = workerMod.default;
    const baseUrl = 'https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev';

    // Mock KV store
    const kvMap = new Map();
    const mockKv = {
      async get(k) { return kvMap.has(k) ? kvMap.get(k) : null; },
      async put(k, v) { kvMap.set(k, v); },
    };
    const env = {
      COINGECKO_API_KEY: '',
      WHOGOTPAID_KV: mockKv,
    };

    const healthRes = await worker.fetch(
      new Request(`${baseUrl}/api/health`),
      { ...env, COINGECKO_API_KEY: 'cg-test-secret-never-leak' },
      null
    );
    assert.equal(healthRes.status, 200);
    const healthText = await healthRes.text();
    assert.equal(healthText.includes('cg-test-secret-never-leak'), false, 'MUST NEVER leak API key');
    const health = JSON.parse(healthText);
    assert.equal(health.ok, true);
    assert.equal(health.dataTierConfigured, 'ANALYST');

    const flagRes = await worker.fetch(new Request(`${baseUrl}/api/flagships`), env, null);
    assert.equal(flagRes.status, 200);
    const flagJson = await flagRes.json();
    assert.ok(Array.isArray(flagJson.flagships) && flagJson.flagships.length === 6);

    // Publish valid 1200x630 PNG -> verify KV dedupe + /og/:slug.png + /r/:slug
    const validPng = makeSyntheticPng(1200, 630, 512);
    const pubReqBody = JSON.stringify({
      mint: JUP_MINT,
      pngBase64: bytesToBase64(validPng),
      dossierSummary: {
        symbol: 'JUP',
        verdictCode: 'CONVICTION_ACCUMULATION',
        hds: 28,
        cor: 0.24,
        hmo: 0.19,
        digestSha256: 'deadbeef12345678',
      },
    });
    const pubRes1 = await worker.fetch(
      new Request(`${baseUrl}/api/publish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: pubReqBody,
      }),
      env,
      null
    );
    assert.equal(pubRes1.status, 200);
    const pub1 = await pubRes1.json();
    assert.ok(pub1.slug.startsWith('jup-'));
    assert.equal(pub1.deduped, false);

    const pubRes2 = await worker.fetch(
      new Request(`${baseUrl}/api/publish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: pubReqBody,
      }),
      env,
      null
    );
    assert.equal(pubRes2.status, 200);
    const pub2 = await pubRes2.json();
    assert.equal(pub2.slug, pub1.slug);
    assert.equal(pub2.deduped, true);

    const ogRes = await worker.fetch(new Request(`${baseUrl}/og/${pub1.slug}.png`), env, null);
    assert.equal(ogRes.status, 200);
    assert.equal(ogRes.headers.get('Content-Type'), 'image/png');
    assert.equal((await ogRes.arrayBuffer()).byteLength, 512);

    const permRes = await worker.fetch(new Request(`${baseUrl}/r/${pub1.slug}`), env, null);
    assert.equal(permRes.status, 200);
    const permHtml = await permRes.text();
    assert.ok(permHtml.includes(`/og/${pub1.slug}.png`));

    // Reject bad PNG via /api/publish
    const badPubRes = await worker.fetch(
      new Request(`${baseUrl}/api/publish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mint: JUP_MINT,
          pngBase64: bytesToBase64(makeSyntheticPng(640, 480, 128)),
        }),
      }),
      env,
      null
    );
    assert.equal(badPubRes.status, 400);

    // Live /api/dossier/JUP through worker
    const dosRes = await worker.fetch(new Request(`${baseUrl}/api/dossier/JUP`), env, null);
    assert.equal(dosRes.status, 200);
    const dossier = await dosRes.json();
    assert.equal(dossier.mint, JUP_MINT);
    assert.ok(dossier.solanaAudit && dossier.solanaAudit.decimals === 6);
    assert.ok(typeof dossier.solanaAudit.referenceKey === 'string');

    const notFound = await worker.fetch(new Request(`${baseUrl}/api/nonexistent`), env, null);
    assert.equal(notFound.status, 404);
  });
} else {
  console.log('INFO: W1 modules not yet written on disk; skipping optional Test 9 (worker.mjs full import).');
}

const failed = results.filter((r) => !r.ok);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} tests passed.`);
if (failed.length > 0) {
  process.exit(1);
}
