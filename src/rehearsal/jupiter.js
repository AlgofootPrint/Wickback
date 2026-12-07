const API = "https://perps-api.jup.ag/v1";
const MARKET_MINTS = {
  SOL: "So11111111111111111111111111111111111111112",
  ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
};

async function get(path) {
  let response;
  try {
    response = await fetch(`${API}/${path}`, {
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new Error("Jupiter Perps could not be reached. Check your connection.");
  }
  if (!response.ok)
    throw new Error(response.status === 429 ? "Jupiter Perps rate limit. Try again shortly." : `Jupiter Perps is unavailable (${response.status}).`);
  try {
    return await response.json();
  } catch {
    throw new Error("Jupiter Perps returned unreadable market data.");
  }
}

const numeric = (value, name) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`Jupiter returned an invalid ${name}.`);
  return parsed;
};

// Jupiter Perps is pool based, not a central order book. This adapter turns
// its published side liquidity into a capacity-only scenario snapshot. Prices
// are held at the published mark; the UI calls out that price impact is not
// quoted by this model.
export async function fetchJupiterBook(symbol) {
  const mint = MARKET_MINTS[symbol];
  if (!mint) throw new Error("Jupiter Perps currently supports SOL, ETH and BTC in this rehearsal.");
  const query = `mint=${encodeURIComponent(mint)}`;
  const [market, pool] = await Promise.all([
    get(`market-stats?${query}`),
    get(`pool-info?${query}`),
  ]);
  const mark = numeric(market?.price, "mark price");
  if (!(mark > 0)) throw new Error("Jupiter returned no live market price.");
  const longUsd = numeric(pool?.longAvailableLiquidity, "long pool liquidity");
  const shortUsd = numeric(pool?.shortAvailableLiquidity, "short pool liquidity");
  const openFeePct = numeric(pool?.openFeePercent, "opening fee");
  const maxImpactPct = numeric(pool?.maxPriceImpactFeePercent, "maximum price impact fee");
  const now = Date.now();
  return {
    symbol,
    source: "jupiter",
    timestamp: now,
    fetchedAt: now,
    bids: [{ price: mark, size: longUsd / mark }],
    asks: [{ price: mark, size: shortUsd / mark }],
    jupiter: {
      mark,
      longAvailableLiquidity: longUsd,
      shortAvailableLiquidity: shortUsd,
      longUtilizationPct: numeric(pool?.longUtilizationPercent, "long utilization"),
      shortUtilizationPct: numeric(pool?.shortUtilizationPercent, "short utilization"),
      openFeeBps: openFeePct * 100,
      maxPriceImpactFeePct: maxImpactPct,
      maxRequestExecutionSec: Number(pool?.maxRequestExecutionSec) || null,
      volume24h: numeric(market?.volume, "24-hour volume"),
    },
  };
}
