# Wickback — Perp Risk and Cover

Wickback combines a read-only exit rehearsal with optional onchain **Pyth price-touch cover** for Solana perp traders. Cover pays a fixed USDC amount when Pyth reports the selected trigger during the cover window. It does not verify that a trading venue liquidated the position.

## One workflow

1. Open **Rehearse exit** to enter a position or import a public isolated Pacifica position.
2. Stress price and visible order-book depth together. Review modeled fills, residual exposure, fees, slippage, breaking point, and venue constraints. For imported Jupiter Perps positions, request a current unsigned close quote alongside the separate pool-capacity stress estimate.
3. Compare Pacifica and Phoenix, inspect live exit capacity, check collateral on Solana, and save/export/replay the scenario if useful.
4. Choose **Cover this risk** to carry the venue-reported liquidation price (when available) or modeled breaking point into the Wickback cover form. Review and edit the trigger, payout, and duration before signing.
5. Buy cover with devnet test USDC. A qualifying Pyth touch can be permissionlessly settled to the owner's wallet; the keeper can arm and settle it automatically. An optional early-trigger suggestion can place the trigger closer to spot than the venue-reported liquidation level, at a potentially higher premium.

The rehearsal and cover modes have different guarantees. Pyth price-touch cover pays if Pyth reports its chosen trigger, whether or not a venue liquidates; an oracle update can miss a brief wick. The new Pacifica-confirmed mode pays only after Wickback's dedicated attestor verifies an account-specific liquidation record. That mode trusts Pacifica's API history and Wickback's signer. Its premium is an operator-set per-day rate, not a market-discovered or actuarial quote. The program upgrade is deployed on devnet and the attestor is configured (100 bps/day), but new Pacifica-confirmed purchases are paused in the app until each purchase is bound to a verified open position with the payout capped at that position's margin. Without that binding, a buyer could deliberately liquidate a tiny position to collect a large fixed payout. Pricing volatility for Pyth cover is operator-set; when enabled, the admin keeper checks hourly and targets at least 1.1× Pacifica's realised 24-hour volatility, rounded to 1% steps, subject to the market floor and 300% cap.

## Included features

**Exit rehearsal:** Pacifica and Phoenix markets; public isolated-position import; price and depth stress; partial fills and residual exposure; slippage, fee, funding and collateral assumptions; largest fully filling order; reduction comparisons; breaking point; live Pacifica capacity monitor, history and alerts; wallet collateral read over Solana RPC; onchain Phoenix market-account verification; venue comparison; shareable rehearsal links; local save/export/import with integrity-checked replay; unsigned order planning; glossary; Chrome side-panel extension.

**Wickback cover:** configurable Pyth trigger cover; separate Pacifica-confirmed liquidation cover; Pacifica/Jupiter position import; optional early-trigger suggestions for price-touch cover; fixed payout and duration; Pyth probability pricing for price-touch and operator-set per-day rates for Pacifica cover; underwriter vault deposit/withdraw; cover portfolio and market activity; demo wallet and devnet faucet; keeper settlement/expiry; onchain transaction links and payout confirmations.

## Run

Requires Node.js 22.12+ and npm.

```sh
npm install
npm run dev
```

Open the local URL printed by Vite. The rehearsal workspace is at `/rehearse`; the cover, portfolio, underwriter and market pages are in the Wickback navigation.

Build the browser extension with `npm run build:extension`, then load `extension-build/` in Chrome using developer mode.

## Network and account notes

- Cover contracts use Solana devnet and test USDC. They are unaudited.
- Rehearsal market and position reads use the public Pacifica and Phoenix APIs. The collateral panel reads public Solana mainnet RPC state.
- Rehearsal does not submit orders. Its book depth, liquidation and fill values are not guarantees.
- Pyth price-touch cover pays on its oracle condition after arming; it does not verify that a venue liquidated the position.
- Pacifica-confirmed cover: deployed and configured on devnet, purchases paused (shown as "coming soon") pending position binding. Settlement needs server-side `PACIFICA_ATTESTOR_KEYPAIR`.
- Jupiter's current close quote is a read-only quote for the imported position at request time. It is not signed or submitted and can change before execution. It is shown separately from the pool-capacity stress estimate.
- Pricing volatility is not market-discovered: it is an admin-controlled market parameter. The keeper's hourly update policy applies only when the keeper is configured with an admin key and data is available.
- The vault requires underwriters; capital backing active covers remains locked until settlement.

The rehearsal model notes are in `docs/rehearsal/`. The Pacifica event-cover integration notes are in `docs/PACIFICA-VERIFIED-COVER.md`. The original Wickback protocol notes are preserved in `docs/WICKBACK-PROTOCOL.md`; the onchain program source is in `programs/tripwire/`.

After deploying the program upgrade, initialize/rotate the dedicated Pacifica attestor with `PACIFICA_ATTESTOR_KEYPAIR='[64-byte JSON array]' PACIFICA_PREMIUM_RATE_BPS_PER_DAY=300 ADMIN_KEYPAIR='[64-byte JSON array]' npm run configure:pacifica-attestor`. The example rate is 3% per day and is only an operator setting, not a recommendation. Configure the same attestor key as the server's `PACIFICA_ATTESTOR_KEYPAIR`. Keep both secrets out of source control; the admin and attestor keys must be different.
