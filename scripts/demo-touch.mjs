// Live payout demo on devnet: buys a tight long cover and a tight short cover
// on SOL so that an ordinary price move touches one of them; the keeper (or
// anyone) then triggers the payout.   node scripts/demo-touch.mjs [distancePct]
import { homedir } from "node:os";
import anchor from "@coral-xyz/anchor";
const { BN } = anchor;
import { Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CONFIG, MARKETS, USDC_MINT, VAULT, connect, loadKeypair, log, marketPda, pda } from "./lib.mjs";

const distance = Number(process.argv[2] ?? 1.05) / 100;
const sponsor = loadKeypair("SPONSOR_KEYPAIR", `${homedir()}/.tripwire-keys/sponsor.json`);
const trader = Keypair.generate();
const { connection, program } = connect(trader);
await sendAndConfirmTransaction(connection, new Transaction().add(SystemProgram.transfer({ fromPubkey: sponsor.publicKey, toPubkey: trader.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL })), [sponsor]);
const ata = getAssociatedTokenAddressSync(USDC_MINT, trader.publicKey);
await program.methods
  .faucet()
  .accountsStrict({ user: trader.publicKey, config: CONFIG, usdcMint: USDC_MINT, destination: ata, claim: pda(Buffer.from("faucet"), trader.publicKey.toBuffer()), tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId })
  .preInstructions([createAssociatedTokenAccountIdempotentInstruction(trader.publicKey, ata, trader.publicKey, USDC_MINT)])
  .rpc();
const sol = MARKETS.find((m) => m.symbol === (process.argv[3] ?? "SOL"));
const info = await connection.getAccountInfo(sol.priceAccount);
const price = Number(info.data.readBigInt64LE(73));
log("trader", trader.publicKey.toBase58(), sol.symbol, "price", price / 1e8);
for (const [direction, barrier] of [[0, Math.round(price * (1 - distance))], [1, Math.round(price * (1 + distance))]]) {
  const id = Date.now() + direction;
  const idBuf = Buffer.alloc(8);
  idBuf.writeBigUInt64LE(BigInt(id));
  const cover = pda(Buffer.from("cover"), trader.publicKey.toBuffer(), idBuf);
  const sig = await program.methods
    .buyCover(new BN(id), direction, new BN(barrier), new BN(Math.floor(Date.now() / 1000) + Number(process.env.DURATION ?? 3600)), new BN(100_000_000), new BN(95_000_000))
    .accountsStrict({ buyer: trader.publicKey, config: CONFIG, market: marketPda(sol.feedId), priceUpdate: sol.priceAccount, vault: VAULT, buyerUsdc: ata, cover, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId })
    .rpc();
  const c = await program.account.cover.fetch(cover);
  log(direction ? "short" : "long", "cover", cover.toBase58(), "barrier", barrier / 1e8, "premium", c.premium.toNumber() / 1e6, sig);
}
