// Read-only import of a public Pacifica account's open perp positions, so a
// trader can insure their real liquidation price in one click.
const API = "https://api.pacifica.fi/api/v1";
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function get(path) {
  const r = await fetch(`${API}/${path}`, { credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(r.status === 429 ? "Pacifica rate limit. Try again in a moment." : `Pacifica is unavailable (${r.status}).`);
  const body = await r.json();
  if (!body?.success || !Array.isArray(body.data)) throw new Error("Pacifica returned an unexpected response.");
  return body.data;
}

export async function fetchPacificaPositions(address, symbols) {
  if (!ADDRESS.test(address?.trim() ?? "")) throw new Error("Enter a valid Solana address.");
  const rows = await get(`positions?account=${encodeURIComponent(address.trim())}`);
  return rows
    .map((p) => ({
      symbol: String(p.symbol),
      pacificaAccount: address.trim(),
      side: p.side === "bid" ? "long" : p.side === "ask" ? "short" : null,
      size: Number(p.amount),
      entry: Number(p.entry_price),
      margin: Number(p.margin),
      isolated: p.isolated === true,
      liquidation: p.liquidation_price == null ? null : Number(p.liquidation_price),
    }))
    .filter((p) => p.side && Number.isFinite(p.size) && p.size > 0)
    .map((p) => ({ ...p, supported: symbols.includes(p.symbol) && Number.isFinite(p.liquidation) && p.liquidation > 0 }));
}

// 15-minute candles for chart context and realised volatility.
const candleCache = new Map();
export function fetchCandles(symbol, hours = 24, interval = "15m") {
  const key = `${symbol}:${hours}:${interval}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.promise;
  const promise = loadCandles(symbol, hours, interval).catch((e) => {
    candleCache.delete(key);
    throw e;
  });
  candleCache.set(key, { at: Date.now(), promise });
  return promise;
}

async function loadCandles(symbol, hours, interval) {
  const end = Date.now();
  const rows = await get(`kline?symbol=${encodeURIComponent(symbol)}&interval=${interval}&start_time=${end - hours * 3_600_000}&end_time=${end}`);
  return rows.map((c) => ({ t: Number(c.t), open: Number(c.o), close: Number(c.c), high: Number(c.h), low: Number(c.l) })).filter((c) => c.close > 0 && c.open > 0);
}
