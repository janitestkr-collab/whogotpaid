/**
 * WhoGotPaid — Zero-Dependency Chrome CDP Visual E2E Verification & Screenshot Capture
 * Uses pure Node.js built-in WebSocket + fetch + child_process + assert.
 * Set WHOGOTPAID_TMP_DIR to choose where browser profiles and captures go.
 */

import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = process.env.WHOGOTPAID_CAPTURE_DIR || path.join(PROJECT_ROOT, 'docs', 'screenshots');

const BASE_URL = (
  process.env.WHOGOTPAID_URL || 'https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev'
).replace(/\/+$/, '');

const CHROME_PATH =
  process.env.CHROME_PATH || (process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe') : 'google-chrome');
const TMP_ROOT = process.env.WHOGOTPAID_TMP_DIR || os.tmpdir();

const DEMO_WALLET = '7vR9xK3mP2qW8nL5cT1yB6jF4dH9sA2eU3kM5pN8vX1q';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
        stdio: 'ignore',
        timeout: 5000,
      });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // Already exited
  }
}

function launchHeadlessChrome(userDataDir) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(userDataDir, { recursive: true });
    const args = [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-translate',
      '--metrics-recording-only',
      '--mute-audio',
      '--hide-scrollbars',
      '--window-size=1440,900',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ];

    const proc = spawn(CHROME_PATH, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, TEMP: TMP_ROOT, TMP: TMP_ROOT },
    });

    let stderrBuf = '';
    const timer = setTimeout(() => {
      killProcessTree(proc.pid);
      reject(new Error(`Timed out waiting for Chrome DevTools WS URL. stderr: ${stderrBuf.slice(-400)}`));
    }, 15000);

    const onData = (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        proc.stderr.off('data', onData);
        resolve({ proc, browserWsUrl: m[1], port: Number(m[2]) });
      }
    };

    proc.stderr.on('data', onData);
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely (${code}): ${stderrBuf.slice(-400)}`));
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (e) => reject(new Error(`WS error: ${e?.message || 'failed'}`)));
      ws.addEventListener('message', (evt) => {
        const msg = JSON.parse(String(evt.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        } else if (msg.method && this.listeners.has(msg.method)) {
          for (const fn of this.listeners.get(msg.method)) fn(msg.params);
        }
      });
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function evalJs(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression: `(async () => { ${expression} })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(`Page JS error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception || {})}`);
  }
  return res.result?.value;
}

async function waitForSelector(cdp, selector, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await evalJs(cdp, `return Boolean(document.querySelector(${JSON.stringify(selector)}));`);
    if (ok) return true;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for selector: ${selector}`);
}

async function waitForLoaded(cdp, timeoutMs = 18000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await evalJs(
      cdp,
      `const h = document.getElementById('heroHeadline')?.textContent?.trim() || '';
       const svg = document.querySelector('#canyonChartContainer svg');
       const kpi = document.getElementById('kpiCor')?.textContent?.trim() || '';
       return { ready: h.length > 20 && Boolean(svg) && kpi.includes('%') && !h.includes('Auditing'), h, kpi };`
    );
    if (state?.ready) return state;
    await sleep(200);
  }
  throw new Error('Timed out waiting for dossier to finish loading');
}

async function capturePng(cdp, filePath, fullPage = false) {
  const opts = { format: 'png' };
  if (fullPage) {
    const metrics = await cdp.send('Page.getLayoutMetrics');
    const h = Math.min(2600, Math.ceil(metrics.contentSize?.height || 1080));
    const w = Math.ceil(metrics.contentSize?.width || 1440);
    opts.clip = { x: 0, y: 0, width: w, height: h, scale: 1 };
    opts.captureBeyondViewport = true;
  }
  const { data } = await cdp.send('Page.captureScreenshot', opts);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
  return fs.statSync(filePath).size;
}

async function main() {
  const runTmp = path.join(TMP_ROOT, `chrome-e2e-${Date.now()}`);
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const consoleErrors = [];
  const pageErrors = [];
  let chrome = null;
  let cdp = null;

  try {
    chrome = await launchHeadlessChrome(runTmp);
    const pagesRes = await fetch(`http://127.0.0.1:${chrome.port}/json/list`);
    const pages = await pagesRes.json();
    const pageTarget = pages.find((p) => p.type === 'page') || pages[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'No Chrome page target found');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        consoleErrors.push((p.args || []).map((a) => a.value || a.description || '').join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      pageErrors.push(p.exceptionDetails?.text || 'Uncaught exception');
    });

    // 1. Desktop 1440x900 Above-the-Fold Hero + Extraction Canyon (TRUMP default)
    await cdp.send('Page.navigate', { url: BASE_URL });
    const loaded = await waitForLoaded(cdp);
    await sleep(700); // Allow Ink-Draw & Stamp Drop animations to settle

    const desktopCheck = await evalJs(
      cdp,
      `const doc = document.documentElement;
       const overflowX = doc.scrollWidth > window.innerWidth + 2;
       const bodyText = document.body.innerText;
       const tier = document.getElementById('dossierView')?.dataset?.tier || '';
       const canyonRect = document.querySelector('#canyonChartContainer svg')?.getBoundingClientRect();
       const smallTextCount = [...document.querySelectorAll('body *')].filter((el) => {
         if (el.closest('svg') || el.offsetParent === null) return false;
         const txt = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('');
         return txt.length > 0 && parseFloat(getComputedStyle(el).fontSize) < 11.9;
       }).length;
       return {
         overflowX,
         scrollWidth: doc.scrollWidth,
         innerWidth: window.innerWidth,
         hasAttribution: bodyText.includes('Data provided by CoinGecko'),
         hasDisclaimer: bodyText.includes('not official CoinGecko fields') || bodyText.includes('WhoGotPaid calculations'),
         example: tier === 'SNAPSHOT_VERIFIED',
         canyonAboveFold: Boolean(canyonRect && canyonRect.bottom <= window.innerHeight + 2),
         smallTextCount,
         headline: document.getElementById('heroHeadline')?.textContent?.trim(),
         verdict: document.getElementById('verdictLabel')?.textContent?.trim(),
       };`
    );
    assert.equal(desktopCheck.overflowX, false, `Desktop horizontal overflow: ${desktopCheck.scrollWidth} > ${desktopCheck.innerWidth}`);
    assert.equal(desktopCheck.hasAttribution, true, 'Missing CoinGecko attribution');
    assert.equal(desktopCheck.hasDisclaimer, true, 'Missing custom metric disclaimer');
    assert.equal(desktopCheck.canyonAboveFold, true, 'Exhibit A Extraction Canyon must sit cleanly inside 1440x900 viewport');
    assert.equal(desktopCheck.smallTextCount, 0, `Found ${desktopCheck.smallTextCount} elements below 12px`);

    if (desktopCheck.example) {
      assert.match(desktopCheck.headline, /^Example · (?!Example · )/, 'Mark the example headline exactly once');
    }
    const s1 = await capturePng(cdp, path.join(SCREENSHOT_DIR, '01-broadsheet-hero.png'), false);
    console.log(`Captured 01-broadsheet-hero.png (${s1} bytes) — verdict: ${desktopCheck.verdict}`);

    // 2. 1-Click Cost Comparison ("Compare Avg Holder Cost") + verify horizontal AVG COST line (no fabricated date pin)
    await evalJs(
      cdp,
      `const retailBtn = document.getElementById('btnPinRetail');
       if (retailBtn && !retailBtn.disabled) retailBtn.click();
       else document.getElementById('btnPinWhale')?.click();`
    );
    await sleep(500);
    const pinVerified = await evalJs(
      cdp,
      `const res = document.getElementById('plotWalletResult');
       const svg = document.querySelector('#canyonChartContainer svg');
       const svgTxt = svg?.textContent || '';
       return {
         hasResult: Boolean(res && !res.classList.contains('hidden') && res.textContent.trim().length > 10),
         hasAvgCostOnChart: svgTxt.includes('AVG COST'),
         hasFabricatedPin: svgTxt.includes('YOU BOUGHT') || Boolean(svg?.querySelector('[data-overlay-kind="dated-buy-pin"]')),
       };`
    );
    assert.equal(pinVerified.hasResult, true, '1-click cost comparison did not show comparison summary');
    assert.equal(pinVerified.hasAvgCostOnChart, true, '1-click cost comparison did not render horizontal AVG COST line on Extraction Canyon');
    assert.equal(pinVerified.hasFabricatedPin, false, 'Unverified firstBuyDate must NOT fabricate a dated YOU BOUGHT pin');
    const s2 = await capturePng(cdp, path.join(SCREENSHOT_DIR, '02-paystub-ledger-and-pedigree.png'), false);
    console.log(`Captured 02-paystub-ledger-and-pedigree.png (${s2} bytes)`);

    // 3. Switch flagship to FARTCOIN, wait until FARTCOIN fully renders, then open Fact-Check Drawer via [1] citation chip
    await evalJs(cdp, `window.scrollTo(0, 0);`);
    await sleep(250);
    await evalJs(
      cdp,
      `const pill = Array.from(document.querySelectorAll('.flagship-pill')).find((el) => el.textContent.includes('FARTCOIN'));
       if (pill) pill.click();`
    );
    {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const ticker = await evalJs(cdp, `return document.getElementById('heroTicker')?.textContent?.trim() || '';`);
        if (ticker.toUpperCase().includes('FARTCOIN')) break;
        await sleep(200);
      }
    }
    await sleep(600);
    await evalJs(
      cdp,
      `const cite = document.querySelector('.cite-chip') || document.getElementById('btnInspectSources');
       if (cite) cite.click();`
    );
    await sleep(600);
    const drawerOpen = await evalJs(
      cdp,
      `const dr = document.getElementById('factDrawer');
       return Boolean(dr && dr.classList.contains('open'));`
    );
    assert.equal(drawerOpen, true, 'Fact-Check Drawer did not open');
    const s3 = await capturePng(cdp, path.join(SCREENSHOT_DIR, '03-fartcoin-factcheck-drawer.png'), false);
    console.log(`Captured 03-fartcoin-factcheck-drawer.png (${s3} bytes)`);

    // 4. Close drawer & open 1200x630 Evidence Card PNG modal + verify canvas dimensions
    await evalJs(
      cdp,
      `const closeDr = document.getElementById('btnCloseDrawer');
       if (closeDr) closeDr.click();`
    );
    await sleep(300);
    await evalJs(
      cdp,
      `const btn = document.getElementById('btnExportPng');
       if (btn) btn.click();`
    );
    await sleep(1200);
    const pngInfo = await evalJs(
      cdp,
      `const img = document.querySelector('#modalBody img');
       return {
         hasImg: Boolean(img && img.src && (img.src.startsWith('data:image/png') || img.src.startsWith('blob:'))),
         naturalWidth: img?.naturalWidth || 0,
         naturalHeight: img?.naturalHeight || 0,
       };`
    );
    assert.equal(pngInfo.hasImg, true, 'Evidence Card PNG modal did not render image');
    assert.equal(pngInfo.naturalWidth, 1200, `Expected PNG width 1200, got ${pngInfo.naturalWidth}`);
    assert.equal(pngInfo.naturalHeight, 630, `Expected PNG height 630, got ${pngInfo.naturalHeight}`);
    const s4 = await capturePng(cdp, path.join(SCREENSHOT_DIR, '04-evidence-card-and-drawer.png'), false);
    console.log(`Captured 04-evidence-card-and-drawer.png (${s4} bytes) — PNG ${pngInfo.naturalWidth}x${pngInfo.naturalHeight}`);

    // Close modal & check Mobile 390x844 and 360x800 overflow
    await evalJs(cdp, `document.getElementById('btnCloseModal')?.click();`);
    await sleep(200);
    for (const [vw, vh] of [[390, 844], [360, 800]]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vw,
        height: vh,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await sleep(400);
      const mobileCheck = await evalJs(
        cdp,
        `const doc = document.documentElement;
         return { overflowX: doc.scrollWidth > window.innerWidth + 2, scrollWidth: doc.scrollWidth, innerWidth: window.innerWidth };`
      );
      if (vw === 390) await capturePng(cdp, path.join(TMP_ROOT, 'mobile-check.png'), false);
      assert.equal(mobileCheck.overflowX, false, `Mobile ${vw}px horizontal overflow: ${mobileCheck.scrollWidth} > ${mobileCheck.innerWidth}`);
      console.log(`Mobile ${vw}x${vh} check PASS (scrollWidth=${mobileCheck.scrollWidth})`);
    }

    assert.equal(consoleErrors.length, 0, `Console errors found: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Uncaught page errors found: ${pageErrors.join('; ')}`);
    console.log('ALL E2E VISUAL CHECKS PASSED (0 console errors, 0 page errors, 0 overflow, 4 screenshots saved).');
  } finally {
    cdp?.close();
    if (chrome?.proc?.pid) killProcessTree(chrome.proc.pid);
    try {
      fs.rmSync(runTmp, { recursive: true, force: true });
    } catch {
      // ignore cleanup lock
    }
  }
}

main().catch((err) => {
  console.error('E2E VISUAL FAILED:', err);
  process.exit(1);
});
