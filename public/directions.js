export function describeHolderDirection(holderGrowthPct, { shortHistory = false } = {}) {
  const n = holderGrowthPct;
  if (shortHistory || !Number.isFinite(n)) {
    return Object.freeze({
      state: 'unknown',
      verb: 'unknown',
      clause: '30-day holder history is short',
      cardSub: 'Short history | below cost',
    });
  }
  if (n >= 0.5) {
    return Object.freeze({
      state: 'rose',
      verb: 'rose',
      clause: 'holder count rose',
      cardSub: 'Holders rose | below cost',
    });
  }
  if (n <= -0.5) {
    return Object.freeze({
      state: 'fell',
      verb: 'fell',
      clause: 'holder count fell',
      cardSub: 'Holders fell | below cost',
    });
  }
  return Object.freeze({
    state: 'flat',
    verb: 'held flat',
    clause: 'holder count held flat',
    cardSub: 'Holders held flat | below cost',
  });
}

// Percentage points. Preserve the half-point holder noise band.
export function priceDirection(pct) {
  if (!Number.isFinite(pct)) return 'unknown';
  if (pct >= 100) return 'surged';
  return pct > 0 ? 'rose' : pct < 0 ? 'slid' : 'flat';
}

export function trendSummary({ holderGrowthPct, priceReturnPct }, shortHistory = false) {
  const holder = describeHolderDirection(holderGrowthPct, { shortHistory });
  const price = priceDirection(priceReturnPct);
  const holders = holder.state === 'unknown' ? 'Holder change unknown' : 'Holder count ' + holder.verb;
  const move = price === 'unknown' ? 'change unknown' : price === 'flat' ? 'held flat' : price;
  return '30d price ' + move + '. ' + holders + '.';
}
