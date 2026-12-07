import React from "react";

/**
 * A looping 7-second story of the product: a long position, its tripwire at
 * the selected Pyth price trigger, a sharp wick through it, and the cover paying out.
 * Pure SVG + CSS; static (final frame) under prefers-reduced-motion.
 */
export function HeroDemo() {
  // Price path: drifts, then wicks down through the wire at y=150, recovers.
  const path =
    "M0,92 C30,88 48,70 72,76 S110,96 136,84 S176,58 204,66 S236,92 258,98 S284,104 296,112 L312,170 L326,128 S350,110 372,116 S404,96 432,100";
  return (
    <figure className="hero-demo card relative overflow-hidden p-0" aria-label="Illustrative example: SOL wicks down through a selected Pyth price trigger and Wickback pays the fixed cover amount">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5 text-[12px]">
        <span className="flex items-center gap-2 font-mono text-muted">
          <span className="rounded bg-raised px-1.5 py-0.5 text-[10px] uppercase tracking-[0.1em] text-faint">Example</span>
          SOL-PERP · 8× long
        </span>
        <span className="hidden font-mono text-faint sm:inline">liq −12% · cover $500 · 1d</span>
      </div>
      <div className="relative">
      <span className="pointer-events-none absolute left-3 top-[60%] font-mono text-[11px] tracking-[0.06em] text-danger" aria-hidden="true">
        LIQUIDATION −12% · $54.20
      </span>
      <svg viewBox="0 0 432 210" className="block h-auto w-full" aria-hidden="true">
        <defs>
          <linearGradient id="hd-line" x1="0" x2="1">
            <stop offset="0" stopColor="#eceef1" className="ink-stop" stopOpacity="0.25" />
            <stop offset="1" stopColor="#eceef1" className="ink-stop" />
          </linearGradient>
          <filter id="hd-glow" filterUnits="userSpaceOnUse" x="-10" y="130" width="452" height="40">
            <feGaussianBlur stdDeviation="3" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {[40, 80, 120, 160].map((y) => (
          <line key={y} x1="0" x2="432" y1={y} y2={y} stroke="rgb(255 255 255 / 0.04)" className="line-stroke" />
        ))}
        <line className="hd-wire" x1="0" x2="432" y1="150" y2="150" stroke="var(--color-danger)" strokeWidth="2" strokeDasharray="7 6" filter="url(#hd-glow)" />
        <path className="hd-price" d={path} fill="none" stroke="url(#hd-line)" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" pathLength="1" />
        <circle className="hd-hit" cx="306" cy="150" r="5" fill="var(--color-danger)" />
        <circle className="hd-ring" cx="306" cy="150" r="5" fill="none" stroke="var(--color-danger)" strokeWidth="2" />
      </svg>
      </div>
      <div className="hd-stamp absolute right-4 top-14 flex items-center gap-2.5 rounded-xl border border-safe/40 bg-canvas/90 px-3.5 py-2.5 backdrop-blur" aria-hidden="true">
        <span className="grid size-8 place-items-center rounded-lg bg-safe font-mono text-[15px] font-bold text-safe-ink">$</span>
        <span>
          <span className="block text-[13px] font-semibold text-safe">Paid $500.00</span>
          <span className="block font-mono text-[11px] text-muted">to your wallet · 0.4s</span>
        </span>
      </div>
      <figcaption className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[12px] text-muted">
        <span>
          Premium <span className="font-mono text-fg">$27</span> → payout <span className="font-mono text-fg">$500</span>
        </span>
        <span className="font-mono text-faint">proof: Pyth on Solana</span>
      </figcaption>
    </figure>
  );
}
