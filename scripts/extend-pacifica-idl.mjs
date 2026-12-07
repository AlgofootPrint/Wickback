import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const path = new URL("../src/idl.json", import.meta.url);
const idl = JSON.parse(await readFile(path, "utf8"));
idl.metadata.description = "Pyth price-touch and Pacifica-attested perp covers on Solana";
const disc = (scope, name) => [...createHash("sha256").update(`${scope}:${name}`).digest().subarray(0, 8)];
const scalar = (name, type) => ({ name, type });
const acct = (name, writable = false, signer = false, address) => ({ name, ...(writable ? { writable: true } : {}), ...(signer ? { signer: true } : {}), ...(address ? { address } : {}) });
const ix = (name, accounts, args = []) => ({ name, discriminator: disc("global", name), accounts, args });
const field = (name, type) => ({ name, type });
const struct = (name, fields) => ({ name, type: { kind: "struct", fields } });

const instructions = [
  ix("initialize_pacifica_attestor", [acct("admin", true, true), acct("config"), acct("attestor_config", true), acct("system_program", false, false, "11111111111111111111111111111111")], [scalar("attestor", "pubkey"), scalar("premium_rate_bps_per_day", "u16")]),
  ix("update_pacifica_attestor", [acct("admin", false, true), acct("config"), acct("attestor_config", true)], [scalar("attestor", "pubkey"), scalar("premium_rate_bps_per_day", "u16")]),
  ix("buy_pacifica_cover", [acct("buyer", true, true), acct("config", true), acct("attestor_config"), acct("market", true), acct("price_update"), acct("vault", true), acct("buyer_usdc", true), acct("cover", true), acct("token_program", false, false, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), acct("system_program", false, false, "11111111111111111111111111111111")], [scalar("id", "u64"), scalar("direction", "u8"), scalar("barrier", "i64"), scalar("expiry", "i64"), scalar("payout", "u64"), scalar("max_premium", "u64")]),
  ix("settle_pacifica_cover", [acct("attestor", true, true), acct("attestor_config"), acct("config", true), acct("market", true), acct("cover", true), acct("vault", true), acct("payout_account", true), acct("used_event", true), acct("token_program", false, false, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), acct("system_program", false, false, "11111111111111111111111111111111")], [scalar("event_id", "u64"), scalar("event_time", "i64"), scalar("cause", "u8"), scalar("close_side", "u8")]),
  ix("expire_pacifica_cover", [acct("config", true), acct("market", true), acct("cover", true)]),
];
const addedNames = new Set(instructions.map((i) => i.name));
idl.instructions = [...idl.instructions.filter((i) => !addedNames.has(i.name)), ...instructions].sort((a, b) => a.name.localeCompare(b.name));

const newAccounts = ["PacificaAttestorConfig", "PacificaCover", "UsedPacificaEvent"];
idl.accounts = [...idl.accounts.filter((a) => !newAccounts.includes(a.name)), ...newAccounts.map((name) => ({ name, discriminator: disc("account", name) }))].sort((a, b) => a.name.localeCompare(b.name));

const types = [
  struct("PacificaAttestorConfig", [field("attestor", "pubkey"), field("premium_rate_bps_per_day", "u16"), field("bump", "u8")]),
  struct("PacificaCover", [field("owner", "pubkey"), field("pacifica_account", "pubkey"), field("market", "pubkey"), field("payout_account", "pubkey"), field("id", "u64"), field("direction", "u8"), field("barrier", "i64"), field("expo", "i32"), field("spot_at_open", "i64"), field("start", "i64"), field("expiry", "i64"), field("payout", "u64"), field("premium", "u64"), field("status", "u8"), field("settled_time", "i64"), field("event_id", "u64"), field("bump", "u8")]),
  struct("UsedPacificaEvent", [field("owner", "pubkey"), field("event_id", "u64"), field("bump", "u8")]),
];
idl.types = [...idl.types.filter((t) => !newAccounts.includes(t.name)), ...types].sort((a, b) => a.name.localeCompare(b.name));

const event = (name, fields) => ({ name, discriminator: disc("event", name), fields });
const events = [
  event("PacificaCoverBought", [field("cover", "pubkey"), field("owner", "pubkey"), field("market", "pubkey"), field("direction", "u8"), field("barrier", "i64"), field("start", "i64"), field("expiry", "i64"), field("payout", "u64"), field("premium", "u64")]),
  event("PacificaCoverExpired", [field("cover", "pubkey"), field("owner", "pubkey"), field("payout", "u64")]),
  event("PacificaCoverSettled", [field("cover", "pubkey"), field("owner", "pubkey"), field("event_id", "u64"), field("event_time", "i64"), field("cause", "u8"), field("close_side", "u8"), field("payout", "u64")]),
];
const newEventNames = new Set(events.map((e) => e.name));
idl.events = [...idl.events.filter((e) => !newEventNames.has(e.name)), ...events].sort((a, b) => a.name.localeCompare(b.name));

const newErrors = [
  { code: 6028, name: "InvalidEvent", msg: "Invalid Pacifica liquidation event" },
  { code: 6029, name: "UnauthorizedAttestor", msg: "Pacifica attestor signer is not authorized" },
];
idl.errors = [...idl.errors.filter((e) => !newErrors.some((n) => n.name === e.name)), ...newErrors].sort((a, b) => a.code - b.code);
await writeFile(path, `${JSON.stringify(idl, null, 2)}\n`);
