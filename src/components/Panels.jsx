import React, { useEffect, useState } from "react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { CheckCircle2, Clock3, Loader2, Zap } from "lucide-react";
import { MARKETS, TRIGGER_GRACE, explorer } from "../config.js";
import { deposit, expireCover, expirePacificaCover, friendlyError, triggerCover, withdraw } from "../chain.js";
import { Mark } from "./Mark.jsx";
import { renewCover } from "../prefill.js";
import { VaultChart } from "./VaultChart.jsx";
import { USDC, duration, pct, price as fmtPrice, short, usd, usdc, when } from "../format.js";

const useNow = () => {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
};

const marketOf = (protocol, cover) =>
  protocol?.markets?.find((m) => m.address.equals(cover.market)) ?? null;

/** Status of a cover against the live price: can it be triggered or released right now? */
export function coverState(cover, livePrice, now) {
  if (cover.status === 1) return { key: "paid", label: "Paid out" };
  if (cover.status === 2) return { key: "expired", label: "Ended untouched" };
  if (cover.status === 3) return { key: "voided", label: "Voided · refunded" };
  if (cover.settlementMode === "pacifica") {
    if (now > cover.expiry + TRIGGER_GRACE) return { key: "releasable", label: "Ended · no claim" };
    return { key: "pacifica-active", label: "Active · Pacifica" };
  }
  if (!cover.armedAt) {
    const ready = livePrice && livePrice.publishTime > cover.pricedAt && livePrice.publishTime <= cover.expiry;
    if (now > cover.expiry + TRIGGER_GRACE) return { key: "releasable", label: "Ended untouched" };
    return { key: ready ? "armable" : "starting", label: ready ? "Ready to start" : "Starting…" };
  }
  const scale = livePrice ? 10 ** livePrice.expo : 0;
  const touched =
    livePrice &&
    livePrice.publishTime > cover.armedAt &&
    livePrice.publishTime <= cover.expiry &&
    (cover.direction === 0 ? livePrice.price <= cover.barrier : livePrice.price >= cover.barrier);
  if (touched && now <= cover.expiry + TRIGGER_GRACE) return { key: "touched", label: "Touched: claim now" };
  if (now > cover.expiry + TRIGGER_GRACE) return { key: "releasable", label: "Ended untouched" };
  if (now > cover.expiry) return { key: "grace", label: "Ended · settling" };
  const distance = livePrice ? Math.abs((cover.barrier * scale) / livePrice.usd - 1) : null;
  return { key: "active", label: "Active", distance };
}

export function MyCovers({ state }) {
  const { myCovers, protocol, prices, wallet, connection, refresh } = state;
  const { setVisible } = useWalletModal();
  const now = useNow();
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const [evidence, setEvidence] = useState({});

  if (!wallet.publicKey)
    return (
      <Empty>
        <button className="btn-ghost" onClick={() => setVisible(true)}>Connect wallet</button> to see your covers and payouts.
      </Empty>
    );
  if (!myCovers.length)
    return (
      <div className="card grid place-items-center gap-3 px-6 py-14 text-center">
        <Mark size={44} />
        <h2 className="display text-[30px]">No covers <em>yet</em></h2>
        <p className="max-w-md text-[14px] leading-relaxed text-muted">
          Set a trigger at your liquidation price. Each cover you buy shows up here with a live gauge of how close the price is to it.
        </p>
        <a href="#/insure" className="btn-primary mt-2 h-11 w-auto px-5">Set up price-touch cover</a>
      </div>
    );

  async function act(cover, kind, market) {
    setBusy(cover.address.toBase58());
    setNotice(null);
    try {
      const sig = kind === "trigger" || kind === "arm"
        ? await triggerCover(connection, wallet, cover, market, kind)
        : cover.settlementMode === "pacifica"
          ? await expirePacificaCover(connection, wallet, cover)
          : await expireCover(connection, wallet, cover);
      setNotice({
        ok: true,
        text: kind === "trigger" ? `Paid ${usdc(cover.payout)} to your wallet.` : kind === "arm" ? "Cover started." : "Collateral released to the vault.",
        sig,
      });
      refresh();
    } catch (e) {
      setNotice({ ok: false, text: friendlyError(e) });
    } finally {
      setBusy(null);
    }
  }

  async function checkPacifica(cover, market) {
    const id = cover.address.toBase58();
    setBusy(id);
    setNotice(null);
    try {
      const response = await fetch("/api/pacifica-liquidation-check", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account: cover.pacificaAccount.toBase58(), symbol: market.symbol, side: cover.direction === 0 ? "long" : "short", start: cover.start, expiry: cover.expiry }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not check Pacifica history.");
      setEvidence((current) => ({ ...current, [id]: body }));
      setNotice({ ok: true, text: body.events?.length ? "Pacifica liquidation candidate found. Review it below; it is not a payout until the attestor confirms it." : "No matching Pacifica liquidation event found in the cover window yet." });
    } catch (error) {
      setNotice({ ok: false, text: error.message });
    } finally {
      setBusy(null);
    }
  }

  async function settlePacifica(cover, event) {
    const id = cover.address.toBase58();
    setBusy(id);
    setNotice(null);
    try {
      const response = await fetch("/api/pacifica-settle", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ coverAddress: id, eventId: event.eventId }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Pacifica settlement failed.");
      setNotice({ ok: true, text: `Pacifica event confirmed; ${usdc(cover.payout)} paid to your wallet.`, sig: body.signature });
      refresh();
    } catch (error) {
      setNotice({ ok: false, text: error.message });
    } finally {
      setBusy(null);
    }
  }

  const urgent = myCovers.filter((c) => {
    const m = marketOf(protocol, c);
    const k = coverState(c, m ? prices[m.symbol] : null, now).key;
    return k === "touched" || k === "armable";
  });
  const touchedCount = urgent.filter((c) => {
    const m = marketOf(protocol, c);
    return coverState(c, m ? prices[m.symbol] : null, now).key === "touched";
  }).length;
  return (
    <div className="grid gap-3">
      {touchedCount > 0 ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/50 bg-danger-soft px-4 py-3 text-[13px]">
          <span>
            <strong className="text-fg">{touchedCount} cover{touchedCount > 1 ? "s have" : " has"} been touched.</strong>{" "}
            <span className="text-muted">The keeper pays out within seconds; if it hasn't, claim it from the card while Pyth still shows the touch.</span>
          </span>
        </div>
      ) : urgent.length > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-raised px-4 py-3 text-[13px]">
          <span>
            <strong className="text-fg">{urgent.length} cover{urgent.length > 1 ? "s are" : " is"} waiting to start.</strong>{" "}
            <span className="text-muted">This normally happens automatically within a minute. You can also start it now from its card.</span>
          </span>
        </div>
      )}
      {notice && (
        <p role={notice.ok ? "status" : "alert"} className={`text-[13px] ${notice.ok ? "text-safe" : "text-danger"}`}>
          {notice.text}{" "}
          {notice.sig && <a className="underline underline-offset-4" href={explorer("tx", notice.sig)} target="_blank" rel="noreferrer">View transaction</a>}
        </p>
      )}
      <ul className={`grid gap-3 md:grid-cols-[repeat(auto-fit,minmax(340px,1fr))] ${myCovers.length === 1 ? "max-w-[720px]" : ""}`}>
        {myCovers.map((c) => {
          const market = marketOf(protocol, c);
          const live = market ? prices[market.symbol] : null;
          const s = coverState(c, live, now);
          const scale = 10 ** c.expo;
          return (
            <li key={c.address.toBase58()} className={`card p-4 ${s.key === "touched" ? "border-danger/60" : s.key === "paid" ? "border-safe/40" : ""}`} data-testid="my-cover">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[15px] font-semibold">
                    {c.direction === 0 ? "Long" : "Short"} {market?.symbol ?? "?"} {c.settlementMode === "pacifica" ? "· Pacifica liquidation" : `· Pyth trigger ${fmtPrice(c.barrier * scale)}`}
                  </div>
                  <div className="mt-0.5 text-[12px] text-faint">
                    Bought {when(c.start)} at {fmtPrice(c.spotAtOpen * scale)}
                  </div>
                </div>
                <StatusChip s={s} />
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-2 text-[13px]">
                <div><dt className="text-[12px] text-faint">Payout</dt><dd className="font-mono tabular">{usdc(c.payout)}</dd></div>
                <div><dt className="text-[12px] text-faint">Premium</dt><dd className="font-mono tabular">{usdc(c.premium)}</dd></div>
                <div>
                  <dt className="text-[12px] text-faint">{c.status === 0 ? (now < c.expiry ? "Ends in" : "Ended") : "Settled"}</dt>
                  <dd className="font-mono tabular">{c.status === 0 ? (now < c.expiry ? duration(c.expiry - now) : when(c.expiry)) : when(c.settledTime)}</dd>
                </div>
              </dl>
              {c.settlementMode === "pacifica" && c.status === 0 && (
                <div className="mt-3 rounded-lg border border-line bg-sunken p-3">
                  <p className="text-[12px] leading-relaxed text-muted">Payout requires a liquidation record from Pacifica&rsquo;s account history and Wickback&rsquo;s attestor signature. This policy is not settled by a Pyth price touch.</p>
                  <button className="btn-ghost mt-2 h-8" disabled={busy !== null || now > c.expiry + TRIGGER_GRACE} onClick={() => checkPacifica(c, market)}>
                    {busy === c.address.toBase58() ? <Loader2 className="animate-spin" size={14} aria-hidden /> : null} Check Pacifica history
                  </button>
                  {(evidence[c.address.toBase58()]?.events ?? []).map((event) => (
                    <div key={event.eventId} className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-[12px]">
                      <span>{event.cause.replaceAll("_", " ")} · {when(Math.floor(event.timestamp / 1000))} · {event.amount} {market?.symbol}</span>
                      <button className="btn-primary h-8" disabled={busy !== null} onClick={() => settlePacifica(c, event)}>Request attested payout</button>
                    </div>
                  ))}
                </div>
              )}
              {s.key === "active" && s.distance !== null && (() => {
                const start = Math.abs((c.barrier * scale) / (c.spotAtOpen * scale) - 1);
                const progress = start > 0 ? Math.min(1, Math.max(0, 1 - s.distance / start)) : 0;
                return (
                  <div className="mt-3">
                    <div className="flex justify-between text-[12px]">
                      <span className="text-muted">Price travel toward the trigger</span>
                      <span className="font-mono text-fg">{pct(s.distance, 2)} to go</span>
                    </div>
                    <div className="meter mt-1.5" role="img" aria-label={`${Math.round(progress * 100)}% of the way to the trigger`}>
                      <span style={{ width: `${Math.max(2, progress * 100)}%`, background: progress > 0.7 ? "var(--color-wire)" : progress > 0.4 ? "var(--color-amber)" : "var(--color-sky)" }} />
                    </div>
                  </div>
                );
              })()}
              {c.status === 1 && (
                <p className="mt-2 text-[12px] text-safe">
                  {c.settlementMode === "pacifica" ? `Pacifica liquidation event #${c.eventId} attested at ${when(c.settledTime)}.` : `Touched at ${fmtPrice(c.settledPrice * scale)} (Pyth, ${when(c.settledTime)}).`}
                </p>
              )}
              {s.key === "touched" && (
                <button className="btn-primary mt-3 h-10" disabled={busy !== null} onClick={() => act(c, "trigger", market)}>
                  {busy === c.address.toBase58() ? <Loader2 className="animate-spin" size={16} aria-hidden /> : <Zap size={16} aria-hidden />} Claim {usdc(c.payout)}
                </button>
              )}
              {s.key === "starting" && (
                <p className="mt-2 text-[12px] text-muted">Starts at the next Pyth price update (usually within a minute). The keeper starts it automatically.</p>
              )}
              {s.key === "armable" && (
                <button className="btn-ghost mt-3" disabled={busy !== null} onClick={() => act(c, "arm", market)}>
                  Start cover now
                </button>
              )}
              {s.key === "voided" && (
                <p className="mt-2 text-[12px] text-muted">
                  The first Pyth update after purchase showed the price already past the trigger, so the cover never started and your {usdc(c.premium)} premium was refunded.
                </p>
              )}
              {s.key === "releasable" && (
                <button className="btn-ghost mt-3" disabled={busy !== null} onClick={() => act(c, "expire")}>
                  Release collateral
                </button>
              )}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <a className="text-[12px] text-muted underline-offset-4 hover:text-fg hover:underline" href={`#/cover/${c.address.toBase58()}`}>
                  Details and on-chain timeline →
                </a>
                {market && (
                  <button className="btn-ghost h-8" onClick={() => renewCover(c, market.symbol)} data-testid="renew">
                    {c.status === 0 ? "Buy again" : "Renew"}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function StatusChip({ s }) {
  const style =
    s.key === "touched" ? "bg-danger-soft text-danger" : s.key === "paid" ? "bg-safe-soft text-safe" : s.key === "active" ? "bg-raised text-fg" : s.key === "starting" || s.key === "armable" ? "bg-amber/10 text-amber" : "bg-raised text-muted";
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[12px] font-medium ${style}`}>
      {s.key === "paid" ? <CheckCircle2 size={12} aria-hidden /> : s.key === "active" ? <Clock3 size={12} aria-hidden /> : null}
      {s.label}
    </span>
  );
}

export function Vault({ state }) {
  const { protocol, account, wallet, connection, refresh, allCovers } = state;
  const { setVisible } = useWalletModal();
  const [amount, setAmount] = useState("500");
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  if (!protocol?.deployed) return <Empty>The vault opens when the program is live.</Empty>;
  const { config, vaultAmount, shareSupply } = protocol;
  const sharePrice = shareSupply ? vaultAmount / shareSupply : 1;
  const utilisation = vaultAmount ? config.locked / vaultAmount : 0;
  const myValue = account ? account.shares * sharePrice : 0;
  const free = Math.max(0, vaultAmount - config.locked);
  const freeSharePrice = shareSupply ? free / shareSupply : 0;
  const myWithdrawable = account ? account.shares * freeSharePrice : 0;

  async function run(kind) {
    if (!wallet.publicKey) return setVisible(true);
    setBusy(kind);
    setNotice(null);
    try {
      const base = Math.round(Number(amount) * USDC);
      const sig =
        kind === "deposit"
          ? await deposit(connection, wallet, base)
          : await withdraw(connection, wallet, Math.min(account?.shares ?? 0, freeSharePrice > 0 ? Math.floor(base / freeSharePrice) : 0));
      setNotice({ ok: true, text: kind === "deposit" ? "Deposited. Your capital now earns cover premiums." : "Withdrawn to your wallet.", sig });
      refresh();
    } catch (e) {
      setNotice({ ok: false, text: friendlyError(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="card p-4 sm:p-5">
        <h3 className="text-base font-semibold">Underwriter vault</h3>
        <p className="mt-1 max-w-xl text-[13px] text-muted">
          Underwriters take the other side of every cover. Premiums flow into the vault; payouts come out of it. Every open payout is
          fully backed: the program refuses new cover beyond {pct(config.maxUtilizationBps / 10_000, 0)} utilisation.
        </p>
        <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Big label="Vault" value={usdc(vaultAmount)} />
          <Big label="Backing open covers" value={usdc(config.locked)} />
          <div>
            <dt className="text-[12px] text-faint">Utilisation</dt>
            <dd className="mt-0.5 font-mono text-lg tabular">
              {pct(utilisation)}
              <span className="meter mt-1.5 block" role="img" aria-label={`Utilisation ${pct(utilisation)} of a ${pct(config.maxUtilizationBps / 10_000, 0)} cap`}>
                <span style={{ width: `${Math.min(100, (utilisation / (config.maxUtilizationBps / 10_000)) * 100)}%`, background: "var(--color-sky)" }} />
              </span>
            </dd>
          </div>
          <Big label="Premiums earned" value={usdc(config.totalPremiums)} tone="safe" />
          <Big label="Paid to traders" value={usdc(config.totalPayouts)} tone="wire" />
          <div>
            <dt className="text-[12px] text-faint">Share price (return so far)</dt>
            <dd className="mt-0.5 font-mono text-lg tabular">
              {sharePrice.toFixed(4)}{" "}
              <span className={`text-[14px] ${sharePrice >= 1 ? "text-safe" : "text-danger"}`}>
                ({sharePrice >= 1 ? "+" : ""}{((sharePrice - 1) * 100).toFixed(2)}%)
              </span>
            </dd>
          </div>
        </dl>
        <VaultChart covers={allCovers} />
      </div>
      <div className="card grid content-start gap-3 p-4 sm:p-5">
        <div className="flex justify-between text-[13px]">
          <span className="text-muted">Your position</span>
          <span className="font-mono tabular">{usdc(myValue)}</span>
        </div>
        <div className="flex justify-between text-[13px]">
          <span className="text-muted">Wallet USDC</span>
          <span className="font-mono tabular">{usdc(account?.usdc ?? 0)}</span>
        </div>
        <label className="grid gap-1.5">
          <span className="label">Amount (USDC)</span>
          <input className="field" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <button className="btn-primary h-10" onClick={() => run("deposit")} disabled={busy !== null || (wallet.publicKey && !account?.usdc)}>
            {busy === "deposit" && <Loader2 className="animate-spin" size={16} aria-hidden />} {wallet.publicKey ? "Deposit" : "Connect wallet"}
          </button>
          <button className="btn-ghost h-10" onClick={() => run("withdraw")} disabled={busy !== null || !account?.shares}>
            {busy === "withdraw" && <Loader2 className="animate-spin" size={16} aria-hidden />} Withdraw
          </button>
        </div>
        <p className="text-[12px] text-faint">Your withdrawable amount now: {usdc(myWithdrawable)}. Withdrawals are valued against uncommitted vault assets; if you exit while covers are open, the shares you burn give up their portion of locked backing to remaining underwriters. Consider waiting until covers settle.</p>
        {notice && (
          <p role={notice.ok ? "status" : "alert"} className={`text-[13px] ${notice.ok ? "text-safe" : "text-danger"}`}>
            {notice.text}{" "}
            {notice.sig && <a className="underline underline-offset-4" href={explorer("tx", notice.sig)} target="_blank" rel="noreferrer">View transaction</a>}
          </p>
        )}
      </div>
    </div>
  );
}

const FILTERS = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "paid", label: "Paid out" },
  { id: "ended", label: "Ended" },
];

export function Activity({ state }) {
  const { allCovers, protocol, prices } = state;
  const now = useNow();
  const [filter, setFilter] = useState("all");
  if (!allCovers.length) return <Empty>No covers on chain yet. Be the first.</Empty>;
  const paid = allCovers.filter((c) => c.status === 1);
  const stats = [
    ["Covers written", String(allCovers.length)],
    ["Active now", String(allCovers.filter((c) => c.status === 0).length)],
    ["Payouts", `${paid.length} · ${usdc(paid.reduce((a, c) => a + c.payout, 0))}`],
    ["Premiums paid", usdc(allCovers.filter((c) => c.status !== 3).reduce((a, c) => a + c.premium, 0))],
  ];
  const keep = (c) => (filter === "all" ? true : filter === "active" ? c.status === 0 : filter === "paid" ? c.status === 1 : c.status >= 2);
  const rows = allCovers.filter(keep).slice(0, 40);
  return (
    <>
    <dl className="card mb-4 grid grid-cols-2 gap-4 p-5 sm:grid-cols-4">
      {stats.map(([k, v]) => (
        <div key={k}>
          <dt className="text-[12px] text-faint">{k}</dt>
          <dd className="mt-1 font-mono text-[18px] tabular">{v}</dd>
        </div>
      ))}
    </dl>
    <div role="group" aria-label="Filter covers" className="mb-3 flex flex-wrap gap-1.5">
      {FILTERS.map((f) => (
        <button key={f.id} className="chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
          {f.label}
        </button>
      ))}
    </div>
    {rows.length === 0 && <Empty>No covers match this filter yet.</Empty>}
    <ul className="grid gap-2 sm:hidden" aria-label="Recent covers">
      {rows.map((c) => {
        const market = marketOf(protocol, c);
        const s = coverState(c, market ? prices[market.symbol] : null, now);
        return (
          <li key={c.address.toBase58()} className="card p-3.5 text-[13px]">
            <div className="flex items-center justify-between gap-2">
              <a className="font-medium hover:underline" href={`#/cover/${c.address.toBase58()}`}>
                {c.direction === 0 ? "Long" : "Short"} {market?.symbol ?? "?"} · {fmtPrice(c.barrier * 10 ** c.expo)}
              </a>
              <StatusChip s={s} />
            </div>
            <div className="mt-1.5 flex justify-between font-mono text-[12px] text-muted">
              <span>{usdc(c.premium)} → {usdc(c.payout)}</span>
              <span className="text-faint">{short(c.owner)}</span>
            </div>
          </li>
        );
      })}
    </ul>
    <div className="card hidden overflow-x-auto sm:block">
      <table className="w-full min-w-[640px] text-left text-[13px]">
        <thead className="text-[12px] text-faint">
          <tr className="border-b border-line">
            <th className="px-4 py-2.5 font-medium">Cover</th>
            <th className="px-4 py-2.5 font-medium">Trigger</th>
            <th className="px-4 py-2.5 font-medium">Payout</th>
            <th className="px-4 py-2.5 font-medium">Premium</th>
            <th className="px-4 py-2.5 font-medium">Status</th>
            <th className="px-4 py-2.5 font-medium">Trader</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => {
            const market = marketOf(protocol, c);
            const s = coverState(c, market ? prices[market.symbol] : null, now);
            return (
              <tr key={c.address.toBase58()} className="border-b border-line last:border-0">
                <td className="px-4 py-2.5">
                  <a className="hover:underline" href={`#/cover/${c.address.toBase58()}`}>
                    {c.direction === 0 ? "Long" : "Short"} {market?.symbol ?? "?"}
                  </a>
                </td>
                <td className="px-4 py-2.5 font-mono tabular">{fmtPrice(c.barrier * 10 ** c.expo)}</td>
                <td className="px-4 py-2.5 font-mono tabular">{usdc(c.payout)}</td>
                <td className="px-4 py-2.5 font-mono tabular">{usdc(c.premium)}</td>
                <td className="px-4 py-2.5"><StatusChip s={s} /></td>
                <td className="px-4 py-2.5 font-mono text-faint">{short(c.owner)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}

function Big({ label, value, tone }) {
  return (
    <div>
      <dt className="text-[12px] text-faint">{label}</dt>
      <dd className={`mt-0.5 font-mono text-lg tabular ${tone === "safe" ? "text-safe" : tone === "wire" ? "text-danger" : ""}`}>{value}</dd>
    </div>
  );
}

function Empty({ children }) {
  return <div className="card flex flex-wrap items-center gap-2 p-6 text-[14px] text-muted">{children}</div>;
}

export { MARKETS };
