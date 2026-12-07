# Wickback

**Parametric price-touch cover for perp traders.** You choose a price trigger, fixed USDC payout, and duration. If Pyth reports that trigger after arming and before expiry, the program pays the owner. This is not venue-verified liquidation insurance: the program does not inspect whether a perp venue liquidated the position. Pyth can also miss a brief wick between updates.

- **Source:** https://github.com/AlgofootPrint/wickback (devnet, test USDC). Run locally with `npm run dev`.
- **Program (devnet):** [`6bVG5XpoabGQvdaA8KRmQEPkgfTu5WqrYGjCiXrz4DPR`](https://explorer.solana.com/address/6bVG5XpoabGQvdaA8KRmQEPkgfTu5WqrYGjCiXrz4DPR?cluster=devnet)
- Built for the Solana *Perps and Prediction Markets* hackathon, December 2026. Everything in this repository was built during the hackathon.

## Proof on devnet

A real cover, settled by the keeper running in GitHub Actions, with no human action after purchase:

| Step | Transaction | Signed by |
|---|---|---|
| Buy: short SOL, trigger $61.93, $100 payout | [`4uWUbq4n…`](https://explorer.solana.com/tx/4uWUbq4nVBpwpqGn2PYsBELNBoZzzcztNwDekqW3vZANLMnermdhEjhpbMkSDqMZr1gpzEUJEhjytX9N9WNDX8dR?cluster=devnet) | trader |
| Arm on the next Pyth update | [`4qQj78m6…`](https://explorer.solana.com/tx/4qQj78m6ahTGzHcot8ynZbNFdo7dZszBRSFWhDJRM2fsWn57Qgfc5ibCZmAgenthtNNkEdGFGu8Lf83ZeRjqQC69?cluster=devnet) | keeper |
| SOL touches $61.96: payout | [`cZLP9jwz…`](https://explorer.solana.com/tx/cZLP9jwzWKG6xK7QftXyBEcWHA2Le1x3S16Pn24VvLW85PV97Q6NQjQYCEQKmxuE8fnowE6jBW28r6RhSNjBhbb?cluster=devnet) | keeper |

The trader's USDC went from 854.45 to 954.45.

## The problem

A leveraged trader's worst moment is a wick through their liquidation price. The margin is gone, often in seconds, and today there is nothing to buy that pays out when it happens. Stop-losses fill late in the same thin books, and adding margin ties up capital that is idle most of the time.

## The product

A cover is a **binary touch market**: *"SOL touches $55.00 before Friday 15:00"*. The trader buys YES. Underwriters, pooled in a vault, hold the other side.

1. **Set the trigger.** Pick SOL, BTC or ETH, long or short, and any valid trigger price. You can import an open position to prefill the venue-reported liquidation level, then edit it freely. Optional early-trigger suggestions move toward spot to reduce the chance that venue liquidation happens before an oracle-reported touch. Choose the fixed payout separately.
2. **Pay a priced premium.** The program prices the touch probability on chain from the live Pyth price and the market's volatility. It charges the oracle's confidence interval to the buyer and refuses near-certain touches. The app shows the same quote before you sign, and a parity test keeps the browser and program identical.
3. **Cover starts on the next oracle update.** A cover is *armed* with an update from the market's own Pyth price account that is newer than its purchase price; the keeper does this on the first such update, and the owner can do it from the app ("Start cover now"). If that update already shows the price past the trigger, the cover is voided and the premium refunded (see Security).
4. **Get paid on a touch.** When a Pyth price account on Solana shows the price at or through the trigger inside the cover window, **anyone** can call `trigger`, and the payout goes to the cover owner's token account. A keeper does this automatically, and the owner can do it themselves from the app.

Underwriters deposit USDC into the vault and earn every premium. Every open payout is fully collateralised, and the program refuses new cover beyond 80% utilisation. Capital backing open covers cannot be withdrawn until those covers settle.

## Why this belongs on Solana

- **The payout condition is verifiable on Solana.** `trigger` accepts any `PriceUpdateV2` account that is owned by the Pyth receiver program, **fully** Wormhole-verified, for the market's feed, and published inside the cover window. The payout depends on signed oracle data that the program verifies; it does not prove a venue liquidation.
- **Pyth's sponsored price accounts live on Solana** and update continuously, so touches can be detected and settled in the same place the price is published, within seconds and for a fraction of a cent.
- **Perp traders are already here:** Pacifica and Phoenix are Solana venues, and Wickback reads Pacifica positions directly.

## Security model

Insurance sold off a lagging oracle invites one attack: buy cover after the market has already crashed through the trigger, priced off the stale pre-crash update. Wickback closes it on chain:

- **Pinned price account.** `buy_cover` prices only from the market's own Pyth sponsored price account, so a buyer cannot supply an older update of their choosing.
- **Arm on a newer pinned update.** Cover only starts when `arm` (permissionless) is called with the market's pinned Pyth account showing an update newer than the purchase price. If it shows the barrier already crossed, the cover is voided and the premium refunded, so a buyer cannot profit from a move the feed has already recorded. Touches only count after the arming update. Arming cannot use any other price account (regression-tested), and the keeper arms on the first newer update.
- **Minimum distance.** Triggers must be at least 1% from the price, and near-certain touches (above 90%) are refused.
- **Underwriter exits use free assets.** Withdrawal value is calculated from vault assets minus locked cover payouts. Shares burned during open covers give up their pro-rata claim on locked collateral to remaining underwriters. Every open payout remains backed, but this creates a real liquidity and fairness trade-off; a queued withdrawal design would be a separate contract upgrade.
- **Regression tests** cover each of these (`tests-rs/tests/program.rs`, including `stale_price_purchase_is_voided_not_paid`).

## How a cover settles

```
 buy_cover ──► Cover account (owner, barrier, window, payout)   premium ─► Vault
                    │                                          payout locked
 arm (anyone) ──► next Pyth update after purchase:  safe ⇒ armed;  already crossed ⇒ voided + refund
 Pyth price account (owned by Pyth receiver, Full verification, feed = market)
                    │  price ≤ barrier (long) / ≥ barrier (short)
                    │  armed_at < publish_time ≤ expiry
 trigger (anyone) ──┴──► Vault ─► owner's USDC account           status = Paid
 expire  (anyone, after expiry + 10 min grace) ──► payout unlocked status = Expired
```

## Program

`programs/tripwire/src/lib.rs` (Anchor 0.32):

| Instruction | Who | What |
|---|---|---|
| `initialize`, `update_config` | admin | Vault, test-USDC mint, share mint; utilisation cap, spread, minimum premium |
| `add_market`, `update_market` | admin | Feed ID, volatility, duration bounds, max payout |
| `deposit`, `withdraw` | underwriter | Shares priced at vault value; withdrawals limited to unlocked USDC |
| `buy_cover` | trader | Prices on chain, takes the premium, locks the payout, creates the cover |
| `arm` | anyone | Starts the cover on the next Pyth update, or voids and refunds it if the trigger was already crossed |
| `trigger` | anyone | Verifies the Pyth touch after arming and pays the owner |
| `expire` | anyone | Releases the payout lock of an untouched cover after the grace period |
| `faucet`, `admin_mint` | devnet only | Test USDC; both are disabled when the faucet flag is off |

**Pricing:** `p = 2·N(−ln(S/B) / (σ√T))`, the touch probability of a driftless lognormal price (reflection principle). `S` is taken from the edge of Pyth's confidence band nearest the barrier. The rate is `max(p·(1 + spread), minimum)`, and cover is refused above 90%.

**Volatility:** each market's σ is an operator-controlled parameter, not market-discovered. When configured with an admin key, the keeper checks hourly and targets `max(market floor, 1.1 × realised 24-hour volatility)` from Pacifica 15-minute candles, rounded to 100 bps and capped at 30,000 bps. It only submits an update when the target differs from the current setting by at least 10%. Missing data, an unavailable API, or no admin key means the market value is not refreshed by that keeper.

## Honest limits

- A touch is a Pyth update at or beyond the trigger. A wick that happens entirely between two updates is not a touch. On devnet, sponsored price accounts update roughly every 60 to 90 seconds when the market is calm.
- Payouts and arming are automatic when the keeper is running. The trigger is permissionless, so the owner (or anyone) can also fire it from the app until 10 minutes after expiry.
- The hero animation is an illustrative example, not a live position.
- Pricing is a model with an operator-set volatility, not a market-discovered price. This version sells cover from a vault; it is not a peer-to-peer order book.
- Wickback pays on the oracle touch whether or not your venue liquidated you. It is parametric price-touch cover, not verified liquidation insurance or a stop order.
- Jupiter's rehearsal includes a live pool-capacity stress estimate. Imported positions can also request a current Jupiter close quote; the quote is unsigned, can change before execution, and is distinct from the stress estimate.
- A separate Pacifica-confirmed cover mode uses a dedicated signer to attest to Pacifica account-history liquidation events. The program upgrade is deployed on devnet and the attestor is configured, but new purchases are paused in the app until each purchase is bound to a verified open position with the payout capped at its margin. Its price level is informational; premium uses an operator-set daily rate, and payout requires a matching Pacifica liquidation event. This mode trusts both Pacifica's API history and Wickback's attestor.
- Devnet with test USDC. Unaudited.

## Tests

- **Rust unit tests** (`cargo test -p tripwire`): normal CDF, touch probability, premium rules, the Pyth layout parser, and JS/Rust pricing parity.
- **Integration tests** (`tests-rs`, LiteSVM running the compiled program):
  - full lifecycle: underwrite, buy, no-touch, out-of-window touch, payout redirection attempt, touch and payout, double trigger, expiry and grace, locked-capital withdrawal, final accounting;
  - every rejection path: stale, wrong-feed, partially verified and foreign-owned oracle accounts, wrong-side and near-certain barriers, duration bounds, slippage, capacity, payout cap;
  - admin-only and devnet-only mint.
- **JS tests** (`npm test`): browser pricing equals the program's premiums; Pyth parsing.

## Run it

```bash
npm install
npm run dev                       # app on http://127.0.0.1:5180
node scripts/keeper.mjs           # KEEPER_KEYPAIR='[..]' optional ADMIN_KEYPAIR for volatility updates
```

Build and test the program with the official Anchor image:

```bash
docker run --rm -v "$PWD:/work" -w /work solanafoundation/anchor:v0.32.1 anchor build      # IDL + test binary
docker run --rm -v "$PWD:/work" -w /work/tests-rs solanafoundation/anchor:v0.32.1 cargo test
```

Devnet (Agave 4.x) only accepts **SBPF v3** programs. Build the deployable binary with the Agave 4 toolchain (`cargo-build-sbf --arch v3`, platform-tools v1.53) and deploy it with the Agave 4 CLI. Older CLIs reject the v3 file locally, and the cluster rejects v0 to v2 with "Detected sbpf_version required by the executable which are not enabled".

## Credits

Prices: [Pyth Network](https://pyth.network) sponsored price accounts on Solana. Positions and candles: the [Pacifica](https://pacifica.fi) public API. Wallets: Solana wallet adapter with Solflare.
