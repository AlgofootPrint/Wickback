# Pacifica-confirmed cover: implementation path

## Implemented in this branch

`POST /api/pacifica-liquidation-check` queries Pacifica's account-scoped trade history and filters records for the covered market, closing side, cover time window, and the `market_liquidation` / `backstop_liquidation` causes. It returns matching event IDs as `candidate_unattested` evidence.

The program now has a separate `PacificaCover` account and buy, settle, and expire instructions. The Pacifica policy account cannot be passed to the existing Pyth price-touch trigger. A distinct attestor PDA stores a rotatable signing key; settlement checks its signature, the event window, liquidation cause and closing side, and creates a per-account event PDA to prevent reuse.

`POST /api/pacifica-settle` reloads the cover and market from Solana, fetches the account-scoped Pacifica history again, checks the requested event, and submits the settlement transaction with the configured attestor key. The portfolio UI lets the owner check history and request settlement. The buy form only enables this mode for an imported Pacifica position matching the connected wallet and when the onchain attestor config exists.

The implementation requires `PACIFICA_ATTESTOR_KEYPAIR` on the server and an initialized onchain attestor config. It is now deployed on devnet (program 6bVG5Xpo…) with attestor `6bndEAsPaPnz7yckmE9FZ8co2efGpnPgxzH7hn9k53By` registered at 100 bps/day. The server signs and submits the transaction itself; anyone can request a check or settlement, but only the dedicated attestor can authorize the payout.

The premium is computed onchain from an operator-set `premium_rate_bps_per_day`, prorated by cover duration. The imported liquidation price is stored as a display reference only and cannot discount the premium. This rate is not market-discovered or actuarially calibrated; operators must manage the resulting underwriting risk.

Pacifica documents account-scoped history records with a history ID, symbol, trade side, timestamp, and cause. That lets us associate an event with the connected Pacifica wallet, unlike its public market-wide trade feed. See [Get trade history](https://pacifica.gitbook.io/docs/api-documentation/api/rest-api/account/get-trade-history) and [liquidation behavior](https://pacifica.gitbook.io/docs/other/faqs).

## Required before enabling this for users

1. Review and test the program instructions and API route against the exact deployed Pacifica API behavior. Add program-level cases for unauthorized attestor, wrong side/cause, out-of-window event, replayed event, insufficient backing, successful settlement, and interaction with legacy price-touch covers.
2. Confirm the Solana program upgrade authority and deploy the upgraded program. Existing price-touch account layouts are unchanged; the new instructions/accounts still need onchain rollout.
3. Generate a dedicated attestor key with a small SOL operating balance, initialize its onchain PDA using the admin, set an intentional `PACIFICA_PREMIUM_RATE_BPS_PER_DAY`, and configure `PACIFICA_ATTESTOR_KEYPAIR`, `RPC_URL`, and production API runtime. Do not reuse the admin key.
4. Decide whether account-level symbol/side cover is sufficient for launch. Pacifica trade history does not expose a stable position address; this implementation binds the policy to the same wallet, market, and side, so a matching new position opened during the cover window can qualify.
5. Monitor attestor requests, prevent operational double-signing, and clearly disclose that Pacifica's API plus Wickback's attestor are trusted for this mode. Pyth price-touch cover remains a separate payout condition.

## Current limits

The onchain program does not cryptographically prove Pacifica's response: its dedicated signer is trusted to report the API evidence correctly. Therefore this mode is API-attested, not trustless or venue-native proof. The program upgrade is deployed on devnet and the attestor is configured (100 bps/day), but new Pacifica-confirmed purchases are paused in the app until each purchase is bound to a verified open position with the payout capped at that position's margin. Without that binding, a buyer could deliberately liquidate a tiny position to collect a large fixed payout. The price-touch mode continues to settle directly from verified Pyth data.

The first version should exclude ADL and ordinary voluntary closes. Pacifica's docs distinguish market and backstop liquidation from `settlement` / ADL; those are not counted as liquidation claims here.
