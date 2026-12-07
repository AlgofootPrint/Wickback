# Test-only Agave precompiles adjustment

This local copy of `agave-precompiles` 2.3.13 is used only by `tests-rs`.
Together with local `solana-precompiles` 2.2.2 and `solana-sdk` 2.3.1 copies,
it omits the secp256r1 precompile and unused dependency chain that otherwise
builds vendored OpenSSL. This lets LiteSVM build on Windows without a separate
Perl distribution. Ed25519 and secp256k1 remain enabled. Wickback's tested
program does not invoke secp256r1. The upstream crates are Apache-2.0 and
available from crates.io.
