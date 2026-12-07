// "Renew" / "Buy again": hand a cover's terms to the builder on the Insure page.
const KEY = "wickback.prefill";
export const DURATION_OPTIONS = [900, 3600, 4 * 3600, 86400, 3 * 86400, 7 * 86400];

export function renewCover(cover, symbol) {
  const length = cover.expiry - cover.start;
  const dur = DURATION_OPTIONS.reduce((a, b) => (Math.abs(b - length) < Math.abs(a - length) ? b : a));
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ symbol, side: cover.direction === 0 ? "long" : "short", trigger: cover.barrier * 10 ** cover.expo, payout: cover.payout / 1e6, dur }));
  } catch {}
  if (window.location.hash === "#/insure") document.getElementById(window.innerWidth < 1024 ? "insure-form" : "insure")?.scrollIntoView({ behavior: "smooth" });
  else window.location.hash = "#/insure";
  window.dispatchEvent(new Event("wickback:prefill"));
}

export function takePrefill() {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
