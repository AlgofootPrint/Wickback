import React, { useEffect, useRef, useState } from "react";

const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Eases a number toward its target (count-up on first paint). */
export function useTween(target, ms = 900) {
  const [value, setValue] = useState(reduced() ? target : 0);
  const from = useRef(value);
  useEffect(() => {
    if (!Number.isFinite(target)) return;
    if (reduced()) return setValue(target);
    const start = performance.now();
    const a = from.current;
    let raf;
    const step = (t) => {
      const k = Math.min(1, (t - start) / ms);
      const v = a + (target - a) * (1 - Math.pow(1 - k, 3));
      setValue(v);
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return value;
}

/** Text that flashes green/red when its numeric value moves. */
export function Tick({ value, children, className = "" }) {
  const last = useRef(value);
  const [dir, setDir] = useState(null);
  useEffect(() => {
    if (last.current != null && value != null && value !== last.current) {
      setDir(value > last.current ? "up" : "down");
      const t = setTimeout(() => setDir(null), 900);
      last.current = value;
      return () => clearTimeout(t);
    }
    last.current = value;
  }, [value]);
  return <span className={`tick ${dir ? `tick-${dir}` : ""} ${className}`}>{children}</span>;
}
