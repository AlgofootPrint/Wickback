// Tripwire keeper: watches Pyth price accounts on Solana and fires the
// permissionless trigger the moment a cover's barrier is touched; releases
// untouched covers after expiry; keeps each market's volatility at or above
// realised volatility. Anyone can run this; the program trusts no keeper.
//
//   KEEPER_KEYPAIR='[...]' node scripts/keeper.mjs [--minutes 350]
//   ADMIN_KEYPAIR is optional and only needed for volatility updates.
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import anchor from "@coral-xyz/anchor";
const { BN } = anchor;
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { CONFIG, MARKETS, VAULT, annotate, connect, idl, loadKeypair, log, marketPda, symbolBytes } from "./lib.mjs";

process.on("uncaughtException", (e) => {
  annotate("error", `keeper crashed: ${e.message}`);
  console.error(e);
  process.exit(1);
});
process.on("unhandledRejection", (e) => {
  annotate("error", `keeper crashed: ${e?.message ?? e}`);
  console.error(e);
  process.exit(1);
});

const TRIGGER_GRACE = 600;
const minutesArg = process.argv.indexOf("--minutes");
const runUntil = minutesArg > 0 ? Date.now() + Number(process.argv[minutesArg + 1]) * 60_000 : Infinity;
const keeper = loadKeypair("KEEPER_KEYPAIR", `${homedir()}/.tripwire-keys/keeper.json`);
const adminPath = `${homedir()}/.tripwire-keys/deployer.json`;
const admin = process.env.ADMIN_KEYPAIR || existsSync(adminPath) ? loadKeypair("ADMIN_KEYPAIR", adminPath) : null;
const { connection, program } = connect(keeper);
const adminProgram = admin ? connect(admin).program : null;
const coverDisc = idl.accounts.find((a) => a.name === "Cover").discriminator;
const pacificaCoverDisc = idl.accounts.find((a) => a.name === "PacificaCover").discriminator;
const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const b58 = (bytes) => {
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex"));
  let s = "";
  while (n > 0n) (s = ALPHA[Number(n % 58n)] + s), (n /= 58n);
  return s;
};

function parsePrice(data) {
  let o = 40;
  if (data[o] !== 1) return null;
  o += 1 + 32;
  return { price: data.readBigInt64LE(o), expo: data.readInt32LE(o + 16), publishTime: Number(data.readBigInt64LE(o + 20)) };
}

let covers = [];
const inflight = new Set();
const marketByAddress = new Map(MARKETS.map((m) => [marketPda(m.feedId).toBase58(), m]));

async function loadCovers() {
  const [priceTouch, pacifica] = await Promise.all([
    connection.getProgramAccounts(program.programId, { commitment: "confirmed", filters: [{ memcmp: { offset: 0, bytes: b58(coverDisc) } }, { memcmp: { offset: 165, bytes: "1" } }] }),
    connection.getProgramAccounts(program.programId, { commitment: "confirmed", filters: [{ memcmp: { offset: 0, bytes: b58(pacificaCoverDisc) } }] }),
  ]);
  covers = [
    ...priceTouch.map((a) => ({ address: a.pubkey, settlementMode: "price-touch", ...program.coder.accounts.decode("cover", a.account.data) })),
    ...pacifica.map((a) => ({ address: a.pubkey, settlementMode: "pacifica", ...program.coder.accounts.decode("pacificaCover", a.account.data) })),
  ];
}

async function check(market, price) {
  const now = Date.now() / 1000;
  for (const c of covers) {
    const key = c.address.toBase58();
    if (c.settlementMode === "pacifica") continue;
    if (inflight.has(key) || c.status !== 0 || !c.market.equals(marketPda(market.feedId))) continue;
    const barrier = BigInt(c.barrier.toString());
    const start = c.start.toNumber();
    const expiry = c.expiry.toNumber();
    const touched = c.direction === 0 ? price.price <= barrier : price.price >= barrier;
    const armedAt = c.armedAt.toNumber();
    if (!armedAt) {
      if (price.publishTime > c.pricedAt.toNumber() && price.publishTime <= expiry) {
        inflight.add(key);
        program.methods
          .arm()
          .accountsStrict({ config: CONFIG, market: c.market, cover: c.address, priceUpdate: market.priceAccount, vault: VAULT, payoutAccount: c.payoutAccount, tokenProgram: TOKEN_PROGRAM_ID })
          .rpc()
          .then((sig) => {
            log(touched ? "VOIDED (already past trigger at start)" : "armed", market.symbol, key, sig);
            if (touched) c.status = 3;
            else c.armedAt = { toNumber: () => price.publishTime };
          })
          .catch((e) => log("arm failed", key, e.message.split("\n")[0]))
          .finally(() => inflight.delete(key));
      }
      continue;
    }
    if (touched && price.publishTime > armedAt && price.publishTime <= expiry && now <= expiry + TRIGGER_GRACE) {
      inflight.add(key);
      program.methods
        .trigger()
        .accountsStrict({ config: CONFIG, market: c.market, cover: c.address, priceUpdate: market.priceAccount, vault: VAULT, payoutAccount: c.payoutAccount, tokenProgram: TOKEN_PROGRAM_ID })
        .rpc()
        .then((sig) => {
          log("TRIGGERED", market.symbol, key, "price", price.price.toString(), sig);
          c.status = 1;
        })
        .catch((e) => log("trigger failed", key, e.message.split("\n")[0]))
        .finally(() => inflight.delete(key));
    }
  }
}

async function expireDue() {
  const now = Date.now() / 1000;
  for (const c of covers) {
    const key = c.address.toBase58();
    if (c.status !== 0 || inflight.has(key) || now <= c.expiry.toNumber() + TRIGGER_GRACE + 5) continue;
    inflight.add(key);
    try {
      const method = c.settlementMode === "pacifica" ? "expirePacificaCover" : "expire";
      const sig = await program.methods[method]().accountsStrict({ config: CONFIG, market: c.market, cover: c.address }).rpc();
      log("expired", key, sig);
      c.status = 2;
    } catch (e) {
      log("expire failed", key, e.message.split("\n")[0]);
    } finally {
      inflight.delete(key);
    }
  }
}

// Realised volatility from Pacifica 15m candles; never price below it.
async function updateVol() {
  if (!adminProgram) return;
  for (const m of MARKETS) {
    try {
      const end = Date.now();
      const r = await fetch(`https://api.pacifica.fi/api/v1/kline?symbol=${m.symbol}&interval=15m&start_time=${end - 86_400_000}&end_time=${end}`);
      const closes = (await r.json()).data.map((c) => Number(c.c)).filter((x) => x > 0);
      const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
      if (rets.length < 20) continue;
      const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
      const rv = Math.sqrt((rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1)) * (31_536_000 / 900));
      const target = Math.round(Math.min(30_000, Math.max(m.floorBps, rv * 1.1 * 10_000)) / 100) * 100;
      const current = (await adminProgram.account.market.fetch(marketPda(m.feedId))).volBps;
      if (Math.abs(target - current) / current < 0.1) continue;
      const params = { priceAccount: m.priceAccount, symbol: symbolBytes(m.symbol), volBps: target, minDuration: new BN(600), maxDuration: new BN(30 * 86400), maxPayout: new BN(5_000_000_000), enabled: true };
      const sig = await adminProgram.methods.updateMarket(params).accountsStrict({ admin: admin.publicKey, config: CONFIG, market: marketPda(m.feedId) }).rpc();
      log("vol", m.symbol, current, "->", target, `(realised ${(rv * 100).toFixed(0)}%)`, sig);
    } catch (e) {
      log("vol update skipped", m.symbol, e.message.split("\n")[0]);
    }
  }
}

log("keeper", keeper.publicKey.toBase58(), "admin", admin?.publicKey.toBase58() ?? "none");
for (let attempt = 1; ; attempt++) {
  try {
    await loadCovers();
    break;
  } catch (e) {
    log("startup read failed, retrying", attempt, e.message.split(String.fromCharCode(10))[0]);
    if (attempt >= 12) throw e;
    await new Promise((r) => setTimeout(r, 5000 * attempt));
  }
}
annotate("notice", `keeper started as ${keeper.publicKey.toBase58()}, watching ${covers.length} active covers`);
log("active covers", covers.length);
if (!process.argv.includes("--once")) for (const m of MARKETS)
  connection.onAccountChange(m.priceAccount, (info) => {
    const p = parsePrice(info.data);
    if (p) check(m, p);
  }, "confirmed");

if (process.argv.includes("--once")) {
  const infos = await connection.getMultipleAccountsInfo(MARKETS.map((m) => m.priceAccount), "confirmed");
  infos.forEach((info, i) => {
    const p = info && parsePrice(info.data);
    if (p) check(MARKETS[i], p);
  });
  await expireDue();
  while (inflight.size) await new Promise((r) => setTimeout(r, 500));
  log("single pass done");
  process.exit(0);
}
let lastVol = 0;
let lastLoad = 0;
while (Date.now() < runUntil) {
  try {
    if (Date.now() - lastLoad > 30_000) {
      await loadCovers();
      lastLoad = Date.now();
    }
    const infos = await connection.getMultipleAccountsInfo(MARKETS.map((m) => m.priceAccount), "confirmed");
    infos.forEach((info, i) => {
      const p = info && parsePrice(info.data);
      if (p) check(MARKETS[i], p);
    });
    await expireDue();
    if (Date.now() - lastVol > 3_600_000) {
      lastVol = Date.now();
      await updateVol();
    }
  } catch (e) {
    log("loop error", e.message.split("\n")[0]);
  }
  await new Promise((r) => setTimeout(r, 8000));
}
log("keeper run finished");
annotate("notice", "keeper shift finished normally");
process.exit(0);
