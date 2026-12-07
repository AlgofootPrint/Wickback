import test from "node:test";
import assert from "node:assert/strict";
import { normalCdf, quotePremium, realisedVol, touchProbability } from "../src/pricing.js";
import { parsePriceUpdate, PRICE_UPDATE_V2_DISCRIMINATOR } from "../src/pyth.js";
import { defaultInput, syntheticBook, rehearse, ENGINE_VERSION } from "../src/rehearsal/engine.js";

const base = { spreadBps: 1000, minPremiumBps: 25 };

test("Wickback engine branding keeps old Exitweft rehearsal identifiers readable", () => {
  const input = defaultInput("SOL");
  const book = syntheticBook("SOL");
  assert.equal(ENGINE_VERSION, "wickback/2.0");
  assert.deepEqual(rehearse(input, book, "exitweft/2.0"), rehearse(input, book));
  assert.throws(() => rehearse(input, book, "unknown/9.0"), /Unsupported rehearsal engine/);
});

test("browser quote equals the on-chain premium (same cases as the Rust parity test)", () => {
  assert.equal(quotePremium({ ...base, direction: 0, price: 6_000_000_000, conf: 2_000_000, barrier: 5_500_000_000, duration: 86400, volBps: 11000, payout: 500_000_000 }).premium, 72_716_509);
  assert.equal(quotePremium({ ...base, direction: 1, price: 4_600_000_000_000, conf: 1_500_000_000, barrier: 4_900_000_000_000, duration: 3 * 86400, volBps: 6000, payout: 1_000_000_000 }).premium, 272_686_767);
  assert.equal(quotePremium({ ...base, direction: 0, price: 6_000_000_000, conf: 0, barrier: 3_000_000_000, duration: 3600, volBps: 8000, payout: 100_000_000 }).premium, 250_000);
});

test("pricing behaves: closer, longer, more volatile => dearer; wrong side and near-certain refused", () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-7 && Math.abs(normalCdf(1.96) - 0.975) < 1e-4);
  const p = touchProbability(100, 90, 1 / 365, 0.8);
  assert.ok(touchProbability(100, 95, 1 / 365, 0.8) > p && touchProbability(100, 90, 7 / 365, 0.8) > p && touchProbability(100, 90, 1 / 365, 1.2) > p);
  const q = { ...base, price: 6_000_000_000, conf: 0, duration: 86400, volBps: 8000, payout: 1_000_000 };
  assert.match(quotePremium({ ...q, direction: 0, barrier: 6_100_000_000 }).error, /below/);
  assert.match(quotePremium({ ...q, direction: 1, barrier: 5_900_000_000 }).error, /above/);
  assert.match(quotePremium({ ...q, direction: 0, barrier: 5_999_000_000 }).error, /at least 1%/);
  assert.match(quotePremium({ ...q, direction: 0, barrier: 5_900_000_000, duration: 30 * 86400 }).error, /near-certain/);
});

test("realised volatility annualises 15-minute returns", () => {
  const closes = Array.from({ length: 97 }, (_, i) => 100 * Math.exp(0.01 * (i % 2 ? 1 : -1)));
  const v = realisedVol(closes, 900);
  assert.ok(v > 3 && v < 4, String(v)); // ~2% swings every 15 minutes is ~375% a year
  assert.equal(realisedVol([1, 2], 900), null);
});

test("parses a real Pyth PriceUpdateV2 account and rejects the wrong feed", () => {
  const d = new Uint8Array(134);
  d.set(PRICE_UPDATE_V2_DISCRIMINATOR, 0);
  d[40] = 1;
  const feed = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
  d.set(Buffer.from(feed, "hex"), 41);
  const v = new DataView(d.buffer);
  v.setBigInt64(73, 6_064_831_010n, true);
  v.setBigUint64(81, 1_697_87n, true);
  v.setInt32(89, -8, true);
  v.setBigInt64(93, 1_796_500_000n, true);
  const p = parsePriceUpdate(d, feed);
  assert.equal(p.full, true);
  assert.ok(Math.abs(p.usd - 60.6483101) < 1e-9);
  assert.equal(p.publishTime, 1_796_500_000);
  assert.throws(() => parsePriceUpdate(d, "00".repeat(32)), /different feed/);
});
