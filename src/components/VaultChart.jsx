import React, { useMemo } from "react";
import { usdc } from "../format.js";

/** Cumulative premiums earned vs payouts made, from on-chain cover accounts. */
export function VaultChart({ covers }) {
  const series = useMemo(() => {
    const events = [];
    for (const c of covers) {
      if (c.status !== 3) events.push({ t: c.start, premium: c.premium, payout: 0 });
      if (c.status === 1) events.push({ t: c.settledTime, premium: 0, payout: c.payout });
    }
    events.sort((a, b) => a.t - b.t);
    let p = 0;
    let q = 0;
    return events.map((e) => ({ t: e.t, premiums: (p += e.premium), payouts: (q += e.payout) }));
  }, [covers]);
  if (series.length < 2) return null;
  const W = 600;
  const H = 120;
  const t0 = series[0].t;
  const t1 = Math.max(series.at(-1).t, Date.now() / 1000);
  const max = Math.max(1, ...series.map((s) => Math.max(s.premiums, s.payouts)));
  const x = (t) => 4 + ((t - t0) / (t1 - t0 || 1)) * (W - 8);
  const y = (v) => H - 6 - (v / max) * (H - 18);
  const path = (key) =>
    series.map((s, i) => `${i ? "L" : "M"}${x(s.t).toFixed(1)},${y(s[key]).toFixed(1)}`).join(" ") + ` L${x(t1).toFixed(1)},${y(series.at(-1)[key]).toFixed(1)}`;
  const last = series.at(-1);
  return (
    <figure className="mt-5 border-t border-line pt-4">
      <figcaption className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <span className="eyebrow">Vault performance</span>
        <span className="flex gap-4 text-muted">
          <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-safe" aria-hidden /> Premiums {usdc(last.premiums)}</span>
          <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-danger" aria-hidden /> Payouts {usdc(last.payouts)}</span>
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="mt-2 h-[120px] w-full" role="img" aria-label={`Cumulative premiums ${usdc(last.premiums)} and payouts ${usdc(last.payouts)}`}>
        <path d={path("premiums") + ` L${x(t1)},${H - 6} L${x(t0)},${H - 6} Z`} fill="rgb(194 242 95 / 0.08)" />
        <path d={path("premiums")} fill="none" stroke="#c2f25f" className="safe-stroke" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <path d={path("payouts")} fill="none" stroke="#ff7a6b" style={{ stroke: "var(--color-danger)" }} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
    </figure>
  );
}
