# WhoGotPaid — The Solana Harvest & Cost-Basis Broadsheet

[![License: MIT](https://img.shields.io/badge/License-MIT-141413.svg)](https://opensource.org/licenses/MIT)

- **Live Application:** [https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev](https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev)
- **Demo Video (2:28, 1080p):** [Watch on YouTube](https://youtu.be/r9H4VixkbOs) · [MP4 Mirror (`v1.0.0`)](https://github.com/janitestkr-collab/whogotpaid/releases/download/v1.0.0/demo-whogotpaid.mp4)
- **Solana Actions Blink:** [Preview on dial.to (`$TRUMP`)](https://dial.to/?action=solana-action:https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev/api/actions/stamp/6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN)
- **Data Attribution:** [Data provided by CoinGecko](https://www.coingecko.com/en/api)

> *"Everyone stares at holder counts. Nobody checks who already got paid."*

**WhoGotPaid** is a zero-dependency, interactive Solana forensic data-journalism studio styled as a warm archival financial broadsheet (`#FBF8F3`). Paste **any Solana token mint** or **personal Solana wallet address** and within 5 seconds audit whether surging holder counts reflect genuine conviction—or whether early top-trader winners already cashed out into retail inflows while remaining whales sit on risk-free house money.

Every figure is deterministic, citation-backed (`[1]`–`[6]`), and exportable as a **2× Retina 1200×630 PNG Evidence Card**, a **verifiable `/r/:slug` OG permalink**, an **embeddable live SVG widget**, or an **on-chain Solana Actions v2.1.3 Blink Fact-Stamp / Counter-Claim**.

---

## Architecture

![Architecture](docs/architecture.svg)

---

## Screenshots

| Forensic Broadsheet Hero & Extraction Canyon | Paystub Ledger, Cap-Table & Pedigree Check |
| --- | --- |
| ![Broadsheet Hero & Extraction Canyon](docs/screenshots/01-broadsheet-hero.png) | ![Paystub Ledger & Cap-Table](docs/screenshots/02-paystub-ledger-and-pedigree.png) |

| `$FARTCOIN` House-Money Audit & Fact-Check Drawer | 1200×630 Forensic Evidence Card Studio |
| --- | --- |
| ![FARTCOIN & Fact-Check Drawer](docs/screenshots/03-fartcoin-factcheck-drawer.png) | ![1200x630 Evidence Card Studio](docs/screenshots/04-evidence-card-and-drawer.png) |

---

## How CoinGecko API is Used

All CoinGecko requests execute **exclusively inside the Cloudflare Worker server-side proxy** (`src/clients/coingecko.mjs`). No CoinGecko API key is ever bundled, logged, or exposed to browser code; production injects `COINGECKO_API_KEY` via `wrangler secret put`.

WhoGotPaid orchestrates **6 CoinGecko Analyst on-chain endpoints** (`pro-api.coingecko.com/api/v3` via `x-cg-pro-api-key`) to compute metrics impossible to replicate with public price feeds or raw RPC alone:

| # | CoinGecko Analyst Endpoint | Role in WhoGotPaid |
| --- | --- | --- |
| 1 | `GET /onchain/networks/solana/tokens/{addr}?include=top_pools` | Live spot price, FDV, 24h volume/delta, top pool address, and `dex_id` (used to gate `liquidity_events`). |
| 2 | `GET /onchain/networks/solana/tokens/{addr}/top_holders?holders=40&include_pnl_details=true` | Top-40 holder balances with genesis-to-present `average_buy_price_usd`, `realized_pnl_usd`, and `unrealized_pnl_usd` combined with retained non-bot winners to form the verified DEX cost-basis whale cohort (**HMO**, **UCG**, **UWS**, transparently excluding null-PnL CEX/transfer vaults). |
| 3 | `GET /onchain/networks/solana/tokens/{addr}/top_traders?traders=50&sort=realized_pnl_usd_desc&include_address_label=true` | Lifetime top realized winners, exited vs. remaining exposure, AMM/MEV address labels, and behavioral HFT/MEV bot filtering powering **COR**, **WSM**, and **BOT / MEV CHURN** detection. *(Pre-2023 / base assets gracefully bypass empty `top_traders` without error.)* |
| 4 | `GET /onchain/networks/solana/tokens/{addr}/holders_chart?days=30` | 30-day daily unique holder curve forming the shaded retail wave in **The Extraction Canyon** and powering **LCAS** & **PHD**. |
| 5 | `GET /onchain/networks/solana/tokens/{addr}/ohlcv/day?limit=90&include_inactive_source=true` | Unbroken daily OHLCV across migrated/inactive pools (e.g., Pump.fun bonding curve → PumpSwap/Raydium) rendered with dashed pre-migration segments so early winner buy floors align cleanly. |
| 6 | `GET /onchain/wallets/{addr}/pnl?networks=solana` + `GET /onchain/networks/solana/pools/{pool}/liquidity_events` | Cross-token winner **Pedigree Check** (`SINGLE-TOKEN SNIPER` vs. `SERIAL HARVESTER`), **Personal Wallet Paystub (`/w/:wallet`)**, inline **"Plot My Wallet"** chart pins, and liquidity add/remove pins **strictly gated to `dex_id ∈ {"pumpswap", "meteora-damm-v2"}`** to eliminate unsupported-DEX errors. |

### Transparent `PUBLIC_FALLBACK` & Verified Snapshot Degradation
- When `COINGECKO_API_KEY` is present, the Worker automatically serves **`LIVE COINGECKO ANALYST + SOLANA RPC`**.
- When running keyless locally or during a `429` rate limit, WhoGotPaid degrades cleanly with zero fabricated numbers:
  - **6 Flagship Tokens** (`$TRUMP`, `$FARTCOIN`, `$CLAUDIA`, `$SPX`, `$WIF`, `$JUP`) overlay live GeckoTerminal Public v2 prices/OHLCV and live Solana Mainnet RPC audits onto pre-verified Analyst snapshots (`VERIFIED SNAPSHOT + LIVE RPC`).
  - **Any arbitrary Solana mint** falls back transparently to GeckoTerminal Public v2 (`tokens`, `pools/{pool}/trades` 300-trade tape, `ohlcv/day`) + live Solana RPC audit (`PUBLIC 300-TRADE PREVIEW`).

---

## How Solana is Used

WhoGotPaid connects directly to Solana Mainnet JSON-RPC (`solana-rpc.publicnode.com` with automatic failover to `api.mainnet-beta.solana.com`), intentionally avoiding rate-limited/403-prone `getTokenSupply` and `getTokenLargestAccounts`:

1. **Live SPL / Token-2022 Fine-Print Audit (`getAccountInfo(mint, { encoding: "jsonParsed" })`)**  
   In a single RPC call, WhoGotPaid decodes live `slot`, `supply`, `decimals`, `mintAuthority`, `freezeAuthority`, token program (`SPL Token` vs. `Token-2022`), and Token-2022 TLV extensions (`permanentDelegate`, `transferFeeConfig`, `transferHook`, `defaultAccountState`, `mintCloseAuthority`) directly into every dossier's **Solana On-Chain Fine Print** strip.
2. **Live LP Vault & PDA Hygiene Filter (`getMultipleAccounts`)**  
   Before computing **HMO** or **UCG**, WhoGotPaid inspects candidate top-holder account owners on-chain to filter out DEX liquidity pools (`Raydium`, `Orca`, `Meteora`, `PumpSwap`, `Pump.fun`), burn incinerators, and program-owned PDAs. Every excluded address is transparently auditable in the Fact-Check Drawer's Hygiene Table.
3. **Solana Actions v2.1.3 Blink + Pure-ESM Legacy SPL Memo + Zero-DB On-Chain Ledger**  
   - Endpoints: `GET /actions.json` and `OPTIONS / GET / POST /api/actions/stamp/:mint` with `X-Action-Version: 2.1.3` and `X-Blockchain-Ids: solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`.
   - Pure-ESM Legacy Wire Transaction serializer (`src/solana/memo-tx.mjs`, zero `@solana/web3.js` bundle bloat, `<1ms` Worker CPU, `0 SOL` protocol fee) constructs real signable `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` transactions for:
     - **Action 1 — Stamp Forensic Receipt:** `WGP1|<mint8>|<verdict>|HDS:<score>|COR:<pct>|HMO:<pct>|SLOT:<slot>|SHA:<sha12>`
     - **Action 2 — File Signed Counter-Claim:** Project teams or traders can sign an on-chain 80-character disclosure (e.g., vesting wallet proof).
   - **Zero-DB Reference Key Indexing:** Every Memo instruction includes a deterministic read-only `reference` public key derived from `SHA-256("whogotpaid:v1:" + mint)`. Loading any dossier calls `getSignaturesForAddress(referenceKey)` to display all verified on-chain Fact-Stamps and Counter-Claims with **zero database and zero KV writes**.

---

## Quantitative Forensics & Anti-Hallucination Design

All scores and editorial headlines are **100% deterministic**—no LLM hallucination layer is used.

- **Cash-Out Ratio (`COR`):** Realized-profit-weighted liquidation fraction across Top-20 non-bot winners.
- **House-Money Overhang (`HMO`):** Value-weighted Principal Recovery Ratio (`PRR = clip(max(realized, 0) / remainingCost, 0, 1)`) across RPC-hygiene-verified Top-40 human holders.
- **Late Crowd Arrival Share (`LCAS`) & Price-Holder Divergence (`PHD`):** Measures the share of net positive 30-day holder growth occurring near or above winners' weighted exit ceiling (`winnerAvgSellUsd`) and divergence between holder growth and price return.
- **Underwater Cap-Table Gravity (`UCG` / `UWS`):** Share of Top-40 human whale value trapped below average buy cost (breakeven sell-wall pressure).
- **Composite Harvest Divergence Score (`HDS` ∈ `[0, 100]`):**  
  `HDS = 100 × (0.35·COR + 0.25·HMO + 0.25·LCAS + 0.15·max(PHD, 0))` *(automatically re-normalized when `<2` days of holder history exist, with a `SHORT HISTORY` flag)*.
- **6 Archival Editorial Verdicts:** `CROWD HARVESTED`, `HOUSE-MONEY OVERHANG`, `SILENT DISTRIBUTION`, `UNDERWATER STANDOFF`, `CONVICTION ACCUMULATION`, and `BOT / MEV CHURN`.
- **Progressive Disclosure Citations (`[1]`–`[6]`):** Every headline figure and KPI links to a clickable citation chip that opens the right-hand **Fact-Check Drawer**, highlighting the exact formula, substituted numbers, sanitized endpoint, UTC timestamp, Solana slot, excluded LP/PDA accounts, SHA-256 report digest, and a collapsed raw verified payload.

---

## Local Setup & Verification

WhoGotPaid has **zero npm runtime or dev dependencies** (`dependencies: {}`, Node.js `>= 20.0.0`).

```bash
# 1. Copy environment template (leave COINGECKO_API_KEY blank for PUBLIC_FALLBACK + flagship snapshot mode)
cp .env.example .env

# 2. Run unit & integration test suites (Forensics math + Solana RPC/Blink/OG routes)
npm test

# 3. Verify browser ES module syntax
node --check public/app.js public/canyon-chart.js public/evidence-canvas.js public/wallet-mode.js

# 4. Run locally with Cloudflare Wrangler
npx wrangler dev

# 5. Deploy to Cloudflare Workers (set Analyst key securely as a Worker secret)
npx wrangler secret put COINGECKO_API_KEY
npx wrangler deploy
```

### Cloudflare Workers Free-Tier Efficiency
- **Subrequests / Request:** `0` on Edge Cache hit (`caches.default`, 15m TTL) / `≤ 8` on cold full audit.
- **Worker CPU:** `< 3.5 ms` per request (0ms server WASM; 1200×630 PNG Evidence Cards render client-side via 2× Retina HTML5 `<canvas>` and are deduplicated into KV only on explicit `Publish Permalink`).
- **KV Safety Guard:** Soft daily write cap (`850 / day`) well within Cloudflare Free Tier limits.

---

## Attribution & License

- **Data Attribution:** [Data provided by CoinGecko](https://www.coingecko.com/en/api).
- **Custom Metric Disclaimer:** *Harvest Divergence Score (HDS), COR, HMO, LCAS, UWS, and editorial verdicts are proprietary WhoGotPaid forensic calculations derived from CoinGecko and Solana RPC data — not official CoinGecko fields.*
- **License:** Released under the [MIT License](https://opensource.org/licenses/MIT).
