// Same pricing as the on-chain program (programs/tripwire/src/lib.rs). The
// program is the source of truth; this mirrors it for live quotes.
export const SECONDS_PER_YEAR = 31_536_000;
export const MIN_DISTANCE_BPS = 100;

export function normalCdf(x) {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

export function touchProbability(spot, barrier, years, sigma) {
  const distance = barrier < spot ? spot / barrier : barrier / spot;
  if (distance <= 1) return 1;
  const x = Math.log(distance) / (sigma * Math.sqrt(years));
  return Math.min(1, 2 * normalCdf(-x));
}

// All prices are integers in the feed's exponent; payout in USDC base units.
// Returns { premium, probability, rate } or { error }.
export function quotePremium({ direction, price, conf, barrier, duration, volBps, spreadBps, minPremiumBps, payout }) {
  const spot = direction === 0 ? price - conf : price + conf;
  if (direction === 0 && !(barrier < price)) return { error: "For a long, the trigger must be below the current price." };
  if (direction === 1 && !(barrier > price)) return { error: "For a short, the trigger must be above the current price." };
  if (spot <= 0) return { error: "Invalid price." };
  if (Math.abs(barrier - price) * 10_000 < price * MIN_DISTANCE_BPS) return { error: "Set the trigger at least 1% from the current price." };
  const probability = touchProbability(spot, barrier, duration / SECONDS_PER_YEAR, volBps / 10_000);
  const rate = Math.max(probability * (1 + spreadBps / 10_000), minPremiumBps / 10_000);
  if (rate > 0.9) return { error: "This trigger is too close to insure: a touch is near-certain.", probability };
  const premium = Math.ceil(payout * rate);
  return { premium, probability, rate };
}

// Annualised realised volatility from close prices sampled every `seconds`.
export function realisedVol(closes, seconds) {
  const r = [];
  for (let i = 1; i < closes.length; i++) if (closes[i] > 0 && closes[i - 1] > 0) r.push(Math.log(closes[i] / closes[i - 1]));
  if (r.length < 4) return null;
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const variance = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(variance * (SECONDS_PER_YEAR / seconds));
}
