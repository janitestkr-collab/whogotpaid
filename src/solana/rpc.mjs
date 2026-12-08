/**
 * WhoGotPaid — Solana Mainnet RPC Hygiene, Token-2022 Audit & Zero-DB On-Chain Ledger
 * Strictly limited to getAccountInfo(jsonParsed), getMultipleAccounts, getSignaturesForAddress, and getLatestBlockhash.
 */

import {
  SOLANA_CONSTANTS,
  APP_META,
  assertValidSolanaAddress,
  isValidSolanaAddress,
  shortAddress,
  roundTo,
} from '../contracts/dossier-schema.mjs';
import { encodeBase58 } from './memo-tx.mjs';

const RPC_TIMEOUT_MS = 8000;
const ALLOWED_METHODS = new Set([
  'getAccountInfo',
  'getMultipleAccounts',
  'getSignaturesForAddress',
  'getLatestBlockhash',
]);

function buildRpcCandidates(env, method = '') {
  const raw = [
    env?.SOLANA_MAINNET_RPC,
    env?.SOLANA_MAINNET_FALLBACK_RPC,
    ...SOLANA_CONSTANTS.MAINNET_RPCS,
  ];
  const seen = new Set();
  const urls = [];
  for (const candidate of raw) {
    const clean = typeof candidate === 'string' ? candidate.trim() : '';
    if (!clean || !/^https?:\/\//i.test(clean) || seen.has(clean)) continue;
    // Public unregistered api.zan.top rejects getMultipleAccounts (-32012); skip directly to avoid wasted subrequests
    if (method === 'getMultipleAccounts' && /api\.zan\.top/i.test(clean)) continue;
    seen.add(clean);
    urls.push(clean);
  }
  return urls;
}

function bumpCounter(subrequestCounter) {
  if (subrequestCounter && typeof subrequestCounter.count === 'number') {
    subrequestCounter.count += 1;
  }
}

async function solanaRpcCall(method, params, { env, subrequestCounter } = {}) {
  if (!ALLOWED_METHODS.has(method)) {
    throw new Error(`Disallowed Solana RPC method: ${method}`);
  }
  const candidates = buildRpcCandidates(env, method);
  let lastError = null;

  for (const url of candidates) {
    bumpCounter(subrequestCounter);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });

      if (!res.ok) {
        lastError = new Error(`Solana RPC ${url} HTTP ${res.status} on ${method}`);
        continue;
      }

      const payload = await res.json();
      if (payload?.error) {
        lastError = new Error(
          `Solana RPC ${url} error on ${method}: ${payload.error.message || payload.error.code || 'unknown'}`
        );
        continue;
      }

      return { result: payload?.result, rpcUrl: url };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error(`All Solana RPC endpoints failed for ${method}`);
}

function parseToken2022Extension(ext) {
  const name = String(ext?.extension || 'unknown');
  const state = ext?.state && typeof ext.state === 'object' ? ext.state : {};

  switch (name) {
    case 'permanentDelegate': {
      const delegate = state.delegate || null;
      return {
        extension: {
          name,
          severity: delegate ? 'danger' : 'info',
          summary: delegate
            ? `Permanent delegate ${shortAddress(delegate)} can transfer or burn tokens from any holder.`
            : 'Permanent delegate extension present with no active delegate.',
        },
        badge: delegate
          ? { code: 'PERMANENT_DELEGATE', label: 'PERMANENT DELEGATE', severity: 'danger' }
          : null,
      };
    }
    case 'transferFeeConfig': {
      const feeObj = state.newerTransferFee || state.olderTransferFee || {};
      const bps = Number(feeObj.transferFeeBasisPoints ?? 0);
      const pct = roundTo(bps / 100, 2);
      const authLive = Boolean(state.transferFeeConfigAuthority);
      const isTaxActive = Number.isFinite(bps) && bps > 0;
      const severity = isTaxActive ? 'amber' : authLive ? 'amber' : 'info';
      const summary = isTaxActive
        ? `Transfer fee active at ${pct}% (${bps} bps)${authLive ? '; fee authority still live.' : '.'}`
        : authLive
          ? 'Transfer fee currently 0%, but fee config authority remains active.'
          : 'Transfer fee configured at 0% with revoked authority.';
      return {
        extension: { name, severity, summary },
        badge: isTaxActive
          ? { code: 'TRANSFER_TAX', label: `TRANSFER TAX ${pct}%`, severity: 'amber' }
          : authLive
            ? { code: 'TRANSFER_TAX', label: 'TRANSFER TAX 0% (AUTH LIVE)', severity: 'amber' }
            : null,
      };
    }
    case 'transferHook': {
      const programId = state.programId || null;
      return {
        extension: {
          name,
          severity: programId ? 'amber' : 'info',
          summary: programId
            ? `Custom transfer hook program ${shortAddress(programId)} executes on every transfer.`
            : 'Transfer hook extension present with no program bound.',
        },
        badge: programId
          ? { code: 'TRANSFER_HOOK', label: 'TRANSFER HOOK', severity: 'amber' }
          : null,
      };
    }
    case 'defaultAccountState': {
      const defaultState = String(state.accountState || 'initialized');
      const isFrozen = defaultState.toLowerCase() === 'frozen';
      return {
        extension: {
          name,
          severity: isFrozen ? 'danger' : 'info',
          summary: isFrozen
            ? 'New token accounts default to FROZEN until explicitly thawed by freeze authority.'
            : `Default account state: ${defaultState}.`,
        },
        badge: isFrozen
          ? { code: 'DEFAULT_FROZEN', label: 'DEFAULT FROZEN', severity: 'danger' }
          : null,
      };
    }
    case 'mintCloseAuthority': {
      const closeAuthority = state.closeAuthority || null;
      return {
        extension: {
          name,
          severity: closeAuthority ? 'amber' : 'info',
          summary: closeAuthority
            ? `Mint close authority held by ${shortAddress(closeAuthority)}.`
            : 'Mint close authority revoked.',
        },
        badge: closeAuthority
          ? { code: 'MINT_CLOSE_AUTH', label: 'MINT CLOSE AUTH', severity: 'amber' }
          : null,
      };
    }
    case 'interestBearingConfig': {
      const rateBps = Number(state.currentRate ?? 0);
      return {
        extension: {
          name,
          severity: 'info',
          summary: `Interest-bearing display rate: ${roundTo(rateBps / 100, 2)}% (${rateBps} bps).`,
        },
        badge: null,
      };
    }
    case 'pausable':
    case 'pausableConfig': {
      const authority = state.authority || null;
      return {
        extension: {
          name,
          severity: authority ? 'warning' : 'info',
          summary: authority
            ? `Mint can be paused by ${shortAddress(authority)}.`
            : 'Pausable extension present without active authority.',
        },
        badge: authority
          ? { code: 'PAUSABLE_MINT', label: 'PAUSABLE MINT', severity: 'warning' }
          : null,
      };
    }
    default: {
      return {
        extension: {
          name,
          severity: 'info',
          summary: `Token-2022 extension "${name}" enabled on mint.`,
        },
        badge: null,
      };
    }
  }
}

/**
 * Single getAccountInfo(jsonParsed) call auditing SPL / Token-2022 supply, authorities & TLV extensions.
 */
export async function auditMintOnChain({ mint, env, subrequestCounter }) {
  const cleanMint = assertValidSolanaAddress(mint, 'mint');
  const { result, rpcUrl } = await solanaRpcCall(
    'getAccountInfo',
    [cleanMint, { encoding: 'jsonParsed', commitment: 'confirmed' }],
    { env, subrequestCounter }
  );

  const slot = result?.context?.slot ?? null;
  const value = result?.value ?? null;
  if (!value) {
    return {
      slot,
      rpcUrl,
      exists: false,
      owner: null,
      program: 'unknown',
      isToken2022: false,
      supplyRaw: null,
      supplyUi: null,
      decimals: null,
      mintAuthority: null,
      freezeAuthority: null,
      extensions: [],
      finePrintBadges: [],
    };
  }

  const owner = value.owner || null;
  const isParsedObj = Boolean(value?.data && typeof value.data === 'object' && !Array.isArray(value.data));
  const parsedProgram = isParsedObj ? value.data.program || null : null;
  const parsedType = isParsedObj ? value.data.parsed?.type || null : null;
  const isToken2022 =
    owner === SOLANA_CONSTANTS.TOKEN_2022_PROGRAM_ID || parsedProgram === 'spl-token-2022';
  const isSplToken =
    owner === SOLANA_CONSTANTS.TOKEN_PROGRAM_ID || parsedProgram === 'spl-token';
  const isTokenMint = (isToken2022 || isSplToken) && (!parsedType || parsedType === 'mint');
  const program = isToken2022 ? 'spl-token-2022' : isSplToken ? 'spl-token' : 'unknown';
  const info = isParsedObj ? value.data.parsed?.info || {} : {};

  const decimals = Number.isInteger(info.decimals) ? info.decimals : null;
  const supplyRaw = info.supply != null ? String(info.supply) : null;
  const supplyUi =
    supplyRaw != null && decimals != null ? Number(supplyRaw) / 10 ** decimals : null;
  const mintAuthority = info.mintAuthority ?? null;
  const freezeAuthority = info.freezeAuthority ?? null;

  const finePrintBadges = [];
  if (mintAuthority) {
    finePrintBadges.push({
      code: 'MINT_AUTH_LIVE',
      label: 'MINT AUTH LIVE',
      severity: 'warning',
    });
  }
  if (freezeAuthority) {
    finePrintBadges.push({
      code: 'FREEZE_AUTH_LIVE',
      label: 'FREEZE AUTH LIVE',
      severity: 'warning',
    });
  }

  const rawExtensions = Array.isArray(info.extensions) ? info.extensions : [];
  const extensions = [];
  const seenBadges = new Set(finePrintBadges.map((b) => b.code));

  for (const ext of rawExtensions) {
    const parsed = parseToken2022Extension(ext);
    extensions.push(parsed.extension);
    if (parsed.badge && !seenBadges.has(parsed.badge.code)) {
      seenBadges.add(parsed.badge.code);
      finePrintBadges.push(parsed.badge);
    }
  }

  if (isTokenMint && finePrintBadges.length === 0) {
    finePrintBadges.push({
      code: 'CLEAN_IMMUTABLE',
      label: 'CLEAN IMMUTABLE',
      severity: 'forest',
    });
  }

  return {
    slot,
    rpcUrl,
    exists: true,
    owner,
    program,
    isToken2022,
    supplyRaw,
    supplyUi,
    decimals,
    mintAuthority,
    freezeAuthority,
    extensions,
    finePrintBadges,
  };
}

/**
 * Classifies up to 40 holder addresses via a single zero-byte dataSlice getMultipleAccounts call.
 */
export async function filterHolderAccountsOnChain({ wallets, env, subrequestCounter }) {
  const uniqueWallets = [];
  const seen = new Set();
  for (const w of Array.isArray(wallets) ? wallets : []) {
    const clean = typeof w === 'string' ? w.trim() : '';
    if (clean && isValidSolanaAddress(clean) && !seen.has(clean)) {
      seen.add(clean);
      uniqueWallets.push(clean);
      if (uniqueWallets.length >= 40) break;
    }
  }

  if (uniqueWallets.length === 0) {
    return { slot: null, rpcUrl: null, accountTypes: {}, excludedAccounts: [] };
  }

  const { result, rpcUrl } = await solanaRpcCall(
    'getMultipleAccounts',
    [
      uniqueWallets,
      { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' },
    ],
    { env, subrequestCounter }
  );

  const slot = result?.context?.slot ?? null;
  const values = Array.isArray(result?.value) ? result.value : [];
  const accountTypes = {};
  const excludedAccounts = [];

  for (let i = 0; i < uniqueWallets.length; i++) {
    const wallet = uniqueWallets[i];
    const acc = values[i] || null;

    if (SOLANA_CONSTANTS.KNOWN_DEX_PROGRAMS[wallet]) {
      accountTypes[wallet] = 'DEX_LP_OR_PDA';
      excludedAccounts.push({
        wallet,
        shortWallet: shortAddress(wallet),
        reason: 'Known DEX / Protocol Program',
        programName: SOLANA_CONSTANTS.KNOWN_DEX_PROGRAMS[wallet],
      });
      continue;
    }

    if (!acc || (acc.owner === SOLANA_CONSTANTS.SYSTEM_PROGRAM_ID && !acc.executable)) {
      accountTypes[wallet] = 'EOA';
      continue;
    }

    if (
      acc.owner === SOLANA_CONSTANTS.SQUADS_V3_PROGRAM_ID ||
      acc.owner === SOLANA_CONSTANTS.SQUADS_V4_PROGRAM_ID
    ) {
      accountTypes[wallet] = 'SQUADS_MULTISIG';
      continue;
    }

    const knownOwnerName = SOLANA_CONSTANTS.KNOWN_DEX_PROGRAMS[acc.owner];
    if (knownOwnerName) {
      accountTypes[wallet] = 'DEX_LP_OR_PDA';
      excludedAccounts.push({
        wallet,
        shortWallet: shortAddress(wallet),
        reason: 'DEX LP Vault / Pool Account',
        programName: knownOwnerName,
      });
      continue;
    }

    if (acc.executable === true) {
      accountTypes[wallet] = 'DEX_LP_OR_PDA';
      excludedAccounts.push({
        wallet,
        shortWallet: shortAddress(wallet),
        reason: 'Executable Program Account',
        programName: shortAddress(acc.owner),
      });
      continue;
    }

    if (
      acc.owner === SOLANA_CONSTANTS.TOKEN_PROGRAM_ID ||
      acc.owner === SOLANA_CONSTANTS.TOKEN_2022_PROGRAM_ID
    ) {
      accountTypes[wallet] = 'DEX_LP_OR_PDA';
      excludedAccounts.push({
        wallet,
        shortWallet: shortAddress(wallet),
        reason: 'Token Account / Vault PDA',
        programName:
          acc.owner === SOLANA_CONSTANTS.TOKEN_2022_PROGRAM_ID
            ? 'Token-2022 Program'
            : 'SPL Token Program',
      });
      continue;
    }

    accountTypes[wallet] = 'DEX_LP_OR_PDA';
    excludedAccounts.push({
      wallet,
      shortWallet: shortAddress(wallet),
      reason: 'Program-Owned PDA / Vault',
      programName: shortAddress(acc.owner),
    });
  }

  return { slot, rpcUrl, accountTypes, excludedAccounts };
}

/**
 * Deterministic 32-byte Base58 reference key for Zero-DB on-chain receipt indexing.
 */
export async function deriveReferenceKey(mint) {
  const cleanMint = assertValidSolanaAddress(mint, 'mint');
  const data = new TextEncoder().encode(`whogotpaid:v1:${cleanMint}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return encodeBase58(new Uint8Array(digest));
}

function parseMemoEntry(rawMemo) {
  const cleanMemo = String(rawMemo || '').replace(/^\[\d+\]\s*/, '').trim();
  if (cleanMemo.startsWith('WGP1|')) {
    return { memo: cleanMemo, kind: 'FACT_STAMP', authorNote: '' };
  }
  if (cleanMemo.startsWith('WGPC|')) {
    const match = cleanMemo.match(/\|NOTE:(.*)$/);
    return {
      memo: cleanMemo,
      kind: 'COUNTER_CLAIM',
      authorNote: match ? match[1].trim() : '',
    };
  }
  return { memo: cleanMemo, kind: 'MEMO', authorNote: '' };
}

/**
 * Queries Zero-DB on-chain Fact-Stamp & Counter-Claim receipts via getSignaturesForAddress(referenceKey).
 */
export async function fetchOnChainReceipts({ mint, env, subrequestCounter }) {
  const referenceKey = await deriveReferenceKey(mint);
  const { result, rpcUrl } = await solanaRpcCall(
    'getSignaturesForAddress',
    [referenceKey, { limit: 10, commitment: 'confirmed' }],
    { env, subrequestCounter }
  );

  const list = Array.isArray(result) ? result : [];
  const receipts = list
    .filter((item) => item && typeof item.signature === 'string')
    .map((item) => {
      const parsed = parseMemoEntry(item.memo);
      return {
        signature: item.signature,
        slot: item.slot ?? null,
        blockTime: item.blockTime ?? null,
        memo: parsed.memo,
        kind: parsed.kind,
        authorNote: parsed.authorNote,
        solscanUrl: `https://solscan.io/tx/${item.signature}`,
      };
    });

  return { referenceKey, rpcUrl, receipts };
}

export async function getLatestBlockhash({ env, subrequestCounter } = {}) {
  const { result, rpcUrl } = await solanaRpcCall(
    'getLatestBlockhash',
    [{ commitment: 'confirmed' }],
    { env, subrequestCounter }
  );

  const blockhash = result?.value?.blockhash;
  if (!blockhash) {
    throw new Error('Solana RPC getLatestBlockhash returned missing blockhash.');
  }

  return {
    blockhash,
    lastValidBlockHeight: result?.value?.lastValidBlockHeight ?? null,
    slot: result?.context?.slot ?? null,
    rpcUrl,
  };
}

export async function getWalletSolSummary({ wallet, env, subrequestCounter }) {
  const cleanWallet = assertValidSolanaAddress(wallet, 'wallet');
  const [acctRes, sigsRes] = await Promise.all([
    solanaRpcCall(
      'getAccountInfo',
      [
        cleanWallet,
        { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' },
      ],
      { env, subrequestCounter }
    ).catch(() => ({ result: null, rpcUrl: null })),
    solanaRpcCall(
      'getSignaturesForAddress',
      [cleanWallet, { limit: 25, commitment: 'confirmed' }],
      { env, subrequestCounter }
    ).catch(() => ({ result: [], rpcUrl: null })),
  ]);

  const value = acctRes?.result?.value || null;
  const lamports = value ? Number(value.lamports ?? 0) : acctRes?.result ? 0 : null;
  const sigs = Array.isArray(sigsRes?.result) ? sigsRes.result : [];
  const owner = value?.owner || SOLANA_CONSTANTS.SYSTEM_PROGRAM_ID;
  const executable = Boolean(value?.executable);

  let accountType = 'EOA';
  if (
    owner === SOLANA_CONSTANTS.SQUADS_V3_PROGRAM_ID ||
    owner === SOLANA_CONSTANTS.SQUADS_V4_PROGRAM_ID
  ) {
    accountType = 'SQUADS_MULTISIG';
  } else if (owner !== SOLANA_CONSTANTS.SYSTEM_PROGRAM_ID || executable) {
    accountType = 'DEX_LP_OR_PDA';
  }

  return {
    wallet: cleanWallet,
    slot: acctRes?.result?.context?.slot ?? null,
    rpcUrl: acctRes?.rpcUrl || sigsRes?.rpcUrl || null,
    lamports,
    solBalance: lamports == null ? null : roundTo(lamports / 1e9, 4),
    owner,
    executable,
    accountType,
    recentTxCount: sigs.length,
    latestSignature: sigs[0]?.signature || null,
    latestBlockTime: sigs[0]?.blockTime || null,
  };
}
