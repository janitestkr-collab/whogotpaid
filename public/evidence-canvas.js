import { describeHolderDirection, priceDirection, trendSummary } from './directions.js';
/**
 * WhoGotPaid — 2× Retina HTML5 <canvas> 1200×630 Evidence Card PNG Generator
 * Renders at 2400×1260 backing store, exports exact 1200×630 PNG (typically 45–95KB <= 120KB).
 * Zero server CPU · Mandatory >=13px "Data provided by CoinGecko" attribution.
 */

import { formatPriceCompact, formatCountCompact } from './canyon-chart.js';

const OUT_W = 1200;
const OUT_H = 630;
const SCALE = 2;

function toPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.abs(n) <= 1.0001 ? n * 100 : n;
}

function formatSignedPct(v, decimals = 1) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const threshold = 0.5 / 10 ** decimals;
  const norm = Math.abs(n) < threshold ? 0 : n;
  if (norm === 0) return `${(0).toFixed(decimals)}%`;
  return `${norm > 0 ? '+' : ''}${norm.toFixed(decimals)}%`;
}

function formatUsdCompact(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function wrapTextLines(ctx, text, maxWidth, maxLines) {
  const clean = String(text || '')
    .replace(/\[\d+\]/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return { lines: [], truncated: false };
  const words = clean.split(' ');
  const lines = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
      } else {
        lines.push(word);
        current = '';
        continue;
      }
      if (lines.length === maxLines) {
        // Overflowed maxLines — gracefully trim last line on word boundary with ellipsis
        let lastWords = lines.pop().split(' ');
        while (lastWords.length > 1 && ctx.measureText(`${lastWords.join(' ')}…`).width > maxWidth) {
          lastWords.pop();
        }
        let lastLine = lastWords.join(' ');
        while (lastLine.length > 4 && ctx.measureText(`${lastLine}…`).width > maxWidth) {
          lastLine = lastLine.slice(0, -1).trimEnd();
        }
        lines.push(`${lastLine}…`);
        return { lines, truncated: true };
      }
      current = word;
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let lastWords = kept[maxLines - 1].split(' ');
    while (lastWords.length > 1 && ctx.measureText(`${lastWords.join(' ')}…`).width > maxWidth) {
      lastWords.pop();
    }
    kept[maxLines - 1] = `${lastWords.join(' ')}…`;
    return { lines: kept, truncated: true };
  }
  return { lines, truncated: false };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawMiniCanyon(ctx, x, y, w, h, dossier) {
  // Chart plate
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#DDD6C9';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

  // Header + compact right-aligned series legend
  ctx.fillStyle = '#5C5852';
  ctx.font = '600 12px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText('EXHIBIT A · THE EXTRACTION CANYON', x + 16, y + 24);

  // Right-aligned inline legend: — Price  ■ Holders
  const legRight = x + w - 16;
  ctx.font = '500 12px "Plus Jakarta Sans", system-ui, sans-serif';
  const holdersLbl = 'Holders';
  const holdersW = ctx.measureText(holdersLbl).width;
  ctx.fillStyle = '#5C5852';
  ctx.fillText(holdersLbl, legRight - holdersW, y + 24);
  ctx.fillStyle = 'rgba(100, 116, 139, 0.36)';
  ctx.fillRect(legRight - holdersW - 14, y + 16, 10, 9);

  const priceLbl = 'Price';
  const priceW = ctx.measureText(priceLbl).width;
  const priceTextX = legRight - holdersW - 26 - priceW;
  ctx.fillStyle = '#141413';
  ctx.fillText(priceLbl, priceTextX, y + 24);
  ctx.strokeStyle = '#141413';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(priceTextX - 15, y + 20.5);
  ctx.lineTo(priceTextX - 4, y + 20.5);
  ctx.stroke();

  ctx.strokeStyle = '#ECE6DC';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + 16, y + 34);
  ctx.lineTo(x + w - 16, y + 34);
  ctx.stroke();

  const gx = x + 18;
  const gy = y + 52;
  const gw = w - 36;
  const gh = h - 84;

  // Gridlines
  ctx.strokeStyle = '#F2ECE3';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const ly = gy + (gh * i) / 3;
    ctx.beginPath();
    ctx.moveTo(gx, ly);
    ctx.lineTo(gx + gw, ly);
    ctx.stroke();
  }

  const rawPoints = Array.isArray(dossier?.series?.canyon) ? dossier.series.canyon : [];
  const points = rawPoints
    .map((p) => ({
      date: p.date || '',
      priceUsd: Number(p.priceUsd ?? p.close ?? 0),
      holderCount: p.holderCount != null && Number.isFinite(Number(p.holderCount)) ? Number(p.holderCount) : null,
      isInactivePool: Boolean(p.isInactivePool),
    }))
    .filter((p) => Number.isFinite(p.priceUsd) && p.priceUsd > 0);

  if (points.length < 2) {
    ctx.fillStyle = '#5C5852';
    ctx.font = '500 13px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText('Chart history unavailable', gx + 20, gy + gh / 2);
    return;
  }

  const bands = dossier?.series?.bands || {};
  const sell = Number(bands.winnerAvgSellUsd ?? dossier?.metrics?.winnerAvgSellUsd ?? 0);
  const buy = Number(bands.winnerAvgBuyUsd ?? dossier?.metrics?.winnerAvgBuyUsd ?? 0);
  const cost = Number(bands.top40AvgCostUsd ?? dossier?.metrics?.top40AvgCostUsd ?? 0);

  const pVals = points.map((p) => p.priceUsd);
  const pMinRaw = Math.min(...pVals);
  const pMaxRaw = Math.max(...pVals);
  const dom = [...pVals];
  for (const b of [sell, buy, cost]) {
    if (b > 0 && b <= pMaxRaw * 3 && b >= pMinRaw * 0.15) dom.push(b);
  }
  let minP = Math.min(...dom);
  let maxP = Math.max(...dom);
  if (Math.abs(maxP - minP) < 1e-12) {
    minP *= 0.85;
    maxP *= 1.15;
  } else {
    const pad = (maxP - minP) * 0.1;
    minP = Math.max(0, minP - pad);
    maxP += pad;
  }

  const spotPrice = points[points.length - 1]?.priceUsd || Number(dossier?.token?.priceUsd || 0);
  const allBands = [];
  if (sell > 0) allBands.push({ val: sell, color: '#C42B2B', bg: '#FCEAEA', label: 'SELL CEIL', dashed: false });
  if (cost > 0) allBands.push({ val: cost, color: '#93500A', bg: '#FDF3E7', label: 'DEX COST', dashed: true });
  if (buy > 0) allBands.push({ val: buy, color: '#1B6E4B', bg: '#E8F5EE', label: 'BUY FLOOR', dashed: false });

  const aboveBands = allBands.filter((b) => b.val > maxP).sort((a, b) => b.val - a.val);
  const inScaleBands = allBands.filter((b) => b.val >= minP && b.val <= maxP);

  const plotGy = aboveBands.length > 0 ? gy + 26 : gy;
  const plotGh = aboveBands.length > 0 ? gh - 26 : gh;

  const xAt = (i) => gx + (gw * i) / (points.length - 1);
  const yP = (v) => {
    const c = Math.max(minP, Math.min(maxP, v));
    return plotGy + plotGh - ((c - minP) / Math.max(1e-12, maxP - minP)) * plotGh;
  };

  // Holder wave background
  const holders = points.filter((p) => p.holderCount != null && p.holderCount > 0);
  if (holders.length >= 2) {
    const hVals = holders.map((p) => p.holderCount);
    const minH = Math.min(...hVals) * 0.88;
    const maxH = Math.max(...hVals) * 1.05;
    const yH = (v) => plotGy + plotGh - ((v - minH) / Math.max(1, maxH - minH)) * plotGh;

    ctx.beginPath();
    let started = false;
    let lastX = gx;
    points.forEach((pt, idx) => {
      if (pt.holderCount == null || pt.holderCount <= 0) return;
      const px = xAt(idx);
      const py = yH(pt.holderCount);
      if (!started) {
        ctx.moveTo(px, plotGy + plotGh);
        ctx.lineTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
      lastX = px;
    });
    if (started) {
      ctx.lineTo(lastX, plotGy + plotGh);
      ctx.closePath();
      ctx.fillStyle = 'rgba(100, 116, 139, 0.16)';
      ctx.fill();
    }
  }

  // Off-scale top strip if any band exceeds maxP (never draw stacked clamped lines at ceiling)
  if (aboveBands.length > 0) {
    ctx.fillStyle = '#F7F2E8';
    ctx.fillRect(gx, gy - 8, gw, 22);
    ctx.strokeStyle = '#DDD6C9';
    ctx.lineWidth = 1;
    ctx.strokeRect(gx + 0.5, gy - 7.5, gw - 1, 21);

    ctx.font = '700 12px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = '#5C5852';
    ctx.fillText('↑ OFF-SCALE', gx + 6, gy + 6.5);

    let pxCursor = gx + 96;
    for (const b of aboveBands) {
      const mult = spotPrice > 0 ? b.val / spotPrice : 0;
      const multTag = mult >= 1.5 ? ` (${mult >= 10 ? Math.round(mult) : mult.toFixed(1)}×)` : '';
      const txt = `↑ ${b.label} ${formatPriceCompact(b.val)}${multTag}`;
      const tw = ctx.measureText(txt).width + 10;
      if (pxCursor + tw <= gx + gw - 4) {
        ctx.fillStyle = b.bg;
        ctx.fillRect(pxCursor, gy - 5, tw, 16);
        ctx.strokeStyle = b.color;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(pxCursor, gy - 5, tw, 16);
        ctx.fillStyle = b.color;
        ctx.fillText(txt, pxCursor + 5, gy + 6.5);
        pxCursor += tw + 6;
      }
    }

    // Subtle dashed ceiling break line at plotGy
    ctx.save();
    ctx.strokeStyle = '#93500A';
    ctx.lineWidth = 1.1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(gx, plotGy);
    ctx.lineTo(gx + gw, plotGy);
    ctx.stroke();
    ctx.restore();
  }

  // Reference bands with vertical collision resolution (two-pass: all lines first, all opaque pills last!)
  const bandDefs = inScaleBands.map((b) => ({ ...b, rawY: yP(b.val) }));

  bandDefs.sort((a, b) => a.rawY - b.rawY);
  const minPillY = plotGy + 4;
  const maxPillY = plotGy + plotGh - 20;
  const minGap = 20;
  for (const b of bandDefs) {
    b.pillY = Math.max(minPillY, Math.min(maxPillY, b.rawY - 18));
  }
  for (let pass = 0; pass < 5; pass++) {
    for (let i = 1; i < bandDefs.length; i++) {
      if (bandDefs[i].pillY - bandDefs[i - 1].pillY < minGap) {
        const mid = (bandDefs[i].pillY + bandDefs[i - 1].pillY) / 2;
        bandDefs[i - 1].pillY = Math.max(minPillY, mid - minGap / 2);
        bandDefs[i].pillY = Math.min(maxPillY, mid + minGap / 2);
      }
    }
    for (let i = bandDefs.length - 2; i >= 0; i--) {
      if (bandDefs[i + 1].pillY - bandDefs[i].pillY < minGap) {
        bandDefs[i].pillY = Math.max(minPillY, bandDefs[i + 1].pillY - minGap);
      }
    }
  }

  // Pass 1: Draw ALL horizontal dashed/solid band lines first
  for (const b of bandDefs) {
    ctx.save();
    ctx.strokeStyle = b.color;
    ctx.lineWidth = 1.6;
    if (b.dashed) ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(gx, b.rawY);
    ctx.lineTo(gx + gw, b.rawY);
    ctx.stroke();
    ctx.restore();
  }

  // Pass 2: Price curve & terminal dot
  ctx.beginPath();
  points.forEach((pt, idx) => {
    const px = xAt(idx);
    const py = yP(pt.priceUsd);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.strokeStyle = '#141413';
  ctx.lineWidth = 2.6;
  ctx.lineJoin = 'round';
  ctx.stroke();

  const last = points[points.length - 1];
  ctx.beginPath();
  ctx.arc(xAt(points.length - 1), yP(last.priceUsd), 4.5, 0, Math.PI * 2);
  ctx.fillStyle = '#141413';
  ctx.fill();
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Pass 3: Draw ALL opaque pill badges last so lines never cross through pills
  for (const b of bandDefs) {
    const text = `${b.label} ${formatPriceCompact(b.val)}`;
    ctx.font = '700 12px "JetBrains Mono", ui-monospace, monospace';
    const tw = ctx.measureText(text).width + 12;
    const bx = gx + gw - tw - 2;
    ctx.fillStyle = '#FBF8F3';
    ctx.fillRect(bx, b.pillY, tw, 16);
    ctx.strokeStyle = b.color;
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, b.pillY, tw, 16);
    ctx.fillStyle = b.color;
    ctx.fillText(text, bx + 6, b.pillY + 11.5);
  }

  // X-axis endpoints
  ctx.fillStyle = '#5C5852';
  ctx.font = '500 12px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText(points[0].date || '', gx, y + h - 11);
  const endDate = last.date || '';
  const endW = ctx.measureText(endDate).width;
  ctx.fillText(endDate, gx + gw - endW, y + h - 11);
}

/**
 * Pure helper computing dynamic wallet counts, consistent holder-direction subhead,
 * and KPI card text so headline, dossier summary, and exported 1200x630 PNG stay 100% aligned.
 */
export function buildEvidenceCardModel(dossier) {
  const example = dossier?.dataTier === 'SNAPSHOT_VERIFIED';
  const verdict = dossier?.verdict || {};
  const m = dossier?.metrics || {};
  const corPct = toPct(m.cor);
  const hmoPct = toPct(m.hmo);
  const uwsPct = toPct(m.uws);
  const holderDelta = m.holderGrowthPct ?? NaN;
  const priceDelta = m.priceReturnPct ?? NaN;
  const shortHistory = Array.isArray(dossier?.flags) && dossier.flags.includes('SHORT_HISTORY');

  const explicitWinners = Number(m.positiveWinnerCount);
  const fallbackWinners = (Array.isArray(dossier?.paystub?.topWinners) ? dossier.paystub.topWinners : [])
    .filter((w) => !w.isBot && Number(w.realizedUsd) > 0).length;
  const winnerCount = Number.isFinite(explicitWinners) && explicitWinners >= 0
    ? Math.round(explicitWinners)
    : fallbackWinners;

  const auditedWhales = Math.max(
    0,
    Math.round(
      Number(
        m.auditedDexWhales ??
        dossier?.paystub?.capTableMeta?.auditedDexWhales ??
        dossier?.paystub?.capTable?.length ??
        0
      )
    )
  );

  const holderDirection = describeHolderDirection(holderDelta, { shortHistory }).state;
  const subhead = example
    ? 'These wallet histories illustrate the calculation. They do not describe actual investor returns.'
    : trendSummary(m, shortHistory);

  const walletNoun = winnerCount === 1 ? 'wallet' : 'wallets';
  const whaleNoun = auditedWhales === 1 ? 'whale' : 'whales';

  const fourthKpi =
    holderDirection === 'flat' || holderDirection === 'unknown'
      ? {
          label: '30D PRICE / UWS',
          val: `${formatSignedPct(priceDelta, 1)} | ${uwsPct != null ? `${uwsPct.toFixed(0)}% UWS` : '—'}`,
          sub: holderDirection === 'flat' ? 'Holders held flat | below cost' : 'Short history | below cost',
          color: priceDelta < 0 ? '#C42B2B' : '#1B6E4B',
          fontSize: 20,
        }
      : holderDirection === 'fell'
        ? {
            label: '30D HOLDER Δ / UWS',
            val: `${formatSignedPct(holderDelta, 1)} | ${uwsPct != null ? `${uwsPct.toFixed(0)}% UWS` : '—'}`,
            sub: 'Holders fell | below cost',
            color: '#C42B2B',
            fontSize: 20,
          }
        : {
            label: '30D HOLDER Δ / UWS',
            val: `${formatSignedPct(holderDelta, 1)} | ${uwsPct != null ? `${uwsPct.toFixed(0)}% UWS` : '—'}`,
            sub: 'Holders rose | below cost',
            color: '#1B6E4B',
            fontSize: 20,
          };

  const kpis = [
    {
      label: 'CASH-OUT RATIO (COR)',
      val: corPct != null ? `${corPct.toFixed(1)}%` : '—',
      sub: winnerCount > 0 ? `${winnerCount} profitable ${walletNoun} exited` : 'Audited winners exited',
      color: '#C42B2B',
      fontSize: 24,
    },
    {
      label: 'HOUSE-MONEY OVERHANG',
      val: hmoPct != null ? `${hmoPct.toFixed(1)}%` : '—',
      sub: auditedWhales > 0 ? `${auditedWhales} audited DEX ${whaleNoun}` : 'Audited DEX cost covered',
      color: '#93500A',
      fontSize: 24,
    },
    {
      label: winnerCount > 0 ? `REALIZED PROFIT (${winnerCount} WALLETS)` : 'REALIZED PROFIT',
      val: formatUsdCompact(m.top20RealizedUsd),
      sub: winnerCount > 0 ? `${winnerCount} non-bot ${walletNoun} cashed out` : 'Non-bot winners cashed out',
      color: '#000000',
      fontSize: 24,
    },
    fourthKpi,
  ];

  return {
    subhead,
    holderDirection,
    priceDirection: priceDirection(priceDelta),
    winnerCount,
    auditedWhales,
    kpis,
  };
}

/**
 * Generates a 1200×630 PNG Evidence Card from a canonical Dossier object.
 */
export async function renderEvidenceCardPng(dossier, options = {}) {
  if (dossier?.scoreAvailable === false) throw Error('No wallet score is available for this report.');
  const example = dossier?.dataTier === 'SNAPSHOT_VERIFIED';
  if (document.fonts && document.fonts.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed with fallback system fonts if font readiness rejects
    }
  }

  // 2x Retina backing canvas for crisp antialiasing
  const hiCanvas = document.createElement('canvas');
  hiCanvas.width = OUT_W * SCALE;
  hiCanvas.height = OUT_H * SCALE;
  const ctx = hiCanvas.getContext('2d');
  ctx.scale(SCALE, SCALE);

  const verdict = dossier?.verdict || {};
  const accentColor = verdict.color || '#C42B2B';
  const stampBg = verdict.bg || '#FCEAEA';
  const stampBorder = verdict.border || '#E8B3B3';

  // 1. Newsprint paper fill (Wired broadsheet #FAF9F6)
  ctx.fillStyle = '#FAF9F6';
  ctx.fillRect(0, 0, OUT_W, OUT_H);

  // 2. Top 6px verdict accent bar
  ctx.fillStyle = accentColor;
  ctx.fillRect(0, 0, OUT_W, 6);

  // 3. Masthead Header
  ctx.fillStyle = '#000000';
  ctx.font = '700 22px "Newsreader", Georgia, serif';
  ctx.fillText('WHOGOTPAID', 44, 48);

  ctx.fillStyle = '#555555';
  ctx.font = '600 12px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText(example ? 'SAMPLE DOSSIER (KEYLESS LOCAL)' : 'COINGECKO ANALYST FORENSICS', 240, 46);

  // Token identity line
  const sym = dossier?.token?.symbol ? `$${dossier.token.symbol}` : 'SOLANA TOKEN';
  const priceStr = formatPriceCompact(dossier?.token?.priceUsd);
  const fdvStr = dossier?.token?.fdvUsd ? `FDV ${formatUsdCompact(dossier.token.fdvUsd)}` : '';
  const metaLine = [sym, example ? 'Sample snapshot ' + String(dossier.fetchedAtUtc).slice(0, 10) : priceStr, example ? '' : fdvStr].filter(Boolean).join('  |  ');
  ctx.fillStyle = '#000000';
  ctx.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText(metaLine, 44, 76);

  // Header bottom rule
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(44, 90);
  ctx.lineTo(OUT_W - 44, 90);
  ctx.stroke();

  // 4. Rotated -2deg Verdict Stamp (top right)
  ctx.save();
  ctx.translate(1018, 52);
  ctx.rotate((-2 * Math.PI) / 180);
  drawRoundedRect(ctx, -134, -30, 268, 60, 4);
  ctx.fillStyle = stampBg;
  ctx.fill();
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2.2;
  ctx.stroke();
  ctx.strokeStyle = stampBorder;
  ctx.lineWidth = 1;
  ctx.strokeRect(-129, -25, 258, 50);

  ctx.fillStyle = accentColor;
  ctx.textAlign = 'center';
  ctx.font = '800 14.5px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(String(verdict.label || 'FORENSIC AUDIT').toUpperCase(), 0, -4);
  ctx.font = '700 12px "JetBrains Mono", ui-monospace, monospace';
  const hdsVal = Math.round(Number(verdict.hds ?? dossier?.metrics?.hds ?? 0));
  ctx.fillText(`HDS ${hdsVal}/100  ·  WHOGOTPAID SCORE`, 0, 17);
  ctx.restore();
  ctx.textAlign = 'left';

  // 5. Left Column: Declarative Serif Headline (auto-fit font so full sentence renders cleanly without mid-word truncation)
  const leftW = 556;
  const headlineText =
    dossier?.headline?.text ||
    `${sym} wallet costs and realized profits.`;
  ctx.fillStyle = '#141413';
  let chosenSize = 27;
  let lineStep = 34;
  let wrapped = { lines: [], truncated: true };
  for (const [sz, step, maxL] of [
    [28, 35, 3],
    [25, 31, 4],
    [23, 28, 4],
  ]) {
    ctx.font = `600 ${sz}px "Newsreader", Georgia, serif`;
    const attempt = wrapTextLines(ctx, headlineText, leftW, maxL);
    chosenSize = sz;
    lineStep = step;
    wrapped = attempt;
    if (!attempt.truncated) break;
  }
  ctx.font = `600 ${chosenSize}px "Newsreader", Georgia, serif`;
  const lines = wrapped.lines;
  const headStartY = 136;
  lines.forEach((line, idx) => {
    ctx.fillText(line, 44, headStartY + idx * lineStep);
  });

  // Subhead & 4 Crisp KPI Cells (2x2 grid) from unified evidence card model
  const cardModel = buildEvidenceCardModel(dossier);
  const subhead = cardModel.subhead;
  ctx.fillStyle = '#5C5852';
  ctx.font = '500 13.5px "Plus Jakarta Sans", system-ui, sans-serif';
  const subWrapped = wrapTextLines(ctx, subhead, leftW, 2);
  const subY = Math.min(292, headStartY + lines.length * lineStep + 6);
  subWrapped.lines.forEach((sl, idx) => {
    ctx.fillText(sl, 44, subY + idx * 19);
  });

  // 6. Left Column: 4 Crisp KPI Cells (2x2 grid)
  const kpis = cardModel.kpis;

  const kpiStartY = 336;
  kpis.forEach((k, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const kx = 44 + col * 284;
    const ky = kpiStartY + row * 102;
    const kw = 270;
    const kh = 88;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(kx, ky, kw, kh);
    ctx.strokeStyle = '#DDD6C9';
    ctx.lineWidth = 1;
    ctx.strokeRect(kx + 0.5, ky + 0.5, kw - 1, kh - 1);

    ctx.fillStyle = k.color;
    ctx.fillRect(kx, ky, 4, kh);

    ctx.fillStyle = '#5C5852';
    ctx.font = '600 12px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(k.label, kx + 14, ky + 21);

    ctx.fillStyle = k.color;
    ctx.font = `700 ${k.fontSize || 24}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.fillText(k.val, kx + 14, ky + 53);

    ctx.fillStyle = '#5C5852';
    ctx.font = '500 12px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(k.sub, kx + 14, ky + 74);
  });

  // 7. Right Column: 2D Vector Mini Extraction Canyon
  drawMiniCanyon(ctx, 632, 112, 524, 414, dossier);

  // 8. Bottom Hairline Footer (mandatory >=13px "Data provided by CoinGecko")
  ctx.strokeStyle = '#DDD6C9';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(44, 554);
  ctx.lineTo(OUT_W - 44, 554);
  ctx.stroke();

  const permalinkHost = options.permalinkDisplay || 'whogotpaid.quiet-ledger-27a12e8884b5.workers.dev';
  const slotStr = dossier?.solanaAudit?.slot ? `Slot #${dossier.solanaAudit.slot}` : 'Solana Mainnet';
  const shaShort = dossier?.digestSha256 ? `sha256:${String(dossier.digestSha256).slice(0, 12)}` : '';

  ctx.fillStyle = '#5C5852';
  ctx.font = '500 12px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText([permalinkHost, slotStr, shaShort].filter(Boolean).join('  ·  '), 44, 582);

  // Mandatory >=12px (13.5px bold) CoinGecko Attribution
  const attrText = 'Data provided by CoinGecko';
  ctx.fillStyle = '#141413';
  ctx.font = '700 13.5px "Plus Jakarta Sans", system-ui, sans-serif';
  const attrW = ctx.measureText(attrText).width;
  ctx.fillText(attrText, OUT_W - 44 - attrW, 582);

  // Custom metric disclaimer line
  ctx.fillStyle = '#5C5852';
  ctx.font = '400 12px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(
    example ? 'Illustrative wallet history and price chart. Scores calculated by WhoGotPaid.' : 'Wallet metrics and verdicts calculated by WhoGotPaid.',
    44,
    608
  );

  // Downscale 2x Retina backing store cleanly to exact 1200x630 output canvas
  const outCanvas = document.createElement('canvas');
  outCanvas.width = OUT_W;
  outCanvas.height = OUT_H;
  const outCtx = outCanvas.getContext('2d');
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(hiCanvas, 0, 0, OUT_W, OUT_H);

  const blob = await new Promise((resolve, reject) => {
    outCanvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Canvas PNG export failed'))),
      'image/png'
    );
  });

  const dataUrl = outCanvas.toDataURL('image/png');
  const base64 = dataUrl.split(',')[1] || '';

  return {
    blob,
    dataUrl,
    base64,
    bytes: blob.size,
    width: OUT_W,
    height: OUT_H,
  };
}

export async function copyPngToClipboard(blob) {
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
    return false;
  }
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}

export function downloadPngBlob(blob, filename = 'whogotpaid-evidence.png') {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
