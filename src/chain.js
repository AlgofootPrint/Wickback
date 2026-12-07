import { AnchorProvider, BN, Program } from "@coral-xyz/anchor";
import { ComputeBudgetProgram, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, Transaction } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import idl from "./idl.json";
import {
  CONFIG_PDA,
  MARKETS,
  SHARE_MINT,
  USDC_MINT,
  VAULT,
  coverPda,
  faucetPda,
  marketPda,
  pacificaAttestorPda,
  pacificaCoverPda,
  pacificaEventPda,
} from "./config.js";
import { parsePriceUpdate } from "./pyth.js";

const readOnlyWallet = {
  publicKey: PublicKey.default,
  signTransaction: async () => {
    throw new Error("Connect a wallet first.");
  },
  signAllTransactions: async () => {
    throw new Error("Connect a wallet first.");
  },
};

export function getProgram(connection, wallet) {
  const provider = new AnchorProvider(connection, wallet?.publicKey ? wallet : readOnlyWallet, { commitment: "confirmed" });
  return new Program(idl, provider);
}

export const usdcAta = (owner) => getAssociatedTokenAddressSync(USDC_MINT, owner, true);
export const shareAta = (owner) => getAssociatedTokenAddressSync(SHARE_MINT, owner, true);
const num = (bn) => (bn?.toNumber ? bn.toNumber() : Number(bn));

async function tokenAmount(connection, address) {
  try {
    const r = await connection.getTokenAccountBalance(address, "confirmed");
    return Number(r.value.amount);
  } catch {
    return null;
  }
}

/** Everything the app needs about the protocol, in one round of reads. */
export async function fetchProtocol(connection) {
  const program = getProgram(connection);
  const marketKeys = MARKETS.map((m) => marketPda(m.feedId));
  const keys = [CONFIG_PDA, VAULT, SHARE_MINT, ...marketKeys, ...MARKETS.map((m) => m.priceAccount), pacificaAttestorPda];
  const infos = await connection.getMultipleAccountsInfo(keys, "confirmed");
  const [configInfo, vaultInfo, shareInfo] = infos;
  if (!configInfo) return { deployed: false };
  const coder = program.coder.accounts;
  const config = coder.decode("config", configInfo.data);
  const vaultAmount = vaultInfo ? Number(vaultInfo.data.readBigUInt64LE(64)) : 0;
  const shareSupply = shareInfo ? Number(shareInfo.data.readBigUInt64LE(36)) : 0;
  const markets = MARKETS.map((m, i) => {
    const info = infos[3 + i];
    const priceInfo = infos[3 + MARKETS.length + i];
    let price = null;
    try {
      price = priceInfo ? parsePriceUpdate(priceInfo.data, m.feedId) : null;
    } catch {}
    if (!info) return { ...m, address: marketKeys[i], listed: false, price };
    const a = coder.decode("market", info.data);
    return {
      ...m,
      address: marketKeys[i],
      listed: true,
      enabled: a.enabled,
      volBps: a.volBps,
      minDuration: num(a.minDuration),
      maxDuration: num(a.maxDuration),
      maxPayout: num(a.maxPayout),
      openPayout: num(a.openPayout),
    price,
    };
  });
  let pacificaAttestorEnabled = false;
  let pacificaPremiumRateBpsPerDay = 0;
  try {
    if (infos.at(-1)) {
      const pacificaConfig = coder.decode("pacificaAttestorConfig", infos.at(-1).data);
      pacificaPremiumRateBpsPerDay = pacificaConfig.premiumRateBpsPerDay;
    }
    pacificaAttestorEnabled = Boolean(infos.at(-1));
  } catch {}
  return {
    deployed: true,
    config: {
      admin: config.admin,
      locked: num(config.locked),
      totalPremiums: num(config.totalPremiums),
      totalPayouts: num(config.totalPayouts),
      coverCount: num(config.coverCount),
      maxUtilizationBps: config.maxUtilizationBps,
      spreadBps: config.spreadBps,
      minPremiumBps: config.minPremiumBps,
      faucetEnabled: config.faucetEnabled,
    },
    pacificaAttestorEnabled,
    pacificaPremiumRateBpsPerDay,
    vaultAmount,
    shareSupply,
    markets,
  };
}

export async function fetchWallet(connection, owner) {
  const [usdc, shares, sol] = await Promise.all([
    tokenAmount(connection, usdcAta(owner)),
    tokenAmount(connection, shareAta(owner)),
    connection.getBalance(owner, "confirmed"),
  ]);
  return { usdc: usdc ?? 0, shares: shares ?? 0, sol, hasUsdcAccount: usdc !== null };
}

function decodeCover(program, pubkey, data) {
  const pacDisc = idl.accounts.find((a) => a.name === "PacificaCover").discriminator;
  const pacifica = pacDisc.every((byte, index) => data[index] === byte);
  const c = program.coder.accounts.decode(pacifica ? "pacificaCover" : "cover", data);
  return {
    settlementMode: pacifica ? "pacifica" : "price-touch",
    address: pubkey,
    owner: c.owner,
    pacificaAccount: pacifica ? c.pacificaAccount : null,
    market: c.market,
    payoutAccount: c.payoutAccount,
    id: num(c.id),
    direction: c.direction,
    barrier: num(c.barrier),
    expo: c.expo,
    spotAtOpen: num(c.spotAtOpen),
    start: num(c.start),
    expiry: num(c.expiry),
    payout: num(c.payout),
    premium: num(c.premium),
    status: c.status,
    settledPrice: pacifica ? 0 : num(c.settledPrice),
    settledTime: num(c.settledTime),
    pricedAt: pacifica ? 0 : num(c.pricedAt),
    armedAt: pacifica ? 0 : num(c.armedAt),
    eventId: pacifica ? num(c.eventId) : 0,
  };
}

/** All covers, or one owner's covers (owner is the first field after the discriminator). */
export async function fetchCovers(connection, owner) {
  const program = getProgram(connection);
  const names = ["Cover", "PacificaCover"];
  const groups = await Promise.all(names.map((name) => {
    const disc = idl.accounts.find((a) => a.name === name).discriminator;
    const filters = [{ memcmp: { offset: 0, bytes: bs58(Uint8Array.from(disc)) } }];
    if (owner) filters.push({ memcmp: { offset: 8, bytes: owner.toBase58() } });
    return connection.getProgramAccounts(program.programId, { commitment: "confirmed", filters });
  }));
  return groups.flat().map((a) => decodeCover(program, a.pubkey, a.account.data)).sort((a, b) => b.start - a.start);
}

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function bs58(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) {
    s = ALPHABET[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

// ---------- transactions ----------

async function send(connection, wallet, instructions) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...instructions);
  tx.feePayer = wallet.publicKey;
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  const signed = await wallet.signTransaction(tx);
  const signature = await connection.sendRawTransaction(signed.serialize(), { skipPreflight: false });
  const result = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  if (result.value.err) throw new Error(`Transaction failed: ${JSON.stringify(result.value.err)}`);
  return signature;
}

export function friendlyError(error) {
  const text = String(error?.message ?? error);
  const logs = (error?.logs ?? error?.transactionLogs ?? []).join("\n");
  const msg = /Error Message: ([^.\n]+)/.exec(logs + "\n" + text)?.[1];
  if (msg) return msg + ".";
  if (/User rejected|rejected the request/i.test(text)) return "You rejected the transaction in your wallet.";
  if (/insufficient lamports|insufficient funds for rent|0x1\b/i.test(text + logs))
    return "Your wallet needs a little devnet SOL for fees. Get some at faucet.solana.com.";
  if (/Attempt to debit an account but found no record of a prior credit/i.test(text))
    return "Your wallet has no devnet SOL yet. Get some at faucet.solana.com, then retry.";
  return text.length > 200 ? text.slice(0, 200) + "…" : text;
}

export async function claimFaucet(connection, wallet) {
  const program = getProgram(connection, wallet);
  const user = wallet.publicKey;
  const ix = await program.methods
    .faucet()
    .accountsStrict({
      user,
      config: CONFIG_PDA,
      usdcMint: USDC_MINT,
      destination: usdcAta(user),
      claim: faucetPda(user),
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
  return send(connection, wallet, [
    createAssociatedTokenAccountIdempotentInstruction(user, usdcAta(user), user, USDC_MINT),
    ix,
  ]);
}

export async function buyCover(connection, wallet, { market, direction, barrier, expiry, payout, maxPremium }) {
  const program = getProgram(connection, wallet);
  const buyer = wallet.publicKey;
  const id = Date.now();
  const ix = await program.methods
    .buyCover(new BN(id), direction, new BN(barrier), new BN(expiry), new BN(payout), new BN(maxPremium))
    .accountsStrict({
      buyer,
      config: CONFIG_PDA,
      market: marketPda(market.feedId),
      priceUpdate: market.priceAccount,
      vault: VAULT,
      buyerUsdc: usdcAta(buyer),
      cover: coverPda(buyer, id),
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
  const signature = await send(connection, wallet, [ix]);
  return { signature, cover: coverPda(buyer, id) };
}

export async function buyPacificaCover(connection, wallet, { market, direction, barrier, expiry, payout, maxPremium }) {
  const program = getProgram(connection, wallet);
  const buyer = wallet.publicKey;
  const id = Date.now();
  const ix = await program.methods
    .buyPacificaCover(new BN(id), direction, new BN(barrier), new BN(expiry), new BN(payout), new BN(maxPremium))
    .accountsStrict({
      buyer,
      config: CONFIG_PDA,
      attestorConfig: pacificaAttestorPda,
      market: marketPda(market.feedId),
      priceUpdate: market.priceAccount,
      vault: VAULT,
      buyerUsdc: usdcAta(buyer),
      cover: pacificaCoverPda(buyer, id),
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
  const signature = await send(connection, wallet, [ix]);
  return { signature, cover: pacificaCoverPda(buyer, id) };
}

export async function expirePacificaCover(connection, wallet, cover) {
  const program = getProgram(connection, wallet);
  const ix = await program.methods
    .expirePacificaCover()
    .accountsStrict({ config: CONFIG_PDA, market: cover.market, cover: cover.address })
    .instruction();
  return send(connection, wallet, [ix]);
}

export async function triggerCover(connection, wallet, cover, market, method = "trigger") {
  const program = getProgram(connection, wallet);
  const ix = await program.methods[method]()
    .accountsStrict({
      config: CONFIG_PDA,
      market: cover.market,
      cover: cover.address,
      priceUpdate: market.priceAccount,
      vault: VAULT,
      payoutAccount: cover.payoutAccount,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  return send(connection, wallet, [ix]);
}

export async function expireCover(connection, wallet, cover) {
  const program = getProgram(connection, wallet);
  const ix = await program.methods
    .expire()
    .accountsStrict({ config: CONFIG_PDA, market: cover.market, cover: cover.address })
    .instruction();
  return send(connection, wallet, [ix]);
}

export async function deposit(connection, wallet, amount) {
  const program = getProgram(connection, wallet);
  const user = wallet.publicKey;
  const ix = await program.methods
    .deposit(new BN(amount))
    .accountsStrict({
      depositor: user,
      config: CONFIG_PDA,
      vault: VAULT,
      shareMint: SHARE_MINT,
      depositorUsdc: usdcAta(user),
      depositorShares: shareAta(user),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  return send(connection, wallet, [
    createAssociatedTokenAccountIdempotentInstruction(user, shareAta(user), user, SHARE_MINT),
    ix,
  ]);
}

export async function withdraw(connection, wallet, shares) {
  const program = getProgram(connection, wallet);
  const user = wallet.publicKey;
  const ix = await program.methods
    .withdraw(new BN(shares))
    .accountsStrict({
      withdrawer: user,
      config: CONFIG_PDA,
      vault: VAULT,
      shareMint: SHARE_MINT,
      withdrawerUsdc: usdcAta(user),
      withdrawerShares: shareAta(user),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  return send(connection, wallet, [
    createAssociatedTokenAccountIdempotentInstruction(user, usdcAta(user), user, USDC_MINT),
    ix,
  ]);
}

export { SYSVAR_RENT_PUBKEY };
