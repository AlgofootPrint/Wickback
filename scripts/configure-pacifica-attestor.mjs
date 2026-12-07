// One-time setup / rotation for the dedicated Pacifica settlement signer.
// Admin and attestor keys are separate; never point them at the same keypair.
import { homedir } from "node:os";
import { SystemProgram } from "@solana/web3.js";
import { CONFIG, connect, loadKeypair, log, pda } from "./lib.mjs";

const admin = loadKeypair("ADMIN_KEYPAIR", `${homedir()}/.tripwire-keys/deployer.json`);
const attestor = loadKeypair("PACIFICA_ATTESTOR_KEYPAIR");
const premiumRateBpsPerDay = Number(process.env.PACIFICA_PREMIUM_RATE_BPS_PER_DAY);
if (!Number.isInteger(premiumRateBpsPerDay) || premiumRateBpsPerDay < 1 || premiumRateBpsPerDay > 9_000)
  throw new Error("Set PACIFICA_PREMIUM_RATE_BPS_PER_DAY to an integer from 1 to 9000.");
if (admin.publicKey.equals(attestor.publicKey)) throw new Error("Use a dedicated attestor key, separate from the admin.");
const { connection, program } = connect(admin);
const attestorConfig = pda(Buffer.from("pacifica_attestor"));
const exists = await connection.getAccountInfo(attestorConfig, "confirmed");
const method = exists ? "updatePacificaAttestor" : "initializePacificaAttestor";
const accounts = exists
  ? { admin: admin.publicKey, config: CONFIG, attestorConfig }
  : { admin: admin.publicKey, config: CONFIG, attestorConfig, systemProgram: SystemProgram.programId };
const signature = await program.methods[method](attestor.publicKey, premiumRateBpsPerDay).accountsStrict(accounts).rpc();
log(exists ? "rotated Pacifica attestor" : "initialized Pacifica attestor", attestor.publicKey.toBase58(), `premium rate ${premiumRateBpsPerDay} bps/day`, signature);
