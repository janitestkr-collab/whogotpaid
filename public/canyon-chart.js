/**
 * WhoGotPaid — Exhibit A: "The Extraction Canyon"
 * Responsive SVG (viewBox="0 0 920 340") combining:
 * - Translucent retail holder count wave (right Y-axis)
 * - Continuous price curve with dashed pre-migration inactive-pool segments (left Y-axis)
 * - 3 forensic horizontal reference bands with collision-resolved right-aligned pills
 * - PumpSwap / Meteora liquidity event pins & verified-date or horizontal avg-cost overlay
 * - 450ms Ink-Draw reveal + 200ms synchronized inline crosshair readout
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  if (text !== null) node.textContent = String(text);
  return node;
}

export function formatPriceCompact(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '$0';
  if (n >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  if (n >= 10) return `$${n.toFixed(2)}`;
  if (n >= 1) return `$${n.toFixed(3)}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  if (n >= 0.00001) return `$${n.toFixed(6)}`;
  if (n >= 0.0000001) return `$${n.toFixed(8).replace(/0+$/, '')}`;
  if (n >= 1e-10) return `$${n.toFixed(10).replace(/0+$/, '')}`;
  return '<$0.0000000001';
}

export function formatAxisPrice(v, maxDomain) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '$0';
  const ref = Number.isFinite(maxDomain) && maxDomain > 0 ? maxDomain : n;
  if (ref >= 1000) return `$${Math.round(n).toLocaleString('en-US')}`;
  if (ref >= 0.5) return `$${n.toFixed(2)}`;
  if (ref >= 0.05) return `$${n.toFixed(3)}`;
  if (ref >= 0.005) return `$${n.toFixed(4)}`;
  if (ref >= 0.00001) return `$${n.toFixed(6)}`;
  if (ref >= 0.0000001) return `$${n.toFixed(8).replace(/0+$/, '')}`;
  return `$${n.toFixed(10).replace(/0+$/, '')}`;
}

export function formatCountCompact(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return Math.round(n).toLocaleString('en-US');
}

function formatShortDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr).slice(5, 10);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function verifiedBuyDate(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(raw)
      || !Number.isFinite(Date.parse(raw))) return null;
  const key = raw.slice(0, 10);
  const [year, month, day] = key.split('-').map(Number);
  const d = new Date(key + 'T00:00:00Z');
  return d.getUTCFullYear() === year && d.getUTCMonth() + 1 === month && d.getUTCDate() === day
    ? key : null;
}

/**
 * Pure helper determining whether a wallet overlay renders as a horizontal
 * average-cost line (no fabricated date) or a dated entry pin (verified firstBuyDate only).
 */
export function resolveWalletOverlayPlot(walletOverlay, points = []) {
  const avgBuyUsd = Number(walletOverlay?.avgBuyUsd || 0);
  if (!Number.isFinite(avgBuyUsd) || avgBuyUsd <= 0) {
    return {
      active: false,
      mode: 'none',
      hasVerifiedDate: false,
      verifiedDate: null,
      datedPinIndex: null,
      bandShortName: null,
      bandLabel: null,
      pinTag: null,
    };
  }

  const verifiedDate = verifiedBuyDate(walletOverlay?.firstBuyDate);

  let datedPinIndex = null;
  if (verifiedDate && Array.isArray(points) && points.length > 0) {
    const firstDate = points[0]?.date || '';
    const lastDate = points[points.length - 1]?.date || '';
    if (firstDate && lastDate && verifiedDate >= firstDate && verifiedDate <= lastDate) {
      const exactIdx = points.findIndex((p) => p.date >= verifiedDate);
      if (exactIdx >= 0) datedPinIndex = exactIdx;
    }
  }

  const hasDatedPin = datedPinIndex !== null;
  const bandShortName = walletOverlay?.bandShortName || 'AVG COST';
  const bandLabel = `${bandShortName} ${formatPriceCompact(avgBuyUsd)}`;
  const pinTag = hasDatedPin
    ? walletOverlay?.pinTag || `VERIFIED BUY ${formatShortDate(verifiedDate)}`
    : null;

  return {
    active: true,
    mode: hasDatedPin ? 'dated-pin' : 'horizontal-avg-cost',
    hasVerifiedDate: Boolean(verifiedDate),
    verifiedDate,
    datedPinIndex,
    bandShortName,
    bandLabel,
    pinTag,
  };
}

/**
 * Resolves vertical overlap among right-side band label pills.
 */
function resolveLabelCollisions(items, minY, maxY, minGap = 24) {
  const sorted = [...items].sort((a, b) => a.rawY - b.rawY);
  sorted.forEach((it) => {
    it.labelY = Math.max(minY, Math.min(maxY, it.rawY));
  });
  for (let pass = 0; pass < 6; pass++) {
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      if (curr.labelY - prev.labelY < minGap) {
        const mid = (prev.labelY + curr.labelY) / 2;
        prev.labelY = mid - minGap / 2;
        curr.labelY = mid + minGap / 2;
      }
    }
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].labelY < minY) {
        const shift = minY - sorted[i].labelY;
        sorted[i].labelY = minY;
        for (let j = i + 1; j < sorted.length; j++) {
          sorted[j].labelY = Math.max(sorted[j].labelY, sorted[j - 1].labelY + minGap);
        }
      }
    }
    for (let i = sorted.length - 1; i >= 0; i--) {
      if (sorted[i].labelY > maxY) {
        sorted[i].labelY = maxY;
        for (let j = i - 1; j >= 0; j--) {
          sorted[j].labelY = Math.min(sorted[j].labelY, sorted[j + 1].labelY - minGap);
        }
      }
    }
  }
  return sorted;
}

/**
 * Renders the Extraction Canyon SVG into containerEl and wires synchronized crosshair readout.
 */
export function renderExtractionCanyon({
  containerEl,
  readoutEl,
  dossier,
  walletOverlay = null,
}) {
  if (!containerEl) return;
  containerEl.innerHTML = '';

  const W = 920;
  const padL = 82;
  const padR = 224; // Dedicated non-overlapping band-pill + right axis gutter
  const plotW = W - padL - padR;

  const rawPoints = Array.isArray(dossier?.series?.canyon) ? dossier.series.canyon : [];
  const points = rawPoints
    .map((p, idx) => ({
      idx,
      date: p.date || (p.timestamp ? new Date(p.timestamp * 1000).toISOString().slice(0, 10) : `D${idx + 1}`),
      timestamp: Number(p.timestamp || 0),
      priceUsd: Number(p.priceUsd ?? p.close ?? p.price ?? 0),
      holderCount: p.holderCount != null && Number.isFinite(Number(p.holderCount)) ? Number(p.holderCount) : null,
      isInactivePool: Boolean(p.isInactivePool),
      liquidityEvent: p.liquidityEvent || null,
    }))
    .filter((p) => Number.isFinite(p.priceUsd) && p.priceUsd > 0);

  if (points.length === 0) {
    const fallbackPrice = Number(dossier?.token?.priceUsd || 0);
    if (fallbackPrice > 0) {
      const today = new Date().toISOString().slice(0, 10);
      points.push(
        { idx: 0, date: today, timestamp: 0, priceUsd: fallbackPrice, holderCount: dossier?.token?.holderCountCurrent || null, isInactivePool: false, liquidityEvent: null },
        { idx: 1, date: today, timestamp: 0, priceUsd: fallbackPrice, holderCount: dossier?.token?.holderCountCurrent || null, isInactivePool: false, liquidityEvent: null }
      );
    } else {
      containerEl.innerHTML =
        '<div style="padding:48px 16px;text-align:center;color:#5C5852;font-size:0.875rem;">No historical OHLCV series available for this token yet.</div>';
      return;
    }
  } else if (points.length === 1) {
    points.push({ ...points[0], idx: 1 });
  }

  const bandsRaw = dossier?.series?.bands || {};
  const winnerSell = Number(bandsRaw.winnerAvgSellUsd ?? dossier?.metrics?.winnerAvgSellUsd ?? 0);
  const winnerBuy = Number(bandsRaw.winnerAvgBuyUsd ?? dossier?.metrics?.winnerAvgBuyUsd ?? 0);
  const top40Cost = Number(bandsRaw.top40AvgCostUsd ?? dossier?.metrics?.top40AvgCostUsd ?? 0);
  const walletAvgBuy = Number(walletOverlay?.avgBuyUsd || 0);
  const walletPlot = resolveWalletOverlayPlot(walletOverlay, points);

  // Price domain includes price curve + meaningful nearby forensic bands
  const priceVals = points.map((p) => p.priceUsd);
  const curveMin = Math.min(...priceVals);
  const curveMax = Math.max(...priceVals);
  const domainCandidates = [...priceVals];
  for (const b of [winnerSell, winnerBuy, top40Cost, walletAvgBuy]) {
    if (Number.isFinite(b) && b > 0 && b <= curveMax * 3.5 && b >= curveMin * 0.1) {
      domainCandidates.push(b);
    }
  }
  let minP = Math.min(...domainCandidates);
  let maxP = Math.max(...domainCandidates);
  if (Math.abs(maxP - minP) < 1e-12) {
    minP = minP * 0.85;
    maxP = maxP * 1.15;
  } else {
    const pad = (maxP - minP) * 0.08;
    minP = Math.max(0, minP - pad);
    maxP = maxP + pad;
  }

  const spotPrice = points[points.length - 1]?.priceUsd || Number(dossier?.token?.priceUsd || 0);
  const allBandDefs = [];
  if (winnerSell > 0) {
    allBandDefs.push({
      key: 'sell',
      shortName: 'SELL CEIL',
      label: `SELL CEIL ${formatPriceCompact(winnerSell)}`,
      value: winnerSell,
      color: '#C42B2B',
      bg: '#FCEAEA',
      border: '#E8B3B3',
      dash: null,
    });
  }
  if (top40Cost > 0) {
    allBandDefs.push({
      key: 'cost',
      shortName: 'TOP-40 COST',
      label: `TOP-40 COST ${formatPriceCompact(top40Cost)}`,
      value: top40Cost,
      color: '#93500A',
      bg: '#FDF3E7',
      border: '#E9CFA8',
      dash: '6 4',
    });
  }
  if (winnerBuy > 0) {
    allBandDefs.push({
      key: 'buy',
      shortName: 'BUY FLOOR',
      label: `BUY FLOOR ${formatPriceCompact(winnerBuy)}`,
      value: winnerBuy,
      color: '#1B6E4B',
      bg: '#E8F5EE',
      border: '#B1DBC4',
      dash: null,
    });
  }
  if (walletPlot.active) {
    allBandDefs.push({
      key: 'wallet',
      shortName: walletPlot.bandShortName,
      label: walletPlot.bandLabel,
      value: walletAvgBuy,
      color: '#046193',
      bg: '#EDF6FB',
      border: '#B6D8EC',
      dash: '6 3',
    });
  }

  const aboveBands = allBandDefs.filter((b) => b.value > maxP).sort((a, b) => b.value - a.value);
  const belowBands = allBandDefs.filter((b) => b.value < minP).sort((a, b) => a.value - b.value);
  const inScaleBands = allBandDefs.filter((b) => b.value >= minP && b.value <= maxP);

  const padT = aboveBands.length > 0 ? 52 : 18;
  const padB = belowBands.length > 0 ? 64 : 28;
  const plotH = 196;
  const H = padT + plotH + padB;

  // Holder count domain (right axis)
  const holderPts = points.filter((p) => p.holderCount !== null && p.holderCount > 0);
  const hasHolders = holderPts.length >= 2;
  let minH = 0;
  let maxH = 1;
  if (hasHolders) {
    const hVals = holderPts.map((p) => p.holderCount);
    minH = Math.min(...hVals) * 0.88;
    maxH = Math.max(...hVals) * 1.06;
    if (Math.abs(maxH - minH) < 1) {
      minH = Math.max(0, minH - 10);
      maxH = maxH + 10;
    }
  }

  const xAt = (i) => padL + (plotW * i) / Math.max(1, points.length - 1);
  const yPrice = (v) => {
    const clamped = Math.max(minP, Math.min(maxP, v));
    return padT + plotH - ((clamped - minP) / Math.max(1e-12, maxP - minP)) * plotH;
  };
  const yHolder = (v) => {
    const clamped = Math.max(minH, Math.min(maxH, v));
    return padT + plotH - ((clamped - minH) / Math.max(1e-12, maxH - minH)) * plotH;
  };

  const svg = el('svg', {
    class: 'canyon-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': `The Extraction Canyon chart for ${dossier?.token?.symbol || 'token'}`,
  });

  // Subtle horizontal grid + left price axis labels
  const gridGroup = el('g', { class: 'canyon-grid' });
  const yTicks = 4;
  for (let t = 0; t <= yTicks; t++) {
    const frac = t / yTicks;
    const y = padT + plotH * frac;
    const pVal = maxP - (maxP - minP) * frac;
    gridGroup.appendChild(
      el('line', {
        x1: padL,
        y1: y,
        x2: padL + plotW,
        y2: y,
        stroke: t === yTicks ? '#C8BFAF' : '#ECE6DC',
        'stroke-width': 1,
      })
    );
    gridGroup.appendChild(
      el(
        'text',
        {
          x: padL - 8,
          y: y + 4,
          'text-anchor': 'end',
          fill: '#5C5852',
          'font-family': 'JetBrains Mono, ui-monospace, monospace',
          'font-size': 12,
        },
        formatAxisPrice(pVal, maxP)
      )
    );
  }

  // X-axis date ticks (5 evenly spaced)
  const xTickCount = Math.min(5, points.length);
  for (let i = 0; i < xTickCount; i++) {
    const pIdx = Math.round((i * (points.length - 1)) / Math.max(1, xTickCount - 1));
    const x = xAt(pIdx);
    gridGroup.appendChild(
      el('line', {
        x1: x,
        y1: padT + plotH,
        x2: x,
        y2: padT + plotH + 4,
        stroke: '#C8BFAF',
        'stroke-width': 1,
      })
    );
    gridGroup.appendChild(
      el(
        'text',
        {
          x,
          y: padT + plotH + 22,
          'text-anchor': i === 0 ? 'start' : i === xTickCount - 1 ? 'end' : 'middle',
          fill: '#5C5852',
          'font-family': 'JetBrains Mono, ui-monospace, monospace',
          'font-size': 12,
        },
        formatShortDate(points[pIdx].date)
      )
    );
  }
  svg.appendChild(gridGroup);

  // Layer 1: Background Translucent Retail Holder Wave
  let holderBadgeText = 'Daily holder wave: Analyst tier';
  if (hasHolders) {
    let areaD = '';
    let strokeD = '';
    let firstX = null;
    let lastX = null;
    points.forEach((pt, idx) => {
      if (pt.holderCount === null || pt.holderCount <= 0) return;
      const x = xAt(idx);
      const y = yHolder(pt.holderCount);
      if (firstX === null) {
        firstX = x;
        areaD = `M ${x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${x.toFixed(1)} ${y.toFixed(1)}`;
        strokeD = `M ${x.toFixed(1)} ${y.toFixed(1)}`;
      } else {
        areaD += ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
        strokeD += ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
      }
      lastX = x;
    });
    if (firstX !== null && lastX !== null) {
      areaD += ` L ${lastX.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
      svg.appendChild(el('path', { d: areaD, fill: 'rgba(100, 116, 139, 0.14)' }));
      svg.appendChild(
        el('path', {
          d: strokeD,
          fill: 'none',
          stroke: '#7A8A9E',
          'stroke-width': 1.25,
        })
      );
      holderBadgeText = `Holders peak: ${formatCountCompact(maxH / 1.06)}`;
    }
  }

  // Layer 2: Horizontal Forensic Reference Bands (In-Scale Lines + Explicit Off-Scale Callout Strip)
  const bandsGroup = el('g', { class: 'canyon-bands' });

  // 2A. Explicit Top Off-Scale Callout Strip (never silently stack clamped bands at ceiling)
  if (aboveBands.length > 0) {
    const stripX = padL;
    const stripY = 8;
    const stripH = 34;
    const stripW = W - padL - 12;

    bandsGroup.appendChild(
      el('rect', {
        x: stripX,
        y: stripY,
        width: stripW,
        height: stripH,
        rx: 4,
        fill: '#F7F2E8',
        stroke: '#DDD6C9',
        'stroke-width': 1,
      })
    );
    bandsGroup.appendChild(
      el(
        'text',
        {
          x: stripX + 10,
          y: stripY + 21,
          fill: '#5C5852',
          'font-family': 'JetBrains Mono, ui-monospace, monospace',
          'font-size': 12,
          'font-weight': 700,
        },
        '↑ OFF-SCALE'
      )
    );

    const formatAboveText = (b, compact = false) => {
      const mult = spotPrice > 0 ? b.value / spotPrice : 0;
      const multPart =
        mult >= 1.5
          ? ` (${mult >= 10 ? Math.round(mult) : mult.toFixed(1)}×${compact ? '' : ' spot'})`
          : '';
      return `↑ ${b.shortName} ${formatPriceCompact(b.value)}${multPart}`;
    };

    const startPillX = stripX + 106;
    const availW = stripX + stripW - startPillX - 8;
    const fullTexts = aboveBands.map((b) => formatAboveText(b, false));
    const estFullTotal =
      fullTexts.reduce((acc, t) => acc + t.length * 7.3 + 18, 0) + Math.max(0, aboveBands.length - 1) * 8;
    const useCompact = estFullTotal > availW;

    let curX = startPillX;
    const pillCenters = [];
    aboveBands.forEach((b) => {
      const txt = formatAboveText(b, useCompact);
      const pw = Math.min(availW, Math.round(txt.length * 7.3 + 18));
      const pG = el('g', { class: 'canyon-callout' });
      pG.appendChild(
        el('rect', {
          x: curX,
          y: stripY + 5,
          width: pw,
          height: 24,
          rx: 3,
          fill: b.bg,
          stroke: b.border,
          'stroke-width': 1,
        })
      );
      pG.appendChild(
        el(
          'text',
          {
            x: curX + 9,
            y: stripY + 21,
            fill: b.color,
            'font-family': 'JetBrains Mono, ui-monospace, monospace',
            'font-size': 12,
            'font-weight': 700,
          },
          txt
        )
      );
      bandsGroup.appendChild(pG);
      pillCenters.push({ cx: curX + pw / 2, color: b.color });
      curX += pw + 8;
    });

    // Dashed ceiling break line + upward ceiling ticks linking plot ceiling to off-scale strip
    bandsGroup.appendChild(
      el('line', {
        x1: padL,
        y1: padT,
        x2: padL + plotW,
        y2: padT,
        stroke: '#93500A',
        'stroke-width': 1.25,
        'stroke-dasharray': '5 4',
        opacity: 0.85,
      })
    );
    pillCenters.forEach((pc, idx) => {
      const tickX = Math.min(padL + plotW - 14 - idx * 18, Math.max(padL + 16, pc.cx));
      bandsGroup.appendChild(
        el('line', {
          x1: tickX,
          y1: padT,
          x2: tickX,
          y2: stripY + stripH + 6,
          stroke: pc.color,
          'stroke-width': 1.25,
          'stroke-dasharray': '2 2',
          opacity: 0.8,
        })
      );
      bandsGroup.appendChild(
        el('path', {
          d: `M ${tickX} ${stripY + stripH + 2} L ${tickX - 4} ${stripY + stripH + 9} L ${tickX + 4} ${stripY + stripH + 9} Z`,
          fill: pc.color,
        })
      );
    });
  }

  // 2B. Explicit Bottom Off-Scale Strip (if any band sits below minP)
  if (belowBands.length > 0) {
    const stripX = padL;
    const stripY = padT + plotH + 34;
    const stripH = 30;
    const stripW = W - padL - 12;
    bandsGroup.appendChild(
      el('rect', {
        x: stripX,
        y: stripY,
        width: stripW,
        height: stripH,
        rx: 4,
        fill: '#F7F2E8',
        stroke: '#DDD6C9',
        'stroke-width': 1,
      })
    );
    bandsGroup.appendChild(
      el(
        'text',
        {
          x: stripX + 10,
          y: stripY + 19,
          fill: '#5C5852',
          'font-family': 'JetBrains Mono, ui-monospace, monospace',
          'font-size': 12,
          'font-weight': 700,
        },
        '↓ BELOW SCALE'
      )
    );
    let curX = stripX + 124;
    belowBands.forEach((b) => {
      const txt = `↓ ${b.shortName} ${formatPriceCompact(b.value)}`;
      const pw = Math.round(txt.length * 7.3 + 18);
      bandsGroup.appendChild(
        el('rect', {
          x: curX,
          y: stripY + 4,
          width: pw,
          height: 22,
          rx: 3,
          fill: b.bg,
          stroke: b.border,
          'stroke-width': 1,
        })
      );
      bandsGroup.appendChild(
        el(
          'text',
          {
            x: curX + 9,
            y: stripY + 19,
            fill: b.color,
            'font-family': 'JetBrains Mono, ui-monospace, monospace',
            'font-size': 12,
            'font-weight': 700,
          },
          txt
        )
      );
      curX += pw + 8;
    });
  }

  // 2C. In-Scale Horizontal Reference Bands + Right-Aligned Non-Overlapping Pills
  inScaleBands.forEach((b) => {
    b.rawY = yPrice(b.value);
  });
  const resolvedBands = resolveLabelCollisions(inScaleBands, padT + 14, padT + plotH - 14, 28);

  for (const b of resolvedBands) {
    bandsGroup.appendChild(
      el('line', {
        x1: padL,
        y1: b.rawY,
        x2: padL + plotW,
        y2: b.rawY,
        stroke: b.color,
        'stroke-width': b.key === 'wallet' ? 2.25 : 1.5,
        'stroke-dasharray': b.dash || '',
        opacity: b.key === 'wallet' ? 0.96 : 0.9,
        ...(b.key === 'wallet' ? { 'data-overlay-mode': walletPlot.mode } : {}),
      })
    );

    // Connector from band end to right-gutter pill
    const pillX = padL + plotW + 14;
    bandsGroup.appendChild(
      el('path', {
        d: `M ${(padL + plotW).toFixed(1)} ${b.rawY.toFixed(1)} L ${(padL + plotW + 7).toFixed(1)} ${b.rawY.toFixed(1)} L ${pillX.toFixed(1)} ${b.labelY.toFixed(1)}`,
        fill: 'none',
        stroke: b.color,
        'stroke-width': 1,
        opacity: 0.7,
      })
    );

    const pillW = padR - 20;
    const pillH = 24;
    const pillG = el('g', { class: 'canyon-callout' });
    pillG.appendChild(
      el('rect', {
        x: pillX,
        y: b.labelY - pillH / 2,
        width: pillW,
        height: pillH,
        rx: 3,
        fill: b.bg,
        stroke: b.border,
        'stroke-width': 1,
      })
    );
    pillG.appendChild(
      el(
        'text',
        {
          x: pillX + 8,
          y: b.labelY + 4,
          fill: b.color,
          'font-family': 'JetBrains Mono, ui-monospace, monospace',
          'font-size': 12,
          'font-weight': 700,
        },
        b.label
      )
    );
    bandsGroup.appendChild(pillG);
  }
  svg.appendChild(bandsGroup);

  // Clean paper-backed Holder peak tag positioned clear of in-scale band lines
  {
    let badgeY = padT + 6;
    const tooClose = resolvedBands.some((b) => Math.abs(b.rawY - (badgeY + 10)) < 16);
    if (tooClose) {
      const topBand = resolvedBands.reduce((minB, b) => (b.rawY < minB.rawY ? b : minB), resolvedBands[0]);
      badgeY = Math.min(padT + plotH - 26, Math.max(padT + 6, topBand.rawY + 8));
    }
    const bw = Math.round(holderBadgeText.length * 7.3 + 14);
    const bx = padL + plotW - bw - 4;
    const hbG = el('g', { class: 'canyon-holder-badge' });
    hbG.appendChild(
      el('rect', {
        x: bx,
        y: badgeY,
        width: bw,
        height: 20,
        rx: 3,
        fill: '#FDFBF7',
        'fill-opacity': 0.94,
        stroke: '#DDD6C9',
        'stroke-width': 0.8,
      })
    );
    hbG.appendChild(
      el(
        'text',
        {
          x: bx + 7,
          y: badgeY + 14,
          fill: '#5C5852',
          'font-family': 'JetBrains Mono, ui-monospace, monospace',
          'font-size': 12,
        },
        holderBadgeText
      )
    );
    svg.appendChild(hbG);
  }

  // Layer 3: Foreground Continuous Price Curve (split into solid vs dashed inactive-pool segments)
  const segments = [];
  let curSeg = { inactive: points[0].isInactivePool, pts: [[xAt(0), yPrice(points[0].priceUsd)]] };
  for (let i = 1; i < points.length; i++) {
    const pt = points[i];
    const coord = [xAt(i), yPrice(pt.priceUsd)];
    if (pt.isInactivePool !== curSeg.inactive) {
      curSeg.pts.push(coord);
      segments.push(curSeg);
      curSeg = { inactive: pt.isInactivePool, pts: [coord] };
    } else {
      curSeg.pts.push(coord);
    }
  }
  segments.push(curSeg);

  const animatedPaths = [];
  const priceGroup = el('g', { class: 'canyon-price' });
  for (const seg of segments) {
    const d = seg.pts
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c[0].toFixed(1)} ${c[1].toFixed(1)}`)
      .join(' ');
    const pathEl = el('path', {
      d,
      fill: 'none',
      stroke: seg.inactive ? '#555555' : '#000000',
      'stroke-width': seg.inactive ? 2 : 2.5,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      'stroke-dasharray': seg.inactive ? '5 4' : '',
    });
    if (!seg.inactive) animatedPaths.push(pathEl);
    priceGroup.appendChild(pathEl);
  }

  // Last price terminal dot
  const lastPt = points[points.length - 1];
  priceGroup.appendChild(
    el('circle', {
      cx: xAt(points.length - 1),
      cy: yPrice(lastPt.priceUsd),
      r: 3.8,
      fill: '#000000',
      stroke: '#FFFFFF',
      'stroke-width': 1.5,
    })
  );
  svg.appendChild(priceGroup);

  // Layer 4: PumpSwap / Meteora Liquidity Event Pins
  const liqEvents = Array.isArray(dossier?.series?.liquidityEvents) ? dossier.series.liquidityEvents : [];
  const liqGroup = el('g', { class: 'canyon-liq-pins' });
  const pinPoints = [];
  points.forEach((pt, idx) => {
    if (pt.liquidityEvent) {
      pinPoints.push({ idx, pt, ev: pt.liquidityEvent });
    }
  });
  if (pinPoints.length === 0 && liqEvents.length > 0) {
    liqEvents.slice(0, 4).forEach((ev) => {
      const evDate = ev.date || (ev.timestamp ? new Date(ev.timestamp * 1000).toISOString().slice(0, 10) : null);
      const matchIdx = points.findIndex((p) => p.date === evDate);
      if (matchIdx >= 0) pinPoints.push({ idx: matchIdx, pt: points[matchIdx], ev });
    });
  }
  pinPoints.slice(0, 5).forEach(({ idx, pt, ev }) => {
    const cx = xAt(idx);
    const cy = yPrice(pt.priceUsd);
    const isRemove = String(ev.type || '').toLowerCase().includes('remove');
    const color = isRemove ? '#C42B2B' : '#1B6E4B';
    const diamond = `M ${cx} ${cy - 6} L ${cx + 5} ${cy} L ${cx} ${cy + 6} L ${cx - 5} ${cy} Z`;
    liqGroup.appendChild(
      el('path', {
        d: diamond,
        fill: color,
        stroke: '#FFFFFF',
        'stroke-width': 1.2,
      })
    );
  });
  svg.appendChild(liqGroup);

  // Layer 5: Wallet Cost Overlay — dated pin ONLY when a verified firstBuyDate exists in range;
  // otherwise render ONLY the horizontal Average Cost Line (zero fabricated purchase date).
  if (walletPlot.active && walletAvgBuy >= minP && walletAvgBuy <= maxP) {
    const py = yPrice(walletAvgBuy);
    if (walletPlot.mode === 'dated-pin' && walletPlot.datedPinIndex !== null) {
      const px = xAt(walletPlot.datedPinIndex);
      const pinG = el('g', { class: 'canyon-callout', 'data-overlay-kind': 'dated-buy-pin' });
      pinG.appendChild(
        el('circle', {
          cx: px,
          cy: py,
          r: 6,
          fill: '#046193',
          stroke: '#FFFFFF',
          'stroke-width': 2,
        })
      );
      const pinText = walletPlot.pinTag;
      const tagW = Math.max(142, Math.round(pinText.length * 7.6 + 22));
      const tagH = 24;
      const tagX = Math.min(padL + plotW - tagW - 4, Math.max(padL + 6, px - tagW / 2));
      const tagY = py > padT + 40 ? py - 34 : py + 12;
      pinG.appendChild(
        el('rect', {
          x: tagX,
          y: tagY,
          width: tagW,
          height: tagH,
          rx: 0,
          fill: '#046193',
        })
      );
      pinG.appendChild(
        el(
          'text',
          {
            x: tagX + tagW / 2,
            y: tagY + 16,
            'text-anchor': 'middle',
            fill: '#FFFFFF',
            'font-family': 'JetBrains Mono, ui-monospace, monospace',
            'font-size': 12,
            'font-weight': 700,
          },
          pinText
        )
      );
      svg.appendChild(pinG);
    } else {
      // Unverified date: crisp horizontal average-cost callout anchored to left axis edge (no date dot)
      const lineG = el('g', { class: 'canyon-callout', 'data-overlay-kind': 'horizontal-avg-cost' });
      const tagText = `${walletPlot.bandLabel} (NO BUY DATE)`;
      const tagW = Math.round(tagText.length * 7.2 + 18);
      const tagH = 22;
      const tagX = padL + 8;
      const tagY = py > padT + 30 ? py - 28 : py + 8;
      lineG.appendChild(
        el('rect', {
          x: tagX,
          y: tagY,
          width: tagW,
          height: tagH,
          rx: 2,
          fill: '#046193',
        })
      );
      lineG.appendChild(
        el(
          'text',
          {
            x: tagX + 9,
            y: tagY + 15,
            fill: '#FFFFFF',
            'font-family': 'JetBrains Mono, ui-monospace, monospace',
            'font-size': 12,
            'font-weight': 700,
          },
          tagText
        )
      );
      svg.appendChild(lineG);
    }
  }

  // Layer 6: Interactive Synchronized Crosshair (Animation #3)
  const crossGroup = el('g', { class: 'canyon-crosshair-line', opacity: 0 });
  const crossLine = el('line', {
    x1: padL,
    y1: padT,
    x2: padL,
    y2: padT + plotH,
    stroke: '#141413',
    'stroke-width': 1,
    'stroke-dasharray': '3 3',
  });
  const crossPriceDot = el('circle', {
    cx: padL,
    cy: padT,
    r: 4.5,
    fill: '#141413',
    stroke: '#FBF8F3',
    'stroke-width': 2,
  });
  const crossHolderDot = el('circle', {
    cx: padL,
    cy: padT,
    r: 3.5,
    fill: '#64748B',
    stroke: '#FFFFFF',
    'stroke-width': 1.5,
    opacity: 0,
  });
  crossGroup.appendChild(crossLine);
  crossGroup.appendChild(crossPriceDot);
  crossGroup.appendChild(crossHolderDot);
  svg.appendChild(crossGroup);

  // Transparent pointer capture rect
  const hitRect = el('rect', {
    x: padL,
    y: padT,
    width: plotW,
    height: plotH,
    fill: 'transparent',
    style: 'cursor: crosshair;',
    tabindex: '0', role: 'slider', 'aria-label': 'Price history by date',
    'aria-valuemin': '1', 'aria-valuemax': String(points.length), 'aria-valuenow': String(points.length),
  });
  svg.appendChild(hitRect);

  containerEl.appendChild(svg);

  // Trigger Animation #1: Ink-Draw Reveal (respecting prefers-reduced-motion)
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduceMotion && animatedPaths.length > 0) {
    animatedPaths.forEach((p) => {
      try {
        const len = p.getTotalLength();
        if (len > 0) {
          p.style.strokeDasharray = `${len}`;
          p.style.strokeDashoffset = `${len}`;
          p.classList.add('ink-draw-path');
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              p.style.strokeDashoffset = '0';
            });
          });
        }
      } catch {
        // Ignore if SVG not yet measured
      }
    });
  }

  // Default inline readout (latest point)
  function updateReadout(pt) {
    if (!readoutEl || !pt) return;
    const gapHtml =
      winnerSell > 0
        ? (() => {
            const rawPct = ((pt.priceUsd - winnerSell) / winnerSell) * 100;
            const pct = Math.abs(rawPct) < 0.05 ? 0 : rawPct;
            const cls = pct < 0 ? 'delta-neg' : 'delta-pos';
            return `<span>vs Sell Ceil: <span class="${cls}">${pct > 0 ? '+' : ''}${pct.toFixed(1)}%</span></span>`;
          })()
        : '';
    const holdersHtml =
      pt.holderCount != null
        ? `<span>Holders: <strong>${formatCountCompact(pt.holderCount)}</strong></span>`
        : '';
    readoutEl.innerHTML =
      '<span><strong></strong></span>' +
      `<span>Price: <strong>${formatPriceCompact(pt.priceUsd)}</strong></span>` +
      holdersHtml +
      gapHtml;
    readoutEl.querySelector('strong').textContent = pt.date;
    hitRect.setAttribute('aria-valuetext', readoutEl.textContent);
  }

  updateReadout(points[points.length - 1]);

  let selected = points.length - 1;
  function onPointerMove(evt) {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const svgX = ((evt.clientX - rect.left) / rect.width) * W;
    const ratio = Math.max(0, Math.min(1, (svgX - padL) / plotW));
    const idx = Math.round(ratio * (points.length - 1));
    selectPoint(idx);
  }

  function selectPoint(idx) {
    const pt = points[idx];
    if (!pt) return;
    selected = idx;
    hitRect.setAttribute('aria-valuenow', String(idx + 1));
    const cx = xAt(idx);
    const cyP = yPrice(pt.priceUsd);
    crossLine.setAttribute('x1', cx);
    crossLine.setAttribute('x2', cx);
    crossPriceDot.setAttribute('cx', cx);
    crossPriceDot.setAttribute('cy', cyP);

    if (hasHolders && pt.holderCount != null && pt.holderCount > 0) {
      crossHolderDot.setAttribute('cx', cx);
      crossHolderDot.setAttribute('cy', yHolder(pt.holderCount));
      crossHolderDot.setAttribute('opacity', '1');
    } else {
      crossHolderDot.setAttribute('opacity', '0');
    }
    crossGroup.setAttribute('opacity', '1');
    updateReadout(pt);
  }

  function onPointerLeave() {
    if (document.activeElement === hitRect) return;
    selected = points.length - 1;
    hitRect.setAttribute('aria-valuenow', String(points.length));
    crossGroup.setAttribute('opacity', '0');
    updateReadout(points[points.length - 1]);
  }

  hitRect.addEventListener('focus', () => selectPoint(selected));
  hitRect.addEventListener('blur', onPointerLeave);
  hitRect.addEventListener('keydown', e => {
    const last = points.length - 1;
    const to = { Home: 0, End: last, ArrowLeft: selected - 1, ArrowRight: selected + 1 }[e.key];
    if (!Number.isFinite(to)) return;
    e.preventDefault();
    selectPoint(Math.max(0, Math.min(last, to)));
    crossPriceDot.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  hitRect.addEventListener('pointermove', onPointerMove);
  hitRect.addEventListener('pointerdown', onPointerMove);
  hitRect.addEventListener('pointerleave', onPointerLeave);
}
