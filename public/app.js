import { priceDirection } from './directions.js';
/**
 * WhoGotPaid — Forensic Financial Broadsheet Frontend Controller (Zero Dependencies, Pure ESM)
 */

import {
  renderExtractionCanyon,
  resolveWalletOverlayPlot,
  formatPriceCompact,
  formatCountCompact,
} from './canyon-chart.js';
import {
  renderEvidenceCardPng,
  copyPngToClipboard,
  downloadPngBlob,
} from './evidence-canvas.js';
import {
  fetchPlotMyWallet,
  renderWalletPaystubView,
} from './wallet-mode.js';

const PUBLIC_BASE_URL = 'https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev';
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const FLAGSHIPS = [
  { symbol: 'TRUMP', name: 'OFFICIAL TRUMP', mint: '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN' },
  { symbol: 'FARTCOIN', name: 'Fartcoin', mint: '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump' },
  { symbol: 'CLAUDIA', name: 'Claudia', mint: '2j5SaS7xy776qCBpyPQbZjyQSAtKiFgrwjfErthnW2ZM' },
  { symbol: 'SPX', name: 'SPX6900 (Wormhole)', mint: 'J3NKxxXZcnNiMjKw9hYb2K4LUxgwB6t1FtPtQVsv3KFr' },
  { symbol: 'WIF', name: 'dogwifhat', mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm' },
  { symbol: 'JUP', name: 'Jupiter', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
];

const KNOWN_TICKERS = {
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
  MEW: 'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5',
  BOME: 'ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82',
  ORCA: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
  NVDAX: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
  TSLAX: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
  GLDX: 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re',
  AAPLX: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp',
};

const state = {
  currentMint: FLAGSHIPS[0].mint,
  currentDossier: null,
  walletOverlay: null,
  activeView: 'dossier', // 'dossier' | 'wallet'
  pedigreeCache: new Map(),
  lastPublishedUrl: null,
  toastTimer: null,
  navSeq: 0,
  plotSeq: 0,
};

// ============================================================================
// Utilities
// ============================================================================

function $(id) {
  return document.getElementById(id);
}

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shortAddr(addr) {
  const s = String(addr || '');
  return s.length > 11 ? `${s.slice(0, 4)}...${s.slice(-4)}` : s;
}

function toPct(val) {
  if (val == null) return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return n * 100;
}

function formatSignedPct(val, decimals = 1) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '--';
  const threshold = 0.5 / 10 ** decimals;
  const norm = Math.abs(n) < threshold ? 0 : n;
  if (norm === 0) return `${(0).toFixed(decimals)}%`;
  return `${norm > 0 ? '+' : ''}${norm.toFixed(decimals)}%`;
}

function formatUsdCompact(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '--';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

function getMeta(name) {
  return document.querySelector(`meta[name="${name}"]`)?.getAttribute('content')?.trim() || '';
}

function showToast(msg, duration = 3200) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.classList.add('hidden');
  }, duration);
}

function setStatusBanner(text, type = 'loading') {
  const banner = $('statusBanner');
  if (!banner) return;
  if (!text) {
    banner.classList.add('hidden');
    banner.textContent = '';
    return;
  }
  banner.className = `status-banner ${type === 'error' ? 'is-error' : 'is-loading'}`;
  banner.textContent = text;
  banner.classList.remove('hidden');
}

function updateSlotPill(slot) {
  const el = $('slotValue');
  if (!el) return;
  el.textContent = 'CoinGecko Analyst Pro';
  if (slot && Number.isFinite(Number(slot))) {
    el.textContent = `Solana slot #${Number(slot).toLocaleString('en-US')}`;
  }
}

async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
    return true;
  } catch {
    showToast('Copy failed. Please select and copy manually.');
    return false;
  }
}

// ============================================================================
// Flagship Rail & View Switching
// ============================================================================

function renderFlagshipRail() {
  const rail = $('flagshipRail');
  if (!rail) return;
  rail.innerHTML = FLAGSHIPS.map((f) => {
    const active = state.activeView === 'dossier' && state.currentMint === f.mint ? 'active' : '';
    return `<button type="button" class="flagship-pill ${active}" data-mint="${esc(f.mint)}" title="${esc(f.name)}">$${esc(f.symbol)}</button>`;
  }).join('');

  rail.querySelectorAll('.flagship-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mint = btn.getAttribute('data-mint');
      if (mint) {
        updateUrlState({ mint });
        loadDossier(mint);
      }
    });
  });
}

function showDossierView() {
  state.activeView = 'dossier';
  $('dossierView')?.classList.remove('hidden');
  $('walletView')?.classList.add('hidden');
  renderFlagshipRail();
}

function showWalletView() {
  state.activeView = 'wallet';
  $('dossierView')?.classList.add('hidden');
  $('walletView')?.classList.remove('hidden');
  $('mastheadActions')?.classList.add('hidden');
  renderFlagshipRail();
}

function updateUrlState({ mint = null, wallet = null } = {}) {
  try {
    if (wallet) {
      const target = `/w/${encodeURIComponent(wallet)}`;
      if (window.location.pathname !== target) {
        window.history.pushState({ wallet }, '', target);
      }
    } else if (mint) {
      const target = `/t/${encodeURIComponent(mint)}`;
      if (window.location.pathname !== target) {
        window.history.pushState({ mint }, '', target);
      }
    }
  } catch {
    // Ignore history API restrictions in sandboxed iframes
  }
}

// ============================================================================
// Core Dossier Loader & Renderer
// ============================================================================

function beginLookup(label) {
  const reqSeq = ++state.navSeq;
  state.plotSeq++;
  state.walletOverlay = null;
  state.lastPublishedUrl = null;
  setActivePresetPin(null);
  if ($('plotWalletInput')) $('plotWalletInput').value = '';
  $('plotWalletForm')?.classList.add('hidden');
  $('btnRevealWalletInput')?.classList.remove('is-active');
  $('btnRevealWalletInput')?.setAttribute('aria-expanded', 'false');
  $('plotWalletResult')?.classList.add('hidden');
  $('plotWalletOpenFull')?.classList.add('hidden');
  $('plotWalletClear')?.classList.add('hidden');
  $('canyonFloatingCallout')?.classList.add('hidden');
  $('dossierView').classList.add('hidden');
  $('dossierView').setAttribute('aria-busy', 'true');
  $('walletView').classList.add('hidden');
  $('slotValue').textContent = 'Checking Solana...';
  closeSharePopover();
  closeModal();
  closeFactCheckDrawer();
  setStatusBanner(label, 'loading');
  return reqSeq;
}

function lookupError(message, retry) {
  updateSlotPill(null);
  setStatusBanner(message, 'error');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-secondary';
  btn.textContent = 'Retry';
  btn.addEventListener('click', retry, { once: true });
  $('statusBanner').append(' ', btn);
}

async function loadDossier(mintOrSymbol, { walletToPlot = null, detectWallet = false } = {}) {
  const reqSeq = beginLookup('Checking pool trades and wallet coverage…');
  try {
    const res = await fetch(`/api/dossier/${encodeURIComponent(mintOrSymbol)}`, { signal: AbortSignal.timeout(16000) });
    const data = await res.json();
    if (reqSeq !== state.navSeq) return;
    const dossier = data?.dossier || data;
    if (detectWallet && (data?.code === 'WALLET_ACCOUNT' || dossier?.solanaAudit?.owner === '11111111111111111111111111111111')) {
      return openWalletPaystub(mintOrSymbol);
    }
    if (!res.ok || !dossier?.token || !dossier?.mint) {
      throw Error(res.status === 503 || res.status === 429
        ? 'No market quote. Retry in a minute. For a wallet, type wallet: before the address.'
        : 'No report for this address. Check the ticker or mint.');
    }
    if (BASE58_RE.test(mintOrSymbol) && dossier.mint !== mintOrSymbol) throw Error('Mint mismatch. Refresh the report.');
    state.currentDossier = dossier;
    state.currentMint = dossier.mint;
    if (detectWallet) updateUrlState({ mint: state.currentMint });
    setStatusBanner('');
    showDossierView();
    renderDossier(dossier);
    $('dossierView').setAttribute('aria-busy', 'false');
    if (walletToPlot && dossier.scoreAvailable) {
      $('plotWalletForm')?.classList.remove('hidden');
      $('btnRevealWalletInput')?.classList.add('is-active');
      $('btnRevealWalletInput')?.setAttribute('aria-expanded', 'true');
      $('plotWalletInput').value = walletToPlot;
      await runPlotMyWallet(walletToPlot);
    }
    return dossier;
  } catch (err) {
    if (reqSeq !== state.navSeq) return null;
    $('dossierView').classList.add('hidden');
    lookupError(err?.name === 'TimeoutError' ? 'This lookup timed out.' : err?.message || 'Unable to load report.',
      () => loadDossier(mintOrSymbol, { walletToPlot, detectWallet }));
    return null;
  }
}

function formatUtc(date) {
  const ms = Date.parse(date);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(5, 16).replace('T', ' ') + ' UTC' : 'Time unavailable';
}

function renderPoolFlow(market, scored) {
  const box = $('poolFlow');
  const inlineEl = $('inlinePoolFlow');
  const inlineSep = $('inlineFlowSep');

  // Scored reports keep a compact single-line swap readout in the top identity strip
  if (scored) {
    box.classList.add('hidden');
    box.innerHTML = '';
    if (inlineEl && inlineSep) {
      const flow = market?.flow;
      const pool = BASE58_RE.test(market?.topPoolAddress) ? market.topPoolAddress : null;
      if (flow && flow.buyUsd + flow.sellUsd > 0) {
        const dir = flow.netUsd > 0 ? 'net buy' : flow.netUsd < 0 ? 'net sell' : 'flat';
        const vol = formatUsdCompact(Math.abs(flow.netUsd));
        const link = pool
          ? `<a href="https://www.geckoterminal.com/solana/pools/${encodeURIComponent(pool)}" target="_blank" rel="noopener noreferrer">Pool</a>`
          : 'Pool';
        inlineEl.innerHTML = `${link}: ${Number(flow.buys)}B/${Number(flow.sells)}S (${esc(vol)} ${dir})`;
        inlineSep.classList.remove('hidden');
      } else {
        inlineEl.textContent = '';
        inlineSep.classList.add('hidden');
      }
    }
    return;
  }

  // Pool-data-only reports display the full recent swaps breakdown
  if (inlineEl) inlineEl.textContent = '';
  inlineSep?.classList.add('hidden');
  box.classList.remove('hidden');
  if (!market) {
    box.textContent = 'Market quote unavailable. ';
    const retry = document.createElement('button');
    retry.className = 'btn-secondary btn-compact';
    retry.type = 'button';
    retry.textContent = 'Retry quote';
    retry.addEventListener('click', () => loadDossier(state.currentMint));
    box.appendChild(retry);
    return;
  }
  const flow = market.flow;
  const pool = BASE58_RE.test(market.topPoolAddress) ? market.topPoolAddress : null;
  const source = pool
    ? `<a href="https://www.geckoterminal.com/solana/pools/${encodeURIComponent(pool)}" target="_blank" rel="noopener noreferrer">Pool trades</a>`
    : 'CoinGecko';
  const heading = `<div class="flow-heading">${source}<span class="mono">Quote ${formatUtc(market.fetchedAtUtc)}</span></div>`;
  if (!flow || !(flow.buyUsd + flow.sellUsd > 0)) {
    box.innerHTML = heading + '<span>Pool trades unavailable. A quote alone cannot show trading flow.</span>';
    return;
  }
  const buyShare = Math.max(0, Math.min(100, 100 * flow.buyUsd / (flow.buyUsd + flow.sellUsd)));
  const direction = flow.netUsd > 0 ? 'net buying' : flow.netUsd < 0 ? 'net selling' : 'net flow';
  const count = Number(flow.buys) + Number(flow.sells);
  const volume = formatUsdCompact(Math.abs(flow.netUsd));
  box.innerHTML = heading + `
    <div class="flow-summary"><strong>${volume} ${direction}</strong> across ${count} recent swaps</div>
    <div class="flow-track" aria-hidden="true"><span style="width:${buyShare.toFixed(2)}%"></span></div>
    <div class="flow-labels mono"><span>${Number(flow.buys)} buys (${formatUsdCompact(flow.buyUsd)})</span>
      <span>${Number(flow.sells)} sells (${formatUsdCompact(flow.sellUsd)})</span></div>
    <div class="flow-time">Swaps from ${formatUtc(flow.startUtc)} to ${formatUtc(flow.endUtc)}</div>`;
}

function renderDossier(dossier) {
  const token = dossier?.token || {};
  const metrics = dossier?.metrics || {};
  const verdict = dossier?.verdict || {};
  const solana = dossier?.solanaAudit || {};

  // Update masthead live slot
  updateSlotPill(solana.slot);

  const sym = String(token.symbol || shortAddr(dossier.mint)).replace(/^\$/, '');
  $('heroTicker').textContent = `$${sym}`;
  $('heroName').textContent = token.name || sym;
  const tier = String(dossier.dataTier || 'PUBLIC_FALLBACK').toUpperCase();
  const isAnalyst = tier === 'ANALYST';
  const example = tier === 'SNAPSHOT_VERIFIED';
  const scored = dossier.scoreAvailable === true;
  $('dossierView').dataset.tier = tier;

  const market = dossier.liveMarket || (dossier.marketLive ? { ...token, fetchedAtUtc: dossier.fetchedAtUtc } : null);
  $('heroPrice').textContent = market?.priceUsd > 0 ? formatPriceCompact(market.priceUsd) : 'Quote unavailable';

  const deltaEl = $('heroDelta');
  const chg = Number(market?.priceChange24hPct ?? NaN);
  if (Number.isFinite(chg)) {
    const chgNorm = Math.abs(chg) < 0.05 ? 0 : chg;
    deltaEl.textContent = `${formatSignedPct(chgNorm, 1)} 24h`;
    deltaEl.className = `mono token-delta ${chgNorm >= 0 ? 'up' : 'down'}`;
  } else {
    deltaEl.textContent = '24h --';
    deltaEl.className = 'mono token-delta';
  }

  const hasFdv = Boolean(market?.fdvUsd);
  $('heroFdv').textContent = hasFdv ? `FDV ${formatUsdCompact(market.fdvUsd)}` : '';
  $('fdvSep')?.classList.toggle('hidden', !hasFdv);
  renderPoolFlow(market, scored);

  // Disclosure Placement Rule: zero Example/Illustrative stamps in live Analyst mode;
  // single crisp inline "Sample dossier (keyless local)" label ONLY when dataTier !== "ANALYST".
  const sourceText = !scored
    ? 'Pool data only'
    : isAnalyst
      ? 'CoinGecko Analyst'
      : 'Sample dossier (keyless local)';
  const sourceCls = !scored ? '' : isAnalyst ? 'is-analyst' : 'is-sample';
  $('heroTierBadges').innerHTML = `<span class="source-label ${sourceCls}" id="dataTierLabel" title="${esc(dossier.tierNote || '')}">${sourceText}</span>`;

  const footerScope = $('footerScope');
  if (footerScope) {
    footerScope.textContent = isAnalyst
      ? 'Live CoinGecko Analyst and Solana RPC forensics. HDS, COR, HMO, LCAS, and UWS are WhoGotPaid calculations, not official CoinGecko fields.'
      : 'Forensic scores (HDS, COR, HMO, LCAS, UWS) are WhoGotPaid calculations, not official CoinGecko fields. Keyless local runs display clearly labeled sample dossiers.';
  }

  $('mastheadActions')?.classList.toggle('hidden', !scored);
  for (const el of document.querySelectorAll('#dossierView .verdict-stamp, #dossierView .kpi-strip, #dossierView > :is(.canyon-section, .mirror-grid)')) {
    el.classList.toggle('hidden', !scored);
  }
  renderHeadline(dossier.headline);
  if (!scored) {
    $('heroSubhead').textContent = 'A wallet extraction score requires holder cost basis and realized PnL. Recent swaps show pool flow only.';
    return;
  }
  if (example) {
    const title = $('heroHeadline');
    if (!title.textContent.startsWith('Example · ')) title.prepend('Example · ');
  }
  const stamp = $('verdictStamp');
  const tone = verdict.tone || 'slate';
  stamp.className = `verdict-stamp tone-${tone}`;
  $('verdictLabel').textContent = verdict.label || 'FORENSIC AUDIT';
  $('scoreOrigin').textContent = 'HDS';
  $('verdictHds').textContent = String(Math.round(Number(verdict.hds ?? metrics.hds ?? 0)));
  void stamp.offsetWidth;
  stamp.classList.add('stamp-drop');

  // 4-Metric Hairline Strip (strict [1] -> [2] -> [3] -> [4] order)
  const corPct = toPct(metrics.cor);
  const hmoPct = toPct(metrics.hmo);
  const lcasPct = toPct(metrics.lcas);
  const uwsPct = toPct(metrics.uws);
  const holderDelta = metrics.holderGrowthPct ?? NaN;
  const priceReturn = metrics.priceReturnPct ?? NaN;
  const botSharePct = toPct(metrics.botVolumeShare);
  const capMeta = dossier?.paystub?.capTableMeta || null;

  const kpiCor = $('kpiCor');
  kpiCor.textContent = corPct != null ? `${corPct.toFixed(1)}%` : '--';
  kpiCor.className = `kpi-value mono ${corPct >= 65 ? 'tone-crimson' : corPct <= 35 ? 'tone-forest' : ''}`;
  const kpiCorCaption = $('kpiCorCaption');
  if (kpiCorCaption) {
    const explicitWinners = Number(metrics.positiveWinnerCount);
    const fallbackWinners = (Array.isArray(dossier?.paystub?.topWinners) ? dossier.paystub.topWinners : [])
      .filter((w) => !w.isBot && Number(w.realizedUsd) > 0).length;
    const winnerCount = Number.isFinite(explicitWinners) && explicitWinners >= 0
      ? Math.round(explicitWinners)
      : fallbackWinners;
    kpiCorCaption.textContent =
      winnerCount > 0
        ? `${formatUsdCompact(metrics.top20RealizedUsd)} across ${winnerCount} ${winnerCount === 1 ? 'wallet' : 'wallets'}`
        : `${formatUsdCompact(metrics.top20RealizedUsd)} realized profit`;
  }

  const kpiHmo = $('kpiHmo');
  kpiHmo.textContent = hmoPct != null ? `${hmoPct.toFixed(1)}%` : '--';
  kpiHmo.className = `kpi-value mono ${hmoPct >= 50 ? 'tone-amber' : ''}`;
  const kpiHmoCaption = $('kpiHmoCaption');
  if (kpiHmoCaption && capMeta) {
    kpiHmoCaption.textContent = `${capMeta.auditedDexWhales} audited DEX whales`;
  }

  const shortHistory = !Number.isFinite(holderDelta) || dossier.flags?.includes('SHORT_HISTORY');
  const flatHolders = !shortHistory && Number.isFinite(holderDelta) && Math.abs(holderDelta) < 0.5;
  const kpiThirdLabel = $('kpiThirdLabel');
  const kpiHolder = $('kpiRealized');
  const kpiHolderCaption = $('kpiHolderCaption');

  if (flatHolders) {
    if (kpiThirdLabel) kpiThirdLabel.textContent = '30d price';
    kpiHolder.textContent = Number.isFinite(priceReturn) ? formatSignedPct(priceReturn, 1) : '--';
    kpiHolder.className = `kpi-value mono ${priceReturn <= -10 ? 'tone-crimson' : priceReturn >= 10 ? 'tone-forest' : ''}`;
    if (kpiHolderCaption) {
      kpiHolderCaption.textContent = botSharePct != null && botSharePct >= 10
        ? `${botSharePct.toFixed(1)}% bot volume stripped`
        : `${formatCountCompact(token.holderCountCurrent)} holders held flat`;
    }
  } else {
    if (kpiThirdLabel) kpiThirdLabel.textContent = 'Holder change';
    kpiHolder.textContent = shortHistory ? '--' : formatSignedPct(holderDelta, 1);
    kpiHolder.className = `kpi-value mono ${holderDelta > 15 ? 'tone-amber' : holderDelta <= -0.5 ? 'tone-crimson' : ''}`;
    if (kpiHolderCaption) {
      const dirPhrase = holderDelta <= -0.5 ? 'Holders fell' : 'Holders rose';
      const move = priceDirection(priceReturn);
      kpiHolderCaption.textContent =
        !shortHistory && priceReturn > 0
          ? dirPhrase + ' · 30d price ' + move + ' ' + formatSignedPct(priceReturn, 1)
          : !shortHistory && lcasPct != null
          ? `${dirPhrase} · ${lcasPct.toFixed(0)}% late inflow`
          : !shortHistory
            ? `${dirPhrase} over 30d`
            : 'Too few holder records to compare';
    }
  }

  const kpiUws = $('kpiHolderUws');
  kpiUws.textContent = uwsPct != null ? `${uwsPct.toFixed(1)}%` : '--';
  kpiUws.className = `kpi-value mono ${uwsPct >= 55 ? 'tone-amber' : ''}`;
  const kpiUwsCaption = $('kpiUwsCaption');
  if (kpiUwsCaption) {
    const avgCost = Number(metrics.top40AvgCostUsd || 0);
    kpiUwsCaption.textContent =
      avgCost > 0
        ? `Avg DEX cost ${formatPriceCompact(avgCost)}`
        : 'Share of tracked value below cost';
  }

  // Update 1-click preset pin buttons availability
  updatePresetPinButtons(dossier);

  // Signature Exhibit A: The Extraction Canyon + Live Floating Forensic Callout
  renderExtractionCanyon({
    containerEl: $('canyonChartContainer'),
    readoutEl: $('canyonReadout'),
    dossier,
    walletOverlay: state.walletOverlay,
  });
  renderFloatingCallout(dossier);

  const poolNoteParts = [];
  if (token.topPoolDexId) poolNoteParts.push(`Top pool: ${token.topPoolDexId}`);
  if (metrics.wsm && Number(metrics.wsm) > 0) poolNoteParts.push(`Winner spread: ${Number(metrics.wsm).toFixed(2)}x`);
  $('canyonPoolNote').textContent = poolNoteParts.join(' | ');

  // Below the Fold: Exhibits B & C + Solana On-Chain Fine Print + Receipts + Drawer
  renderWinnerLedger(dossier);
  renderCapTableStrip(dossier);
  renderFinePrintStrip(dossier);
  renderOnChainReceipts(dossier);
  renderFactCheckDrawer(dossier);

  const citeCount = Array.isArray(dossier.citations) ? dossier.citations.length : 6;
  $('sourcesCountRange').textContent = `[1-${Math.max(1, citeCount)}]`;
}

function renderHeadline(headline) {
  const hEl = $('heroHeadline');
  const sEl = $('heroSubhead');
  if (!hEl) return;

  // Render inline [n] chips bound tightly to preceding word + trailing punctuation inside nowrap .cite-anchor
  let rawText = '';
  if (Array.isArray(headline?.segments) && headline.segments.length > 0) {
    rawText = headline.segments
      .map((seg) => {
        if (seg.type === 'cite') {
          const idx = Number(seg.index || String(seg.value || '').replace(/\D/g, '') || 1);
          return `[${idx}]`;
        }
        return String(seg.value || '');
      })
      .join('');
  } else {
    rawText = String(headline?.text || 'Waiting for wallet history.');
  }

  const normalized = rawText.replace(/\s+\[(\d+)\]/g, '[$1]').replace(/\[(\d+)\]\s+([,.;:!?])/g, '[$1]$2');
  const html = esc(normalized).replace(
    /(\S+)\[(\d+)\]([,.;:!?]?)/g,
    '<span class="cite-anchor">$1$3<button type="button" class="cite-chip" data-cite-index="$2" title="Inspect citation [$2]">[$2]</button></span>'
  );
  hEl.innerHTML = html;

  sEl.textContent =
    headline?.subhead ||
    state.currentDossier?.verdict?.summary ||
    'Wallet-level estimates based on available history.';
}

// ============================================================================
// Floating Forensic Callout inside The Extraction Canyon (100% Live Dossier Data)
// ============================================================================

function computeCostRecoveryPct(w, fallbackHmo) {
  const realized = Math.max(0, Number(w?.realizedUsd || 0));
  const bought = Number(w?.boughtUsd || 0);
  if (Number.isFinite(bought) && bought > 0) {
    return Math.min(100, Math.round((realized / bought) * 100));
  }
  const liq = toPct(w?.liquidatedRatio);
  if (liq != null) return Math.min(100, Math.round(liq));
  const hmo = toPct(fallbackHmo);
  return hmo != null ? Math.min(100, Math.round(hmo)) : null;
}

function renderFloatingCallout(dossier) {
  const box = $('canyonFloatingCallout');
  if (!box) return;
  const winners = Array.isArray(dossier?.paystub?.topWinners)
    ? dossier.paystub.topWinners.filter((w) => !w.isBot && Number(w.realizedUsd) > 0)
    : [];
  const top = winners[0] || null;
  const metrics = dossier?.metrics || {};
  const capMeta = dossier?.paystub?.capTableMeta || null;
  const isSample = dossier?.dataTier === 'SNAPSHOT_VERIFIED';

  if (!top) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }

  const label = isSample ? 'Sample Top Whale #1' : `Top Whale ${top.shortWallet || shortAddr(top.wallet)}`;
  const realizedStr = formatUsdCompact(top.realizedUsd);
  const recPct = computeCostRecoveryPct(top, metrics.hmo);
  const subText = recPct != null
    ? `${realizedStr} realized · ${recPct}% cost recovered`
    : `${realizedStr} realized`;

  const corPct = toPct(metrics.cor);
  const wBuy = Number(metrics.winnerAvgBuyUsd || 0);
  const wSell = Number(metrics.winnerAvgSellUsd || 0);
  const wsm = Number(metrics.wsm || 0);
  const uwsPct = toPct(metrics.uws);

  let contrastText = '';
  let contrastCls = '';
  if (corPct != null && corPct <= 35) {
    contrastText = `Unharvested cohort: ${corPct.toFixed(1)}% realized${capMeta ? ` · ${capMeta.auditedDexWhales} DEX whales` : ''}`;
  } else if (wBuy > 0 && wSell > 0) {
    const spreadPart = wsm > 0 ? ` (${wsm.toFixed(1)}x spread)` : '';
    contrastText = `Buy floor ${formatPriceCompact(wBuy)} vs sell ${formatPriceCompact(wSell)}${spreadPart}`;
  } else if (uwsPct != null) {
    contrastText = `${uwsPct.toFixed(1)}% of audited holder value below cost`;
    contrastCls = uwsPct >= 55 ? 'is-crimson' : '';
  }

  box.innerHTML = `
    <div class="callout-title mono">${esc(label)}</div>
    <div class="callout-sub mono">${esc(subText)}</div>
    ${contrastText ? `<div class="callout-contrast ${contrastCls}">${esc(contrastText)}</div>` : ''}
  `;
  box.classList.remove('hidden');
}

// ============================================================================
// Audited DEX Whale Ledger (Borderless Table + Inline Pedigree Check)
// ============================================================================

function renderWinnerLedger(dossier) {
  const listEl = $('winnerList');
  const metaEl = $('whaleLedgerMeta');
  if (!listEl) return;

  const capMeta = dossier?.paystub?.capTableMeta || null;
  if (metaEl) {
    if (capMeta) {
      const cexN = Number(capMeta.cexTransferVaultsExcluded || 0);
      const botN = Number(capMeta.hftBotsExcluded || 0);
      const parts = [`${capMeta.auditedDexWhales} audited DEX whales`];
      if (cexN > 0) parts.push(`${cexN} CEX ${cexN === 1 ? 'vault' : 'vaults'} excluded`);
      if (botN > 0) parts.push(`${botN} HFT ${botN === 1 ? 'bot' : 'bots'} stripped`);
      metaEl.textContent = parts.join(' · ');
    } else {
      metaEl.textContent = '';
    }
  }

  const winners = Array.isArray(dossier?.paystub?.topWinners)
    ? dossier.paystub.topWinners.filter((w) => !w.isBot).slice(0, 10)
    : [];

  if (winners.length === 0) {
    listEl.innerHTML =
      '<div class="empty-note">No non-bot realized winner breakdown available for this asset. Inspect Cap-Table and Solana RPC audit below.</div>';
    return;
  }

  const isSample = dossier.dataTier === 'SNAPSHOT_VERIFIED';
  const rowsHtml = winners
    .map((w, idx) => {
      const realized = Math.max(0, Number(w.realizedUsd || 0));
      const unrealized = Math.max(0, Number(w.unrealizedUsd || w.remainingUsd || 0));
      const total = realized + unrealized;
      const liqPct = toPct(w.liquidatedRatio);
      const recPct = computeCostRecoveryPct(w, dossier?.metrics?.hmo);
      const remPct = liqPct != null
        ? Math.max(0, 100 - liqPct)
        : total > 0
          ? (unrealized / total) * 100
          : 0;
      const addr = w.wallet || '';
      const short = w.shortWallet || shortAddr(addr);

      let statusLabel = 'Holding';
      let statusCls = 'is-teal';
      if (remPct <= 0.5 || (liqPct != null && liqPct >= 99)) {
        statusLabel = 'Fully Exited';
        statusCls = 'is-muted';
      } else if (liqPct != null ? liqPct >= 80 : remPct <= 20) {
        statusLabel = 'Exited Top';
        statusCls = 'is-crimson';
      } else if (liqPct != null ? liqPct >= 50 : remPct <= 50) {
        statusLabel = 'Harvesting';
        statusCls = 'is-crimson';
      }

      const walletHtml = isSample
        ? `<span class="winner-addr mono">Example ${idx + 1}</span>`
        : `<a href="https://solscan.io/account/${encodeURIComponent(addr)}" target="_blank" rel="noopener noreferrer" class="winner-addr mono" title="Inspect wallet on Solscan">${esc(short)}</a>`;

      const rowDelay = Math.min(idx, 8);
      return `<tr class="whale-ledger-row" style="--row-i:${rowDelay}" data-wallet="${esc(addr)}">
        <td data-col="wallet">
          <div class="whale-wallet-cell">
            ${walletHtml}
            ${w.label ? `<span class="winner-tag">${esc(w.label)}</span>` : ''}
          </div>
        </td>
        <td class="num mono whale-realized" data-col="realized">${esc(formatUsdCompact(realized))}</td>
        <td class="num mono whale-metric-muted" data-col="recovered" data-label="Cost Recovered">${recPct != null ? `${recPct}%` : '--'}</td>
        <td class="num mono whale-metric-muted" data-col="remaining" data-label="Remaining Hold">${remPct.toFixed(1)}%</td>
        <td class="num" data-col="status" data-label="Status"><span class="whale-status ${statusCls}">${esc(statusLabel)}</span></td>
        <td class="num" data-col="action">
          <button type="button" class="btn-pedigree" data-pedigree-wallet="${esc(addr)}">${isSample ? 'Details' : 'Pedigree'}</button>
        </td>
      </tr>
      <tr class="pedigree-expand-row hidden" data-pedigree-row="${esc(addr)}">
        <td colspan="6"><div class="pedigree-slot" data-pedigree-slot="${esc(addr)}"></div></td>
      </tr>`;
    })
    .join('');

  listEl.innerHTML = `<div class="whale-ledger-wrap" tabindex="0" role="region" aria-label="Audited DEX Whale Ledger">
    <table class="whale-ledger-table">
      <thead>
        <tr>
          <th>Wallet</th>
          <th class="num">Realized Profit</th>
          <th class="num">Cost Recovered</th>
          <th class="num">Remaining Hold</th>
          <th class="num">Status</th>
          <th class="num"><span class="sr-only">Wallet Pedigree</span></th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>`;

  listEl.querySelectorAll('[data-pedigree-wallet]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const wallet = btn.getAttribute('data-pedigree-wallet');
      if (wallet) handlePedigreeClick(wallet, btn);
    });
  });
}

async function handlePedigreeClick(wallet, btn) {
  const escWallet = CSS.escape(wallet);
  const row = document.querySelector(`[data-pedigree-row="${escWallet}"]`);
  const slot = document.querySelector(`[data-pedigree-slot="${escWallet}"]`);
  if (!slot) return;

  if (row && !row.classList.contains('hidden') && slot.dataset.loaded === '1') {
    row.classList.add('hidden');
    return;
  }

  row?.classList.remove('hidden');
  slot.innerHTML = '<div class="pedigree-card"><span>Checking cross-token lifetime pedigree...</span></div>';
  btn.disabled = true;

  try {
    let ped = state.pedigreeCache.get(wallet);
    if (!ped) {
      const res = await fetch(`/api/pedigree/${encodeURIComponent(wallet)}`);
      ped = await res.json();
      if (!res.ok) throw new Error(ped?.error || `Pedigree lookup failed (${res.status})`);
      state.pedigreeCache.set(wallet, ped);
    }

    if (ped.dataTier === 'PUBLIC_FALLBACK') {
      slot.innerHTML = '<div class="pedigree-card"><span>Lifetime returns are unavailable for this wallet.</span></div>';
      return;
    }
    const rawLabel =
      ped.pedigreeLabel ||
      ped.badge ||
      ped.archetype ||
      ped.classification ||
      (Number(ped.tokensTraded ?? ped.tokenCount ?? 0) <= 2 ? 'SINGLE-TOKEN SNIPER' : 'SERIAL HARVESTER');
    const upper = String(rawLabel).toUpperCase();
    const badgeCls = upper.includes('SNIPER')
      ? 'sniper'
      : upper.includes('HARVESTER')
        ? 'harvester'
        : 'neutral';

    const tokens = Number(ped.tokensTraded ?? ped.tokenCount ?? ped.uniqueTokens ?? 0);
    const totalPnl = Number(ped.lifetimePnlUsd ?? ped.totalPnlUsd ?? ped.realizedPnlUsd ?? 0);

    slot.dataset.loaded = '1';
    slot.innerHTML = `<div class="pedigree-card">
      <div class="pedigree-meta-row">
        <span class="pedigree-badge ${badgeCls}">${ped.dataTier === 'SNAPSHOT_VERIFIED' ? 'Sample: ' : ''}${esc(upper)}</span>
        <span class="mono"><strong>${esc(formatUsdCompact(totalPnl))}</strong> lifetime PnL</span>
        ${tokens > 0 ? `<span class="mono pedigree-tokens">${esc(tokens)} tokens</span>` : ''}
      </div>
      <button type="button" class="btn-secondary btn-compact" data-open-wallet="${esc(wallet)}">Paystub</button>
    </div>`;

    slot.querySelector('[data-open-wallet]')?.addEventListener('click', () => {
      openWalletPaystub(wallet);
    });
  } catch (err) {
    slot.innerHTML = `<div class="pedigree-card"><span>${esc(err?.message || 'Pedigree unavailable')}</span></div>`;
  } finally {
    btn.disabled = false;
  }
}

// ============================================================================
// Exhibit C: Cap-Table Cost-Basis Strip (Horizontal SVG Dot-Strip)
// ============================================================================

function renderCapTableStrip(dossier) {
  const wrap = $('capStripContainer');
  const readout = $('capReadout');
  if (!wrap) return;
  wrap.innerHTML = '';

  const capTable = Array.isArray(dossier?.paystub?.capTable) ? dossier.paystub.capTable : [];
  const capMeta = dossier?.paystub?.capTableMeta || null;
  const nowPrice = Number(dossier?.token?.priceUsd || dossier?.series?.bands?.currentPriceUsd || 0);
  const validWhales = capTable.filter((h) => Number(h.avgBuyUsd) > 0);

  const capTitleEl = $('capExhibitTitle');
  if (capTitleEl) {
    const auditedN = capMeta ? capMeta.auditedDexWhales : validWhales.length;
    const cexM = capMeta ? capMeta.cexTransferVaultsExcluded : 0;
    capTitleEl.textContent = `Cap-table cost basis (${auditedN} DEX whales · ${cexM} CEX vaults excluded)`;
  }

  if (validWhales.length === 0 || nowPrice <= 0) {
    wrap.innerHTML =
      '<div class="empty-note">No DEX swap cost-basis records in top-40 holders (all top wallets are CEX or transfer vaults).</div>';
    return;
  }

  const W = 480;
  const H = 168;
  const padL = 20;
  const padR = 20;
  const padT = 32;
  const padB = 36;
  const plotW = W - padL - padR;

  // Use log10 scale clamped to [nowPrice/20, nowPrice*20] so outliers never crush the strip
  const minBound = Math.min(nowPrice * 0.25, ...validWhales.map((h) => Math.max(nowPrice / 20, Number(h.avgBuyUsd))));
  const maxBound = Math.max(nowPrice * 2.2, ...validWhales.map((h) => Math.min(nowPrice * 20, Number(h.avgBuyUsd))));
  const logMin = Math.log10(Math.max(1e-12, minBound));
  const logMax = Math.log10(Math.max(minBound * 1.1, maxBound));

  const xOf = (price) => {
    const lp = Math.log10(Math.max(minBound, Math.min(maxBound, price)));
    const frac = (lp - logMin) / Math.max(1e-6, logMax - logMin);
    return padL + frac * plotW;
  };

  const nowX = xOf(nowPrice);
  const axisY = H - padB;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const sEl = (tag, attrs = {}, txt = null) => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    if (txt !== null) n.textContent = String(txt);
    return n;
  };

  const svg = sEl('svg', {
    class: 'cap-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'Audited DEX cost-basis whales compared to current price',
  });

  // Shaded zones: left of NOW = Profit / House Money, right of NOW = Underwater
  svg.appendChild(
    sEl('rect', {
      x: padL,
      y: padT,
      width: Math.max(0, nowX - padL),
      height: axisY - padT,
      fill: 'rgba(196, 43, 43, 0.05)',
    })
  );
  svg.appendChild(
    sEl('rect', {
      x: nowX,
      y: padT,
      width: Math.max(0, padL + plotW - nowX),
      height: axisY - padT,
      fill: 'rgba(13, 13, 12, 0.03)',
    })
  );

  // Crisp inline zone directional labels (WCAG AA full opacity)
  if (nowX - padL > 96) {
    svg.appendChild(
      sEl(
        'text',
        {
          x: padL + 6,
          y: padT + 16,
          'text-anchor': 'start',
          fill: '#C42B2B',
          'fill-opacity': 1,
          'font-family': 'JetBrains Mono, ui-monospace, monospace',
          'font-size': 12,
          'font-weight': 700,
        },
        '← IN PROFIT'
      )
    );
  }
  if (padL + plotW - nowX > 106) {
    svg.appendChild(
      sEl(
        'text',
        {
          x: padL + plotW - 6,
          y: padT + 16,
          'text-anchor': 'end',
          fill: '#6D6C6B',
          'fill-opacity': 1,
          'font-family': 'JetBrains Mono, ui-monospace, monospace',
          'font-size': 12,
          'font-weight': 700,
        },
        'UNDERWATER →'
      )
    );
  }

  // Baseline axis
  svg.appendChild(
    sEl('line', {
      x1: padL,
      y1: axisY,
      x2: padL + plotW,
      y2: axisY,
      stroke: '#E2DFDA',
      'stroke-width': 1,
    })
  );

  // NOW vertical rule
  svg.appendChild(
    sEl('line', {
      x1: nowX,
      y1: padT - 4,
      x2: nowX,
      y2: axisY + 4,
      stroke: '#0D0D0C',
      'stroke-width': 1.6,
      'stroke-dasharray': '3 2',
    })
  );
  const nowLabelX = Math.max(padL + 54, Math.min(padL + plotW - 54, nowX));
  svg.appendChild(
    sEl(
      'text',
      {
        x: nowLabelX,
        y: padT - 10,
        'text-anchor': 'middle',
        fill: '#0D0D0C',
        'font-family': 'JetBrains Mono, ui-monospace, monospace',
        'font-size': 12,
        'font-weight': 700,
      },
      `NOW ${formatPriceCompact(nowPrice)}`
    )
  );

  // Axis min / max labels
  svg.appendChild(
    sEl(
      'text',
      {
        x: padL,
        y: H - 12,
        'text-anchor': 'start',
        fill: '#6D6C6B',
        'font-family': 'JetBrains Mono, ui-monospace, monospace',
        'font-size': 12,
      },
      formatPriceCompact(minBound)
    )
  );
  svg.appendChild(
    sEl(
      'text',
      {
        x: padL + plotW,
        y: H - 12,
        'text-anchor': 'end',
        fill: '#6D6C6B',
        'font-family': 'JetBrains Mono, ui-monospace, monospace',
        'font-size': 12,
      },
      formatPriceCompact(maxBound)
    )
  );

  // Plot Top-40 human whale dots with deterministic vertical jitter to prevent stacking
  const maxVal = Math.max(1, ...validWhales.map((h) => Number(h.valueUsd || 0)));
  validWhales.slice(0, 40).forEach((h, idx) => {
    const cx = xOf(Number(h.avgBuyUsd));
    const lane = (idx % 5) / 4; // 5 clean horizontal lanes
    const cy = padT + 28 + lane * (axisY - padT - 40);
    const weight = Math.sqrt(Math.max(0, Number(h.valueUsd || 0)) / maxVal);
    const r = 4 + weight * 4.5;
    const isUnderwater = Boolean(h.underwater ?? Number(h.avgBuyUsd) > nowPrice);
    const fill = isUnderwater ? '#6D6C6B' : '#C42B2B';

    const circle = sEl('circle', {
      cx: cx.toFixed(1),
      cy: cy.toFixed(1),
      r: r.toFixed(1),
      fill,
      'fill-opacity': 0.82,
      stroke: '#FFFFFF',
      'stroke-width': 1.1,
      style: 'cursor:pointer;',
      tabindex: 0,
      'aria-label': 'Whale cost basis ' + formatPriceCompact(h.avgBuyUsd),
    });

    const inspect = () => {
      if (!readout) return;
      const prrPct = toPct(h.prr);
      const status = isUnderwater ? 'Underwater' : prrPct >= 80 ? 'House Money' : 'In Profit';
      readout.textContent = `${h.shortWallet || shortAddr(h.wallet)} · Avg ${formatPriceCompact(h.avgBuyUsd)} · ${formatUsdCompact(h.valueUsd)} (${status})`;
    };
    circle.addEventListener('pointerenter', inspect);
    circle.addEventListener('focus', inspect);
    circle.addEventListener('click', inspect);
    circle.addEventListener('pointerleave', () => {
      if (readout) readout.textContent = 'Choose a whale dot';
    });

    svg.appendChild(circle);
  });

  wrap.appendChild(svg);
}

// ============================================================================
// Solana On-Chain Fine Print Strip & Zero-DB On-Chain Fact-Stamp Ledger
// ============================================================================

function renderFinePrintStrip(dossier) {
  const strip = $('finePrintStrip');
  if (!strip) return;
  const audit = dossier?.solanaAudit || {};
  const excluded = Array.isArray(dossier?.paystub?.excludedAccounts) ? dossier.paystub.excludedAccounts : [];
  const badges = [];

  if (!audit.exists || !audit.supplyRaw || !['spl-token', 'spl-token-2022'].includes(audit.program)) {
    strip.textContent = 'Mint and freeze permissions could not be confirmed.';
    return;
  }
  const progLabel = audit.isToken2022 ? 'Token-2022' : 'SPL Token';
  badges.push(`<span class="fp-badge ${audit.isToken2022 ? 'warn' : 'ok'}">${esc(progLabel)}</span>`);

  const mintRevoked = !audit.mintAuthority;
  badges.push(
    `<span class="fp-badge ${mintRevoked ? 'ok' : 'danger'}">Mint Auth: ${mintRevoked ? 'Revoked ✓' : 'LIVE ⚠'}</span>`
  );

  const freezeRevoked = !audit.freezeAuthority;
  badges.push(
    `<span class="fp-badge ${freezeRevoked ? 'ok' : 'danger'}">Freeze Auth: ${freezeRevoked ? 'Revoked ✓' : 'LIVE ⚠'}</span>`
  );

  if (Array.isArray(audit.extensions)) {
    audit.extensions.slice(0, 4).forEach((ext) => {
      const sev = String(ext.severity || '').toLowerCase();
      const cls = sev === 'high' || sev === 'danger' ? 'danger' : sev === 'medium' || sev === 'warn' ? 'warn' : '';
      badges.push(`<span class="fp-badge ${cls}" title="${esc(ext.summary || '')}">${esc(ext.name)}</span>`);
    });
  }

  badges.push(
    `<button type="button" class="fp-badge info" id="btnShowExcludedHygiene">${excluded.length} LP/PDA/HFT excluded</button>`
  );

  strip.innerHTML = badges.join('');

  $('btnShowExcludedHygiene')?.addEventListener('click', () => {
    openFactCheckDrawer(null, 'hygiene');
  });
}

function renderOnChainReceipts(dossier) {
  const list = $('onChainReceiptsList');
  const refEl = $('receiptsRefKey');
  if (!list) return;
  const audit = dossier?.solanaAudit || {};
  const receipts = Array.isArray(audit.onChainReceipts) ? audit.onChainReceipts : [];

  if (refEl) {
    refEl.textContent = audit.referenceKey ? `ref:${shortAddr(audit.referenceKey)}` : '';
  }

  if (receipts.length === 0) {
    list.innerHTML = `<div class="receipts-empty">
      <span>${audit.referenceKey ? 'No receipts returned in this lookup.' : 'Receipt history is unavailable.'}</span>
      <button type="button" class="btn-cobalt" id="btnEmptyStamp">Stamp via Blink</button>
    </div>`;
    $('btnEmptyStamp')?.addEventListener('click', openBlinkModal);
    return;
  }

  list.innerHTML = receipts
    .slice(0, 5)
    .map((r) => {
      const isCounter = String(r.kind || '').toLowerCase().includes('counter') || String(r.memo || '').includes('WGP1C');
      const url = r.signature ? `https://solscan.io/tx/${encodeURIComponent(r.signature)}` : '#';
      return `<div class="receipt-item">
        <div class="receipt-item-head">
          <span class="receipt-kind ${isCounter ? 'counter' : ''}">${isCounter ? 'Counter-claim' : 'Fact-stamp'}</span>
          <span class="mono receipt-meta">
            ${r.slot ? `Slot #${esc(r.slot)} ` : ''}
            <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(shortAddr(r.signature || 'tx'))}</a>
          </span>
        </div>
        <div class="receipt-memo">${esc(r.authorNote || r.memo || 'SPL Memo receipt')}</div>
      </div>`;
    })
    .join('');
}

// ============================================================================
// Progressive Disclosure — Right 380px Fact-Check Drawer
// ============================================================================

function renderFactCheckDrawer(dossier) {
  const citeList = $('citationList');
  const hygieneWrap = $('hygieneTableWrap');
  const digestCard = $('digestCard');
  const rawPre = $('rawJsonPre');

  const citations = Array.isArray(dossier?.citations) ? dossier.citations : [];
  citeList.innerHTML =
    citations.length > 0
      ? citations
          .map((c) => {
            const idx = Number(c.index || 1);
            return `<li class="citation-row" id="citation-row-${idx}" data-cite-row="${idx}">
              <div class="citation-row-head">
                <div><span class="citation-num mono">[${idx}]</span><strong>${esc(c.label)}</strong></div>
                <span class="citation-val mono">${esc(c.displayValue)}</span>
              </div>
              <div class="citation-math mono">
                <div><strong>Formula:</strong> ${esc(c.formula)}</div>
                ${c.substitution ? `<div class="citation-sub"><strong>Values:</strong> ${esc(c.substitution)}</div>` : ''}
              </div>
              <div class="citation-meta mono">
                <div class="citation-endpoint">Endpoint: ${esc(c.endpoint)}</div>
                <div>Source: ${esc(c.source)} | UTC: ${esc(c.fetchedAtUtc)}${c.slot ? ` | Slot #${esc(c.slot)}` : ''}</div>
                ${c.notes ? `<div>Note: ${esc(c.notes)}</div>` : ''}
                ${/^https:\/\//i.test(c.externalUrl) ? `<a class="citation-link" href="${esc(c.externalUrl)}" target="_blank" rel="noopener noreferrer">Verify externally</a>` : ''}
              </div>
            </li>`;
          })
          .join('')
      : '<li class="citation-row">No citations attached to this dossier.</li>';

  const excluded = Array.isArray(dossier?.paystub?.excludedAccounts) ? dossier.paystub.excludedAccounts : [];
  const capMeta = dossier?.paystub?.capTableMeta || null;
  const cohortBanner = capMeta
    ? `<div class="mono cohort-banner">${esc(capMeta.auditedDexWhales)} DEX whales audited (${esc(capMeta.fromTopHolders)} top_holders + ${esc(capMeta.fromTopTraders)} retained winners) | ${esc(capMeta.cexTransferVaultsExcluded)} CEX vaults excluded | ${esc(capMeta.hftBotsExcluded)} HFT bots stripped</div>`
    : '';
  if (excluded.length > 0) {
    hygieneWrap.innerHTML =
      cohortBanner +
      `<table class="hygiene-table">
      <thead><tr><th>Account</th><th>Reason</th><th>Classification / Program</th></tr></thead>
      <tbody>
        ${excluded
          .map(
            (ex) => `<tr>
            <td class="mono" data-label="Account">${dossier.dataTier === 'SNAPSHOT_VERIFIED' ? 'Sample' : `<a href="https://solscan.io/account/${encodeURIComponent(ex.wallet)}" target="_blank" rel="noopener noreferrer">${esc(ex.shortWallet || shortAddr(ex.wallet))}</a>`}</td>
            <td class="mono" data-label="Reason">${esc(ex.reason)}</td>
            <td data-label="Program">${esc(ex.programName || '--')}</td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>`;
  } else {
    hygieneWrap.innerHTML =
      cohortBanner +
      '<div class="empty-note">No LP, PDA, HFT, or MEV accounts were excluded in the audited set.</div>';
  }

  const tel = dossier?.telemetry || {};
  digestCard.innerHTML = `
    <div><strong>Report SHA-256:</strong> ${esc(dossier.digestSha256 || '--')}</div>
    <div><strong>Data:</strong> ${dossier.dataTier === 'SNAPSHOT_VERIFIED' ? 'Sample dossier (keyless local)' : esc(dossier.dataTier || '--')} | <strong>Subrequests:</strong> ${esc(tel.subrequests ?? '--')}</div>
    <div><strong>Fetched UTC:</strong> ${esc(dossier.fetchedAtUtc || '--')}</div>
    <div class="digest-actions"><button type="button" class="btn-secondary btn-compact" id="btnCopySha">Copy SHA-256</button></div>
  `;
  $('btnCopySha')?.addEventListener('click', () => {
    if (dossier.digestSha256) copyText(dossier.digestSha256, 'Copied report SHA-256 digest');
  });

  // Always collapsed by default
  const details = $('rawPayloadDetails');
  if (details) details.open = false;
  if (rawPre) rawPre.textContent = JSON.stringify(dossier, null, 2);
}

function openFactCheckDrawer(citeIndex = null, focusSection = null) {
  const drawer = $('factDrawer');
  const backdrop = $('drawerBackdrop');
  if (!drawer || !backdrop) return;
  drawer.classList.add('open');
  state.returnFocus = document.activeElement;
  drawer.setAttribute('aria-hidden', 'false');
  backdrop.classList.remove('hidden');
  $('btnCloseDrawer').focus();

  if (focusSection === 'hygiene') {
    $('hygieneTableWrap')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  if (citeIndex != null) {
    const row = $(`citation-row-${citeIndex}`);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.classList.remove('cite-flash');
      void row.offsetWidth;
      row.classList.add('cite-flash');
    }
  }
}

function closeFactCheckDrawer() {
  const drawer = $('factDrawer');
  const backdrop = $('drawerBackdrop');
  if (!drawer || !backdrop) return;
  if (drawer.classList.contains('open')) state.returnFocus?.focus?.();
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  backdrop.classList.add('hidden');
}

// ============================================================================
// Viral Media Actions: Export PNG, Share to X, Publish Permalink, Blink, Embed
// ============================================================================

function openModal(kicker, title, html) {
  $('modalKicker').textContent = kicker;
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = html;
  if ($('modalBackdrop').classList.contains('hidden')) state.modalFocus = document.activeElement;
  $('modalBackdrop').classList.remove('hidden');
  $('btnCloseModal').focus();
}

function closeModal() {
  if (!$('modalBackdrop').classList.contains('hidden')) state.modalFocus?.focus?.();
  $('modalBackdrop').classList.add('hidden');
}

async function handleExportPngModal() {
  const dossier = state.currentDossier;
  if (!dossier) return;
  openModal('WhoGotPaid Studio', '1200×630 Forensic Evidence Card', '<p class="modal-note">Rendering 2x Retina newsprint PNG...</p>');

  try {
    const card = await renderEvidenceCardPng(dossier, {
      permalinkDisplay: state.lastPublishedUrl
        ? state.lastPublishedUrl.replace(/^https?:\/\//, '')
        : `${PUBLIC_BASE_URL.replace(/^https?:\/\//, '')}/?mint=${shortAddr(dossier.mint)}`,
    });
    if (state.currentDossier !== dossier || $('modalBackdrop').classList.contains('hidden')) return;
    const kb = (card.bytes / 1024).toFixed(1);
    const sym = String(dossier?.token?.symbol || 'token').toLowerCase().replace(/[^a-z0-9]/g, '');

    openModal(
      'WhoGotPaid Studio',
      `1200×630 Forensic Evidence Card (${kb} KB)`,
      `
        <img class="evidence-preview-img" src="${card.dataUrl}" alt="1200x630 Evidence Card Preview" />
        <div class="modal-actions">
          <button type="button" class="btn-primary" id="modalDownloadPng">Download PNG</button>
          <button type="button" class="btn-secondary" id="modalCopyPng">Copy PNG to Clipboard</button>
          <button type="button" class="btn-cobalt" id="modalShareX">Copy PNG and Share to X</button>
        </div>
        <p class="modal-note">
          Rendered locally in your browser at 2x Retina resolution with SHA-256 provenance digest.
        </p>
      `
    );

    $('modalDownloadPng')?.addEventListener('click', () => {
      downloadPngBlob(card.blob, `whogotpaid-${sym}-evidence.png`);
      showToast('Downloaded 1200×630 Forensic Card PNG');
    });
    $('modalCopyPng')?.addEventListener('click', async () => {
      const ok = await copyPngToClipboard(card.blob);
      showToast(ok ? 'Card copied to clipboard!' : 'Clipboard PNG unsupported in this browser. Use Download PNG.');
    });
    $('modalShareX')?.addEventListener('click', () => shareToXWithCard(card.blob));
  } catch (err) {
    openModal('WhoGotPaid Studio', 'Export Error', `<p class="error-note">${esc(err?.message || 'Canvas PNG render failed')}</p>`);
  }
}

async function shareToXWithCard(preRenderedBlob = null) {
  const dossier = state.currentDossier;
  if (!dossier) return;

  let blob = preRenderedBlob;
  if (!blob) {
    try {
      const card = await renderEvidenceCardPng(dossier);
      blob = card.blob;
    } catch {
      blob = null;
    }
  }

  let copied = false;
  if (blob) {
    copied = await copyPngToClipboard(blob);
  }

  const sym = dossier?.token?.symbol ? `$${dossier.token.symbol}` : 'Solana token';
  const verdict = dossier?.verdict?.label || 'FORENSIC AUDIT';
  const hds = Math.round(Number(dossier?.verdict?.hds ?? dossier?.metrics?.hds ?? 0));
  const cleanHead = String(dossier?.headline?.text || '').replace(/\[\d+\]/g, '').trim();
  const shareUrl = state.lastPublishedUrl || `${window.location.origin}/?mint=${encodeURIComponent(dossier.mint)}`;
  const prefix = dossier.dataTier === 'SNAPSHOT_VERIFIED' ? 'Illustrative wallet example · ' : '';
  const tweetText = `${prefix}${sym} · ${verdict} (HDS ${hds}/100)\n\n${cleanHead}\n\nWhoGotPaid · Market data by CoinGecko`;
  if (state.currentDossier !== dossier) return;
  const intent = `https://x.com/intent/tweet?text=${encodeURIComponent(tweetText)}&url=${encodeURIComponent(shareUrl)}`;

  showToast(copied ? 'Card copied! Paste (Ctrl+V) in X' : 'Opening X composer. Download PNG to attach card');
  window.open(intent, '_blank', 'noopener,noreferrer');
}

async function handlePublishPermalink() {
  const dossier = state.currentDossier;
  if (!dossier) return;
  openModal('Permalink Publisher', 'Preparing share link...', '<p class="modal-note">Saving a 1200×630 PNG for this link...</p>');

  try {
    const card = await renderEvidenceCardPng(dossier);
    if (state.currentDossier !== dossier || $('modalBackdrop').classList.contains('hidden')) return;
    const payload = {
      mint: dossier.mint,
      pngBase64: card.base64,
      dossierSummary: {
        dataTier: dossier.dataTier,
        scoreAvailable: dossier.scoreAvailable,
        symbol: dossier.token?.symbol,
        name: dossier.token?.name,
        token: dossier.token,
        verdict: dossier.verdict,
        metrics: dossier.metrics,
        headline: dossier.headline,
        digestSha256: dossier.digestSha256,
      },
    };

    const res = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out?.error || `Publish failed (${res.status})`);

    if (state.currentDossier !== dossier || $('modalBackdrop').classList.contains('hidden')) return;
    if (new URL(out.permalinkUrl, location.href).origin !== location.origin) throw Error('Check the permalink host.');
    state.lastPublishedUrl = out.permalinkUrl;
    openModal(
      'Verifiable Permalink Ready',
      `Published /r/${out.slug}`,
      `
        <div class="modal-field">
          <label>Shareable Permalink (with live X / Discord 1200×630 OG Card)</label>
          <div class="code-block">${esc(out.permalinkUrl)}</div>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn-primary" id="btnCopyPermalink">Copy Permalink</button>
          <a href="${esc(out.permalinkUrl)}" target="_blank" rel="noopener noreferrer" class="btn-secondary modal-link-btn">Open Permalink</a>
          <button type="button" class="btn-cobalt" id="btnSharePermalinkX">Share Permalink on X</button>
        </div>
        <img class="evidence-preview-img" src="${card.dataUrl}" alt="Published OG Card Preview" />
        <p class="modal-note">
          OG Image: <span class="mono">${esc(out.ogImageUrl)}</span> (${(card.bytes / 1024).toFixed(1)} KB${out.deduped ? ', deduplicated snapshot reused' : ''}).
        </p>
      `
    );

    $('btnCopyPermalink')?.addEventListener('click', () => copyText(out.permalinkUrl, 'Permalink copied!'));
    $('btnSharePermalinkX')?.addEventListener('click', () => shareToXWithCard(card.blob));
  } catch (err) {
    openModal('Permalink Publisher', 'Publish Failed', `<p class="error-note">${esc(err?.message || 'Unable to publish permalink')}</p>`);
  }
}

function openBlinkModal() {
  const dossier = state.currentDossier;
  if (!dossier) return;
  const mint = dossier.mint;
  const sym = dossier?.token?.symbol || shortAddr(mint);
  const actionEndpoint = `${PUBLIC_BASE_URL}/api/actions/stamp/${mint}`;
  const dialUrl = `https://dial.to/?action=${encodeURIComponent(`solana-action:${actionEndpoint}`)}`;

  openModal(
    'Solana Actions v2.1.3 Blink',
    `Stamp $${sym} ${dossier.dataTier === 'SNAPSHOT_VERIFIED' ? 'sample' : 'report'} on Solana`,
    `
      <p class="modal-note">
        Record a SHA-256 digest prefix in an unsigned Solana Mainnet SPL Memo. Standard network fees apply.${dossier.dataTier === 'SNAPSHOT_VERIFIED' ? ' The memo tags keyless local runs as a sample dossier.' : ''}
      </p>

      <div class="modal-actions">
        <a href="${esc(dialUrl)}" target="_blank" rel="noopener noreferrer" class="btn-cobalt modal-link-btn">Open Live Blink on dial.to</a>
        <button type="button" class="btn-primary" id="btnWalletSignStamp">Sign Fact-Stamp in Wallet</button>
        <button type="button" class="btn-secondary" id="btnCopyBlinkUrl">Copy Action URL</button>
      </div>

      <div class="modal-field modal-field-divider">
        <label for="counterClaimInput">Or file a signed counter-claim (max 80 chars, e.g. vesting disclosure)</label>
        <input type="text" id="counterClaimInput" class="modal-input mono" maxlength="80" placeholder="e.g., Treasury wallet 4x9K... is locked linear vesting until 2027" />
        <div class="modal-actions">
          <button type="button" class="btn-secondary" id="btnWalletSignCounter">Sign Counter-Claim in Wallet</button>
        </div>
      </div>

      <div id="blinkWalletStatus" class="code-block hidden"></div>
    `
  );

  $('btnCopyBlinkUrl')?.addEventListener('click', () => copyText(actionEndpoint, 'Copied Solana Action Blink URL'));
  $('btnWalletSignStamp')?.addEventListener('click', () => triggerWalletBlinkSign('stamp', ''));
  $('btnWalletSignCounter')?.addEventListener('click', () => {
    const note = $('counterClaimInput')?.value?.trim() || '';
    if (!note) {
      showToast('Enter a counter-claim note (up to 80 chars) first.');
      return;
    }
    triggerWalletBlinkSign('counter', note);
  });
}

async function triggerWalletBlinkSign(mode, note) {
  const dossier = state.currentDossier;
  const statusEl = $('blinkWalletStatus');
  if (!dossier || !statusEl) return;

  const provider = window.solana || window.phantom?.solana || window.solflare;
  if (!provider || typeof provider.connect !== 'function') {
    statusEl.classList.remove('hidden');
    statusEl.textContent =
      'No browser Solana wallet detected (Phantom / Solflare). Click "Open Live Blink on dial.to ↗" above to inspect & execute the Solana Action directly.';
    return;
  }

  try {
    statusEl.classList.remove('hidden');
    statusEl.textContent = 'Connecting Solana wallet…';
    const resp = await provider.connect();
    const pubkey = resp?.publicKey?.toString?.() || provider.publicKey?.toString?.();
    if (!pubkey) throw new Error('Wallet public key unavailable.');

    statusEl.textContent = `Preparing unsigned SPL Memo transaction for ${shortAddr(pubkey)}…`;
    const params = new URLSearchParams({
      mode,
      sha: String(dossier.digestSha256 || '').slice(0, 12),
    });
    if (mode === 'counter' && note) params.set('note', note);

    const actionRes = await fetch(`/api/actions/stamp/${encodeURIComponent(dossier.mint)}?${params.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: pubkey }),
    });
    const actionData = await actionRes.json();
    if (!actionRes.ok || !actionData.transaction) {
      throw new Error(actionData?.error || 'Failed to prepare Solana Action transaction.');
    }

    // Pure-browser base64 decode without external web3 bundle
    const rawBin = atob(actionData.transaction);
    const txBytes = new Uint8Array(rawBin.length);
    for (let i = 0; i < rawBin.length; i++) txBytes[i] = rawBin.charCodeAt(i);

    if (!statusEl.isConnected || $('modalBackdrop').classList.contains('hidden') ||
        state.currentDossier !== dossier || provider.publicKey?.toString?.() !== pubkey) return;
    if (typeof provider.request === 'function') {
      statusEl.textContent = `${actionData.message}\nRequesting wallet signature…`;
      const result = await provider.request({
        method: 'signAndSendTransaction',
        params: { message: actionData.transaction },
      });
      const sig = result?.signature || result;
      if (typeof sig !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{64,96}$/.test(sig)) {
        throw Error('The wallet did not return a transaction signature.');
      }
      statusEl.textContent = `Wallet returned signature: ${sig}\nVerify on Solscan: https://solscan.io/tx/${sig}`;
      showToast('Check confirmation on Solscan.');
    } else {
      statusEl.textContent = `${actionData.message}\nPrepared ${txBytes.length}-byte unsigned Legacy SPL Memo transaction. Open on dial.to to submit via any Blink-compatible wallet.`;
    }
  } catch (err) {
    statusEl.textContent = `Wallet signing note: ${err?.message || 'Cancelled or unsupported provider method. Use the dial.to preview link above.'}`;
  }
}

function openEmbedModal() {
  const dossier = state.currentDossier;
  if (!dossier) return;
  const mint = dossier.mint;
  const sym = dossier?.token?.symbol || shortAddr(mint);
  const origin = window.location.origin.startsWith('http') ? window.location.origin : PUBLIC_BASE_URL;
  const svgUrl = `${origin}/api/widget/${encodeURIComponent(mint)}.svg`;
  const embedUrl = `${origin}/embed/${encodeURIComponent(mint)}`;

  const imgSnippet = `<a href="${origin}/?mint=${mint}" target="_blank" rel="noopener"><img src="${svgUrl}" alt="WhoGotPaid $${sym} Forensic Audit" width="480" height="180" /></a>`;
  const iframeSnippet = `<iframe src="${embedUrl}" width="540" height="270" frameborder="0" style="border:0;max-width:100%;" title="WhoGotPaid $${sym} Audit"></iframe>`;

  openModal(
    'Embeddable Broadsheet Widget',
    `Embed $${sym} report`,
    `
      <div class="embed-preview-frame">
        <img src="/api/widget/${encodeURIComponent(mint)}.svg" alt="SVG report preview" />
      </div>
      <div class="modal-field">
        <label>SVG badge (&lt;img&gt;: Substack, GitHub, Blogs)</label>
        <div class="code-block">${esc(imgSnippet)}</div>
        <div class="modal-actions"><button type="button" class="btn-primary" id="btnCopyImgEmbed">Copy &lt;img&gt; Snippet</button></div>
      </div>
      <div class="modal-field">
        <label>Interactive Mini-Dossier (&lt;iframe&gt;)</label>
        <div class="code-block">${esc(iframeSnippet)}</div>
        <div class="modal-actions"><button type="button" class="btn-secondary" id="btnCopyIframeEmbed">Copy &lt;iframe&gt; Snippet</button></div>
      </div>
    `
  );

  $('btnCopyImgEmbed')?.addEventListener('click', () => copyText(imgSnippet, 'Copied SVG widget snippet!'));
  $('btnCopyIframeEmbed')?.addEventListener('click', () => copyText(iframeSnippet, 'Copied iframe embed snippet!'));
}

// ============================================================================
// 1-Click Preset Wallet Pins & Inline "Check My Wallet" Overlay
// ============================================================================

function getCanyonRange(dossier) {
  const pts = (Array.isArray(dossier?.series?.canyon) ? dossier.series.canyon : [])
    .map((p) => Number(p.priceUsd ?? p.close ?? 0))
    .filter((v) => Number.isFinite(v) && v > 0);
  if (pts.length === 0) {
    const spot = Number(dossier?.token?.priceUsd || 0);
    return { min: spot * 0.5, max: spot * 2, spot };
  }
  return {
    min: Math.min(...pts),
    max: Math.max(...pts),
    spot: pts[pts.length - 1],
  };
}

function resolvePresetCandidate(dossier, kind) {
  const { min, max, spot } = getCanyonRange(dossier);
  const inScale = (p) => Number.isFinite(p) && p > 0 && p >= min * 0.12 && p <= max * 3.2;

  if (kind === 'whale') {
    const winners = (Array.isArray(dossier?.paystub?.topWinners) ? dossier.paystub.topWinners : [])
      .filter((w) => !w.isBot && Number(w.avgBuyUsd) > 0 && w.wallet);
    if (winners.length === 0) return null;
    // Prefer highest-realized winner whose entry sits on-scale for instant chart clarity
    const pick = winners.find((w) => inScale(Number(w.avgBuyUsd))) || winners[0];
    return {
      kind: 'whale',
      wallet: pick.wallet,
      shortWallet: pick.shortWallet || shortAddr(pick.wallet),
      avgBuyUsd: Number(pick.avgBuyUsd),
      avgSellUsd: Number(pick.avgSellUsd || 0),
      realizedUsd: Number(pick.realizedUsd || 0),
      unrealizedUsd: Number(pick.unrealizedUsd || 0),
      bandShortName: 'WHALE AVG COST',
    };
  }

  // Tracked audited DEX holder from verified DEX capTable (unverified purchase date -> horizontal avg cost line only)
  const cap = (Array.isArray(dossier?.paystub?.capTable) ? dossier.paystub.capTable : [])
    .filter((h) => Number(h.avgBuyUsd) > 0 && h.wallet);
  if (cap.length === 0) return null;
  const underwater = cap.filter((h) => h.underwater || Number(h.avgBuyUsd) > spot);
  const pool = underwater.length > 0 ? underwater : cap;
  // Prefer an audited holder whose avg cost sits cleanly on-scale for horizontal comparison
  const onScaleUnder = pool
    .filter((h) => Number(h.avgBuyUsd) >= spot * 1.02 && Number(h.avgBuyUsd) <= max * 1.35)
    .sort((a, b) => Number(b.avgBuyUsd) - Number(a.avgBuyUsd));
  const pick = onScaleUnder[0] || pool.slice().sort((a, b) => Number(b.avgBuyUsd) - Number(a.avgBuyUsd))[0];
  return {
    kind: 'retail',
    wallet: pick.wallet,
    shortWallet: pick.shortWallet || shortAddr(pick.wallet),
    avgBuyUsd: Number(pick.avgBuyUsd),
    avgSellUsd: 0,
    realizedUsd: Number(pick.realizedUsd || 0),
    unrealizedUsd: Number(pick.unrealizedUsd || 0),
    bandShortName: 'HOLDER AVG COST',
  };
}

function setActivePresetPin(kind) {
  document.querySelectorAll('[data-preset-pin]').forEach((btn) => {
    const match = kind && btn.getAttribute('data-preset-pin') === kind;
    btn.classList.toggle('is-active', Boolean(match));
    btn.setAttribute('aria-pressed', match ? 'true' : 'false');
  });
}

function updatePresetPinButtons(dossier) {
  const whaleBtn = $('btnPinWhale');
  const retailBtn = $('btnPinRetail');
  if (whaleBtn) whaleBtn.disabled = !resolvePresetCandidate(dossier, 'whale');
  if (retailBtn) retailBtn.disabled = !resolvePresetCandidate(dossier, 'retail');
}

function pinPresetWallet(kind) {
  const dossier = state.currentDossier;
  if (!dossier) return;
  const cand = resolvePresetCandidate(dossier, kind);
  if (!cand) {
    showToast('No audited DEX entry available for this preset.');
    return;
  }

  state.plotSeq++;
  setActivePresetPin(kind);
  const inp = $('plotWalletInput');
  if (inp) inp.value = cand.wallet;
  $('plotWalletOpenFull')?.classList.remove('hidden');
  $('plotWalletClear')?.classList.remove('hidden');

  const sellCeil = Number(dossier?.series?.bands?.winnerAvgSellUsd ?? dossier?.metrics?.winnerAvgSellUsd ?? 0);
  const spot = Number(dossier?.token?.priceUsd || 0);
  const isSample = dossier.dataTier === 'SNAPSHOT_VERIFIED';
  const roleLabel = kind === 'whale' ? 'Top winner wallet' : 'Tracked holder';
  const prefix = isSample ? `Sample ${roleLabel.toLowerCase()}` : roleLabel;

  let diffSummary = '';
  if (sellCeil > 0) {
    const diffPct = ((cand.avgBuyUsd - sellCeil) / sellCeil) * 100;
    diffSummary = `${Math.abs(diffPct).toFixed(1)}% ${diffPct >= 0 ? 'above' : 'below'} winner weighted avg sell (${formatPriceCompact(sellCeil)})`;
  } else if (spot > 0) {
    const spotDiffPct = ((cand.avgBuyUsd - spot) / spot) * 100;
    diffSummary = `${Math.abs(spotDiffPct).toFixed(1)}% ${spotDiffPct >= 0 ? 'above' : 'below'} current spot (${formatPriceCompact(spot)})`;
  }
  const extra = kind === 'whale' && cand.avgSellUsd > 0
    ? `Avg sell <strong class="mono">${esc(formatPriceCompact(cand.avgSellUsd))}</strong> · Realized <strong class="mono">${esc(formatUsdCompact(cand.realizedUsd))}</strong> · Buy date unrecorded`
    : spot > 0
      ? `Spot <strong class="mono">${esc(formatPriceCompact(spot))}</strong> · Horizontal avg cost line (buy date unrecorded)`
      : `Horizontal avg cost line (buy date unrecorded)`;

  state.walletOverlay = {
    wallet: cand.wallet,
    avgBuyUsd: cand.avgBuyUsd,
    avgSellUsd: kind === 'whale' && cand.avgSellUsd > 0 ? cand.avgSellUsd : 0,
    firstBuyDate: null,
    realizedUsd: cand.realizedUsd,
    unrealizedUsd: cand.unrealizedUsd,
    bandShortName: cand.bandShortName || 'AVG COST',
  };

  const resEl = $('plotWalletResult');
  if (resEl) {
    resEl.classList.remove('hidden');
    resEl.innerHTML = `<span>${esc(prefix)} <strong class="mono">${esc(cand.shortWallet)}</strong> avg cost <strong class="mono">${esc(formatPriceCompact(cand.avgBuyUsd))}</strong> (${esc(diffSummary)}). ${extra}</span>`;
  }

  renderExtractionCanyon({
    containerEl: $('canyonChartContainer'),
    readoutEl: $('canyonReadout'),
    dossier,
    walletOverlay: state.walletOverlay,
  });
}

async function runPlotMyWallet(walletAddr) {
  const dossier = state.currentDossier;
  if (!dossier) return;
  const clean = String(walletAddr || '').trim();
  if (!BASE58_RE.test(clean)) {
    showToast('Please enter a valid Base58 Solana wallet address (32–44 chars).');
    return;
  }

  setActivePresetPin(null);
  const generation = ++state.plotSeq;
  const current = () => generation === state.plotSeq && state.currentDossier === dossier;
  const resEl = $('plotWalletResult');
  resEl.classList.remove('hidden');
  resEl.innerHTML = '<span>Querying wallet cost basis against this token...</span>';
  $('plotWalletOpenFull')?.classList.remove('hidden');
  $('plotWalletClear')?.classList.remove('hidden');

  try {
    const out = await fetchPlotMyWallet(clean, dossier);
    if (!current()) return;
    state.walletOverlay = out.overlay;
    resEl.innerHTML = out.summaryHtml;
    renderExtractionCanyon({
      containerEl: $('canyonChartContainer'),
      readoutEl: $('canyonReadout'),
      dossier,
      walletOverlay: state.walletOverlay,
    });
    if (out.overlay) {
      const hasDate = resolveWalletOverlayPlot(out.overlay, dossier.series?.canyon).mode === 'dated-pin';
      showToast(
        hasDate
          ? 'Plotted verified entry date and avg cost on The Extraction Canyon.'
          : 'Plotted horizontal avg cost line on The Extraction Canyon (buy date unrecorded).'
      );
    }
  } catch (err) {
    if (!current()) return;
    resEl.innerHTML = `<span class="error-note">${esc(err?.message || 'Wallet lookup failed')}</span>`;
  }
}

// ============================================================================
// Share Popover Menu (Modern Web Guidance: native popover + keyboard & anchor fallbacks)
// ============================================================================

function closeSharePopover() {
  const pop = $('shareMenuPopover');
  if (pop && pop.matches?.(':popover-open')) {
    try { pop.hidePopover(); } catch { /* ignore */ }
  }
}

function positionSharePopoverFallback(trigger, pop) {
  if (CSS.supports?.('position-area', 'block-end')) return;
  const rect = trigger.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - popRect.width - 8, rect.left));
  const fitsBelow = rect.bottom + 6 + popRect.height <= window.innerHeight - 8;
  const top = fitsBelow ? rect.bottom + 6 : Math.max(8, rect.top - popRect.height - 6);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function bindSharePopover() {
  const trigger = $('btnShareMenu');
  const pop = $('shareMenuPopover');
  const list = pop?.querySelector('[focusgroup~="menu"]');
  if (!trigger || !pop || !list) return;

  // Fallback for browsers without native popover attribute
  if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
    pop.classList.add('hidden');
    trigger.addEventListener('click', () => {
      const hidden = pop.classList.toggle('hidden');
      trigger.setAttribute('aria-expanded', String(!hidden));
      if (!hidden) positionSharePopoverFallback(trigger, pop);
    });
  }

  pop.addEventListener('toggle', (evt) => {
    const open = evt.newState === 'open';
    trigger.setAttribute('aria-expanded', String(open));
    if (open) positionSharePopoverFallback(trigger, pop);
  });

  trigger.addEventListener('keydown', (evt) => {
    if (evt.key === 'ArrowDown') {
      evt.preventDefault();
      if (!pop.matches?.(':popover-open')) {
        try { pop.showPopover?.(); } catch { pop.classList.remove('hidden'); }
      }
      list.querySelector('button')?.focus();
    }
  });

  // Fallback roving keyboard navigation when native focusgroup is unsupported
  if (!('focusGroup' in HTMLElement.prototype)) {
    list.setAttribute('role', 'menu');
    list.querySelectorAll('button:not([role])').forEach((item) => item.setAttribute('role', 'menuitem'));
    list.addEventListener('keydown', (evt) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'].includes(evt.key)) return;
      if (evt.key === 'Escape') {
        closeSharePopover();
        trigger.focus();
        return;
      }
      const items = [...list.querySelectorAll('button')].filter((b) => !b.disabled);
      const cur = items.indexOf(document.activeElement);
      if (cur < 0 || items.length === 0) return;
      const next = evt.key === 'Home' ? 0 : evt.key === 'End' ? items.length - 1 :
        (cur + (evt.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
      evt.preventDefault();
      items[next].focus({ preventScroll: true });
    });
  }
}

async function openWalletPaystub(walletAddr, { skipPushState = false } = {}) {
  const clean = String(walletAddr || '').trim();
  if (!BASE58_RE.test(clean)) {
    showToast('Invalid Solana wallet address.');
    return;
  }
  const reqSeq = beginLookup('Checking wallet history…');
  showWalletView();
  if (!skipPushState) updateUrlState({ wallet: clean });
  setStatusBanner('');

  try {
    await renderWalletPaystubView({
      containerEl: $('walletView'),
      isCurrent: () => reqSeq === state.navSeq,
      wallet: clean,
      onBackToDossier: () => {
        updateUrlState({ mint: state.currentMint });
        loadDossier(state.currentMint);
      },
      onInspectMint: (mint) => {
        updateUrlState({ mint });
        loadDossier(mint);
      },
      onPlotMint: (mint, w) => {
        updateUrlState({ mint });
        loadDossier(mint, { walletToPlot: w });
      },
      onUpdateSlot: updateSlotPill,
    });
  } catch (err) {
    if (reqSeq !== state.navSeq) return;
    $('walletView').classList.add('hidden');
    lookupError('Wallet history is unavailable.', () => openWalletPaystub(clean, { skipPushState: true }));
  }
}

// ============================================================================
// Unified Omnibox Handler (Auto-detects Flagship Symbol vs Mint vs Wallet)
// ============================================================================

async function handleOmniboxSubmit(rawInput) {
  const clean = String(rawInput || '').trim();
  if (!clean) return;

  // Explicit wallet prefix support: "w:<addr>" or "wallet:<addr>"
  if (/^(w|wallet):/i.test(clean)) {
    const addr = clean.replace(/^(w|wallet):/i, '').trim();
    return openWalletPaystub(addr);
  }

  // Flagship or well-known Solana ticker match ($TRUMP, SOL, BONK, PYUSD, WIF, JUP, etc.)
  const symClean = clean.replace(/^\$/, '').toUpperCase();
  const flagship = FLAGSHIPS.find((f) => f.symbol === symClean);
  if (flagship) {
    updateUrlState({ mint: flagship.mint });
    return loadDossier(flagship.mint);
  }
  if (KNOWN_TICKERS[symClean]) {
    const knownMint = KNOWN_TICKERS[symClean];
    updateUrlState({ mint: knownMint });
    return loadDossier(knownMint);
  }

  if (!BASE58_RE.test(clean)) {
    setStatusBanner('Enter a Solana ticker ($TRUMP, $SOL, $BONK, $PYUSD, $WIF, $JUP...) or a valid Base58 Mint / Wallet address.', 'error');
    return;
  }

  // Probe as Token Mint first; if RPC confirms it is not a token mint (e.g. System EOA wallet), auto-route to Wallet Paystub!
  return loadDossier(clean, { detectWallet: true });
}

// ============================================================================
// Event Wiring & Bootstrap
// ============================================================================

function bindEvents() {
  $('brandHomeLink')?.addEventListener('click', (e) => {
    e.preventDefault();
    updateUrlState({ mint: FLAGSHIPS[0].mint });
    loadDossier(FLAGSHIPS[0].mint);
  });

  $('omniboxForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    handleOmniboxSubmit($('omniboxInput')?.value);
  });

  // Global citation chip click delegation
  document.addEventListener('click', (e) => {
    const chip = e.target.closest?.('[data-cite-index]');
    if (chip) {
      const idx = Number(chip.getAttribute('data-cite-index'));
      if (Number.isFinite(idx)) openFactCheckDrawer(idx);
    }
  });

  // Action bar & Share popover menu
  bindSharePopover();
  $('btnExportPng')?.addEventListener('click', handleExportPngModal);
  $('btnStampBlink')?.addEventListener('click', openBlinkModal);
  $('btnShareX')?.addEventListener('click', () => { closeSharePopover(); shareToXWithCard(null); });
  $('btnPublishPermalink')?.addEventListener('click', () => { closeSharePopover(); handlePublishPermalink(); });
  $('btnEmbedWidget')?.addEventListener('click', () => { closeSharePopover(); openEmbedModal(); });
  $('btnInspectSources')?.addEventListener('click', () => openFactCheckDrawer());

  // 1-click preset pins inside Exhibit A
  $('btnPinWhale')?.addEventListener('click', () => pinPresetWallet('whale'));
  $('btnPinRetail')?.addEventListener('click', () => pinPresetWallet('retail'));

  $('btnRevealWalletInput')?.addEventListener('click', () => {
    const form = $('plotWalletForm');
    const btn = $('btnRevealWalletInput');
    if (!form || !btn) return;
    const willShow = form.classList.contains('hidden');
    form.classList.toggle('hidden', !willShow);
    btn.classList.toggle('is-active', willShow);
    btn.setAttribute('aria-expanded', String(willShow));
    if (willShow) $('plotWalletInput')?.focus();
  });

  $('plotWalletForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    runPlotMyWallet($('plotWalletInput')?.value);
  });

  $('plotWalletOpenFull')?.addEventListener('click', () => {
    const w = $('plotWalletInput')?.value?.trim();
    if (w) openWalletPaystub(w);
    else showToast('Paste a Solana wallet address first.');
  });

  $('plotWalletInput')?.addEventListener('input', () => { state.plotSeq++; });
  $('plotWalletClear')?.addEventListener('click', () => {
    state.plotSeq++;
    state.walletOverlay = null;
    setActivePresetPin(null);
    const inp = $('plotWalletInput');
    if (inp) inp.value = '';
    $('plotWalletResult')?.classList.add('hidden');
    $('plotWalletOpenFull')?.classList.add('hidden');
    $('plotWalletClear')?.classList.add('hidden');
    if (state.currentDossier) {
      renderExtractionCanyon({
        containerEl: $('canyonChartContainer'),
        readoutEl: $('canyonReadout'),
        dossier: state.currentDossier,
        walletOverlay: null,
      });
    }
  });

  // Drawer & Modal close controls
  $('btnCloseDrawer')?.addEventListener('click', closeFactCheckDrawer);
  $('drawerBackdrop')?.addEventListener('click', closeFactCheckDrawer);
  $('btnCloseModal')?.addEventListener('click', closeModal);
  $('modalBackdrop')?.addEventListener('click', (e) => {
    if (e.target === $('modalBackdrop')) closeModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      closeFactCheckDrawer();
    }
  });

  window.addEventListener('popstate', () => {
    bootstrapFromLocation({ fromPopstate: true });
  });
}

function bootstrapFromLocation({ fromPopstate = false } = {}) {
  const path = window.location.pathname || '/';
  const params = new URLSearchParams(window.location.search);

  const embedMeta = getMeta('wgp-embed-mode');
  if (embedMeta === '1' || path.startsWith('/embed/')) {
    document.body.classList.add('embed-mode');
  }

  const walletMatch = path.match(/^\/w\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
  const tokenMatch = path.match(/^\/t\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);

  const urlWallet = walletMatch ? walletMatch[1] : params.get('wallet');
  const urlMint = tokenMatch ? tokenMatch[1] : params.get('mint');

  const initialWallet = urlWallet || (!fromPopstate && !urlMint ? getMeta('wgp-initial-wallet') : '');
  if (initialWallet && BASE58_RE.test(initialWallet)) {
    openWalletPaystub(initialWallet, { skipPushState: true });
    return;
  }

  const initialMint = urlMint || (!fromPopstate ? getMeta('wgp-initial-mint') : '') || FLAGSHIPS[0].mint;
  loadDossier(initialMint);
}

renderFlagshipRail();
bindEvents();
bootstrapFromLocation();
