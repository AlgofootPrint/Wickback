import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { price as fmtPrice } from "../format.js";

/**
 * Price path with the tripwire drawn across it. The tripwire is draggable
 * (pointer or keyboard) when onBarrierChange is given; hovering shows a
 * crosshair with price and time.
 */
export function PriceChart({ candles, live, barrier, direction, symbol, rangeLabel = "24h ago", covers = [], onBarrierChange, mode = "line", height, historyUnavailable = false, onRetryHistory }) {
  const points = useMemo(() => {
    const pts = candles.map((c) => ({ t: c.t, v: c.close }));
    if (live) pts.push({ t: Date.now(), v: live });
    return pts;
  }, [candles, live]);
  // OHLC bars for candle mode; the live price feeds the latest candle.
  const bars = useMemo(() => {
    const b = candles.filter((c) => c.open > 0 && c.high > 0).map((c) => ({ ...c }));
    if (b.length && live) {
      const lastBar = b.at(-1);
      lastBar.close = live;
      lastBar.high = Math.max(lastBar.high, live);
      lastBar.low = Math.min(lastBar.low, live);
    }
    return b;
  }, [candles, live]);
  const candleMode = mode === "candles" && bars.length >= 2;
  // Drawn in real pixels (measured width), so labels stay readable on phones.
  const uid = useId().replace(/:/g, "");
  const box = useRef(null);
  const svg = useRef(null);
  const [W, setW] = useState(640);
  const [hover, setHover] = useState(null);
  const [drag, setDrag] = useState(null); // frozen { lo, hi } while dragging
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [points.length < 2]); // eslint-disable-line react-hooks/exhaustive-deps
  const H = height ?? Math.round(Math.min(320, Math.max(220, W * 0.44)));
  const pad = { l: 4, r: 74, t: 16, b: 24 };

  if (points.length < 2) {
    return (
      <div ref={box} className="w-full">
        {historyUnavailable ? (
          <div className="grid h-[240px] place-items-center rounded-xl border border-dashed border-line p-6 text-center text-[13px] text-muted" role="status">
            <span>
              Price history is unavailable right now (the candle API is rate-limited). The live Pyth price keeps updating, and the line fills in as new prices arrive.
              {onRetryHistory && (
                <button type="button" className="btn-ghost mx-auto mt-3 flex h-8" onClick={onRetryHistory}>
                  Retry
                </button>
              )}
            </span>
          </div>
        ) : (
          <div className="skeleton h-[240px] rounded-xl" aria-label={`Loading ${symbol} price history`} role="status" />
        )}
      </div>
    );
  }
  const values = candleMode ? bars.flatMap((c) => [c.high, c.low]) : points.map((p) => p.v);
  const hasBarrier = Number.isFinite(barrier) && barrier > 0;
  let lo, hi;
  if (drag) ({ lo, hi } = drag);
  else {
    lo = Math.min(...values, hasBarrier ? barrier : Infinity);
    hi = Math.max(...values, hasBarrier ? barrier : -Infinity);
    const span0 = hi - lo || hi * 0.01;
    lo -= span0 * 0.14;
    hi += span0 * 0.14;
  }
  const span = hi - lo;
  const t0 = candleMode ? bars[0].t : points[0].t;
  const t1 = candleMode ? bars.at(-1).t : points.at(-1).t;
  const innerW = W - pad.l - pad.r;
  const x = (t) => pad.l + ((t - t0) / (t1 - t0 || 1)) * innerW;
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const yToPrice = (py) => lo + (1 - (py - pad.t) / (H - pad.t - pad.b)) * (hi - lo);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const area = `${path} L${x(t1).toFixed(1)},${H - pad.b} L${x(t0).toFixed(1)},${H - pad.b} Z`;
  const last = points.at(-1);
  const by = hasBarrier ? y(barrier) : null;
  const zone = hasBarrier ? (direction === 0 ? { y: by, h: H - pad.b - by } : { y: pad.t, h: by - pad.t }) : null;
  const grid = [0.15, 0.5, 0.85].map((k) => hi - span * k);
  const editable = !!onBarrierChange && hasBarrier && live;

  const clampBarrier = (p) => {
    const min = direction === 0 ? live * 0.5 : live * 1.01;
    const max = direction === 0 ? live * 0.99 : live * 1.5;
    return Math.min(max, Math.max(min, p));
  };
  const localY = (e) => {
    const r = svg.current.getBoundingClientRect();
    return ((e.clientY - r.top) / r.height) * H;
  };
  const localX = (e) => {
    const r = svg.current.getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * W;
  };
  const startDrag = (e) => {
    if (!editable) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    // Freeze the scale while dragging, with room to drag past the path.
    const extra = span * 0.6;
    setDrag({ lo: lo - (direction === 0 ? extra : 0), hi: hi + (direction === 1 ? extra : 0) });
    setHover(null);
  };
  const onMove = (e) => {
    if (drag) {
      onBarrierChange(clampBarrier(yToPrice(localY(e))));
      return;
    }
    const px = localX(e);
    if (px < pad.l || px > W - pad.r) return setHover(null);
    const t = t0 + ((px - pad.l) / innerW) * (t1 - t0);
    const pool = candleMode ? bars.map((c) => ({ t: c.t, v: c.close, c })) : points;
    let best = pool[0];
    for (const p of pool) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    setHover(best);
  };
  const endDrag = () => setDrag(null);
  const onKey = (e) => {
    if (!editable) return;
    const step = live * (e.shiftKey ? 0.01 : 0.0025);
    const delta = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step }[e.key];
    if (delta === undefined) return;
    e.preventDefault();
    onBarrierChange(clampBarrier(barrier + delta));
  };
  const dist = hasBarrier && live ? (barrier / live - 1) * 100 : null;

  return (
    <div ref={box} className={`relative w-full select-none ${drag ? "cursor-grabbing" : ""}`}>
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        className="block h-auto w-full touch-pan-y"
        role="group"
        aria-label={`${symbol} price, ${rangeLabel} to now${hasBarrier ? `, trigger at ${fmtPrice(barrier)}` : ""}`}
        onPointerMove={onMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => !drag && setHover(null)}
      >
        <defs>
          <linearGradient id={`pc-line-${uid}`} x1="0" x2="1">
            <stop offset="0" stopColor="#eceef1" className="ink-stop" stopOpacity="0.4" />
            <stop offset="1" stopColor="#eceef1" className="ink-stop" stopOpacity="1" />
          </linearGradient>
          <linearGradient id={`pc-area-${uid}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#eceef1" className="ink-stop" stopOpacity="0.09" />
            <stop offset="1" stopColor="#eceef1" className="ink-stop" stopOpacity="0" />
          </linearGradient>
          <pattern id={`pc-hatch-${uid}`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="8" stroke="#c2f25f" className="wire-stroke" strokeOpacity="0.16" strokeWidth="3" />
          </pattern>
          <filter id={`pc-glow-${uid}`} filterUnits="userSpaceOnUse" x="0" y="0" width={W} height={H}>
            <feGaussianBlur stdDeviation="3" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {grid.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="rgb(255 255 255 / 0.05)" className="line-stroke" />
            {!(hasBarrier && Math.abs(y(v) - by) < 18) && (
              <text x={W - pad.r + 10} y={y(v) + 4} fill="#878d97" className="faint-fill" fontSize="11" fontFamily="var(--font-mono)">
                {fmtPrice(v)}
              </text>
            )}
          </g>
        ))}
        {zone && zone.h > 0 && <rect x={pad.l} y={zone.y} width={innerW} height={zone.h} fill={`url(#pc-hatch-${uid})`} />}
        {candleMode ? (
          <g>
            {bars.map((c, i) => {
              const cx = x(c.t);
              const bw = Math.max(2, Math.min(12, (innerW / bars.length) * 0.62));
              const up = c.close >= c.open;
              const color = up ? "var(--candle-up)" : "var(--candle-down)";
              const top = y(Math.max(c.open, c.close));
              const bot = y(Math.min(c.open, c.close));
              return (
                <g key={i}>
                  <line x1={cx} x2={cx} y1={y(c.high)} y2={y(c.low)} style={{ stroke: color }} strokeOpacity="0.7" strokeWidth="1" />
                  <rect x={cx - bw / 2} y={top} width={bw} height={Math.max(1, bot - top)} rx="1" style={{ fill: color }} fillOpacity={up ? 0.85 : 0.8} />
                </g>
              );
            })}
          </g>
        ) : (
          <>
            <path d={area} fill={`url(#pc-area-${uid})`} />
            <path d={path} fill="none" stroke={`url(#pc-line-${uid})`} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          </>
        )}
        {covers
          .filter((c) => c > lo && c < hi)
          .map((c, i) => (
            <g key={i}>
              <line x1={pad.l} x2={W - pad.r} y1={y(c)} y2={y(c)} stroke="#f4b860" className="amber-stroke" strokeOpacity="0.55" strokeWidth="1" strokeDasharray="2 4" />
              <text x={pad.l + 4} y={y(c) - 5} fill="#f4b860" className="amber-fill" fillOpacity="0.9" fontSize="10" fontFamily="var(--font-mono)">
                your cover {fmtPrice(c)}
              </text>
            </g>
          ))}
        {!candleMode && (
          <>
            <circle cx={x(last.t)} cy={y(last.v)} r="10" fill="#eceef1" opacity="0.12" className="live-ping ink-fill" />
            <circle cx={x(last.t)} cy={y(last.v)} r="4" fill="#eceef1" className="ink-fill" />
          </>
        )}
        {candleMode && live && (
          <g>
            <line x1={pad.l} x2={W - pad.r} y1={y(live)} y2={y(live)} stroke="#eceef1" className="ink-stroke" strokeOpacity="0.25" strokeDasharray="2 3" />
          </g>
        )}
        {hover && !drag && (
          <g pointerEvents="none">
            <line x1={x(hover.t)} x2={x(hover.t)} y1={pad.t} y2={H - pad.b} stroke="rgb(255 255 255 / 0.18)" className="linestrong-stroke" />
            <circle cx={x(hover.t)} cy={y(hover.v)} r="4" fill="#0e1013" className="panel-fill ink-stroke" stroke="#eceef1" strokeWidth="2" />
          </g>
        )}
        {hasBarrier && (
          <g
            role={editable ? "slider" : undefined}
            tabIndex={editable ? 0 : undefined}
            aria-label={editable ? "Trigger price. Drag, or use the arrow keys (Shift for bigger steps)." : undefined}
            aria-valuenow={editable ? Number(barrier.toFixed(4)) : undefined}
            aria-valuetext={editable ? `${fmtPrice(barrier)}, ${Math.abs(dist).toFixed(1)}% ${dist < 0 ? "below" : "above"} the price` : undefined}
            onKeyDown={onKey}
            onPointerDown={startDrag}
            className={editable ? "wire-handle" : undefined}
            style={{ cursor: editable ? (drag ? "grabbing" : "ns-resize") : "default" }}
          >
            {editable && <rect x={pad.l} y={by - 14} width={W - pad.l} height={28} fill="transparent" />}
            <line x1={pad.l} x2={W - pad.r} y1={by} y2={by} stroke="var(--color-danger)" strokeWidth={drag ? 3 : 2} strokeDasharray="7 5" filter={`url(#pc-glow-${uid})`} className="danger-stroke" />
            <rect x={W - pad.r + 4} y={by - 13} width={pad.r - 6} height={26} rx="7" fill="var(--color-danger)" />
            <text x={W - pad.r + 4 + (pad.r - 6) / 2} y={by + 4} fill="#1b0907" fontSize="11.5" fontWeight="700" textAnchor="middle" fontFamily="var(--font-mono)">
              {fmtPrice(barrier)}
            </text>
            {editable && (
              <g transform={`translate(${W - pad.r - 22}, ${by})`}>
                <circle r="11" fill="var(--color-danger)" />
                <path d="M-4 -2 L0 -6 L4 -2 M-4 2 L0 6 L4 2" fill="none" stroke="#1b0907" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </g>
            )}
          </g>
        )}
        <text x={pad.l} y={H - 6} fill="#878d97" className="faint-fill" fontSize="11">
          {rangeLabel}
        </text>
        <text x={W - pad.r} y={H - 6} fill="#878d97" className="faint-fill" fontSize="11" textAnchor="end">
          now
        </text>
      </svg>
      {hover && !drag && (
        <div
          className="pointer-events-none absolute top-2 rounded-lg border border-line-strong bg-canvas/90 px-2.5 py-1.5 text-[12px] backdrop-blur"
          style={{ left: `clamp(8px, ${(x(hover.t) / W) * 100}% - 60px, calc(100% - 150px))` }}
        >
          {hover.c ? (
            <div className="grid grid-cols-[auto_auto] gap-x-2 font-mono tabular">
              <span className="text-faint">O</span><span>{fmtPrice(hover.c.open)}</span>
              <span className="text-faint">H</span><span>{fmtPrice(hover.c.high)}</span>
              <span className="text-faint">L</span><span>{fmtPrice(hover.c.low)}</span>
              <span className="text-faint">C</span><span>{fmtPrice(hover.c.close)}</span>
            </div>
          ) : (
            <div className="font-mono text-fg tabular">{fmtPrice(hover.v)}</div>
          )}
          <div className="text-faint">{new Date(hover.t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</div>
        </div>
      )}
      {drag && hasBarrier && (
        <div className="pointer-events-none absolute left-3 top-2 rounded-lg border border-wire/40 bg-canvas/90 px-2.5 py-1.5 font-mono text-[12px] text-wire backdrop-blur">
          {fmtPrice(barrier)} · {dist > 0 ? "+" : ""}
          {dist.toFixed(2)}%
        </div>
      )}
    </div>
  );
}
