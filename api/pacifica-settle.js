// Permissionless caller; the dedicated Pacifica attestor key signs only after
// this route rechecks the active onchain policy and the account-scoped event.
import { AnchorProvider, BN, Program, Wallet } from "@coral-xyz/anchor";
import { Keypair, PublicKey, SystemProgram, Connection } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { createRequire } from "node:module";
import { findPacificaLiquidationEvidence } from "./pacifica-liquidation-check.js";

const require = createRequire(import.meta.url);
const idl = require("../src/idl.json");

const keyFromEnv = () => {
  const raw = globalThis.process.env.PACIFICA_ATTESTOR_KEYPAIR;
  if (!raw) throw Object.assign(new Error("Pacifica attestor is not configured."), { status: 503 });
  try {
    const bytes = Uint8Array.from(JSON.parse(raw));
    if (bytes.length !== 64) throw new Error();
    return Keypair.fromSecretKey(bytes);
  } catch {
    throw new Error("Pacifica attestor key is invalid.");
  }
};

function pda(programId, ...seeds) {
  return PublicKey.findProgramAddressSync(seeds, programId)[0];
}

export async function settlePacifica({ coverAddress, eventId }) {
  let coverKey;
  try { coverKey = new PublicKey(coverAddress); }
  catch { throw Object.assign(new Error("Invalid Pacifica cover address."), { status: 400 }); }
  const selectedId = String(eventId ?? "");
  if (!/^\d{1,16}$/.test(selectedId) || BigInt(selectedId) <= 0n)
    throw Object.assign(new Error("Invalid Pacifica event ID."), { status: 400 });

  const attestor = keyFromEnv();
  const connection = new Connection(globalThis.process.env.RPC_URL || "https://api.devnet.solana.com", "confirmed");
  const wallet = new Wallet(attestor);
  const program = new Program(idl, new AnchorProvider(connection, wallet, { commitment: "confirmed" }));
  const [configKey] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
  const [attestorConfigKey] = PublicKey.findProgramAddressSync([Buffer.from("pacifica_attestor")], program.programId);

  let [cover, attestorConfig] = await Promise.all([
    program.account.pacificaCover.fetch(coverKey).catch(() => {
      throw Object.assign(new Error("No Pacifica-confirmed cover exists at this address."), { status: 404 });
    }),
    program.account.pacificaAttestorConfig.fetch(attestorConfigKey).catch(() => {
      throw Object.assign(new Error("Pacifica-confirmed cover is not configured on this network."), { status: 503 });
    }),
  ]);
  if (!attestor.publicKey.equals(attestorConfig.attestor))
    throw Object.assign(new Error("Configured signer does not match the onchain Pacifica attestor."), { status: 503 });
  if (Number(cover.status) !== 0)
    throw Object.assign(new Error("This Pacifica cover is not active."), { status: 409 });
  if (!cover.owner.equals(cover.pacificaAccount))
    throw Object.assign(new Error("This cover is not bound to its Pacifica account."), { status: 409 });

  const market = await program.account.market.fetch(cover.market);
  const symbol = Buffer.from(market.symbol).toString("utf8").replace(/\0+$/, "");
  const side = Number(cover.direction) === 0 ? "long" : "short";
  const evidence = await findPacificaLiquidationEvidence({
    account: cover.pacificaAccount.toBase58(), symbol, side,
    start: new BN(cover.start).toNumber(), expiry: new BN(cover.expiry).toNumber(),
  });
  if (!evidence.historyComplete)
    throw Object.assign(new Error("Pacifica history pagination was incomplete; retry shortly."), { status: 503 });
  const event = evidence.events.find((row) => row.eventId === selectedId);
  if (!event) throw Object.assign(new Error("No matching Pacifica liquidation event was found for this cover."), { status: 404 });

  const id = new BN(selectedId);
  const [usedEvent] = PublicKey.findProgramAddressSync([
    Buffer.from("pacifica_event"), cover.pacificaAccount.toBuffer(), id.toArrayLike(Buffer, "le", 8),
  ], program.programId);
  const alreadyUsed = await connection.getAccountInfo(usedEvent, "confirmed");
  if (alreadyUsed) throw Object.assign(new Error("This Pacifica event has already been used."), { status: 409 });

  const cause = event.cause === "market_liquidation" ? 0 : 1;
  const closeSide = side === "long" ? 0 : 1;
  const signature = await program.methods
    .settlePacificaCover(id, new BN(Math.floor(event.timestamp / 1000)), cause, closeSide)
    .accountsStrict({
      attestor: attestor.publicKey,
      attestorConfig: attestorConfigKey,
      config: configKey,
      market: cover.market,
      cover: coverKey,
      vault: await program.account.config.fetch(configKey).then((config) => config.vault),
      payoutAccount: cover.payoutAccount,
      usedEvent,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  return { signature, eventId: selectedId, cause: event.cause, timestamp: event.timestamp };
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const result = await settlePacifica(body ?? {});
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(result);
  } catch (error) {
    return res.status(error.status ?? 500).json({ error: error.message ?? "Pacifica settlement failed." });
  }
}
