// Pacifica event evidence lookup. This endpoint finds account-scoped liquidation
// records for a cover window; its response is an unattested candidate, not an
// authorization to pay a cover. Onchain settlement needs the attestor flow.
import { PublicKey } from "@solana/web3.js";

const API = "https://api.pacifica.fi/api/v1";
const SYMBOLS = new Set(["SOL", "BTC", "ETH"]);
const CAUSES = new Set(["market_liquidation", "backstop_liquidation"]);
const MAX_WINDOW_SECONDS = 30 * 24 * 60 * 60;
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

function input(body) {
  let account;
  try {
    account = new PublicKey(body?.account).toBase58();
  } catch {
    throw Object.assign(new Error("Enter a valid Pacifica Solana account."), { status: 400 });
  }

  const symbol = String(body?.symbol ?? "").toUpperCase();
  const side = body?.side;
  const start = Number(body?.start);
  const expiry = Number(body?.expiry);
  const now = Math.floor(Date.now() / 1000);
  if (!SYMBOLS.has(symbol)) throw Object.assign(new Error("Unsupported market."), { status: 400 });
  if (side !== "long" && side !== "short") throw Object.assign(new Error("Side must be long or short."), { status: 400 });
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(expiry) || start <= 0 || expiry <= start || expiry - start > MAX_WINDOW_SECONDS)
    throw Object.assign(new Error("Cover window is invalid or longer than 30 days."), { status: 400 });
  if (start > now || start < now - MAX_WINDOW_SECONDS)
    throw Object.assign(new Error("Pacifica history lookup must start within the last 30 days."), { status: 400 });
  return { account, symbol, side, start, expiry };
}

async function readPage({ account, symbol, start, expiry, cursor }) {
  const params = new URLSearchParams({
    account,
    symbol,
    start_time: String(start * 1000),
    end_time: String(Math.min(expiry, Math.floor(Date.now() / 1000)) * 1000),
    limit: String(PAGE_SIZE),
  });
  if (cursor) params.set("cursor", String(cursor));
  let response;
  try {
    response = await fetch(`${API}/trades/history?${params}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw Object.assign(new Error("Pacifica history is temporarily unreachable."), { status: 502 });
  }
  if (!response.ok)
    throw Object.assign(new Error(response.status === 429 ? "Pacifica rate limit. Try again shortly." : `Pacifica history failed (${response.status}).`), { status: 502 });
  let body;
  try {
    body = await response.json();
  } catch {
    throw Object.assign(new Error("Pacifica returned unreadable history data."), { status: 502 });
  }
  if (!body?.success || !Array.isArray(body.data))
    throw Object.assign(new Error("Pacifica returned an unexpected trade-history response."), { status: 502 });
  return body;
}

export async function findPacificaLiquidationEvidence(request) {
  const query = input(request);
  const expectedClose = query.side === "long" ? "close_long" : "close_short";
  const events = [];
  let cursor;
  let complete = false;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const body = await readPage({ ...query, cursor });
    for (const row of body.data) {
      const timestamp = Number(row.created_at);
      const amount = Number(row.amount);
      if (
        CAUSES.has(row.cause) &&
        row.symbol === query.symbol &&
        row.side === expectedClose &&
        Number.isSafeInteger(Number(row.history_id)) &&
        Number.isFinite(timestamp) && timestamp >= query.start * 1000 && timestamp <= query.expiry * 1000 &&
        Number.isFinite(amount) && amount > 0
      ) {
        events.push({
          eventId: String(row.history_id),
          symbol: row.symbol,
          closeSide: row.side,
          cause: row.cause,
          amount: String(row.amount),
          price: String(row.price ?? ""),
          timestamp,
        });
      }
    }
    if (!body.has_more || !body.next_cursor) {
      complete = true;
      break;
    }
    cursor = body.next_cursor;
  }

  return {
    classification: "candidate_unattested",
    account: query.account,
    symbol: query.symbol,
    side: query.side,
    events,
    historyComplete: complete,
    note: "Pacifica API evidence only. This response is not cryptographically signed and cannot authorize an onchain payout.",
  };
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const result = await findPacificaLiquidationEvidence(body);
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(result);
  } catch (error) {
    return res.status(error.status ?? 500).json({ error: error.message ?? "Liquidation history lookup failed." });
  }
}
