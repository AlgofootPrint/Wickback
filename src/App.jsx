import React, { useEffect, useState } from "react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { useWallet } from "@solana/wallet-adapter-react";
import { DemoWalletName } from "./demoWallet.js";
import { Code2, Moon, Sun, Zap } from "lucide-react";
import { useTheme } from "./useTheme.js";
import { fetchCandles } from "./pacifica.js";
import { useTripwire } from "./useTripwire.js";
import { CoverBuilder } from "./components/CoverBuilder.jsx";
import { HeroDemo } from "./components/HeroDemo.jsx";
import { CoverPage } from "./components/CoverPage.jsx";
import { useAlerts } from "./useAlerts.js";
import { useToast } from "./toast.jsx";
import { Mark } from "./components/Mark.jsx";
import { Tick, useTween } from "./components/motion.jsx";
import { Activity, MyCovers, Vault } from "./components/Panels.jsx";
import { CLUSTER, MARKETS, PROGRAM_ID, explorer } from "./config.js";
import { price as fmtPrice, usdc } from "./format.js";
import RehearsalApp from "./rehearsal/App.jsx";

const PAGES = [
  { id: "insure", label: "Get cover" },
  { id: "portfolio", label: "Portfolio" },
  { id: "underwrite", label: "Underwrite" },
  { id: "market", label: "Market" },
];

function useRoute() {
  const read = () => {
    const id = window.location.hash.replace(/^#\/?/, "");
    if (/^cover\/[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id)) return id;
    return PAGES.some((p) => p.id === id) ? id : "insure";
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    // "#/insure" goes straight to the insuring form; every other route starts at the top.
    const land = (smooth) => {
      if (window.location.hash === "#/insure") scrollToInsure(smooth);
      else window.scrollTo({ top: 0, behavior: "instant" });
    };
    const on = () => {
      setRoute(read());
      land(false);
    };
    window.addEventListener("hashchange", on);
    if (window.location.hash === "#/insure") land(false);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

function scrollToInsure(smooth = true) {
  // Wait a frame so the Insure page is rendered when coming from another page.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      // Wide screens: the chart and form sit side by side. Narrow: go to the form itself.
      const id = window.innerWidth < 1024 ? "insure-form" : "insure";
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      document.getElementById(id)?.scrollIntoView({ behavior: smooth && !reduce ? "smooth" : "instant", block: "start" });
    }),
  );
}

/** Link to the insuring form: also works when already on it (same hash fires no event). */
function goInsure(e) {
  if (window.location.hash === "#/insure") {
    e.preventDefault();
    scrollToInsure(true);
  }
}

function WickbackApp({ routeOverride, embedded = false, rehearsalHandoff }) {
  const state = useTripwire();
  const localRoute = useRoute();
  const route = routeOverride ?? localRoute;
  const toast = useToast();
  const alerts = useAlerts(state, toast);
  const { theme, toggle: toggleTheme } = useTheme(true, !embedded);
  // 24h reference price per market, for the change shown in the price strip.
  const [dayOpen, setDayOpen] = useState({});
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      Promise.all(MARKETS.map((m) => fetchCandles(m.symbol, 24, "15m").then((c) => [m.symbol, c[0]?.open ?? c[0]?.close], () => [m.symbol, null]))).then(
        (pairs) => !cancelled && setDayOpen(Object.fromEntries(pairs.filter(([, v]) => v))),
      );
    load();
    const t = setInterval(load, 300_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, []);
  const { protocol, prices, account } = state;
  const activeMine = state.myCovers.filter((c) => c.status === 0).length;
  useEffect(() => {
    if (!embedded) document.title = route === "insure" ? "Wickback · Price-touch cover on Solana" : route.startsWith("cover/") ? "Cover · Wickback" : `${PAGES.find((p) => p.id === route).label} · Wickback`;
  }, [route, embedded]);

  return (
    <div className="flex min-h-dvh flex-col">
      {!embedded && <header className="sticky top-0 z-40 w-full border-b border-line bg-canvas/80 backdrop-blur-md">
        <div className="flex h-16 w-full items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-6">
          <a href="#/" className="flex items-center gap-2.5" aria-label="Wickback home">
            <Mark size={30} />
            <span className="display text-[24px] leading-none">Wick<em>back</em></span>
          </a>
          <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
            {PAGES.map((p) => (
              <a key={p.id} href={`#/${p.id}`} onClick={p.id === "insure" ? goInsure : undefined} className="nav-link" aria-current={route === p.id ? "page" : undefined}>
                {p.label}
                {p.id === "portfolio" && activeMine > 0 && <span className="rounded-md bg-wire px-1.5 text-[11px] font-semibold text-wire-ink">{activeMine}</span>}
              </a>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-2">
          <span className="hidden rounded-md border border-amber/30 bg-amber/10 px-1.5 py-0.5 text-[11px] font-medium text-amber sm:inline">{CLUSTER}</span>
          {account && (
            <span className="hidden font-mono text-[13px] text-muted tabular sm:inline" data-testid="wallet-usdc">
              {usdc(account.usdc)}
            </span>
          )}
          <button
            className="btn-ghost h-9 w-9 px-0"
            onClick={toggleTheme}
            aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
            title={theme === "light" ? "Dark mode" : "Light mode"}
            data-testid="theme-toggle"
          >
            {theme === "light" ? <Moon size={16} aria-hidden /> : <Sun size={16} aria-hidden />}
          </button>
          <WalletMultiButton />
        </div>
        </div>
      </header>}
      {!embedded && <nav aria-label="Main (mobile)" className="w-full border-b border-line md:hidden">
        <div className="flex w-full gap-1 overflow-x-auto px-4 py-2 sm:px-6">
        {PAGES.map((p) => (
          <a key={p.id} href={`#/${p.id}`} onClick={p.id === "insure" ? goInsure : undefined} className="nav-link shrink-0" aria-current={route === p.id ? "page" : undefined}>
            {p.label}
            {p.id === "portfolio" && activeMine > 0 && <span className="rounded-md bg-wire px-1.5 text-[11px] font-semibold text-wire-ink">{activeMine}</span>}
          </a>
        ))}
        </div>
      </nav>}

      <div className="mx-auto flex w-full max-w-[1240px] flex-1 flex-col px-4 sm:px-6">
      <div className="hidden gap-5 py-2.5 text-[13px] sm:flex" aria-label="Live Pyth prices">
        {MARKETS.map((m) => (
          <span key={m.symbol} className="flex gap-1.5">
            <span className="text-faint">{m.symbol}</span>
            <Tick value={prices[m.symbol]?.usd} className="font-mono tabular">{prices[m.symbol] ? fmtPrice(prices[m.symbol].usd) : "—"}</Tick>
            {prices[m.symbol] && dayOpen[m.symbol] ? (() => {
              const ch = (prices[m.symbol].usd / dayOpen[m.symbol] - 1) * 100;
              return <span className={`font-mono tabular ${ch >= 0 ? "text-safe" : "text-danger"}`}>{ch >= 0 ? "+" : ""}{ch.toFixed(2)}%</span>;
            })() : null}
          </span>
        ))}
        <span className="ml-auto text-faint">Prices: Pyth on Solana · 24h change</span>
      </div>

      {state.payouts.map((c) => (
        <div key={c.address.toBase58()} role="status" className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-safe/40 bg-panel p-4 shadow-2xl sm:inset-x-auto sm:right-6" data-testid="payout-toast">
          <Mark size={40} className="shrink-0" />
          <span className="flex-1 text-[14px]">
            <strong className="block text-safe">Wickback hit: {usdc(c.payout)} paid</strong>
            <span className="text-muted">The price touched your trigger. The payout is already in your wallet.</span>
          </span>
          <button className="btn-ghost h-8" onClick={() => state.dismissPayout(c.address)}>Close</button>
        </div>
      ))}

      <main className="flex-1">
        {route === "insure" && (
          <>
            <section className="relative grid items-center gap-8 py-10 sm:py-14 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-12">
              <div className="hero-grid pointer-events-none absolute inset-0 -z-10" aria-hidden />
              <div>
                <p className="eyebrow rise">Step 2 of 2 · Price-touch cover · Solana</p>
                <h1 className="display rise rise-1 mt-4 text-[52px] sm:text-[76px]">
                  Get paid when the wick <em>hits.</em>
                </h1>
                <p className="rise rise-2 mt-5 max-w-xl text-[16px] leading-relaxed text-muted sm:text-[18px]">
                  Pick a trigger price, usually your liquidation, and a fixed payout. If Pyth's price on Solana touches it before your
                  cover ends, the payout lands in your wallet in seconds. No claims, no committee.
                </p>
                <p className="rise rise-2 mt-3 max-w-xl text-[13px] leading-relaxed text-faint">
                  Wickback pays on the price touch, not on your exchange's liquidation: set the trigger where you'd be liquidated and the two line up.
                </p>
                <div className="rise rise-3 mt-7 flex flex-wrap gap-2.5">
                  <a href="#/insure" onClick={goInsure} className="btn-primary h-11 w-auto px-5">Set up price-touch cover</a>
                  <a href="#/underwrite" className="btn-ghost h-11 px-5 text-[14px]">Underwrite and earn premiums</a>
                </div>
                <dl className="rise rise-4 mt-8 grid max-w-lg grid-cols-3 gap-4 border-t border-line pt-5">
                  <HeroStat label="Covers written" value={protocol?.deployed ? protocol.config.coverCount : null} format={(v) => String(Math.round(v))} />
                  <HeroStat label="Paid to traders" value={protocol?.deployed ? protocol.config.totalPayouts : null} format={(v) => usdc(v)} />
                  <HeroStat label="Vault backing" value={protocol?.deployed ? protocol.vaultAmount : null} format={(v) => usdc(v)} />
                </dl>
              </div>
              <div className="rise rise-2">
                <HeroDemo />
                <RecentPayouts covers={state.allCovers} protocol={protocol} />
              </div>
            </section>
            <div id="insure" className="scroll-mt-24" />
            <CoverBuilder state={state} rehearsalHandoff={rehearsalHandoff} />
            <HowItWorks />
          </>
        )}
        {route === "portfolio" && (
          <Page eyebrow="Your protection" title={<>Port<em>folio</em></>} sub="Every cover you hold, how close each trigger is, and what has paid out.">
            <PortfolioSummary state={state} alerts={alerts} />
            <div className="mt-4">
              <MyCovers state={state} />
            </div>
          </Page>
        )}
        {route === "underwrite" && (
          <Page eyebrow="Earn premiums" title={<>Under<em>write</em></>} sub="Back covers with USDC and earn the premiums traders pay. Every payout is fully collateralised by the vault.">
            <Vault state={state} />
          </Page>
        )}
        {route.startsWith("cover/") && <CoverPage state={state} address={route.slice(6)} />}
        {route === "market" && (
          <Page eyebrow="Everything on chain" title={<>Live <em>market</em></>} sub="Every cover written on Wickback, read directly from Solana.">
            <Activity state={state} />
          </Page>
        )}
      </main>

      <footer className="mt-16 flex flex-wrap items-center justify-between gap-3 border-t border-line py-6 text-[12px] text-faint">
        <span>
          Wickback runs on Solana {CLUSTER} with test USDC. Unaudited hackathon software: not financial advice, no real funds.
        </span>
        <span className="flex gap-4">
          <a className="hover:text-fg" href={explorer("address", PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer">
            Program {PROGRAM_ID.toBase58().slice(0, 4)}…
          </a>
          <a className="inline-flex items-center gap-1 hover:text-fg" href="https://github.com/AlgofootPrint/wickback" target="_blank" rel="noreferrer">
            <Code2 size={13} aria-hidden /> Source
          </a>
        </span>
      </footer>
      </div>
    </div>
  );
}

const NAV = [
  ["rehearse", "1 · Plan exit"],
  ["insure", "2 · Cover risk"],
  ["portfolio", "Portfolio"],
  ["underwrite", "Underwrite"],
  ["market", "Market"],
];

function NavLinks({ page, navigate }) {
  return NAV.map(([destination, label]) => {
    const active = destination === "portfolio" && page.startsWith("cover/") ? true : page === destination;
    return (
      <a
        key={destination}
        href={destination === "rehearse" ? "/rehearse" : `/#/${destination}`}
        onClick={(e) => {
          e.preventDefault();
          navigate(destination);
        }}
        className={`nav-link shrink-0 ${active ? "bg-raised text-fg" : ""}`}
        aria-current={active ? "page" : undefined}
      >
        {label}
      </a>
    );
  });
}

export default function App() {
  const readPage = () => {
    if (window.location.pathname.startsWith("/rehearse")) return "rehearse";
    const id = window.location.hash.replace(/^#\/?/, "");
    if (/^cover\/[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id)) return id;
    return ["insure", "portfolio", "underwrite", "market"].includes(id) ? id : "rehearse";
  };
  const [page, setPage] = useState(readPage);
  const [handoff, setHandoff] = useState(null);
  useEffect(() => {
    const update = () => setPage(readPage());
    window.addEventListener("popstate", update);
    window.addEventListener("hashchange", update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener("hashchange", update);
    };
  }, []);
  useEffect(() => {
    const label = page === "rehearse" ? "Exit rehearsal" : page.startsWith("cover/") ? "Cover details" : ({ insure: "Price-touch cover", portfolio: "Portfolio", underwrite: "Underwrite", market: "Live market" }[page] ?? "Perp risk desk");
    document.title = `Wickback · ${label}`;
  }, [page]);
  const { theme, toggle: toggleTheme } = useTheme(page !== "rehearse");
  const headerWallet = useWallet();
  const tryDemo = () => {
    headerWallet.select(DemoWalletName);
    if (page === "rehearse") navigate("insure");
  };
  // Keep the current page's link visible in the scrollable mobile nav.
  useEffect(() => {
    document.querySelector('nav[aria-label="Main (mobile)"] [aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [page]);
  const navigate = (destination) => {
    const url = destination === "rehearse" ? "/rehearse" : `/#/${destination}`;
    window.history.pushState({}, "", url);
    setPage(destination);
  };
  const continueToCover = (terms) => {
    setHandoff({ ...terms, nonce: Date.now() });
    navigate("insure");
    scrollToInsure(true);
  };
  if (window.location.protocol === "chrome-extension:") return <RehearsalApp />;
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-40 w-full border-b border-line bg-canvas/90 backdrop-blur-md">
        <div className="mx-auto flex min-h-16 max-w-[1440px] items-center gap-3 px-4 sm:px-6">
          <a href="/rehearse" onClick={(e) => { e.preventDefault(); navigate("rehearse"); }} className="flex shrink-0 items-center gap-1.5 sm:gap-2.5" aria-label="Wickback risk desk home">
            <Mark size={24} className="sm:hidden" />
            <Mark size={30} className="hidden sm:block" />
            <span className="display text-[19px] leading-none sm:text-[23px]">Wick<em>back</em></span>
          </a>
          <nav aria-label="Main" className="ml-3 hidden min-w-0 flex-1 items-center gap-1 lg:flex">
            <NavLinks page={page} navigate={navigate} />
          </nav>
          <span className="flex-1 lg:hidden" />
          <span className="hidden rounded-md border border-amber/30 bg-amber/10 px-1.5 py-0.5 text-[11px] font-medium text-amber sm:inline">devnet</span>
          {page !== "rehearse" && (
            <button className="btn-ghost h-9 w-9 shrink-0 px-0 hidden sm:inline-flex" onClick={toggleTheme} aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"} title={theme === "light" ? "Dark mode" : "Light mode"}>
              {theme === "light" ? <Moon size={16} aria-hidden /> : <Sun size={16} aria-hidden />}
            </button>
          )}
          {!headerWallet.publicKey && (
            <button className="btn-ghost h-9 w-9 shrink-0 px-0 text-[13px] sm:w-auto sm:px-3" onClick={tryDemo} aria-label="Try demo wallet" title="No wallet? Use a demo wallet with free test SOL and USDC" data-testid="header-demo-wallet">
              <Zap size={14} aria-hidden /> <span className="hidden sm:inline">Try demo wallet</span>
            </button>
          )}
          <WalletMultiButton />
        </div>
        <div className="flex items-center border-t border-line lg:hidden">
          <nav aria-label="Main (mobile)" className="flex min-w-0 flex-1 gap-1 overflow-x-auto px-4 py-2 sm:px-6">
            <NavLinks page={page} navigate={navigate} />
          </nav>
          {page !== "rehearse" && (
            <button className="btn-ghost mr-3 h-9 w-9 shrink-0 px-0 sm:hidden" onClick={toggleTheme} aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}>
              {theme === "light" ? <Moon size={16} aria-hidden /> : <Sun size={16} aria-hidden />}
            </button>
          )}
        </div>
      </header>
      <div className={page === "rehearse" ? "" : "hidden"}>
        <RehearsalApp embedded onContinueToCover={continueToCover} />
      </div>
      <div className={page === "rehearse" ? "hidden" : ""}>
        <WickbackApp embedded routeOverride={page} rehearsalHandoff={handoff} />
      </div>
    </div>
  );
}

function RecentPayouts({ covers, protocol }) {
  const paid = covers.filter((c) => c.status === 1).sort((a, b) => b.settledTime - a.settledTime).slice(0, 3);
  if (!paid.length) return null;
  const ago = (t) => {
    const s = Date.now() / 1000 - t;
    return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
  };
  return (
    <div className="mt-3">
      <p className="eyebrow mb-2">Real payouts on devnet</p>
      <ul className="grid gap-1.5">
        {paid.map((c) => {
          const sym = protocol?.markets?.find((m) => m.address.equals(c.market))?.symbol ?? "?";
          return (
            <li key={c.address.toBase58()}>
              <a href={`#/cover/${c.address.toBase58()}`} className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2 text-[13px] transition-colors hover:border-safe/40">
                <span>
                  <span className="font-medium text-safe">Paid {usdc(c.payout)}</span>{" "}
                  <span className="text-muted">· {c.direction === 0 ? "long" : "short"} {sym} trigger {fmtPrice(c.barrier * 10 ** c.expo)}</span>
                </span>
                <span className="shrink-0 text-[12px] text-faint">{ago(c.settledTime)} →</span>
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Page({ eyebrow, title, sub, children }) {
  return (
    <section className="py-8 sm:py-10">
      <p className="eyebrow rise">{eyebrow}</p>
      <h1 className="display rise rise-1 mt-3 text-[44px] sm:text-[56px]">{title}</h1>
      <p className="rise rise-2 mt-3 max-w-2xl text-[15px] leading-relaxed text-muted">{sub}</p>
      <div className="rise rise-3 mt-7">{children}</div>
    </section>
  );
}

function PortfolioSummary({ state, alerts }) {
  const { myCovers, prices, protocol, wallet } = state;
  if (!wallet.publicKey || !myCovers.length) return null;
  const active = myCovers.filter((c) => c.status === 0);
  const sym = (c) => protocol?.markets?.find((m) => m.address.equals(c.market))?.symbol;
  const distances = active
    .map((c) => {
      const p = prices[sym(c)];
      return p ? Math.abs((c.barrier * 10 ** c.expo) / p.usd - 1) : null;
    })
    .filter((d) => d !== null);
  const closest = distances.length ? Math.min(...distances) : null;
  const stats = [
    ["Active covers", String(active.length)],
    ["Protection in force", usdc(active.reduce((a, c) => a + c.payout, 0))],
    ["Premiums paid", usdc(myCovers.filter((c) => c.status !== 3).reduce((a, c) => a + c.premium, 0))],
    ["Payouts received", usdc(myCovers.filter((c) => c.status === 1).reduce((a, c) => a + c.payout, 0))],
    ["Nearest trigger", closest === null ? "—" : `${(closest * 100).toFixed(2)}% away`],
  ];
  return (
    <div className="card p-5">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5">
        {stats.map(([k, v]) => (
          <div key={k}>
            <dt className="text-[12px] text-faint">{k}</dt>
            <dd className="mt-1 font-mono text-[18px] tabular">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <span className="text-[13px] text-muted">Get a warning when a price comes within 2% of one of your triggers.</span>
        <button className="btn-ghost" role="switch" aria-checked={alerts.enabled} onClick={alerts.toggle} data-testid="alerts-toggle">
          <span className={`inline-block h-4 w-7 rounded-full p-0.5 transition-colors ${alerts.enabled ? "bg-safe" : "bg-line-strong"}`} aria-hidden>
            <span className={`block size-3 rounded-full bg-canvas transition-transform ${alerts.enabled ? "translate-x-3" : ""}`} />
          </span>
          Price alerts {alerts.enabled ? "on" : "off"}
        </button>
      </div>
    </div>
  );
}

function HeroStat({ label, value, format }) {
  const v = useTween(value ?? 0);
  return (
    <div>
      <dt className="text-[12px] text-faint">{label}</dt>
      <dd className="mt-1 font-mono text-[17px] tabular">{value == null ? "—" : format(v)}</dd>
    </div>
  );
}

/** Tiny wire-motif illustrations for the three steps. */
function StepArt({ n }) {
  return (
    <svg viewBox="0 0 240 64" preserveAspectRatio="xMinYMid meet" className="mb-4 h-16 w-full max-w-[300px]" aria-hidden="true">
      <line x1="0" x2="240" y1="44" y2="44" stroke="#c2f25f" className="wire-stroke" strokeWidth="2" strokeDasharray="6 5" opacity={n === 0 ? 1 : 0.5} />
      {n === 0 && (
        <>
          <path d="M0 22 C40 16 70 30 110 20 S180 12 240 18" fill="none" stroke="#eceef1" className="ink-stroke" strokeOpacity="0.55" strokeWidth="2" />
          <rect x="196" y="35" width="44" height="18" rx="5" fill="#c2f25f" className="wire-fill" />
          <text x="218" y="48" textAnchor="middle" fill="#0d1404" className="wireink-fill" fontSize="10" fontWeight="600" fontFamily="var(--font-mono)">LIQ</text>
        </>
      )}
      {n === 1 && (
        <>
          <path d="M0 22 C40 16 70 30 110 20 S180 12 240 18" fill="none" stroke="#eceef1" className="ink-stroke" strokeOpacity="0.35" strokeWidth="2" />
          <rect x="0" y="4" width="240" height="6" rx="3" fill="rgb(255 255 255 / 0.06)" className="meter-track" />
          <rect x="0" y="4" width="62" height="6" rx="3" fill="#f4b860" className="amber-fill" />
          <text x="70" y="10" fill="#f4b860" className="amber-fill" fontSize="10" fontFamily="var(--font-mono)" dominantBaseline="middle">p(touch)</text>
        </>
      )}
      {n === 2 && (
        <>
          <path d="M0 18 C40 14 70 22 100 20 L128 52 L146 26 S200 18 240 22" fill="none" stroke="#eceef1" className="ink-stroke" strokeOpacity="0.7" strokeWidth="2" strokeLinejoin="round" />
          <circle cx="121" cy="44" r="5" fill="#c2f25f" className="wire-fill" />
          <rect x="160" y="2" width="80" height="24" rx="6" fill="rgb(194 242 95 / 0.12)" stroke="rgb(194 242 95 / 0.45)" />
          <text x="200" y="18" textAnchor="middle" fill="#c2f25f" className="safe-fill" fontSize="11" fontWeight="600" fontFamily="var(--font-mono)">PAID</text>
        </>
      )}
    </svg>
  );
}

const FAQ = [
  ["Does Wickback verify a liquidation?", "Not in the live mode. Price-touch cover pays when Pyth reports your chosen trigger during the cover window; it does not check your venue's liquidation event. A Pacifica-confirmed mode that pays only on a verified Pacifica liquidation is built and coming soon. If you want to target a venue liquidation, import or enter its liquidation price, then consider moving the trigger closer to the current price so the oracle can report it before the venue acts. That earlier trigger can cost more."],
  ["Can an exchange liquidate me without a payout?", "Yes. Venues and Pyth can use different prices, and a brief wick between Pyth updates may not be recorded. If Pyth never reports your trigger during the cover window, this contract does not pay, even if your venue liquidates you."],
  ["Why is my premium so cheap, or so expensive?", "The premium is the chance of the price reaching your trigger before the cover ends, plus a small margin. Far triggers and short covers are cheap because they rarely pay; close triggers, long covers and wild markets cost more. The minimum premium is 0.25% of the payout: if you see it, the cover is a long shot."],
  ["When does my cover start?", "At the next Pyth price update after you buy, usually within a minute. If that update already shows the price past your trigger, the cover is cancelled and your premium refunded, so nobody can buy cover on a move that has already happened."],
  ["Is the money really there?", "Yes. When you buy, the program locks your full payout inside the underwriter vault on Solana. The vault refuses new cover beyond 80% of its funds, and underwriters cannot withdraw money that backs open covers."],
  ["Who pays me, and do I need to claim?", "The payout comes from the underwriter vault. A keeper fires it automatically within seconds of a touch. Anyone can also trigger it, and Portfolio shows a claim button if a touch is live."],
  ["How is this different from a stop-loss?", "A stop-loss submits an order to your venue. Wickback pays a fixed USDC amount only if Pyth reports your chosen price trigger during the cover window. The cover is independent of your venue position and is not proof of liquidation."],
  ["Is this real money?", "Not yet. Wickback runs on Solana devnet with test USDC from the in-app faucet. The program is unaudited hackathon software."],
];

function Faq() {
  return (
    <div className="mt-10">
      <p className="eyebrow">Questions</p>
      <h2 className="display mt-2 text-[34px] sm:text-[42px]">Good to <em>know</em></h2>
      <div className="mt-4 grid gap-2">
        {FAQ.map(([q, a]) => (
          <details key={q} className="card group p-0">
            <summary className="flex items-center justify-between gap-3 px-5 py-4 text-[15px] font-medium">
              {q}
              <span className="text-faint transition-transform group-open:rotate-45" aria-hidden>+</span>
            </summary>
            <p className="px-5 pb-5 text-[14px] leading-relaxed text-muted">{a}</p>
          </details>
        ))}
      </div>
    </div>
  );
}

function HowItWorks() {
  const steps = [
    {
      t: "Set your trigger",
      d: "Pick a market and direction. Enter a price trigger, or import a Pacifica or Jupiter position to start from its reported liquidation price. Choose a fixed payout and cover duration.",
    },
    {
      t: "Pay a priced premium",
      d: "The program prices the chance of a touch on chain from the live Pyth price and the market's volatility, and charges the oracle's uncertainty to the buyer. Underwriters fully back every payout.",
    },
    {
      t: "Get paid on a touch",
      d: "If Pyth reports your trigger before expiry, anyone can submit settlement and a keeper can do it automatically. The program pays USDC from the vault; it does not verify whether your perp venue liquidated you.",
    },
  ];
  return (
    <section className="mt-16" aria-labelledby="how-title">
      <p className="eyebrow">Three steps</p>
      <h2 id="how-title" className="display mt-2 text-[34px] sm:text-[42px]">How it <em>works</em></h2>
      <ol className="mt-4 grid gap-3 md:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.t} className="card p-5">
            <StepArt n={i} />
            <span className="font-mono text-[13px] text-wire">0{i + 1}</span>
            <h3 className="mt-2 text-[16px] font-semibold">{s.t}</h3>
            <p className="mt-1.5 text-[14px] leading-relaxed text-muted">{s.d}</p>
          </li>
        ))}
      </ol>
      <Faq />
    </section>
  );
}
