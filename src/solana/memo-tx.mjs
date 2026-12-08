/**
 * WhoGotPaid — Pure ESM Solana Base58 & Legacy Memo Transaction Builder
 * Zero external dependencies; Node 20+/24 & Cloudflare Workers compatible.
 */
import { SOLANA_CONSTANTS, BUDGET_LIMITS, InputValidationError } from '../contracts/dossier-schema.mjs';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B58_MAP = new Int16Array(128).fill(-1);
for (let i = 0; i < B58.length; i++) B58_MAP[B58.charCodeAt(i)] = i;

export function encodeBase58(input) {
  const bytes = input instanceof Uint8Array ? input : Uint8Array.from(input);
  if (bytes.length === 0) return '';
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = [0];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]];
  return out;
}

export function decodeBase58(str) {
  if (typeof str !== 'string' || !str.trim()) throw new InputValidationError('Invalid Base58 string.');
  const clean = str.trim();
  let zeros = 0;
  while (zeros < clean.length && clean[zeros] === '1') zeros++;
  const bytes = [0];
  for (let i = zeros; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    const val = code < 128 ? B58_MAP[code] : -1;
    if (val < 0) throw new InputValidationError(`Invalid Base58 character at index ${i}.`);
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const payloadLen = zeros < clean.length ? bytes.length : 0;
  const result = new Uint8Array(zeros + payloadLen);
  for (let i = 0; i < payloadLen; i++) result[zeros + i] = bytes[payloadLen - 1 - i];
  return result;
}

export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i += 0x8000) bin += String.fromCharCode(...arr.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const clean = String(b64 || '').trim();
  if (!clean) throw new InputValidationError('Invalid Base64 string: empty input.');
  let bin;
  try { bin = atob(clean); } catch { throw new InputValidationError('Invalid Base64 encoding.'); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function compactU16(n) {
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new RangeError(`compact-u16 out of range: ${n}`);
  const out = [];
  let rem = n;
  do {
    let b = rem & 0x7f;
    rem >>= 7;
    if (rem > 0) b |= 0x80;
    out.push(b);
  } while (rem > 0);
  return Uint8Array.from(out);
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

export function formatFactStampMemo({ mint, verdictCode, hds, corPct, hmoPct, slot, sha12 }) {
  const m8 = String(mint || '').trim().slice(0, 8);
  const v = String(verdictCode || 'UNVERIFIED').replace(/[\r\n|]/g, '').slice(0, 32);
  const sha = String(sha12 || '000000000000').replace(/[^a-fA-F0-9]/g, '').slice(0, 12) || '000000000000';
  const s = Number.isFinite(Number(slot)) ? Math.max(0, Math.trunc(Number(slot))) : 0;
  return `WGP1|${m8}|${v}|HDS:${Math.round(Number(hds) || 0)}|COR:${Math.round(Number(corPct) || 0)}|HMO:${Math.round(Number(hmoPct) || 0)}|SLOT:${s}|SHA:${sha}`;
}

export function formatCounterClaimMemo({ mint, note, slot }) {
  const m8 = String(mint || '').trim().slice(0, 8);
  const s = Number.isFinite(Number(slot)) ? Math.max(0, Math.trunc(Number(slot))) : 0;
  const clean = String(note || '')
    .replace(/[|\r\n\t\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, BUDGET_LIMITS.MAX_COUNTER_CLAIM_CHARS);
  return `WGPC|${m8}|SLOT:${s}|NOTE:${clean}`;
}

export function buildUnsignedFactStampTx({ payerPublicKey, referencePublicKey, memoText, recentBlockhash }) {
  const payer = decodeBase58(payerPublicKey);
  const ref = decodeBase58(referencePublicKey);
  if (payer.length !== 32) throw new InputValidationError(`Invalid payerPublicKey length: ${payer.length}`);
  if (ref.length !== 32) throw new InputValidationError(`Invalid referencePublicKey length: ${ref.length}`);
  if (payerPublicKey.trim() === referencePublicKey.trim()) {
    throw new InputValidationError('payerPublicKey and referencePublicKey must be distinct.');
  }
  const bhStr = String(typeof recentBlockhash === 'object' ? recentBlockhash?.blockhash : recentBlockhash || '').trim();
  const bh = decodeBase58(bhStr);
  if (bh.length !== 32) throw new InputValidationError(`Invalid recentBlockhash length: ${bh.length}`);
  const memoProg = decodeBase58(SOLANA_CONSTANTS.MEMO_PROGRAM_ID);
  const memoStr = String(memoText ?? '');
  const memoBytes = new TextEncoder().encode(memoStr);
  if (memoBytes.length === 0 || memoBytes.length > 566) {
    throw new InputValidationError(`Memo must be 1..566 UTF-8 bytes (got ${memoBytes.length}).`);
  }
  const ix = concat(Uint8Array.from([2]), compactU16(2), Uint8Array.from([0, 1]), compactU16(memoBytes.length), memoBytes);
  const messageBytes = concat(Uint8Array.from([1, 0, 2]), compactU16(3), payer, ref, memoProg, bh, compactU16(1), ix);
  const unsignedTxBytes = concat(compactU16(1), new Uint8Array(64), messageBytes);
  return {
    unsignedTxBase64: bytesToBase64(unsignedTxBytes),
    unsignedTxBytes,
    messageBytes,
    memoText: memoStr,
    payerPublicKey: payerPublicKey.trim(),
    referencePublicKey: referencePublicKey.trim(),
    recentBlockhash: bhStr,
  };
}
