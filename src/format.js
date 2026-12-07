export const USDC = 1_000_000;
export const usd = (n, opts = {}) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2,
    minimumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2,
    ...opts,
  }).format(n);
export const price = (n) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: n >= 1000 ? 0 : n >= 10 ? 2 : 4 }).format(n);
export const usdc = (base) => usd(base / USDC);
export const pct = (x, digits = 1) => `${(x * 100).toFixed(digits)}%`;
export const short = (key) => {
  const s = key?.toBase58 ? key.toBase58() : String(key);
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
};
export function duration(seconds) {
  if (seconds <= 0) return "now";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m ${Math.floor(seconds % 60)}s`;
}
export const when = (unix) =>
  new Date(unix * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
