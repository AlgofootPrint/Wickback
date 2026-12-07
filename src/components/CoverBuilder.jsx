import React, { useEffect, useMemo, useState, useRef } from "react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { DemoWalletName } from "../demoWallet.js";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, CandlestickChart, Check, Download, LineChart, Loader2, Maximize2, ShieldCheck, X as XIcon, Zap } from "lucide-react";
import { MARKETS, explorer } from "../config.js";
import { quotePremium } from "../pricing.js";
import { buyCover, buyPacificaCover, claimFaucet, friendlyError } from "../chain.js";
import { fetchCandles, fetchPacificaPositions } from "../pacifica.js";
import { fetchJupiterPositions } from "../jupiter.js";
import { realisedVol } from "../pricing.js";
import { USDC, duration as fmtDuration, pct, price as fmtPrice, usd, when } from "../format.js";
import { PriceChart } from "./PriceChart.jsx";
import { Mark } from "./Mark.jsx";
import { coverState } from "./Panels.jsx";
import { Tick } from "./motion.jsx";
import { Sheet } from "./Sheet.jsx";
import { takePrefill } from "../prefill.js";
import { useToast } from "../toast.jsx";

const DURATIONS = [
  { label: "15m", long: "15 minutes", s: 900 },
  { label: "1h", long: "1 hour", s: 3600 },
  { label: "4h", long: "4 hours", s: 4 * 3600 },
  { label: "1d", long: "1 day", s: 86400 },
  { label: "3d", long: "3 days", s: 3 * 86400 },
  { label: "7d", long: "7 days", s: 7 * 86400 },
];
const DEFAULT_CONFIG = { spreadBps: 1000, minPremiumBps: 25, maxUtilizationBps: 8000 };
let lastAppliedHandoffNonce = null;

export function CoverBuilder({ state, onBought, rehearsalHandoff }) {
  const { protocol, prices, account, wallet, connection, refresh, allCovers } = state;
  const { setVisible } = useWalletModal();
  const [symbol, setSymbol] = useState("SOL");
  const [side, setSide] = useState("long");
  const [settlementMode, setSettlementMode] = useState("price-touch");
  const [trigger, setTrigger] = useState("");
  const [payout, setPayout] = useState("500");
  const [dur, setDur] = useState(86400);
  const [candles, setCandles] = useState([]);
  const [dayCandles, setDayCandles] = useState([]);
  const [range, setRange] = useState("24h");
  const [chartMode, setChartMode] = useState(() => {
    try {
      return localStorage.getItem("tripwire.chart") === "candles" ? "candles" : "line";
    } catch {
      return "line";
    }
  });
  const [expanded, setExpanded] = useState(false);
  const pickMode = (m) => {
    setChartMode(m);
    try {
      localStorage.setItem("tripwire.chart", m);
    } catch {}
  };
  const [ticks, setTicks] = useState([]);
  const [historyUnavailable, setHistoryUnavailable] = useState(false);
  const [historyNonce, setHistoryNonce] = useState(0);
  const retryHistory = useRef(null);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [imported, setImported] = useState(null);
  const [review, setReview] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!rehearsalHandoff?.nonce || lastAppliedHandoffNonce === rehearsalHandoff.nonce) return;
    lastAppliedHandoffNonce = rehearsalHandoff.nonce;
    setSymbol(rehearsalHandoff.symbol);
    setSide(rehearsalHandoff.side);
    setTrigger(String(roundPrice(rehearsalHandoff.trigger)));
    setPayout(String(rehearsalHandoff.payout));
    setDur(rehearsalHandoff.dur);
    setImported(rehearsalHandoff.liquidationPrice > 0 ? {
      symbol: rehearsalHandoff.symbol,
      side: rehearsalHandoff.side,
      liquidation: rehearsalHandoff.liquidationPrice,
      margin: rehearsalHandoff.position.collateral,
    } : null);
    setReview(false);
  }, [rehearsalHandoff?.nonce]);
  // Renew / buy again: apply terms handed over from Portfolio or a cover page.
  useEffect(() => {
    const apply = () => {
      const p = takePrefill();
      if (!p) return;
      setSymbol(p.symbol);
      setSide(p.side);
      setTrigger(String(roundPrice(p.trigger)));
      setPayout(String(p.payout));
      setDur(p.dur);
      setImported(null);
    };
    apply();
    window.addEventListener("wickback:prefill", apply);
    return () => window.removeEventListener("wickback:prefill", apply);
  }, []);

  const market = protocol?.markets?.find((m) => m.symbol === symbol) ?? MARKETS.find((m) => m.symbol === symbol);
  const live = prices[symbol];
  useEffect(() => {
    if (!live) return;
    setTicks((t) => (t.at(-1)?.publishTime === live.publishTime ? t : [...t.slice(-300), { t: live.publishTime * 1000, close: live.usd, publishTime: live.publishTime }]));
  }, [live]);
  const spot = live?.usd;
  const direction = side === "long" ? 0 : 1;
  const pacificaRateBpsPerDay = protocol?.pacificaPremiumRateBpsPerDay ?? 0;
  // Pacifica-confirmed buying is paused until purchases are bound to a verified open position
  // (attestor co-signed snapshot, payout capped at that position's margin). Existing covers still settle.
  const PACIFICA_BUYING_ENABLED = false;
  const pacificaCoverConfigured = PACIFICA_BUYING_ENABLED && Boolean(protocol?.pacificaAttestorEnabled && pacificaRateBpsPerDay > 0);
  const config = protocol?.config ?? DEFAULT_CONFIG;
  const volBps = market?.volBps ?? 8000;
  const liqReference = imported?.symbol === symbol && imported?.side === side && imported.liquidation > 0
    ? imported.liquidation
    : null;
  const bufferedTrigger = (bufferPct) => {
    if (!liqReference) return null;
    const price = liqReference * (side === "long" ? 1 + bufferPct / 100 : 1 - bufferPct / 100);
    const rounded = roundPrice(price);
    const validGap = spot && (side === "long" ? rounded < spot * 0.99 : rounded > spot * 1.01);
    return validGap ? rounded : null;
  };

  useEffect(() => {
    let cancelled = false;
    setCandles([]);
    setTicks([]);
    const load = () =>
      fetchCandles(symbol, range === "1h" ? 1 : 24, range === "1h" ? "1m" : "15m").then(
        (c) => {
          if (cancelled) return;
          setCandles(c);
          setHistoryUnavailable(false);
        },
        () => !cancelled && setHistoryUnavailable(true),
      );
    retryHistory.current = load;
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [symbol, range, historyNonce]);
  useEffect(() => {
    let cancelled = false;
    fetchCandles(symbol, 24, "15m").then((c) => !cancelled && setDayCandles(c), () => {});
    return () => {
      cancelled = true;
    };
  }, [symbol]);

  // Suggest a trigger 8% away when the market or side changes.
  useEffect(() => {
    if (!spot) return;
    setTrigger((t) => (t === "" ? suggest(spot, side, 0.12) : t));
  }, [spot, side]);

  const triggerNum = Number(trigger);
  const payoutNum = Number(payout);
  const quote = useMemo(() => {
    if (!live || !(triggerNum > 0) || !(payoutNum >= 1)) return null;
    if (settlementMode === "pacifica") {
      if (!(pacificaRateBpsPerDay > 0)) return { error: "Pacifica premium rate is not configured." };
      return {
        premium: Math.ceil(payoutNum * USDC * pacificaRateBpsPerDay * dur / (10_000 * 86_400)),
        probability: null,
      };
    }
    const scale = 10 ** -live.expo;
    return quotePremium({
      direction,
      price: live.price,
      conf: live.conf,
      barrier: Math.round(triggerNum * scale),
      duration: dur,
      volBps,
      spreadBps: config.spreadBps,
      minPremiumBps: config.minPremiumBps,
      payout: Math.round(payoutNum * USDC),
    });
  }, [live, triggerNum, payoutNum, direction, dur, volBps, config.spreadBps, config.minPremiumBps, settlementMode, pacificaRateBpsPerDay]);

  const endsAt = Math.floor(Date.now() / 1000) + dur;
  const durLong = DURATIONS.find((d) => d.s === dur)?.long ?? fmtDuration(dur);
  const signedDist = spot && triggerNum > 0 ? (triggerNum / spot - 1) * 100 : null;
  const offLiq =
    imported && imported.symbol === symbol && imported.side === side && triggerNum > 0 && Math.abs(triggerNum / imported.liquidation - 1) > 0.005
      ? imported
      : null;
  const realised = useMemo(() => realisedVol(dayCandles.map((c) => c.close), 900), [dayCandles]);
  const series = useMemo(() => {
    const lastCandle = candles.at(-1)?.t ?? 0;
    return [...candles, ...ticks.filter((k) => k.t > lastCandle)];
  }, [candles, ticks]);
  const myLines = (state.myCovers ?? [])
    .filter((c) => c.status === 0 && c.settlementMode !== "pacifica" && protocol?.markets?.find((m) => m.symbol === symbol)?.address.equals(c.market))
    .map((c) => c.barrier * 10 ** c.expo);
  const distance = spot && triggerNum > 0 ? Math.abs(triggerNum / spot - 1) : null;
  const capacity = protocol?.deployed ? Math.max(0, (protocol.vaultAmount * config.maxUtilizationBps) / 10_000 - protocol.config.locked) : null;
  const maxPayout = market?.maxPayout ?? 10_000 * USDC;
  const pacificaModeReady = protocol?.pacificaAttestorEnabled && pacificaRateBpsPerDay > 0 && imported?.venue === "Pacifica" &&
    imported?.symbol === symbol && imported?.side === side && imported?.pacificaAccount === wallet.publicKey?.toBase58();
  useEffect(() => {
    if (protocol && !pacificaCoverConfigured && settlementMode === "pacifica") setSettlementMode("price-touch");
  }, [protocol, pacificaCoverConfigured, settlementMode]);
  // Keep any prefilled payout (rehearsal hand-off, import, renew) within what can be bought.
  useEffect(() => {
    if (!(payoutNum > 0) || !protocol?.deployed) return;
    const cap = Math.floor(Math.min(maxPayout, capacity ?? maxPayout) / USDC);
    if (cap >= 1 && payoutNum > cap) setPayout(String(cap));
  }, [payoutNum, maxPayout, capacity, protocol?.deployed]);
  const payoutBase = Math.round(payoutNum * USDC);
  const overCapacity = capacity !== null && payoutBase > capacity;
  const stale = live && Date.now() / 1000 - live.publishTime > 170;

  let blocker = null;
  if (!protocol) blocker = "Loading…";
  else if (!protocol.deployed) blocker = "Program is not deployed yet";
  else if (!quote) blocker = "Enter a trigger price and payout";
  else if (quote.error) blocker = quote.error;
  else if (settlementMode === "pacifica" && quote.premium >= payoutBase) blocker = "This operator rate makes the premium reach the payout; choose a shorter cover or lower rate.";
  else if (payoutBase > maxPayout) blocker = `Max payout is ${usd(maxPayout / USDC)}`;
  else if (overCapacity) blocker = `Vault capacity left: ${usd(capacity / USDC)}`;
  else if (stale) blocker = "Waiting for a fresh Pyth price…";
  else if (settlementMode === "pacifica" && !pacificaModeReady) blocker = "Import a matching Pacifica position with the connected Pacifica wallet, and enable the Pacifica attestor.";

  async function getGas() {
    setBusy("gas");
    setNotice(null);
    try {
      const r = await toast.track("Topping up devnet SOL", async () => {
        const res = await fetch("/api/airdrop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: wallet.publicKey.toBase58() }) });
        const b = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(b.error || "Top-up failed."), { friendly: b.error || "Top-up failed." });
        return b;
      }, { title: "Devnet SOL added", body: "Enough for fees. Next: get test USDC." });
      setNotice({ ok: true, text: "Devnet SOL for fees added. Next: get test USDC.", sig: r.signature });
      refresh();
    } catch (e) {
      setNotice({ ok: false, text: `${e.message} You can also get devnet SOL at faucet.solana.com.` });
    } finally {
      setBusy(null);
    }
  }

  async function getUsdc() {
    setBusy("faucet");
    setNotice(null);
    try {
      const sig = await toast.track("Minting test USDC", async () => {
        try {
          return await claimFaucet(connection, wallet);
        } catch (e) {
          e.friendly = friendlyError(e);
          throw e;
        }
      }, { title: "1,000 test USDC added", body: "You're ready to buy cover." });
      setNotice({ ok: true, text: "1,000 test USDC added to your wallet.", sig });
      refresh();
    } catch (e) {
      setNotice({ ok: false, text: friendlyError(e) });
    } finally {
      setBusy(null);
    }
  }

  async function buy() {
    if (!wallet.publicKey) return setVisible(true);
    setReview(false);
    setBusy("buy");
    setNotice(null);
    try {
      const scale = 10 ** -live.expo;
      const { signature } = await toast.track(`Buying ${symbol} cover`, async () => {
        try {
          const buyFn = settlementMode === "pacifica" ? buyPacificaCover : buyCover;
          return await buyFn(connection, wallet, {
        market,
        direction,
        barrier: Math.round(triggerNum * scale),
        expiry: Math.floor(Date.now() / 1000) + dur,
        payout: payoutBase,
        maxPremium: Math.ceil(quote.premium * 1.05) + 10_000,
          });
        } catch (e) {
          e.friendly = friendlyError(e);
          throw e;
        }
      }, { title: "Cover bought", body: settlementMode === "pacifica" ? `Pacifica liquidation cover for ${symbol} is active.` : `Pays ${usd(payoutNum)} if ${symbol} reaches ${fmtPrice(triggerNum)}. Starts at the next Pyth update.` });
      setNotice({ ok: true, kind: "bought", settlementMode, symbol, side, trigger: triggerNum, payout: payoutNum, premium: quote.premium / USDC, ends: Math.floor(Date.now() / 1000) + dur, text: settlementMode === "pacifica" ? `Pacifica-confirmed cover active. A matching account-specific liquidation event must be found and attested before ${when(Math.floor(Date.now() / 1000) + dur)}.` : `Covered. If ${symbol} touches ${fmtPrice(triggerNum)} in the next ${DURATIONS.find((d) => d.s === dur)?.long ?? fmtDuration(dur)}, ${usd(payoutNum)} is paid to your wallet automatically.`, sig: signature });
      refresh();
      onBought?.();
    } catch (e) {
      setNotice({ ok: false, text: friendlyError(e) });
    } finally {
      setBusy(null);
    }
  }

  const needsGas = wallet.publicKey && account && account.sol < 5_000_000;
  const needsUsdc = wallet.publicKey && account && quote?.premium && account.usdc < quote.premium;
  const step = !wallet.publicKey ? 1 : needsGas ? 2 : needsUsdc ? 3 : 4;

  return (
    <section className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_400px] lg:items-start" aria-labelledby="cover-title">
      <div className="card flex min-w-0 flex-col p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="Market" className="flex gap-1.5">
            {MARKETS.map((m) => (
              <button
                key={m.symbol}
                className="chip"
                aria-pressed={m.symbol === symbol}
                onClick={() => {
                  setSymbol(m.symbol);
                  setTrigger("");
                }}
              >
                {m.symbol}
              </button>
            ))}
          </div>
          <div className="text-right">
            <div className="font-mono text-2xl font-semibold tabular" data-testid="live-price">
              <Tick value={spot}>{spot ? fmtPrice(spot) : "—"}</Tick>
            </div>
            <div className="text-[12px] text-faint">
              Pyth on Solana · {live ? `updated ${Math.max(0, Math.round(Date.now() / 1000 - live.publishTime))}s ago` : "connecting"}
            </div>
          </div>
        </div>
        <div className="mt-3">
          <ChartToolbar range={range} setRange={setRange} mode={chartMode} setMode={pickMode} onExpand={() => setExpanded(true)} />
          <PriceChart
            candles={chartMode === "candles" && candles.length ? candles : series}
            historyUnavailable={historyUnavailable}
            onRetryHistory={() => setHistoryNonce((n) => n + 1)}
            mode={chartMode}
            live={spot}
            barrier={triggerNum}
            direction={direction}
            symbol={symbol}
            rangeLabel={range === "1h" ? "1h ago" : "24h ago"}
            onBarrierChange={(p) => setTrigger(String(roundPrice(p)))}
            covers={myLines}
          />
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-line pt-3 text-[13px] sm:grid-cols-4">
          <Stat label="Distance to trigger" value={distance === null ? "—" : pct(distance, 2)} />
          <Stat label="Pricing volatility" value={pct(volBps / 10_000, 0)} hint="Annualised market setting. When enabled, the hourly admin keeper targets ≥1.1× 24h Pacifica realised volatility, rounded up to 1% steps; market floor and 300% cap apply." />
          <Stat label="Realised (24h)" value={realised ? pct(realised, 0) : "—"} hint="From Pacifica 15m candles" />
          <Stat label="Oracle confidence" value={live ? `± ${fmtPrice(live.confUsd)}` : "—"} />
        </dl>
        {quote && !quote.error && (
          <div className="mt-4 grid gap-3 sm:grid-cols-2" data-testid="scenario">
            <div className="rounded-xl border border-line bg-sunken p-4">
              <div className="label">If {symbol} touches {fmtPrice(triggerNum)}: without cover</div>
              <p className="mt-2 text-[14px] leading-relaxed text-muted">
                Your {side} is liquidated. The margin behind it is gone, and you find out after the fact.
              </p>
            </div>
            <div className="rounded-xl border border-wire/30 bg-wire-soft p-4">
              <div className="label text-wire">With Wickback</div>
              <p className="mt-2 font-mono text-2xl font-semibold tabular">+{usd(payoutNum - quote.premium / USDC)}</p>
              <p className="mt-1 text-[13px] text-muted">
                {usd(payoutNum)} lands in your wallet, net of the {usd(quote.premium / USDC)} premium:{" "}
                <span className="text-fg">{payoutNum / (quote.premium / USDC) > 100 ? "over 100" : (payoutNum / (quote.premium / USDC)).toFixed(1)}×</span> what you paid.
              </p>
            </div>
          </div>
        )}
        <Latest covers={allCovers} protocol={protocol} prices={prices} />
      </div>

      <div id="insure-form" className="card flex min-w-0 scroll-mt-28 flex-col gap-4 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 id="cover-title" className="text-lg font-semibold">Set up perp cover</h2>
          <button className="btn-ghost" onClick={() => setImportOpen((v) => !v)} aria-expanded={importOpen}>
            <Download size={14} aria-hidden /> Import position
          </button>
        </div>
        <p className="-mt-2 text-[12px] leading-relaxed text-faint">
          Enter a liquidation price from any venue, or import an open position from Pacifica or Jupiter.
        </p>
        {rehearsalHandoff && (
          <div className="rounded-xl border border-signal/25 bg-signal/5 p-3.5" aria-label="Position carried from exit rehearsal">
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-signal">From your exit rehearsal · {rehearsalHandoff.venue}</p>
            <p className="mt-1.5 text-[13px] text-fg">
              {rehearsalHandoff.position.quantity} {rehearsalHandoff.symbol} {rehearsalHandoff.side} · entry {usd(rehearsalHandoff.position.entry)} · allocated margin {usd(rehearsalHandoff.position.collateral)}
            </p>
            <p className="mt-1 text-[12px] leading-relaxed text-muted">
              Price reference prefilled from {rehearsalHandoff.triggerSource}: <span className="font-mono text-fg">{fmtPrice(rehearsalHandoff.trigger)}</span>. Choose a payout condition below. Suggested payout uses the scenario&rsquo;s allocated margin; edit it below.
            </p>
          </div>
        )}
        {importOpen && (
          <ImportPositions
              onPick={(p) => {
              setSymbol(p.symbol);
              setSide(p.side);
              setTrigger(String(roundPrice(p.liquidation)));
              setPayout(String(Math.max(1, Math.round(p.margin))));
                setImported({ ...p, symbol: p.symbol, side: p.side, liquidation: p.liquidation, margin: p.margin });
              setImportOpen(false);
            }}
          />
        )}

        <div className="rounded-xl border border-line bg-sunken p-3" role="group" aria-label="Payout condition">
          <div className="label">Payout condition</div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button type="button" className={`rounded-lg border p-2.5 text-left ${settlementMode === "price-touch" ? "border-signal/50 bg-signal/5" : "border-line"}`} aria-pressed={settlementMode === "price-touch"} onClick={() => setSettlementMode("price-touch")}>
              <span className="block text-[13px] font-medium">Pyth price touch</span>
              <span className="mt-1 block text-[11px] leading-relaxed text-faint">Onchain oracle settlement</span>
            </button>
            <button type="button" disabled={!pacificaCoverConfigured} className={`rounded-lg border p-2.5 text-left disabled:cursor-not-allowed disabled:opacity-50 ${settlementMode === "pacifica" ? "border-signal/50 bg-signal/5" : "border-line"}`} aria-pressed={settlementMode === "pacifica"} onClick={() => setSettlementMode("pacifica")}>
              <span className="flex items-center gap-1.5 text-[13px] font-medium">Pacifica-confirmed liquidation{!pacificaCoverConfigured && <span className="rounded bg-raised px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted">Soon</span>}</span>
              <span className="mt-1 block text-[11px] leading-relaxed text-faint">{pacificaCoverConfigured ? "Requires matching imported account and active attestor" : "Coming soon: pays on a Pacifica-verified liquidation of your position"}</span>
            </button>
          </div>
          {settlementMode === "pacifica" && <p className="mt-2 text-[11px] leading-relaxed text-muted">This mode pays only after Wickback&rsquo;s dedicated signer verifies a Pacifica liquidation record for your wallet, market, side, and cover window. It covers matching liquidations on this account, market, and side; a new position opened during the term may qualify. Premium uses an operator-set daily rate; the price reference does not reduce it. Pacifica&rsquo;s history API and Wickback&rsquo;s signer are trusted for settlement.</p>}
        </div>

        <div role="group" aria-label="Your position" className="grid grid-cols-2 gap-2">
          <SideButton active={side === "long"} tone="wire" onClick={() => { setSide("long"); setTrigger(spot ? suggest(spot, "long", 0.08) : ""); }} icon={<ArrowDownRight size={16} aria-hidden />} title="I'm long" sub={settlementMode === "pacifica" ? "Covers matching Pacifica long liquidations" : "Pays if the price falls to your trigger"} />
          <SideButton active={side === "short"} tone="danger" onClick={() => { setSide("short"); setTrigger(spot ? suggest(spot, "short", 0.08) : ""); }} icon={<ArrowUpRight size={16} aria-hidden />} title="I'm short" sub={settlementMode === "pacifica" ? "Covers matching Pacifica short liquidations" : "Pays if the price rises to your trigger"} />
        </div>

        <label className="grid gap-1.5">
          <span className="flex items-baseline justify-between gap-2">
            <span className="label">{settlementMode === "pacifica" ? "Premium pricing reference" : "Price trigger"}</span>
            <span className="whitespace-nowrap text-[11px] text-faint">or drag the wire</span>
          </span>
          <input className="field" inputMode="decimal" value={trigger} onChange={(e) => setTrigger(e.target.value.replace(/[^0-9.]/g, ""))} aria-describedby="trigger-help" />
          <LiqCalculator
            spot={spot}
            side={side}
            onUse={(liq) => {
              setTrigger(String(roundPrice(liq)));
              setImported(null);
            }}
          />
          {liqReference && settlementMode === "price-touch" && (
            <div className="rounded-lg border border-line bg-sunken px-3 py-2.5">
              <div className="text-[12px] font-medium text-fg">Optional early trigger from reported liquidation</div>
              <p className="mt-1 text-[11px] leading-relaxed text-faint">Move the trigger toward today&rsquo;s price so Pyth can report it before the venue&rsquo;s liquidation threshold. Earlier triggers are more likely to pay and can cost more. You can still enter any trigger above.</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {[0.5, 1, 2].map((bufferPct) => {
                  const candidate = bufferedTrigger(bufferPct);
                  return <button key={bufferPct} type="button" className="chip h-7 text-[12px]" disabled={!candidate} title={!candidate ? "This buffer would be too close to today's price for the contract's minimum trigger distance." : `Set a ${bufferPct}% buffer before the venue liquidation level.`} onClick={() => candidate && setTrigger(String(candidate))}>
                    {bufferPct}% earlier {candidate ? `· ${fmtPrice(candidate)}` : "· too close"}
                  </button>;
                })}
              </div>
            </div>
          )}
          <span id="trigger-help" className="flex flex-wrap gap-1.5">
            {[0.05, 0.1, 0.12, 0.2].map((d) => (
              <button key={d} className="chip h-7 text-[12px]" onClick={() => spot && setTrigger(suggest(spot, side, d))}>
                {side === "long" ? "−" : "+"}
                {d * 100}%
              </button>
            ))}
          </span>
        </label>

        <label className="grid gap-1.5">
          <span className="flex items-baseline justify-between gap-2">
            <span className="label">{settlementMode === "pacifica" ? "Payout if Pacifica confirms liquidation (USDC)" : "Payout if touched (USDC)"}</span>
            {capacity !== null && (
              <button type="button" className="whitespace-nowrap text-[11px] text-faint hover:text-fg" onClick={() => setPayout(String(Math.floor(Math.min(capacity, maxPayout) / USDC)))} title="Use the maximum">
                Up to {usd(Math.min(capacity, maxPayout) / USDC)} available
              </button>
            )}
          </span>
          <input className="field" inputMode="decimal" value={payout} onChange={(e) => setPayout(e.target.value.replace(/[^0-9.]/g, ""))} />
        </label>

        <div className="grid gap-1.5">
          <span className="label" id="dur-label">Cover for</span>
          <div role="group" aria-labelledby="dur-label" className="grid grid-cols-6 gap-1">
            {DURATIONS.map((d) => (
              <button key={d.s} className="chip justify-center px-0 font-mono" aria-pressed={dur === d.s} aria-label={d.long} onClick={() => setDur(d.s)}>
                {d.label}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-line bg-sunken p-3.5" aria-live="polite">
          {quote && !quote.error ? (
            <>
              <p className="text-[14px] leading-relaxed" data-testid="terms">
                {settlementMode === "pacifica" ? <>Pays <strong className="font-semibold text-fg">{usd(payoutNum)}</strong> if Pacifica records a matching liquidation for your wallet, {side} {symbol}, before <span className="text-fg">{when(endsAt)}</span>. The price level below is a premium-pricing reference.</> : <>Pays <strong className="font-semibold text-fg">{usd(payoutNum)}</strong> only if {symbol}{" "}
                {side === "long" ? "falls" : "rises"} to <span className="font-mono text-fg">{fmtPrice(triggerNum)}</span>{" "}
                <span className="font-mono text-muted">({signedDist > 0 ? "+" : ""}{signedDist?.toFixed(1)}%)</span> before{" "}
                <span className="text-fg">{when(endsAt)}</span>.</>}
              </p>
              <div className="mt-3 flex items-baseline justify-between gap-2 border-t border-line pt-3">
                <span className="text-[13px] text-muted">Premium</span>
                <span className="font-mono text-2xl font-semibold tabular" data-testid="premium">
                  {usd(quote.premium / USDC)}
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2 text-[13px]">
                <span className="text-muted">{settlementMode === "pacifica" ? "Operator premium rate" : "Chance the price gets there (model)"}</span>
                <span className="font-mono tabular">{settlementMode === "pacifica" ? `${(pacificaRateBpsPerDay / 100).toFixed(2)}% / day · ${(quote.premium / payoutBase * 100).toFixed(2)}% for this term` : quote.probability < 0.0001 ? "<0.01%" : pct(quote.probability, quote.probability < 0.01 ? 2 : 1)}</span>
              </div>
              {settlementMode !== "pacifica" && <div className="meter mt-2" role="img" aria-label={`Touch chance ${pct(quote.probability, 1)}`}>
                <span style={{ width: `${Math.max(2, Math.min(100, quote.probability * 100))}%`, background: quote.probability > 0.5 ? "var(--color-wire)" : quote.probability > 0.15 ? "var(--color-amber)" : "var(--color-safe)" }} />
              </div>}
              {offLiq && (
                <div className="callout callout-warn mt-3" role="note">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber" aria-hidden />
                  <span>
                    Your imported liquidation is <span className="font-mono">{fmtPrice(offLiq.liquidation)}</span>. {settlementMode === "pacifica" ? "The price level is a premium-pricing reference; payout requires a matching Pacifica liquidation record." : `This cover pays at ${fmtPrice(triggerNum)}, not at your liquidation.`}{" "}
                    <button className="underline underline-offset-4" onClick={() => setTrigger(String(roundPrice(offLiq.liquidation)))}>Use my liquidation price</button>
                  </span>
                </div>
              )}
            </>
          ) : (
            <p className="text-[13px] text-muted">{quote?.error ?? "Set a trigger and payout to see your premium."}</p>
          )}
        </div>

        {protocol?.deployed && step < 4 && <Steps step={step} />}
        {!wallet.publicKey && (
          <div className="grid gap-2">
            <button className="btn-primary" onClick={() => setVisible(true)}>
              Connect wallet
            </button>
            <button className="btn-ghost h-11" onClick={() => wallet.select(DemoWalletName)} data-testid="demo-wallet">
              <Zap size={15} aria-hidden /> No wallet? Try it instantly with a demo wallet
            </button>
          </div>
        )}
        {wallet.publicKey && !account && (
          <p role="status" className="text-[13px] text-muted">
            <Loader2 className="mr-2 inline animate-spin" size={15} aria-hidden /> Checking your wallet…
          </p>
        )}
        {wallet.publicKey && account && needsGas && (
          <button className="btn-ghost h-11" onClick={getGas} disabled={busy !== null} data-testid="get-gas">
            {busy === "gas" ? <Loader2 className="animate-spin" size={18} aria-hidden /> : <Zap size={18} aria-hidden />} Get free devnet SOL for fees
          </button>
        )}
        {wallet.publicKey && account && !needsGas && needsUsdc && (
          <button className="btn-ghost h-11" onClick={getUsdc} disabled={busy !== null}>
            {busy === "faucet" ? <Loader2 className="animate-spin" size={18} aria-hidden /> : <Zap size={18} aria-hidden />} Get 1,000 test USDC
          </button>
        )}
        <button
          className={wallet.publicKey ? "btn-primary" : "btn-ghost h-11 w-full text-[14px]"}
          onClick={() => setReview(true)}
          disabled={busy !== null || !quote || !!quote.error}
          data-testid="buy"
        >
          {busy === "buy" ? <Loader2 className="animate-spin" size={18} aria-hidden /> : <ShieldCheck size={18} aria-hidden />}
          {quote?.premium ? `Review cover · ${usd(quote.premium / USDC)}` : "Review cover"}
        </button>
        {blocker && (
          <p role="status" className="text-[12px] leading-relaxed text-amber">
            Buying is unavailable: {blocker}
          </p>
        )}
        {notice?.kind === "bought" ? (
          <div role="status" className="rounded-xl border border-safe/35 bg-safe-soft p-3.5" data-testid="bought">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-safe">
              <Mark size={20} /> {notice.settlementMode === "pacifica" ? "Pacifica cover bought." : "Covered."}
            </div>
            <dl className="mt-2 grid grid-cols-3 gap-2 text-[12px]">
              <div><dt className="text-faint">Trigger</dt><dd className="font-mono text-fg">{fmtPrice(notice.trigger)}</dd></div>
              <div><dt className="text-faint">Pays</dt><dd className="font-mono text-fg">{usd(notice.payout)}</dd></div>
              <div><dt className="text-faint">Ends</dt><dd className="whitespace-nowrap font-mono text-fg">{when(notice.ends)}</dd></div>
            </dl>
            <p className="mt-2 text-[12px] leading-relaxed text-muted">
              {notice.settlementMode === "pacifica" ? "Payout requires a Pacifica account liquidation record and Wickback attestor confirmation. Pacifica API evidence and the dedicated attestor are trusted for this mode." : `Starts at the next Pyth update, usually within a minute. If ${notice.symbol} ${notice.side === "long" ? "falls" : "rises"} to the trigger, ${usd(notice.payout)} is paid to your wallet automatically.`}
            </p>
            <div className="mt-2 flex gap-4 text-[12px]">
              <a className="text-fg underline underline-offset-4" href="#/portfolio">See it in your portfolio</a>
              <a className="text-muted underline underline-offset-4" href={explorer("tx", notice.sig)} target="_blank" rel="noreferrer">View transaction</a>
            </div>
          </div>
        ) : notice && (
          <p role={notice.ok ? "status" : "alert"} className={`text-[13px] ${notice.ok ? "text-safe" : "text-danger"}`}>
            {notice.text}{" "}
            {notice.sig && (
              <a className="underline underline-offset-4" href={explorer("tx", notice.sig)} target="_blank" rel="noreferrer">
                View transaction
              </a>
            )}
          </p>
        )}
      </div>
      <Sheet open={expanded} onClose={() => setExpanded(false)} title={`${symbol} · ${range}`} labelledBy="chart-title" wide>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="Market" className="flex gap-1.5">
            {MARKETS.map((m) => (
              <button key={m.symbol} className="chip" aria-pressed={m.symbol === symbol} onClick={() => { setSymbol(m.symbol); setTrigger(""); }}>
                {m.symbol}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-4">
            <span className="font-mono text-xl font-semibold tabular"><Tick value={spot}>{spot ? fmtPrice(spot) : "—"}</Tick></span>
            <ChartToolbar range={range} setRange={setRange} mode={chartMode} setMode={pickMode} />
          </div>
        </div>
        <div className="mt-3">
          <PriceChart
            candles={chartMode === "candles" && candles.length ? candles : series}
            historyUnavailable={historyUnavailable}
            onRetryHistory={() => setHistoryNonce((n) => n + 1)}
            mode={chartMode}
            live={spot}
            barrier={triggerNum}
            direction={direction}
            symbol={symbol}
            rangeLabel={range === "1h" ? "1h ago" : "24h ago"}
            onBarrierChange={(p) => setTrigger(String(roundPrice(p)))}
            covers={myLines}
            height={typeof window !== "undefined" ? Math.max(320, Math.min(640, window.innerHeight - 260)) : 520}
          />
        </div>
        {quote && !quote.error && (
          <p className="mt-3 text-[13px] text-muted">
            {settlementMode === "pacifica" ? "Pricing reference " : "Trigger "}<span className="font-mono text-danger">{fmtPrice(triggerNum)}</span> ({signedDist > 0 ? "+" : ""}{signedDist?.toFixed(1)}%) · premium{" "}
            <span className="font-mono text-fg">{usd(quote.premium / USDC)}</span> for {usd(payoutNum)} · {durLong}. Drag the wire to adjust.
          </p>
        )}
      </Sheet>
      <Sheet open={review && !!quote && !quote.error} onClose={() => setReview(false)} title="Review cover" labelledBy="review-title">
        {quote && !quote.error && (
          <div className="mt-4 grid gap-4" data-testid="review">
            <p className="text-[15px] leading-relaxed">
              You pay <strong className="font-semibold">{usd(quote.premium / USDC)}</strong>. Wickback pays you{" "}
              <strong className="font-semibold text-safe">{usd(payoutNum)}</strong>{" "}
              {settlementMode === "pacifica" ? <>if Pacifica records a liquidation for your wallet, {side} {symbol}, before {when(endsAt)}. The price level is a Pyth-based premium-pricing reference, not the payout trigger.</> : <>if {symbol} {side === "long" ? "falls" : "rises"} to <span className="font-mono">{fmtPrice(triggerNum)}</span> before {when(endsAt)}.</>}
            </p>
            <dl className="grid grid-cols-2 gap-3 rounded-xl border border-line bg-sunken p-3.5 text-[13px]">
              <div><dt className="text-faint">Market</dt><dd className="mt-0.5">{symbol} · {side === "long" ? "protects a long" : "protects a short"}</dd></div>
              <div><dt className="text-faint">{settlementMode === "pacifica" ? "Pricing reference" : "Trigger"}</dt><dd className="mt-0.5 font-mono">{fmtPrice(triggerNum)} ({signedDist > 0 ? "+" : ""}{signedDist?.toFixed(1)}%)</dd></div>
              <div><dt className="text-faint">Cover length</dt><dd className="mt-0.5">{durLong}</dd></div>
              <div><dt className="text-faint">{settlementMode === "pacifica" ? "Operator rate" : "Chance of a touch"}</dt><dd className="mt-0.5 font-mono">{settlementMode === "pacifica" ? `${(pacificaRateBpsPerDay / 100).toFixed(2)}% per day · ${(quote.premium / (payoutNum * USDC) * 100).toFixed(2)}% total` : quote.probability < 0.0001 ? "<0.01%" : pct(quote.probability, 1)}</dd></div>
              <div><dt className="text-faint">Premium</dt><dd className="mt-0.5 font-mono">{usd(quote.premium / USDC)}</dd></div>
              <div><dt className="text-faint">Payout</dt><dd className="mt-0.5 font-mono text-safe">{usd(payoutNum)}</dd></div>
            </dl>
            <div className="grid gap-2 text-[13px]">
              {settlementMode === "pacifica" ? <>
                <p className="flex gap-2"><Check size={15} className="mt-0.5 shrink-0 text-safe" aria-hidden /> Pays after the dedicated Wickback signer verifies a matching Pacifica liquidation history row during the cover window.</p>
                <p className="flex gap-2"><XIcon size={15} className="mt-0.5 shrink-0 text-danger" aria-hidden /> Does not pay for voluntary closes, ADL/settlement events, other markets or the opposite side.</p>
                <p className="flex gap-2"><AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber" aria-hidden /> Pacifica&rsquo;s API history and Wickback&rsquo;s attestor are trusted. The operator-set daily rate is not market-discovered.</p>
              </> : <>
                <p className="flex gap-2"><Check size={15} className="mt-0.5 shrink-0 text-safe" aria-hidden /> Pays automatically when Pyth's price on Solana reaches the trigger, after the cover starts (the next Pyth update, usually within a minute).</p>
                <p className="flex gap-2"><XIcon size={15} className="mt-0.5 shrink-0 text-danger" aria-hidden /> Does not pay if the price never reaches {fmtPrice(triggerNum)} before {when(endsAt)}, even if your exchange liquidates you at a different price.</p>
                <p className="flex gap-2"><XIcon size={15} className="mt-0.5 shrink-0 text-danger" aria-hidden /> If the first Pyth update already shows the price past the trigger, the cover is cancelled and your premium refunded.</p>
              </>}
            </div>
            {offLiq && (
              <div className="callout callout-warn" role="note">
                <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber" aria-hidden />
                <span>{`This trigger is not your imported liquidation (${fmtPrice(offLiq.liquidation)}).`}</span>
              </div>
            )}
            <div className="grid grid-cols-[1fr_1.4fr] gap-2">
              <button className="btn-ghost h-12 text-[14px]" onClick={() => setReview(false)}>Back</button>
              <button
                className="btn-primary"
                onClick={buy}
                disabled={busy !== null || !!blocker || !wallet.publicKey || !account || needsGas || needsUsdc}
                data-testid="confirm-buy"
              >
                <ShieldCheck size={18} aria-hidden /> Confirm and sign
              </button>
            </div>
            {(blocker || !wallet.publicKey || !account || needsGas || needsUsdc) && (
              <p role="status" className="text-center text-[12px] leading-relaxed text-amber">
                {blocker
                  ? `You can review these terms, but buying is unavailable: ${blocker}`
                  : !wallet.publicKey
                    ? "Connect a wallet to buy this cover."
                    : !account
                      ? "Your wallet balance is still loading."
                      : needsGas
                        ? "Add devnet SOL to your wallet before buying."
                        : "Add test USDC to your wallet before buying."}
              </p>
            )}
            <p className="text-center text-[11px] text-faint">Devnet · test USDC · your wallet will ask you to sign one transaction.</p>
          </div>
        )}
      </Sheet>
    </section>
  );
}

/**
 * Liquidation estimate from entry and leverage: an isolated position is
 * liquidated when losses eat the margin down to the maintenance requirement.
 * long:  entry * (1 - 1/L + m)    short: entry * (1 + 1/L - m)
 */
function LiqCalculator({ spot, side, onUse }) {
  const [open, setOpen] = useState(false);
  const [entry, setEntry] = useState("");
  const [lev, setLev] = useState("10");
  const m = 0.005;
  const e = Number(entry || (spot ? spot.toFixed(spot >= 1000 ? 0 : 2) : 0));
  const L = Number(lev);
  const liq = e > 0 && L >= 1 ? (side === "long" ? e * (1 - 1 / L + m) : e * (1 + 1 / L - m)) : null;
  const valid = liq && liq > 0 && (side === "long" ? liq < spot : liq > spot);
  if (!open)
    return (
      <button type="button" className="justify-self-start text-[12px] text-sky underline-offset-4 hover:underline" onClick={() => setOpen(true)}>
        Don't know your liquidation price? Estimate it from your leverage
      </button>
    );
  return (
    <div className="rounded-xl border border-line bg-sunken p-3 text-[13px]">
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1">
          <span className="text-[11px] text-faint">Entry price</span>
          <input className="field h-9 text-[13px]" inputMode="decimal" placeholder={spot ? spot.toFixed(2) : ""} value={entry} onChange={(ev) => setEntry(ev.target.value.replace(/[^0-9.]/g, ""))} />
        </label>
        <label className="grid gap-1">
          <span className="text-[11px] text-faint">Leverage</span>
          <input className="field h-9 text-[13px]" inputMode="decimal" value={lev} onChange={(ev) => setLev(ev.target.value.replace(/[^0-9.]/g, ""))} />
        </label>
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {[2, 5, 10, 20, 50].map((x) => (
          <button type="button" key={x} className="chip h-7 text-[12px]" aria-pressed={Number(lev) === x} onClick={() => setLev(String(x))}>
            {x}×
          </button>
        ))}
      </div>
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <span>
          Estimated liquidation:{" "}
          <span className="font-mono text-fg">{liq ? fmtPrice(liq) : "—"}</span>
          {liq && spot ? <span className="font-mono text-faint"> ({((liq / spot - 1) * 100).toFixed(1)}%)</span> : null}
        </span>
        <button type="button" className="btn-ghost h-8" disabled={!valid} onClick={() => { onUse(liq); setOpen(false); }}>
          Use it
        </button>
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-faint">
        An estimate for an isolated {side} (0.5% maintenance margin). Your exchange shows the exact figure; use that if you have it.
        {liq && !valid ? " At this leverage the estimate is already past the current price." : ""}
      </p>
    </div>
  );
}

function ChartToolbar({ range, setRange, mode, setMode, onExpand }) {
  return (
    <div className="mb-1 flex flex-wrap items-center justify-end gap-1">
      <div role="group" aria-label="Chart range" className="flex gap-1">
        {["1h", "24h"].map((r) => (
          <button key={r} className="chip h-7 text-[12px]" aria-pressed={range === r} onClick={() => setRange(r)}>{r}</button>
        ))}
      </div>
      <span className="mx-1 h-4 w-px bg-line-strong" aria-hidden />
      <div role="group" aria-label="Chart type" className="flex gap-1">
        <button className="chip h-7 px-2" aria-pressed={mode === "line"} onClick={() => setMode("line")} aria-label="Line chart" title="Line">
          <LineChart size={14} aria-hidden />
        </button>
        <button className="chip h-7 px-2" aria-pressed={mode === "candles"} onClick={() => setMode("candles")} aria-label="Candlestick chart" title="Candles">
          <CandlestickChart size={14} aria-hidden />
        </button>
      </div>
      {onExpand && (
        <button className="chip h-7 px-2" onClick={onExpand} aria-label="Expand chart" title="Expand">
          <Maximize2 size={14} aria-hidden />
        </button>
      )}
    </div>
  );
}

function Latest({ covers, protocol, prices }) {
  if (!covers?.length) return null;
  const marketOf = (c) => protocol?.markets?.find((m) => m.address.equals(c.market));
  const sym = (c) => marketOf(c)?.symbol ?? "?";
  const now = Date.now() / 1000;
  const tone = { paid: "text-safe", touched: "text-danger", active: "text-fg", starting: "text-amber", armable: "text-amber" };
  return (
    <div className="mt-5">
      <div className="eyebrow mb-2">Latest on Wickback</div>
      <ul className="grid gap-1.5">
        {covers.slice(0, 4).map((c) => (
          <li key={c.address.toBase58()}>
            <a href={`#/cover/${c.address.toBase58()}`} className="flex flex-col gap-1 rounded-lg border border-line px-3 py-2 text-[13px] transition-colors hover:border-line-strong hover:bg-raised sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <span className="min-w-0">
              <span className={c.direction === 0 ? "text-sky" : "text-amber"}>{c.direction === 0 ? "Long" : "Short"}</span> {sym(c)} · {c.settlementMode === "pacifica" ? "pricing ref" : "trigger"}{" "}
              <span className="font-mono">{fmtPrice(c.barrier * 10 ** c.expo)}</span>
            </span>
            <span className="flex shrink-0 items-center gap-3 font-mono text-[12px]">
              <span className="text-muted">{usd(c.premium / USDC)} → {usd(c.payout / USDC)}</span>
              {(() => {
                const s = coverState(c, prices[sym(c)], now);
                return <span className={`uppercase ${tone[s.key] ?? "text-faint"}`}>{s.label}</span>;
              })()}
            </span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Steps({ step }) {
  const items = ["Wallet", "Fees", "Test USDC", "Buy"];
  return (
    <ol className="grid grid-cols-4 gap-1.5" aria-label="Getting started">
      {items.map((label, i) => {
        const n = i + 1;
        const state = n < step ? "done" : n === step ? "now" : "next";
        return (
          <li key={label} aria-current={state === "now" ? "step" : undefined} className="grid gap-1">
            <span className={`h-1 rounded-full ${state === "done" ? "bg-safe" : state === "now" ? "bg-wire" : "bg-line-strong"}`} />
            <span className={`text-[11px] ${state === "next" ? "text-faint" : "text-muted"}`}>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function suggest(spot, side, d) {
  return String(roundPrice(side === "long" ? spot * (1 - d) : spot * (1 + d)));
}
function roundPrice(p) {
  const digits = p >= 1000 ? 0 : p >= 10 ? 2 : 4;
  return Number(p.toFixed(digits));
}

function Stat({ label, value, hint }) {
  return (
    <div title={hint}>
      <dt className="text-[12px] text-faint">{label}</dt>
      <dd className="mt-0.5 font-mono tabular">{value}</dd>
    </div>
  );
}

function SideButton({ active, tone, onClick, icon, title, sub }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-xl border p-3 text-left transition-colors ${active ? tone === "danger" ? "border-danger/60 bg-danger-soft" : "border-wire/50 bg-wire-soft" : "border-line hover:border-line-strong"}`}
    >
      <span className="flex items-center gap-1.5 text-[15px] font-semibold">
        {icon}
        {title}
      </span>
      <span className="mt-0.5 block text-[12px] text-muted">{sub}</span>
    </button>
  );
}

function ImportPositions({ onPick }) {
  const [venue, setVenue] = useState("Pacifica");
  const [address, setAddress] = useState("");
  const [state, setState] = useState({ status: "idle" });
  async function load(e) {
    e.preventDefault();
    setState({ status: "loading" });
    try {
      const loadPositions = venue === "Jupiter" ? fetchJupiterPositions : fetchPacificaPositions;
      const positions = await loadPositions(address, MARKETS.map((m) => m.symbol));
      setState({ status: "ready", positions });
    } catch (err) {
      setState({ status: "error", message: err.message });
    }
  }
  return (
    <div className="rounded-xl border border-line bg-sunken p-3">
      <div className="mb-3 inline-flex rounded-lg border border-line bg-canvas p-1" role="group" aria-label="Position venue">
        {["Pacifica", "Jupiter"].map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={venue === name}
            className={`rounded-md px-3 py-1.5 text-[12px] font-medium transition-colors ${venue === name ? "bg-raised text-fg" : "text-muted hover:text-fg"}`}
            onClick={() => { setVenue(name); setState({ status: "idle" }); }}
          >
            {name}
          </button>
        ))}
      </div>
      <form onSubmit={load} className="flex gap-2">
        <label className="sr-only" htmlFor="position-account-address">{venue} account address</label>
        <input id="position-account-address" className="field h-9 text-[13px]" placeholder={`${venue} wallet address`} value={address} onChange={(e) => setAddress(e.target.value.trim())} />
        <button className="btn-ghost shrink-0" disabled={state.status === "loading"}>
          {state.status === "loading" ? "Loading…" : "Load"}
        </button>
      </form>
      <p className="mt-2 text-[12px] text-faint">Read-only: reads public {venue} positions; nothing is signed.</p>
      {state.status === "error" && <p className="mt-2 text-[13px] text-danger" role="alert">{state.message}</p>}
      {state.status === "ready" && (
        <ul className="mt-2 grid gap-1.5">
          {state.positions.length === 0 && <li className="text-[13px] text-muted">No open positions on this account.</li>}
          {state.positions.map((p, i) => (
            <li key={i} className="flex items-center justify-between gap-2 rounded-lg border border-line px-2.5 py-2 text-[13px]">
              <span>
                <span className="font-medium">{p.side === "long" ? "Long" : "Short"} {p.symbol}</span>{" "}
                <span className="text-muted">· liq {p.liquidation ? fmtPrice(p.liquidation) : "n/a"} · margin {usd(p.margin)}</span>
              </span>
              {p.supported ? (
                <button className="btn-ghost h-7" onClick={() => onPick({ ...p, venue })}>Insure</button>
              ) : (
                <span className="text-[12px] text-faint">{p.liquidation ? "Not listed" : "No liq price"}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
