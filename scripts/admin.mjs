// One-time protocol setup on devnet: initialize, list markets, seed the vault.
//   node scripts/admin.mjs init            initialize + add SOL/BTC/ETH
//   node scripts/admin.mjs seed <usdc>     faucet + deposit into the vault
//   node scripts/admin.mjs vol SOL 11000   set a market's volatility (bps)
import { homedir } from "node:os";
import anchor from "@coral-xyz/anchor";
const { BN } = anchor;
import { SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CONFIG, MARKETS, SHARE_MINT, USDC_MINT, VAULT, connect, loadKeypair, log, marketPda, symbolBytes } from "./lib.mjs";

const admin = loadKeypair("ADMIN_KEYPAIR", `${homedir()}/.tripwire-keys/deployer.json`);
const { connection, program } = connect(admin);
const [cmd, ...args] = process.argv.slice(2);
const USDC = 1_000_000;
const marketParams = (m, volBps = m.volBps) => ({
  priceAccount: m.priceAccount,
  symbol: symbolBytes(m.symbol),
  volBps,
  minDuration: new BN(600),
  maxDuration: new BN(30 * 86400),
  maxPayout: new BN(5_000 * USDC),
  enabled: true,
});

if (cmd === "init") {
  if (!(await connection.getAccountInfo(CONFIG))) {
    const sig = await program.methods
      .initialize({ maxUtilizationBps: 8000, spreadBps: 1000, minPremiumBps: 25, faucetEnabled: true })
      .accountsStrict({ admin: admin.publicKey, config: CONFIG, usdcMint: USDC_MINT, shareMint: SHARE_MINT, vault: VAULT, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId, rent: SYSVAR_RENT_PUBKEY })
      .rpc();
    log("initialized", sig);
  } else log("config exists");
  for (const m of MARKETS) {
    if (await connection.getAccountInfo(marketPda(m.feedId))) {
      log(m.symbol, "already listed");
      continue;
    }
    const sig = await program.methods
      .addMarket([...Buffer.from(m.feedId, "hex")], marketParams(m))
      .accountsStrict({ admin: admin.publicKey, config: CONFIG, market: marketPda(m.feedId), systemProgram: SystemProgram.programId })
      .rpc();
    log("listed", m.symbol, sig);
  }
} else if (cmd === "seed") {
  const amount = Math.round(Number(args[0] ?? 25000) * USDC);
  const usdcAta = getAssociatedTokenAddressSync(USDC_MINT, admin.publicKey);
  const shareAta = getAssociatedTokenAddressSync(SHARE_MINT, admin.publicKey);
  const mintSig = await program.methods
    .adminMint(new BN(amount))
    .accountsStrict({ admin: admin.publicKey, config: CONFIG, usdcMint: USDC_MINT, destination: usdcAta, tokenProgram: TOKEN_PROGRAM_ID })
    .preInstructions([createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, usdcAta, admin.publicKey, USDC_MINT)])
    .rpc();
  log("minted test USDC", mintSig);
  const sig = await program.methods
    .deposit(new BN(amount))
    .accountsStrict({ depositor: admin.publicKey, config: CONFIG, vault: VAULT, shareMint: SHARE_MINT, depositorUsdc: usdcAta, depositorShares: shareAta, tokenProgram: TOKEN_PROGRAM_ID })
    .preInstructions([createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, shareAta, admin.publicKey, SHARE_MINT)])
    .rpc();
  log("deposited", amount / USDC, "USDC", sig);
} else if (cmd === "vol") {
  const m = MARKETS.find((x) => x.symbol === args[0]);
  const sig = await program.methods
    .updateMarket(marketParams(m, Number(args[1])))
    .accountsStrict({ admin: admin.publicKey, config: CONFIG, market: marketPda(m.feedId) })
    .rpc();
  log("vol", m.symbol, args[1], sig);
} else {
  console.log("usage: admin.mjs init | seed <usdc> | vol <SYMBOL> <bps>");
}
