# WhoGotPaid

[![MIT](https://img.shields.io/badge/License-MIT-0D0D0C.svg)](https://opensource.org/licenses/MIT) · [Open Live Broadsheet](https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev) · [Watch Demo](https://youtu.be/2SzXMCF6zrA) · [Download Video](https://github.com/janitestkr-collab/whogotpaid/releases/download/v1.0.0/demo-whogotpaid.mp4)

**Every Solana token chart shows price. WhoGotPaid shows who actually got paid.**

Powered by live CoinGecko Analyst top-trader PnL, holder cost basis, and 30-day holder curves on Solana, WhoGotPaid strips CEX vaults and HFT/MEV routers to expose real whale cash-out ceilings, plots any wallet directly on **The Extraction Canyon**, and exports verifiable 1200×630 forensic cards and Solana Blink fact-stamps.

## Live Analyst Proof (`$TRUMP`, Snapshot `2026-12-13 00:10 UTC` · Solana Slot `#480,801,470`)

| Forensic Metric | Live Reading | Tracked Cohort & Scope |
| --- | --- | --- |
| **Audited Winners' Realized Profit & COR** | **`$416.3M` · `90.2%` cashed out** | Profit-weighted exit share across `20` profitable non-bot winners after stripping `24` HFT/MEV bots (`92.8%` bot volume). |
| **House-Money Overhang (HMO)** | **`100.0%` across `14` DEX whales** | Realized gains cover 100% of remaining purchase cost in the `14`-wallet audited DEX cost-basis cohort after excluding `38` CEX/transfer vaults. |
| **Underwater Value & 30d Price** | **`76.6%` UWS · `-21.4%` 30d price** | Within the `14`-wallet audited DEX holder sample (out of `694,318` total on-chain addresses), `76.6%` of tracked value sits below weighted DEX avg cost (`$2.377`, `HDS 73/100 · CROWD HARVESTED`). |

## 60-Second Walkthrough (3 Clicks to Aha)

1. **Read the above-the-fold verdict & Extraction Canyon:** Open [WhoGotPaid](https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev) (`$TRUMP` default, or switch to `$FARTCOIN`, `$CLAUDIA`, `$SPX`, `$WIF`, `$JUP`, or paste any Solana mint/wallet).
2. **Compare average cost in 1 click:** Click **`Compare Avg Holder Cost`** or **`Compare Top Whale Exit`** (or paste any Solana address) directly above **Exhibit A** to draw the horizontal **`AVG COST`** line across the canyon against the winner weighted average sell price (dated markers appear only when a verified first-buy date exists).
3. **Export proof or stamp on-chain:** Click **`Export 1200×630 Forensic Card`** for a 2× Retina newsprint PNG with SHA-256 digest, **`Stamp On-Chain`** for a Solana Actions v2.1.3 SPL Memo Blink, or **`Sources [1-6]`** to inspect every substituted formula and excluded LP/HFT account.

![WhoGotPaid live broadsheet hero and Extraction Canyon](docs/screenshots/01-broadsheet-hero.png)

![One-click horizontal average cost comparison on The Extraction Canyon](docs/screenshots/02-paystub-ledger-and-pedigree.png)

## CoinGecko Analyst × Solana Architecture

- **CoinGecko Analyst & GeckoTerminal (`src/clients/coingecko.mjs`):** Combines `/onchain/networks/solana/tokens/{mint}/top_traders`, `/top_holders?include_pnl_details=true`, `/holders_chart?days=30`, `/ohlcv/day`, gated `/liquidity_events` (PumpSwap & Meteora DAMM v2), and `/wallets/{wallet}/pnl` with deterministic behavioral HFT/MEV bot filtering and CEX vault exclusion (`src/engine/forensics.mjs`).
- **Solana Mainnet RPC & Blinks (`src/solana/rpc.mjs`, `src/solana/memo-tx.mjs`, `src/routes/actions.mjs`):** Verifies SPL Token / Token-2022 mint & freeze authorities via `getAccountInfo(jsonParsed)`, filters LP/PDA program accounts via `getMultipleAccounts`, queries zero-DB on-chain receipts via deterministic reference keys (`getSignaturesForAddress`), and builds unsigned Legacy SPL Memo transactions via Solana Actions v2.1.3 ([Try live Fact-Stamp Blink on dial.to](https://dial.to/?action=solana-action:https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev/api/actions/stamp/6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN)).
- **Zero-Dependency Edge Runtime (`src/worker.mjs`):** Runs on Cloudflare Workers with Edge Cache, 850/day KV write breaker for `/r/:slug` OG permalinks, <3ms zero-WASM SVG widgets (`/api/widget/:mint.svg`), and strict CSP/security headers. [Architecture diagram](docs/architecture.svg)

![Fact-Check Drawer with substituted formulas and excluded accounts](docs/screenshots/03-fartcoin-factcheck-drawer.png)

![1200x630 Forensic Evidence Card export studio](docs/screenshots/04-evidence-card-and-drawer.png)

## Run Locally

Zero dependencies (`npm install` not required) — runs the exact Worker router on loopback with Node.js 20+/24:

```sh
npm test
npm start
```

Open `http://127.0.0.1:3854` (keyless local runs display clearly labeled sample dossiers alongside live public quotes; set `COINGECKO_API_KEY` from `.env.example` for live Analyst mode).

## Scope

Forensic metrics (HDS, COR, HMO, LCAS, UWS) are WhoGotPaid calculations computed live from CoinGecko Analyst and Solana RPC; keyless local runs fall back to clearly labeled sample dossiers. SPL Memo Blinks stamp a SHA-256 report digest on-chain without custodial execution.

[Data provided by CoinGecko](https://www.coingecko.com/en/api)
