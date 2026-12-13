/**
 * WhoGotPaid — Personal Wallet Mode & Inline "Plot My Wallet" Overlay
 * 1. Inline overlay: fetches /api/wallet/:wallet?mint=<mint> to compare wallet average cost on Canyon chart.
 * 2. Full /w/:wallet view: Personal Wallet Paystub with Persona Stamp, live SOL balance, and token ledger.
 */

import { formatPriceCompact, verifiedBuyDate } from './canyon-chart.js';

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

function fmtUsd(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : n > 0 ? '+' : '';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

function fmtUsdPlain(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

function formatSolCompact(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M SOL`;
  if (abs >= 1e4) return `${(n / 1e3).toFixed(1)}K SOL`;
  if (abs >= 100) return `${n.toFixed(1)} SOL`;
  if (abs >= 1) return `${n.toFixed(2)} SOL`;
  return `${n.toFixed(3)} SOL`;
}

function toSentenceLabel(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'Active Solana wallet';
  if (s === s.toUpperCase() && /[A-Z]/.test(s)) {
    const lower = s.toLowerCase();
    return (lower.charAt(0).toUpperCase() + lower.slice(1)).replace(/\bsolana\b/gi, 'Solana');
  }
  return s;
}

function derivePersona(data) {
  if (data?.persona && typeof data.persona === 'object' && data.persona.label) {
    return { ...data.persona, label: toSentenceLabel(data.persona.label) };
  }
  if (typeof data?.persona === 'string' && data.persona.trim()) {
    const upper = data.persona.trim().toUpperCase();
    const tone = upper.includes('HARVESTER')
      ? 'forest'
      : upper.includes('PAID')
        ? 'crimson'
        : 'amber';
    return { label: toSentenceLabel(data.persona), tone, summary: data.personaSummary || '' };
  }
  const realized = Number(data?.summary?.realizedPnlUsd ?? data?.realizedUsd ?? data?.realizedPnlUsd ?? data?.totalRealizedUsd ?? 0);
  const unrealized = Number(data?.summary?.unrealizedPnlUsd ?? data?.unrealizedUsd ?? data?.unrealizedPnlUsd ?? data?.totalUnrealizedUsd ?? 0);
  const tokens = Number(data?.summary?.tokensTraded ?? data?.tokensTraded ?? data?.tokenCount ?? 0);

  if (realized >= 100000 && tokens <= 2 && tokens > 0) {
    return {
      label: 'Single-token sniper',
      tone: 'crimson',
      summary: 'Concentrated realized profit captured on one or two early Solana launches.',
    };
  }
  if (realized >= 50000 && realized > Math.abs(unrealized) * 0.5) {
    return {
      label: 'Serial harvester',
      tone: 'forest',
      summary: 'Consistently extracts realized USD profit across multiple Solana tokens.',
    };
  }
  if (unrealized > 25000 && realized < unrealized * 0.25) {
    return {
      label: 'Paper millionaire',
      tone: 'amber',
      summary: 'Substantial unrealized mark-to-market gains still exposed to exit liquidity.',
    };
  }
  if (realized < -500 || (realized <= 0 && unrealized < -500)) {
    return {
      label: 'Paid the winners',
      tone: 'crimson',
      summary: 'Net cumulative buyer into higher-cost entries relative to top winner exits.',
    };
  }
  return {
    label: 'Active Solana wallet',
    tone: 'slate',
    summary: 'Wallet profile based on available history.',
  };
}

function extractPositions(data) {
  const raw =
    data?.tokenStats ||
    data?.tokens ||
    data?.positions ||
    data?.topTokens ||
    data?.holdings ||
    data?.breakdown ||
    [];
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => ({
    mint: item.mint || item.tokenAddress || item.address || '',
    symbol: String(item.symbol || item.ticker || shortAddr(item.mint || '')).replace(/^\$/, ''),
    name: item.name || '',
    avgBuyUsd: Number(item.avgBuyUsd ?? item.averageBuyPriceUsd ?? item.average_buy_price_usd ?? 0),
    avgSellUsd: Number(item.avgSellUsd ?? item.averageSellPriceUsd ?? item.average_sell_price_usd ?? 0),
    realizedUsd: Number(item.realizedUsd ?? item.realizedPnlUsd ?? item.realized_pnl_usd ?? 0),
    unrealizedUsd: Number(item.unrealizedUsd ?? item.unrealizedPnlUsd ?? item.unrealized_pnl_usd ?? 0),
    totalPnlUsd: Number(
      item.totalPnlUsd ??
        item.total_pnl_usd ??
        Number(item.realizedUsd ?? item.realizedPnlUsd ?? 0) +
          Number(item.unrealizedUsd ?? item.unrealizedPnlUsd ?? 0)
    ),
    boughtUsd: Number(item.boughtUsd ?? item.totalBuyUsd ?? 0),
    soldUsd: Number(item.soldUsd ?? item.totalSellUsd ?? 0),
    remainingUsd: Number(item.remainingUsd ?? item.valueUsd ?? 0),
    firstBuyDate: item.firstBuyDate || item.entryDate || null,
  }));
}

function extractMintPosition(data, mint) {
  const direct = data?.tokenOverlay || data?.mintPosition || data?.currentToken || data?.tokenPosition || data?.overlay || null;
  if (direct && (Number(direct.avgBuyUsd ?? direct.averageBuyPriceUsd ?? 0) > 0 || direct.hasPosition || direct.found)) {
    return {
      mint: direct.mint || mint,
      avgBuyUsd: Number(direct.avgBuyUsd ?? direct.averageBuyPriceUsd ?? direct.average_buy_price_usd ?? 0),
      avgSellUsd: Number(direct.avgSellUsd ?? direct.averageSellPriceUsd ?? 0),
      realizedUsd: Number(direct.realizedUsd ?? direct.realizedPnlUsd ?? 0),
      unrealizedUsd: Number(direct.unrealizedUsd ?? direct.unrealizedPnlUsd ?? 0),
      boughtUsd: Number(direct.boughtUsd ?? 0),
      soldUsd: Number(direct.soldUsd ?? 0),
      firstBuyDate: direct.firstBuyDate || null,
    };
  }
  const positions = extractPositions(data);
  return positions.find((p) => p.mint && p.mint === mint) || null;
}

/**
 * Fetches wallet data for inline "Plot My Wallet" overlay on a token dossier.
 */
export async function fetchPlotMyWallet(wallet, dossier) {
  const mint = dossier?.mint || '';
  const url = `/api/wallet/${encodeURIComponent(wallet)}${mint ? `?mint=${encodeURIComponent(mint)}` : ''}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(16000) });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Wallet lookup failed (${res.status})`);
  }

  const pos = extractMintPosition(data, mint);
  const sellCeil = Number(dossier?.series?.bands?.winnerAvgSellUsd ?? dossier?.metrics?.winnerAvgSellUsd ?? 0);
  const currentPrice = Number(dossier?.token?.priceUsd ?? 0);
  const sym = dossier?.token?.symbol ? `$${dossier.token.symbol}` : 'this token';
  const solBal = data?.solBalance != null ? formatSolCompact(data.solBalance) : null;

  if (pos && pos.avgBuyUsd > 0) {
    const explicitWinners = Number(dossier?.metrics?.positiveWinnerCount);
    const fallbackWinners = (Array.isArray(dossier?.paystub?.topWinners) ? dossier.paystub.topWinners : [])
      .filter((w) => !w.isBot && Number(w.realizedUsd) > 0).length;
    const winnerCount = Number.isFinite(explicitWinners) && explicitWinners >= 0
      ? Math.round(explicitWinners)
      : fallbackWinners;
    const winnerCohort = winnerCount > 0 ? `${winnerCount} audited winners' weighted avg sell` : "audited winners' weighted avg sell";
    const buyDate = verifiedBuyDate(pos.firstBuyDate);
    const dateNote = buyDate ? `First buy ${esc(buyDate)}` : 'Buy date unrecorded';

    let comparison = `${data.dataTier === 'SNAPSHOT_VERIFIED' ? 'Example' : 'Wallet'} <strong>${esc(shortAddr(wallet))}</strong> avg cost <strong class="mono">${esc(formatPriceCompact(pos.avgBuyUsd))}</strong>`;
    if (sellCeil > 0) {
      const diffPct = ((pos.avgBuyUsd - sellCeil) / sellCeil) * 100;
      if (diffPct >= -5) {
        comparison += ` — <strong>${Math.abs(diffPct).toFixed(1)}% ${diffPct >= 0 ? 'above' : 'near'}</strong> ${winnerCohort} (${esc(formatPriceCompact(sellCeil))}).`;
      } else {
        comparison += ` — <strong>${Math.abs(diffPct).toFixed(1)}% below</strong> ${winnerCohort} (${esc(formatPriceCompact(sellCeil))}).`;
      }
    } else if (currentPrice > 0) {
      const spotDiffPct = ((pos.avgBuyUsd - currentPrice) / currentPrice) * 100;
      comparison += ` (${Math.abs(spotDiffPct).toFixed(1)}% ${spotDiffPct >= 0 ? 'above' : 'below'} current spot).`;
    }

    return {
      data,
      overlay: {
        wallet,
        avgBuyUsd: pos.avgBuyUsd,
        firstBuyDate: buyDate,
        realizedUsd: pos.realizedUsd,
        unrealizedUsd: pos.unrealizedUsd,
        bandShortName: 'AVG COST',
      },
      summaryHtml:
        `<span>${comparison} Realized: <strong class="mono">${esc(fmtUsd(pos.realizedUsd))}</strong> · Unrealized: <strong class="mono">${esc(fmtUsd(pos.unrealizedUsd))}</strong> · ${dateNote}</span>`,
    };
  }

  const extraNote = [
    solBal ? `Live RPC Balance: <strong class="mono">${esc(solBal)}</strong>` : null,
    data?.recentTxCount != null ? `Recent Txs: <strong class="mono">${esc(data.recentTxCount)}</strong>` : null,
    data?.tierNote ? esc(data.tierNote) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return {
    data,
    overlay: null,
    summaryHtml:
      `<span>No recorded ${esc(sym)} swap cost basis found for <strong class="mono">${esc(shortAddr(wallet))}</strong>. ${extraNote || 'Open Full Paystub to inspect cross-token history.'}</span>`,
  };
}

/**
 * Renders the Full Personal Wallet Paystub view (/w/:wallet) into containerEl.
 */
export async function renderWalletPaystubView({
  containerEl,
  wallet,
  onBackToDossier,
  onInspectMint,
  onPlotMint,
  onUpdateSlot,
  isCurrent = () => true,
}) {
  if (!containerEl) return;
  containerEl.innerHTML =
    '<div class="exhibit-plate"><h2 class="exhibit-title-sm">Solana wallet paystub</h2><p class="empty-note">Checking wallet activity and balance...</p></div>';

  const res = await fetch(`/api/wallet/${encodeURIComponent(wallet)}`, { signal: AbortSignal.timeout(16000) });
  if (!isCurrent()) return;
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Unable to audit wallet (${res.status})`);
  }

  if (!isCurrent()) return;
  const slot = data?.solanaSummary?.slot ?? data?.slot ?? null;
  if (typeof onUpdateSlot === 'function') {
    onUpdateSlot(slot);
  }

  const persona = derivePersona(data);
  const positions = extractPositions(data);
  const summary = data?.summary || {};
  const realized = Number(summary.realizedPnlUsd ?? data?.realizedUsd ?? data?.realizedPnlUsd ?? data?.totalRealizedUsd ?? 0);
  const unrealized = Number(summary.unrealizedPnlUsd ?? data?.unrealizedUsd ?? data?.unrealizedPnlUsd ?? data?.totalUnrealizedUsd ?? 0);
  const totalPnl = Number(summary.totalPnlUsd ?? data?.totalPnlUsd ?? realized + unrealized);
  const tokensTraded = Number(summary.tokensTraded ?? data?.tokensTraded ?? data?.tokenCount ?? positions.length);
  const winRateRaw = summary.winRate ?? data?.winRatePct ?? data?.winRate;
  const winRateStr =
    winRateRaw != null && Number.isFinite(Number(winRateRaw))
      ? `${(Number(winRateRaw) <= 1 && Number(winRateRaw) > 0 ? Number(winRateRaw) * 100 : Number(winRateRaw)).toFixed(0)}% win`
      : null;

  const solBal = data?.solBalance != null ? formatSolCompact(data.solBalance) : '—';
  const txCount = data?.recentTxCount != null ? `${Number(data.recentTxCount)}+ recent txs` : 'Mainnet RPC';
  const tier = String(data?.dataTier || 'PUBLIC_FALLBACK').toUpperCase();
  const tierLabel =
    tier === 'ANALYST'
      ? 'CoinGecko Analyst + Solana RPC'
      : tier === 'SNAPSHOT_VERIFIED'
        ? 'Sample dossier (keyless local)'
        : slot ? 'Solana RPC balance' : 'Balance unavailable';
  const tierClass =
    tier === 'ANALYST' ? 'is-analyst' : tier === 'SNAPSHOT_VERIFIED' ? 'is-sample' : '';

  const example = tier === 'SNAPSHOT_VERIFIED';
  const hasPnl = (tier === 'ANALYST' || example) &&
    (summary.realizedPnlUsd ?? data.realizedUsd ?? data.realizedPnlUsd ?? data.totalRealizedUsd) != null;
  if (!hasPnl) {
    containerEl.innerHTML = `<div class="wallet-back-bar">
      <button type="button" class="btn-secondary" id="btnWalletBack">Back to tokens</button>
      <span class="source-label">${esc(tierLabel)}</span></div>
      <section class="hero-lead">
        <h1 class="hero-headline">${esc(shortAddr(wallet))} — ${slot ? esc(solBal) : 'Balance unavailable'}</h1>
        <p class="hero-subhead">The public RPC reports balances and activity. Lifetime profit and cost basis are unavailable.</p>
        <p class="mono">${slot ? esc(txCount + ' | Slot #' + slot) : 'Retry when the RPC recovers.'}</p>
        <a class="btn-secondary modal-link-btn" target="_blank" rel="noopener noreferrer" href="https://solscan.io/account/${encodeURIComponent(wallet)}">Check on Solscan</a>
      </section>`;
    containerEl.querySelector('#btnWalletBack').addEventListener('click', () => onBackToDossier?.());
    return data;
  }
  const rowsHtml =
    positions.length > 0
      ? positions
          .slice(0, 20)
          .map((p) => {
            const realCls = p.realizedUsd >= 0 ? 'pnl-pos' : 'pnl-neg';
            const unCls = p.unrealizedUsd >= 0 ? 'pnl-pos' : 'pnl-neg';
            const hasMint = Boolean(p.mint);
            return `<tr>
              <td data-col="token">
                <strong>$${esc(p.symbol)}</strong>
                ${p.name ? `<span class="wallet-token-name">${esc(p.name)}</span>` : ''}
                ${p.mint ? `<div class="mono wallet-token-mint">${esc(shortAddr(p.mint))}</div>` : ''}
              </td>
              <td class="num mono" data-col="buy" data-label="Avg buy">${p.avgBuyUsd > 0 ? esc(formatPriceCompact(p.avgBuyUsd)) : '—'}</td>
              <td class="num mono" data-col="sell" data-label="Avg sell">${p.avgSellUsd > 0 ? esc(formatPriceCompact(p.avgSellUsd)) : '—'}</td>
              <td class="num mono ${realCls}" data-col="realized" data-label="Realized PnL">${esc(fmtUsd(p.realizedUsd))}</td>
              <td class="num mono ${unCls}" data-col="unrealized" data-label="Unrealized PnL">${esc(fmtUsd(p.unrealizedUsd))}</td>
              <td class="num" data-col="actions">
                ${
                  hasMint
                    ? `<div class="wallet-actions-cell">
                         <button type="button" class="btn-pedigree" data-inspect-mint="${esc(p.mint)}">Inspect Dossier</button>
                         <button type="button" class="btn-pedigree" data-plot-mint="${esc(p.mint)}">Plot Entry</button>
                       </div>`
                    : '—'
                }
              </td>
            </tr>`;
          })
          .join('')
      : `<tr><td colspan="6" data-col="empty" class="empty-note">
          ${esc(data?.tierNote || 'No cross-token realized PnL ledger returned for this wallet in the current data tier.')}
        </td></tr>`;

  containerEl.innerHTML = `
    <div class="wallet-back-bar">
      <button type="button" class="btn-secondary" id="btnWalletBack">Back to Token Dossier</button>
      <div class="wallet-back-actions">
        <span class="source-label ${tierClass}">${esc(tierLabel)}</span>
        <a ${example ? 'hidden' : ''} href="https://solscan.io/account/${encodeURIComponent(wallet)}" target="_blank" rel="noopener noreferrer" class="btn-secondary mono modal-link-btn">
          ${esc(shortAddr(wallet))} on Solscan
        </a>
      </div>
    </div>

    <section class="hero-lead">
      <div class="token-meta-row">
        <div class="token-identity">
          <span class="exhibit-title-sm">Personal wallet paystub</span>
          <span class="meta-sep" aria-hidden="true"></span>
          <span class="mono wallet-address-full">${esc(wallet)}</span>
        </div>
      </div>

      <div class="hero-grid">
        <div class="hero-headline-col">
          <h1 class="hero-headline">
            ${example ? 'Sample wallet' : 'Wallet ' + esc(shortAddr(wallet))} posted ${esc(fmtUsd(realized))} realized PnL across ${esc(tokensTraded)} Solana token${tokensTraded === 1 ? '' : 's'}.
          </h1>
          <p class="hero-subhead">
            ${esc(persona.summary || 'Lifetime realized vs. unrealized wallet paystub audited from CoinGecko PnL and live Solana RPC.')}
          </p>
        </div>

        <aside class="verdict-stamp-wrap">
          <div class="verdict-stamp tone-${esc(persona.tone || 'slate')} stamp-drop">
            <div class="verdict-stamp-label">${esc(persona.label)}</div>
            <div class="verdict-stamp-score mono">Net <strong>${esc(fmtUsd(totalPnl))}</strong></div>
          </div>
        </aside>
      </div>

      <div class="kpi-strip">
        <div class="kpi-cell">
          <div class="kpi-head"><span class="kpi-label">Lifetime realized PnL</span></div>
          <div class="kpi-value mono ${realized >= 0 ? 'tone-forest' : 'tone-crimson'}">${esc(fmtUsd(realized))}</div>
          <div class="kpi-caption">Closed USD profit or loss cashed out</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-head"><span class="kpi-label">Unrealized PnL</span></div>
          <div class="kpi-value mono ${unrealized >= 0 ? 'tone-amber' : 'tone-crimson'}">${esc(fmtUsd(unrealized))}</div>
          <div class="kpi-caption">Open mark-to-market exposure</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-head"><span class="kpi-label">Tokens audited</span></div>
          <div class="kpi-value mono">${esc(tokensTraded)}${winRateStr ? ` <span class="wallet-winrate">(${esc(winRateStr)})</span>` : ''}</div>
          <div class="kpi-caption">Cross-token Solana trading footprint</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-head"><span class="kpi-label">${example ? 'Sample history' : 'Solana RPC balance'}</span></div>
          <div class="kpi-value mono">${example ? 'Sample' : esc(solBal)}</div>
          <div class="kpi-caption">${example ? 'Keyless local sample' : esc(txCount)}${!example && slot ? ` | Slot #${esc(slot)}` : ''}</div>
        </div>
      </div>
    </section>

    <article class="exhibit-plate">
      <div class="exhibit-header compact">
        <h2 class="exhibit-title">Token-by-Token Paystub Breakdown</h2>
        <span class="mono cap-hover-readout">${esc(fmtUsdPlain(summary.boughtUsd || data?.boughtUsd))} bought / ${esc(fmtUsdPlain(summary.soldUsd || data?.soldUsd))} sold</span>
      </div>
      <div class="wallet-table-wrap">
        <table class="wallet-table">
          <thead>
            <tr>
              <th>Token</th>
              <th class="num">Avg buy</th>
              <th class="num">Avg sell</th>
              <th class="num">Realized PnL</th>
              <th class="num">Unrealized PnL</th>
              <th class="num">Forensic action</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    </article>
  `;

  containerEl.querySelector('#btnWalletBack')?.addEventListener('click', () => {
    if (typeof onBackToDossier === 'function') onBackToDossier();
  });

  containerEl.querySelectorAll('[data-inspect-mint]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.getAttribute('data-inspect-mint');
      if (m && typeof onInspectMint === 'function') onInspectMint(m);
    });
  });

  containerEl.querySelectorAll('[data-plot-mint]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.getAttribute('data-plot-mint');
      if (m && typeof onPlotMint === 'function') onPlotMint(m, wallet);
    });
  });

  return data;
}
