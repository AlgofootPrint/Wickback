import { useCallback, useEffect, useRef, useState } from "react";
import { price as fmtPrice, usdc } from "./format.js";

const KEY = "tripwire.alerts";
const NEAR = 0.02;

/** Opt-in alerts when the price comes within 2% of one of your triggers. */
export function useAlerts(state, toast) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(KEY) === "on";
    } catch {
      return false;
    }
  });
  const fired = useRef(new Set());

  const toggle = useCallback(async () => {
    const next = !enabled;
    if (next && typeof Notification !== "undefined" && Notification.permission === "default") {
      try {
        await Notification.requestPermission();
      } catch {}
    }
    setEnabled(next);
    try {
      localStorage.setItem(KEY, next ? "on" : "off");
    } catch {}
    toast?.push({ kind: "success", title: next ? "Alerts on" : "Alerts off", body: next ? "We'll warn you when a price comes within 2% of one of your triggers." : undefined });
  }, [enabled, toast]);

  useEffect(() => {
    if (!enabled) return;
    for (const c of state.myCovers) {
      if (c.status !== 0) continue;
      const market = state.protocol?.markets?.find((m) => m.address.equals(c.market));
      const live = market ? state.prices[market.symbol] : null;
      if (!live) continue;
      const trigger = c.barrier * 10 ** c.expo;
      const dist = Math.abs(trigger / live.usd - 1);
      const key = c.address.toBase58();
      if (dist <= NEAR && !fired.current.has(key)) {
        fired.current.add(key);
        const body = `${market.symbol} is ${(dist * 100).toFixed(2)}% from your ${fmtPrice(trigger)} trigger. If it touches, ${usdc(c.payout)} is paid automatically.`;
        toast?.push({ kind: "warn", title: `${market.symbol} is near your trigger`, body });
        try {
          if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification("Wickback", { body, icon: "/favicon.svg", tag: key });
        } catch {}
      }
    }
  }, [enabled, state.myCovers, state.prices, state.protocol, toast]);

  return { enabled, toggle };
}
