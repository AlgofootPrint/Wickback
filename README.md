# Wickback: plan the exit, cover the wick

**A risk desk for Solana perp traders.** Rehearse how your position would actually exit in a thin book, then buy onchain cover that pays a fixed USDC amount if Pyth's price on Solana touches your trigger before the cover ends. No claims, no committee. The payout lands in your wallet within seconds.

![Wickback: Get paid when the wick hits](docs/screenshots/00-hero.png)

| | |
|---|---|
| **Live app** | **[wickback.vercel.app](https://wickback.vercel.app)** (no wallet needed: use *Try demo wallet*) |
| **Program (devnet)** | [`6bVG5XpoabGQvdaA8KRmQEPkgfTu5WqrYGjCiXrz4DPR`](https://explorer.solana.com/address/6bVG5XpoabGQvdaA8KRmQEPkgfTu5WqrYGjCiXrz4DPR?cluster=devnet) |
| **Network** | Solana devnet, test USDC from the in-app faucet. Unaudited hackathon software. |
| **Built for** | Solana *Perps and Prediction Markets* hackathon, December 2026 |
| **Stack** | Anchor 0.32 program · Pyth sponsored price accounts · React + Vite · Solana wallet adapter (Solflare) · GitHub Actions keeper |

**Contents:**
- [Proof on devnet](#proof-a-real-payout-on-devnet)
- [The problem](#the-problem)
- [How it works](#how-it-works)
- [Screenshots](#screenshots)
- [Pricing](#pricing)
- [Security model](#security-model)
- [Architecture](#architecture)
- [Program instructions](#program-instructions)
- [Tests](#tests)
- [Run it](#run-it-locally)
- [Limits](#honest-limits)
- [Roadmap](#roadmap)

---

## Proof: a real payout on devnet

A real cover, settled by the keeper running in GitHub Actions. Nobody did anything after the purchase:

| Step | Transaction | Signed by |
|---|---|---|
| Buy: short SOL, trigger $61.93, $100 payout | [`4uWUbq4n…`](https://explorer.solana.com/tx/4uWUbq4nVBpwpqGn2PYsBELNBoZzzcztNwDekqW3vZANLMnermdhEjhpbMkSDqMZr1gpzEUJEhjytX9N9WNDX8dR?cluster=devnet) | trader |
| Arm on the next Pyth update | [`4qQj78m6…`](https://explorer.solana.com/tx/4qQj78m6ahTGzHcot8ynZbNFdo7dZszBRSFWhDJRM2fsWn57Qgfc5ibCZmAgenthtNNkEdGFGu8Lf83ZeRjqQC69?cluster=devnet) | keeper |
| SOL touches $61.96: payout | [`cZLP9jwz…`](https://explorer.solana.com/tx/cZLP9jwzWKG6xK7QftXyBEcWHA2Le1x3S16Pn24VvLW85PV97Q6NQjQYCEQKmxuE8fnowE6jBW28r6RhSNjBhbb?cluster=devnet) | keeper |

The trader's USDC went from **854.45 to 954.45**. You can see the cover in the app at `#/cover/5FWmkaWkDHm3j3cjWGgQLSPnWv44hB9rAbANTz2iqcQH`, with its onchain timeline: Bought → Started → Paid out.

![A paid-out cover with its onchain timeline](docs/screenshots/04-cover-paid-out.png)

---

## The problem

A leveraged trader's worst moment is a wick through their liquidation price. The margin is gone in seconds, and today there's nothing to buy that pays out when it happens.

- **Stop-losses** fill late, in the same thin books that caused the wick.
- **Adding margin** ties up capital that sits idle most of the time.
- **Exit size is invisible.** Most traders don't know how much of their position the book can absorb until they try to close it under stress.

Wickback answers both halves: *how bad would my exit be?* and *what if the wick hits anyway?*

## How it works

Wickback is one two-step workflow.

### Step 1: Rehearse the exit (read-only)

![Exit rehearsal](docs/screenshots/01-rehearse-exit.png)

- **Bring in a position.** Enter one, or import a public isolated position from **Pacifica**. Markets come from **Pacifica**, **Phoenix** and **Jupiter Perps**.
- **Stress it.** Move price and visible order-book depth together. The tool models fills, partial fills and the exposure left over, plus slippage, fees, funding, and your collateral and liquidation assumptions.
- **Find the breaking point and the largest order that fills in full.** Compare venues, check collateral on Solana mainnet RPC, and verify Phoenix market accounts on chain.
- **Get a Jupiter quote.** For imported Jupiter positions, request a current unsigned close quote next to the separate pool-capacity stress estimate.
- **Save, export or share** a rehearsal. Imported files are integrity-checked, and a scenario can be replayed later. A Chrome side-panel extension build is included.

Nothing in step 1 submits an order.

### Step 2: Cover the risk (onchain)

![Cover builder](docs/screenshots/02-cover-builder.png)

1. **Set the trigger.** **Continue to cover** carries over the venue's liquidation price, or the modelled breaking point. You can also pick SOL, BTC or ETH, long or short, and type a trigger or drag the red wire on the chart. A calculator estimates your liquidation price from your leverage if you don't know it.
2. **Choose a payout and a length** (15 minutes to 7 days). The program prices the cover on chain from the live Pyth price and the market's volatility. The app shows the same quote before you sign, and a parity test keeps the two identical.
3. **Review in plain language.** The review sheet says exactly when the cover pays and when it does not.

   ![Review sheet](docs/screenshots/03-review-sheet.png)

4. **Cover starts on the next Pyth update.** The keeper arms it on the first newer oracle update. If that update already shows the price past the trigger, the cover is voided and the premium refunded.
5. **Get paid on a touch.** When a Pyth price account on Solana shows the price at or through the trigger inside the cover window, **anyone** can call `trigger`. The payout goes straight to the cover owner. The keeper does this automatically, and the owner can also do it from the app.

> **What Wickback is and isn't:** Wickback pays on the **oracle price touch**, not on your exchange's liquidation event. Set the trigger where you'd be liquidated and the two line up. A wick that happens entirely between two Pyth updates is not a touch. The cover is independent of any venue position and is not proof of liquidation.

### Underwriters

![Underwriter vault](docs/screenshots/05-underwrite.png)

- **The vault takes the other side.** Underwriters deposit USDC, receive vault shares, and earn every premium.
- **Every open payout is fully collateralised.** The program refuses new cover beyond **80% utilisation**.
- **Locked capital can't be withdrawn.** Capital backing open covers stays locked until those covers settle.
- **The share price shows the return so far.** The vault chart plots premiums earned against payouts made.

### Other features

- **Portfolio:** your covers with live status (waiting to start, active, touched, paid, ended untouched) and a claim button if a touch is live.
- **Live market:** every cover on the program, with shareable cover pages (`#/cover/<address>`) and Share and Copy link buttons.
- **Charts:** candlestick or line charts, 1h or 24h, with a full-screen chart view. Live prices come from Pyth on Solana and history from Pacifica candles. If history is unavailable the chart says so and offers a retry.
- **No wallet needed to try it:** **Try demo wallet** in the header creates a devnet wallet in your browser. Then use **Get free devnet SOL for fees** (sponsored) and **Get 1,000 test USDC** (onchain faucet). Solflare and other wallets work through the wallet adapter.
- **Light and dark themes**, a responsive layout down to 320px, keyboard support (including dragging the trigger wire), and reduced-motion support. Accessibility is checked with axe.

| Live market | Light mode | Mobile |
|---|---|---|
| ![Live market](docs/screenshots/06-live-market.png) | ![Light mode](docs/screenshots/07-light-mode.png) | ![Mobile](docs/screenshots/08-mobile.png) |

---

## Pricing

A cover is a **binary touch option**: *"SOL touches $55.00 before Friday 15:00"*. The trader buys YES and the vault sells it.

```
p        = 2 · N( −ln(S/B) / (σ · √T) )        touch probability, driftless lognormal (reflection principle)
rate     = max( p · (1 + spread), minimum premium )
premium  = ceil( payout · rate )                 refused if rate > 90%
```

- **`S` is the edge of Pyth's confidence band nearest the trigger `B`**, so oracle uncertainty is charged to the buyer.
- **`σ` (volatility) is set by the operator for each market.** With an admin key configured, the keeper checks it hourly against Pacifica 15-minute candles. It targets `max(market floor, 1.1 × realised 24h volatility)`, rounded to 100 bps and capped at 300%. It only updates when the target differs from the current setting by 10% or more.
- **Triggers must be at least 1% from the price**, and near-certain touches are refused.
- **The math lives in `quote_premium`** in `programs/tripwire/src/lib.rs`. `N` is computed with Abramowitz–Stegun 7.1.26, so the error is below 1.5e-7. The browser runs the same function, and a test checks the two agree case for case.

## Security model

Cover sold against a lagging oracle invites one obvious attack: buy cover after the market has already crashed through the trigger, priced off the stale pre-crash update. Wickback closes it on chain:

- **Pinned price account.** `buy_cover` prices only from the market's own Pyth sponsored price account, so a buyer can't supply an older update.
- **Freshness.** A price older than 180 s is rejected (`MAX_PRICE_AGE`).
- **Arm on a newer pinned update.** Cover only starts when `arm` sees a Pyth update newer than the purchase price. If that update already shows the trigger crossed, the cover is **voided and the premium refunded**. Touches only count after arming. This is regression-tested in `stale_price_purchase_is_voided_not_paid`.
- **Verified oracle data only.** `trigger` accepts a `PriceUpdateV2` account only if it meets all of these:
  - it is owned by the Pyth receiver program;
  - it is **fully** Wormhole-verified;
  - it is for the market's feed;
  - it was published inside the cover window.

  Foreign-owned, partially verified and wrong-feed accounts are all rejected in tests.
- **The payout can't be redirected.** It always goes to the owner's recorded token account, and a test tries to redirect it.
- **Capacity limits.** Each market has a maximum payout, the vault has an 80% utilisation cap, and withdrawals use worst-case NAV: vault assets minus locked payouts.
- **The keeper is never trusted with funds.** It is permissionless and only calls `arm`, `trigger` and `expire`. Anyone can run it.

### Pacifica-confirmed cover (built, purchases paused)

A second mode pays only on a **verified Pacifica liquidation of your account**, not on a price touch:

- A dedicated attestor checks Pacifica's account history and co-signs `settle_pacifica_cover`.
- Each liquidation event can be used once, enforced by a PDA per event.

**Status:**
- The program upgrade is deployed on devnet.
- The attestor `6bndEAsPaPnz7yckmE9FZ8co2efGpnPgxzH7hn9k53By` is registered at 100 bps/day.
- **New purchases are paused in the app ("coming soon").** First, each purchase must be bound to a verified open position, with the payout capped at that position's margin. Without that binding, a buyer could deliberately liquidate a tiny position to collect a large fixed payout.
- This mode trusts Pacifica's API and Wickback's signer.

Details are in [`docs/PACIFICA-VERIFIED-COVER.md`](docs/PACIFICA-VERIFIED-COVER.md).

## Architecture

```
                ┌──────────────────────────── Browser (React + Vite) ───────────────────────────┐
                │  Step 1: Exit rehearsal          Step 2: Cover builder · Portfolio · Market     │
                │  Pacifica / Phoenix / Jupiter    Underwrite · Cover pages · Demo wallet         │
                └───────┬───────────────────────────────┬───────────────────────────┬────────────┘
       public venue APIs│ (read-only)      Solana RPC   │ sign buy / deposit         │ /api/airdrop (sponsored SOL)
                        ▼                               ▼                            ▼
              Pacifica · Phoenix · Jupiter     ┌──────────── Wickback program (Anchor) ───────────┐
                                               │ Config · Market · Cover · Vault (USDC) · Shares  │
   Pyth sponsored price accounts ─────────────►│ buy_cover · arm · trigger · expire · deposit ... │
   (PriceUpdateV2, Wormhole-verified)          └───────────────▲──────────────────────────────────┘
                                                               │ arm / trigger / expire (permissionless)
                                         Keeper: GitHub Actions, hourly starts, one long-running shift at a time
```

How a cover settles:

```
 buy_cover ──► Cover account (owner, barrier, window, payout)   premium ─► Vault, payout locked
 arm (anyone) ──► next Pyth update after purchase:  safe ⇒ armed;  already crossed ⇒ voided + refund
 trigger (anyone) ── Pyth price ≤ barrier (long) / ≥ barrier (short), armed_at < publish_time ≤ expiry
                  ──► Vault ─► owner's USDC account                         status = Paid
 expire (anyone, after expiry + 10 min grace) ──► payout unlocked           status = Expired
```

**Repository layout:**

| Path | What |
|---|---|
| `programs/tripwire/src/lib.rs` | The Anchor program: pricing, oracle parsing, vault, covers, Pacifica attestation |
| `src/` | The Wickback app: cover builder, portfolio, market, underwrite, cover pages |
| `src/rehearsal/` | Exit rehearsal engine and UI |
| `api/` | Serverless routes: sponsored devnet SOL airdrop, Pacifica liquidation check and settle |
| `scripts/keeper.mjs` | Keeper: arms, triggers and expires covers; optional volatility updates |
| `.github/workflows/keeper.yml` | Runs the keeper on GitHub Actions |
| `extension/` | Chrome side-panel extension wrapper for the rehearsal |
| `tests-rs/`, `tests-js/`, `tests-e2e/` | Program, pricing and browser tests |
| `docs/` | Protocol notes, the rehearsal model, the Pacifica cover design and screenshots |

## Program instructions

| Instruction | Who | What |
|---|---|---|
| `initialize`, `update_config` | admin | Vault, test-USDC mint, share mint; utilisation cap, spread, minimum premium |
| `add_market`, `update_market` | admin | Pyth feed ID, volatility, duration bounds, max payout |
| `deposit`, `withdraw` | underwriter | Shares priced at vault value; withdrawals limited to unlocked USDC |
| `buy_cover` | trader | Prices on chain, takes the premium, locks the payout, creates the cover |
| `arm` | anyone | Starts the cover on the next Pyth update, or voids and refunds it if the trigger was already crossed |
| `trigger` | anyone | Verifies the Pyth touch after arming and pays the owner |
| `expire` | anyone | Releases the payout lock of an untouched cover after the 10-minute grace period |
| `initialize_pacifica_attestor`, `update_pacifica_attestor` | admin | Registers the Pacifica attestor and its daily rate |
| `buy_pacifica_cover`, `settle_pacifica_cover`, `expire_pacifica_cover` | trader / attestor / anyone | Pacifica-confirmed mode (purchases paused in the app) |
| `faucet`, `admin_mint` | devnet only | Test USDC: 1,000 per wallet per hour |

## Tests

| Suite | Command | Covers |
|---|---|---|
| Rust unit | `cargo test -p tripwire` | Normal CDF, touch probability, premium rules, Pyth layout parser, JS/Rust parity |
| Program integration (LiteSVM) | `cd tests-rs && cargo test` | Full lifecycle (see below); every rejection path; stale-price voiding; admin-only mint; Pacifica attestation, authority and replay |
| JS | `npm test` | Browser premium equals the program's premium; Pyth `PriceUpdateV2` parsing; volatility annualisation |
| End-to-end on devnet | `npm run test:e2e` | Real UI and real chain: demo wallet → sponsored SOL → faucet USDC → review → buy → portfolio → deposit → withdraw → live market |
| Accessibility | `npm run test:a11y` | axe (WCAG 2.1 AA) on the cover, underwrite, market and portfolio pages, desktop and mobile, dark and light |

The program's full-lifecycle test runs these steps in order:
1. Underwrite.
2. Buy.
3. A price that doesn't touch.
4. A touch outside the cover window.
5. An attempt to redirect the payout.
6. A touch, and the payout.
7. A second trigger on the same cover.
8. Expiry and the grace period.
9. A withdrawal of locked capital.
10. Final accounting.

## Run it locally

Requires Node.js 22.12+ and npm.

```sh
npm install
npm run dev            # http://127.0.0.1:5180  (rehearsal at /rehearse, cover at /#/insure)
```

- **Optional server-side environment** (local dev or Vercel):
  - `SPONSOR_KEYPAIR`, for sponsored devnet SOL;
  - `PACIFICA_ATTESTOR_KEYPAIR`, for Pacifica settlement;
  - `RPC_URL`.

  Never commit keys.
- **Keeper:**
  ```sh
  KEEPER_KEYPAIR='[...]' node scripts/keeper.mjs
  ```
  Add `ADMIN_KEYPAIR` to enable the hourly volatility updates. In this repo it runs from `.github/workflows/keeper.yml` with both values stored as repository secrets.
- **Chrome extension:** run `npm run build:extension`, then load `extension-build/` with developer mode on.
- **Build and test the program** with the official Anchor image:
  ```sh
  docker run --rm -v "$PWD:/work" -w /work solanafoundation/anchor:v0.32.1 anchor build
  docker run --rm -v "$PWD:/work" -w /work/tests-rs solanafoundation/anchor:v0.32.1 cargo test
  ```
- **Deploying to devnet:** Agave 4.x only accepts **SBPF v3** programs. Build the binary with `cargo-build-sbf --arch v3` and deploy it with the Agave 4 CLI.
- **Pacifica attestor (operators):**
  ```sh
  PACIFICA_ATTESTOR_KEYPAIR='[...]' PACIFICA_PREMIUM_RATE_BPS_PER_DAY=100 ADMIN_KEYPAIR='[...]' npm run configure:pacifica-attestor
  ```
  The admin and attestor keys must be different.

## Honest limits

- **A touch means a Pyth update at or beyond the trigger.** A wick entirely between two updates doesn't count. On devnet, sponsored price accounts update roughly every 60–90 seconds in calm markets.
- **Wickback pays on the oracle touch whether or not your venue liquidated you.** It is parametric cover, not verified liquidation insurance or a stop order.
- **Pricing is a model with operator-set volatility,** not a market-discovered price. Cover is sold from a vault, not a peer-to-peer order book.
- **Underwriter exits during open covers:** shares burned while covers are open give up their pro-rata claim on locked collateral to the remaining underwriters. A queued-withdrawal design would be a separate upgrade.
- **Rehearsal numbers are estimates.** Fills, depth and liquidation values come from visible public data and are not guarantees. The Jupiter close quote is unsigned and can change before execution.
- **The hero animation is an illustrative example,** not a live position.
- **Devnet only,** with test USDC. Unaudited.

## Roadmap

1. **Re-enable Pacifica-confirmed cover.** Bind each purchase to an attestor-signed snapshot of an open position, and cap the payout at that position's margin.
2. **Mainnet beta:** an audit, real USDC, and a per-market exposure cap.
3. **Market-discovered pricing:** let underwriters quote volatility, or sell cover through an order book instead of a single vault.
4. **More markets and venues:** more Pyth feeds, and position import from more Solana perp venues.

## Documentation

- [`docs/WICKBACK-PROTOCOL.md`](docs/WICKBACK-PROTOCOL.md): protocol notes for the cover program
- [`docs/PACIFICA-VERIFIED-COVER.md`](docs/PACIFICA-VERIFIED-COVER.md): the Pacifica-confirmed cover design and trust model
- [`docs/rehearsal/MODEL.md`](docs/rehearsal/MODEL.md) and [`docs/rehearsal/ARCHITECTURE.md`](docs/rehearsal/ARCHITECTURE.md): the exit rehearsal model
- [`THIRD_PARTY.md`](THIRD_PARTY.md) and [`THIRD_PARTY-EXIT-REHEARSAL.md`](THIRD_PARTY-EXIT-REHEARSAL.md): licences

## Credits

- **Prices:** [Pyth Network](https://pyth.network) sponsored price accounts on Solana.
- **Positions, books and candles:** the public APIs of [Pacifica](https://pacifica.fi), [Phoenix](https://phoenix.trade) and [Jupiter](https://jup.ag).
- **Wallets:** the Solana wallet adapter, with Solflare.
