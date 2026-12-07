const API = "https://perps-api.jup.ag/v1";
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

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
    throw new Error("Jupiter Perps returned unreadable data.");
  }
}

export async function fetchJupiterCloseQuote(positionPubkey, maxSlippageBps = 100) {
  if (typeof positionPubkey !== "string" || !ADDRESS.test(positionPubkey))
    throw new Error("This imported Jupiter position is missing its public position address.");
  let response;
  try {
    response = await fetch(`${API}/positions/decrease`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({ positionPubkey, entirePosition: true, maxSlippageBps: String(maxSlippageBps), receiveToken: "USDC" }),
    });
  } catch {
    throw new Error("Jupiter could not prepare a current close quote. Check your connection.");
  }
  if (!response.ok)
    throw new Error(response.status === 429 ? "Jupiter Perps rate limit. Try again shortly." : `Jupiter close quote failed (${response.status}).`);
  const body = await response.json();
  if (!body?.quote) throw new Error("Jupiter returned no close quote for this position.");
  const usd = (value) => value == null ? null : Number(value) / 1e6;
  return {
    averagePrice: usd(body.quote.averagePriceUsd),
    closeFee: usd(body.quote.closeFeeUsd),
    impactFee: usd(body.quote.priceImpactFeeUsd),
    borrowFee: usd(body.quote.outstandingBorrowFeeUsd),
    pnlAfterFees: usd(body.quote.pnlAfterFeesUsd),
    positionSize: usd(body.quote.positionSizeUsd),
    side: body.quote.side,
  };
}

// Read-only position import. Jupiter USD values are micro-USD (6 decimals).
export async function fetchJupiterPositions(address, symbols) {
  const wallet = address?.trim() ?? "";
  if (!ADDRESS.test(wallet)) throw new Error("Enter a valid Solana address.");
  const body = await get(`positions?walletAddress=${encodeURIComponent(wallet)}`);
  if (!Array.isArray(body?.dataList)) throw new Error("Jupiter Perps returned an unexpected positions response.");
  return body.dataList
    .map((position) => {
      const entry = Number(position.entryPriceUsd) / 1e6;
      const notional = Number(position.sizeUsd) / 1e6;
      return {
        symbol: String(position.asset ?? ""),
        positionPubkey: position.positionPubkey,
        collateralToken: position.collateralToken,
        side: position.side === "long" || position.side === "short" ? position.side : null,
        size: entry > 0 && Number.isFinite(notional) ? notional / entry : 0,
        entry,
        margin: Number(position.collateralUsd) / 1e6,
        isolated: true,
        liquidation: Number(position.liquidationPriceUsd) / 1e6,
      };
    })
    .filter((position) => position.side && Number.isFinite(position.size) && position.size > 0)
    .map((position) => ({
      ...position,
      supported: symbols.includes(position.symbol) && Number.isFinite(position.liquidation) && position.liquidation > 0,
    }));
}
