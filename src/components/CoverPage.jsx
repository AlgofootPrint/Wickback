import React, { useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { ArrowLeft, Check, Copy, ExternalLink, Share2 } from "lucide-react";
import { explorer } from "../config.js";
import { getProgram } from "../chain.js";
import { fetchCandles } from "../pacifica.js";
import { price as fmtPrice, short, usdc, when } from "../format.js";
import { coverState } from "./Panels.jsx";
import { PriceChart } from "./PriceChart.jsx";
import { Mark } from "./Mark.jsx";

const STEP = {
  BuyCover: { label: "Bought", tone: "text-fg" },
  Arm: { label: "Started", tone: "text-sky" },
  Trigger: { label: "Paid out", tone: "text-safe" },
  Expire: { label: "Ended untouched", tone: "text-muted" },
  SettlePacificaCover: { label: "Pacifica event attested · paid", tone: "text-safe" },
  ExpirePacificaCover: { label: "Ended untouched", tone: "text-muted" },
};

/** One cover: plain-language terms, its tripwire on the chart, and an on-chain timeline. */
export function CoverPage({ state, address }) {
  const { connection, allCovers, protocol, prices } = state;
  const [cover, setCover] = useState(null);
  const [error, setError] = useState(null);
  const [timeline, setTimeline] = useState(null);
  const [candles, setCandles] = useState([]);
  const [copied, setCopied] = useState(false);

  let key = null;
  try {
    key = new PublicKey(address);
  } catch {}

  const fromList = key ? allCovers.find((c) => c.address.equals(key)) : null;
  useEffect(() => {
    if (fromList) {
      setError(null);
      return setCover(fromList);
    }
    if (!key) return setError("That isn't a valid cover address.");
    let cancelled = false;
    connection
      .getAccountInfo(key, "confirmed")
      .then((info) => {
        if (cancelled) return;
        if (!info) return setError("No cover exists at this address.");
        const program = getProgram(connection);
        const pacificaDisc = program.idl.accounts.find((a) => a.name === "PacificaCover").discriminator;
        const pacifica = pacificaDisc.every((byte, index) => info.data[index] === byte);
        // Account-name casing differs between IDL formats; accept either.
        const names = pacifica ? ["pacificaCover", "PacificaCover"] : ["cover", "Cover"];
        let c = null;
        for (const name of names) {
          try {
            c = program.coder.accounts.decode(name, info.data);
            break;
          } catch {}
        }
        if (!c) return setError("This address is not a Wickback cover.");
        const n = (b) => (b?.toNumber ? b.toNumber() : Number(b));
        setCover({ address: key, settlementMode: pacifica ? "pacifica" : "price-touch", pacificaAccount: pacifica ? c.pacificaAccount : null, owner: c.owner, market: c.market, direction: c.direction, barrier: n(c.barrier), expo: c.expo, spotAtOpen: n(c.spotAtOpen), start: n(c.start), expiry: n(c.expiry), payout: n(c.payout), premium: n(c.premium), status: c.status, settledPrice: pacifica ? 0 : n(c.settledPrice), settledTime: n(c.settledTime), pricedAt: pacifica ? 0 : n(c.pricedAt), armedAt: pacifica ? 0 : n(c.armedAt) });
      })
      .catch(() => !cancelled && setError("Could not load this cover from Solana."));
    return () => {
      cancelled = true;
    };
  }, [address, fromList?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // On-chain timeline: every transaction that touched this cover account.
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    (async () => {
      try {
        const sigs = await connection.getSignaturesForAddress(key, { limit: 10 }, "confirmed");
        const txs = await Promise.all(sigs.map((s) => connection.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null)));
        const rows = sigs
          .map((s, i) => {
            const logs = txs[i]?.meta?.logMessages ?? [];
            const ix = logs.find((l) => l.startsWith("Program log: Instruction: "))?.replace("Program log: Instruction: ", "");
            const voided = logs.some((l) => l.includes("CoverVoided")) || (ix === "Arm" && cover?.status === 3);
            return { sig: s.signature, time: s.blockTime, ix: voided ? "Void" : ix, signer: txs[i]?.transaction.message.staticAccountKeys?.[0]?.toBase58(), ok: !s.err };
          })
          .filter((r) => r.ok && (STEP[r.ix] || r.ix === "Void"))
          .reverse();
        if (!cancelled) setTimeline(rows);
      } catch {
        if (!cancelled) setTimeline([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [address, cover?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const market = cover && protocol?.markets?.find((m) => m.address.equals(cover.market));
  useEffect(() => {
    if (!market) return;
    let cancelled = false;
    fetchCandles(market.symbol, 24, "15m").then((c) => !cancelled && setCandles(c), () => {});
    return () => {
      cancelled = true;
    };
  }, [market?.symbol]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error)
    return (
      <div className="card mt-8 grid place-items-center gap-3 p-10 text-center">
        <p className="text-muted">{error}</p>
        <a className="btn-ghost" href="#/market">Browse all covers</a>
      </div>
    );
  if (!cover) return <div className="skeleton mt-8 h-[420px] rounded-2xl" role="status" aria-label="Loading cover" />;

  const scale = 10 ** cover.expo;
  const live = market ? prices[market.symbol] : null;
  const s = coverState(cover, live, Date.now() / 1000);
  const trigger = cover.barrier * scale;
  const dist = (trigger / (cover.spotAtOpen * scale) - 1) * 100;
  const link = `${window.location.origin}${window.location.pathname}#/cover/${cover.address.toBase58()}`;
  const tweet = cover.settlementMode === "pacifica"
    ? `I set Pacifica-confirmed perp cover for ${market?.symbol ?? ""}. A matching liquidation event must be confirmed during the cover window for Wickback to pay ${usdc(cover.payout)} on Solana.`
    : `I set price-touch cover on ${market?.symbol ?? ""} at ${fmtPrice(trigger)}. If Pyth reports that level during the cover window, Wickback pays ${usdc(cover.payout)} on Solana.`;

  return (
    <section className="py-8 sm:py-10">
      <a href="#/portfolio" className="inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-fg">
        <ArrowLeft size={14} aria-hidden /> Portfolio
      </a>
      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="eyebrow">{cover.settlementMode === "pacifica" ? "Pacifica-confirmed cover" : "Pyth price-touch cover"} · {short(cover.address)}</p>
          <h1 className="display mt-2 text-[40px] sm:text-[52px]">
            {cover.direction === 0 ? "Long" : "Short"} {market?.symbol ?? "?"} <em>{fmtPrice(trigger)}</em>
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            className="btn-ghost"
            onClick={() => {
              navigator.clipboard?.writeText(link).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              });
            }}
          >
            {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />} {copied ? "Copied" : "Copy link"}
          </button>
          <a className="btn-ghost" href={`https://x.com/intent/post?text=${encodeURIComponent(tweet)}&url=${encodeURIComponent(link)}`} target="_blank" rel="noreferrer">
            <Share2 size={14} aria-hidden /> Share
          </a>
        </div>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <div className="card p-4 sm:p-5">
          <PriceChart candles={candles} live={live?.usd} barrier={trigger} direction={cover.direction} symbol={market?.symbol ?? ""} rangeLabel="24h ago" />
          <p className="mt-3 text-[14px] leading-relaxed">
            {cover.settlementMode === "pacifica" ? (
              cover.status === 1 ? <><strong className="font-semibold text-safe">Paid {usdc(cover.payout)}</strong> after the Pacifica attestor accepted liquidation event #{cover.eventId} at {when(cover.settledTime)}.</>
                : cover.status === 2 ? <>Ended without an attested Pacifica liquidation event before {when(cover.expiry)}.</>
                  : <>Pays <strong className="font-semibold">{usdc(cover.payout)}</strong> if Pacifica reports a matching liquidation event for this wallet, market, and side between {when(cover.start)} and {when(cover.expiry)}. Settlement relies on Pacifica&rsquo;s API history and Wickback&rsquo;s attestor.</>
            ) : cover.status === 1 ? (
              <>
                <strong className="font-semibold text-safe">Paid {usdc(cover.payout)}</strong> when {market?.symbol} reached{" "}
                <span className="font-mono">{fmtPrice(cover.settledPrice * scale)}</span> on {when(cover.settledTime)}, through the{" "}
                <span className="font-mono">{fmtPrice(trigger)}</span> trigger.
              </>
            ) : cover.status === 2 ? (
              <>Ended untouched: {market?.symbol} never reached <span className="font-mono">{fmtPrice(trigger)}</span> before {when(cover.expiry)}.</>
            ) : cover.status === 3 ? (
              <>Cancelled and refunded: the first Pyth update after purchase already showed the price past the trigger.</>
            ) : (
              <>
                Pays <strong className="font-semibold">{usdc(cover.payout)}</strong> if {market?.symbol} {cover.direction === 0 ? "falls" : "rises"} to{" "}
                <span className="font-mono">{fmtPrice(trigger)}</span>{" "}
              </>
            )}
            {cover.settlementMode !== "pacifica" && <span className="font-mono text-muted"> ({dist > 0 ? "+" : ""}{dist.toFixed(1)}% from purchase){cover.status === 0 ? ` before ${when(cover.expiry)}.` : ""}</span>}
          </p>
        </div>
        <div className="grid gap-4">
          <div className="card p-5">
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-muted">Status</span>
              <span className={`rounded-md px-2 py-0.5 text-[12px] font-medium ${s.key === "paid" ? "bg-safe-soft text-safe" : s.key === "touched" ? "bg-danger-soft text-danger" : "bg-raised text-fg"}`}>{s.label}</span>
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-[13px]">
              <div><dt className="text-faint">Payout</dt><dd className="mt-0.5 font-mono">{usdc(cover.payout)}</dd></div>
              <div><dt className="text-faint">Premium</dt><dd className="mt-0.5 font-mono">{usdc(cover.premium)}</dd></div>
              <div><dt className="text-faint">{cover.settlementMode === "pacifica" ? "Pricing reference" : "Bought at"}</dt><dd className="mt-0.5 font-mono">{fmtPrice(cover.spotAtOpen * scale)}</dd></div>
              <div><dt className="text-faint">Ends</dt><dd className="mt-0.5">{when(cover.expiry)}</dd></div>
              {cover.status === 1 && cover.settlementMode !== "pacifica" && (
                <div className="col-span-2"><dt className="text-faint">Touched at</dt><dd className="mt-0.5 font-mono text-safe">{fmtPrice(cover.settledPrice * scale)} · {when(cover.settledTime)}</dd></div>
              )}
              <div className="col-span-2"><dt className="text-faint">Holder</dt><dd className="mt-0.5 font-mono">{short(cover.owner)}</dd></div>
            </dl>
          </div>
          <div className="card p-5">
            <h2 className="text-[14px] font-semibold">On-chain timeline</h2>
            {!timeline ? (
              <div className="skeleton mt-3 h-24 rounded-lg" role="status" aria-label="Loading timeline" />
            ) : timeline.length === 0 ? (
              <p className="mt-2 text-[13px] text-muted">No transactions found yet.</p>
            ) : (
              <ol className="mt-3 grid gap-3">
                {timeline.map((r) => {
                  const step = r.ix === "Void" ? { label: "Cancelled and refunded", tone: "text-amber" } : STEP[r.ix];
                  const byOwner = r.signer === cover.owner.toBase58();
                  return (
                    <li key={r.sig} className="flex gap-3 text-[13px]">
                      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-current" style={{ color: r.ix === "Trigger" ? "var(--color-safe)" : r.ix === "Arm" ? "var(--color-sky)" : "var(--color-faint)" }} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className={`font-medium ${step.tone}`}>{step.label}</span>
                        <span className="block text-[12px] text-faint">
                          {r.time ? when(r.time) : ""} · by {byOwner ? "holder" : r.ix === "BuyCover" ? short(r.signer) : "keeper"}
                        </span>
                      </span>
                      <a className="shrink-0 text-[12px] text-muted hover:text-fg" href={explorer("tx", r.sig)} target="_blank" rel="noreferrer" aria-label={`${step.label} transaction on Solana Explorer`}>
                        <ExternalLink size={13} aria-hidden />
                      </a>
                    </li>
                  );
                })}
              </ol>
            )}
            <a className="mt-4 inline-flex items-center gap-1.5 text-[12px] text-muted hover:text-fg" href={explorer("address", cover.address.toBase58())} target="_blank" rel="noreferrer">
              <Mark size={14} /> Cover account on Solana Explorer
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
