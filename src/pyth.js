// Parses a Pyth Solana Receiver PriceUpdateV2 account (same checks as the program).
export const PRICE_UPDATE_V2_DISCRIMINATOR = [34, 241, 35, 99, 157, 126, 244, 205];

export function parsePriceUpdate(data, feedIdHex) {
  const d = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (d.length < 125 || PRICE_UPDATE_V2_DISCRIMINATOR.some((b, i) => d[i] !== b)) throw new Error("Not a Pyth price account.");
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let o = 40;
  const full = d[o] === 1;
  o += full ? 1 : 2;
  const feed = Array.from(d.subarray(o, o + 32), (b) => b.toString(16).padStart(2, "0")).join("");
  if (feedIdHex && feed !== feedIdHex) throw new Error("Price account is for a different feed.");
  o += 32;
  const price = view.getBigInt64(o, true);
  const conf = view.getBigUint64(o + 8, true);
  const expo = view.getInt32(o + 16, true);
  const publishTime = Number(view.getBigInt64(o + 20, true));
  return {
    full,
    feed,
    price: Number(price),
    conf: Number(conf),
    expo,
    publishTime,
    usd: Number(price) * 10 ** expo,
    confUsd: Number(conf) * 10 ** expo,
  };
}
