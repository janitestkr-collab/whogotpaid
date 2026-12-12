# WhoGotPaid

[![MIT](https://img.shields.io/badge/License-MIT-141413.svg)](https://opensource.org/licenses/MIT) · [Open the report](https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev) · [Watch the demo](https://youtu.be/2SzXMCF6zrA) · [Download the video](https://github.com/janitestkr-collab/whogotpaid/releases/download/v1.0.0/demo-whogotpaid.mp4)

A token can attract new holders while early buyers are selling. WhoGotPaid separates two questions. **Which way did recent trades flow? How much of their cost have earlier buyers recovered?** A pool can answer the first question. The second needs wallet history.

> The video uses an earlier scoring method. Its wallet stories and cash-out figures are examples. Check the source badge on each current report before interpreting the score.

## Read a report

1. Choose TRUMP or enter a Solana mint. At the top, inspect the price, source, time window and buy/sell counts. A missing feed is marked unavailable.
2. Open a numbered citation. **CoinGecko Analyst** identifies reports calculated from available wallet data. In a keyless run, the six presets show **Illustrative wallet history** alongside any fresh market observations. **Pool data only** means there is no wallet score.
3. Select a wallet from the ledger to locate its entry on the chart. Compare the average purchase price with the selling range. The public report cannot establish who owns a wallet.
4. On a scored report, choose **Export 1200×630 PNG**. Example cards carry an illustration label. The sources panel shows the report digest.

## How CoinGecko API is used

The [market client](src/clients/coingecko.mjs) reads Solana pools and recent swaps via GeckoTerminal and CoinGecko. It counts each trade once and checks which side contains the requested mint. If the pool feed fails, a recent CoinGecko price can still appear without the swap breakdown. A rate limit never implies zero selling.

Where eligible wallet data exists, the [calculation](src/engine/forensics.mjs) weights exit fractions by realized profit and recovered costs by remaining position value. A 75% cost-coverage result does not mean 75% of wallets have sold. The score uses holder changes when enough history exists and a separate short-history formula otherwise. These are WhoGotPaid calculations.

## How Solana is used

A mint identifies the asset. Account and supply checks help interpret token and wallet data. The [Fact-Stamp Action](https://dial.to/?action=solana-action:https://whogotpaid.quiet-ledger-27a12e8884b5.workers.dev/api/actions/stamp/6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN) prepares an unsigned SPL Memo referencing the report. The digest checks integrity and does not establish that the underlying claims are true.

## Run locally

Use Node.js 24 and a network connection. No installation, wallet or keys are required. Leave the optional Worker settings in [.env.example](.env.example) unset. Public data can be throttled. Use **Retry quote** when it becomes available.

```sh
npm test
npm start
```

Open [the local report](http://127.0.0.1:3854). Local storage is temporary.

## Built from 1 December

This version pairs available market observations with a wallet ledger, a linked cost chart, citations, an exportable card and a Solana Action. [Architecture](docs/architecture.svg)

## Screenshots

Local preview, 12 December 2026. Prices and availability change.

![Live swaps above an illustrative wallet report](docs/screenshots/01-broadsheet-hero.png)

![Example entry on the cost chart](docs/screenshots/02-paystub-ledger-and-pedigree.png)

![Source, formula and calculation for a citation](docs/screenshots/03-fartcoin-factcheck-drawer.png)

![Share card with an example disclosure](docs/screenshots/04-evidence-card-and-drawer.png)

[Data provided by CoinGecko](https://www.coingecko.com/en/api)
