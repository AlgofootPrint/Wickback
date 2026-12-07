import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { fetchCovers, fetchProtocol, fetchWallet } from "./chain.js";
import { MARKETS } from "./config.js";
import { parsePriceUpdate } from "./pyth.js";

/** Live protocol state: Pyth prices stream over websocket; the rest polls. */
export function useTripwire() {
  const { connection } = useConnection();
  const wallet = useWallet();
  const owner = wallet.publicKey;
  const ownerKey = owner?.toBase58() ?? null;
  const [protocol, setProtocol] = useState(null);
  const [prices, setPrices] = useState({});
  const [account, setAccount] = useState(null);
  const [allCovers, setAllCovers] = useState([]);
  const [error, setError] = useState(null);
  const [payouts, setPayouts] = useState([]);
  const lastStatus = useRef(new Map());
  const busy = useRef(false);

  const refreshProtocol = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const [p, covers] = await Promise.all([fetchProtocol(connection), fetchCovers(connection).catch(() => null)]);
      setProtocol(p);
      if (covers) setAllCovers(covers);
      if (p.markets)
        setPrices((old) => {
          const next = { ...old };
          for (const m of p.markets) if (m.price && (!old[m.symbol] || m.price.publishTime >= old[m.symbol].publishTime)) next[m.symbol] = m.price;
          return next;
        });
      setError(null);
    } catch (e) {
      setError(e.message);
    } finally {
      busy.current = false;
    }
  }, [connection]);

  const refreshWallet = useCallback(async () => {
    if (!ownerKey) return setAccount(null);
    try {
      const a = await fetchWallet(connection, owner);
      setAccount((old) => (owner && owner.toBase58() === ownerKey ? a : old));
    } catch {}
  }, [connection, ownerKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useCallback(async () => {
    busy.current = false;
    await Promise.all([refreshProtocol(), refreshWallet()]);
  }, [refreshProtocol, refreshWallet]);

  useEffect(() => {
    refreshProtocol();
    const t = setInterval(refreshProtocol, 8000);
    return () => clearInterval(t);
  }, [refreshProtocol]);

  useEffect(() => {
    setAccount(null);
    refreshWallet();
    const t = setInterval(refreshWallet, 8000);
    return () => clearInterval(t);
  }, [refreshWallet]);

  useEffect(() => {
    const subs = MARKETS.map((m) =>
      connection.onAccountChange(
        m.priceAccount,
        (info) => {
          try {
            const p = parsePriceUpdate(info.data, m.feedId);
            setPrices((old) => (old[m.symbol]?.publishTime > p.publishTime ? old : { ...old, [m.symbol]: p }));
          } catch {}
        },
        "confirmed",
      ),
    );
    return () => subs.forEach((s) => connection.removeAccountChangeListener(s));
  }, [connection]);

  const myCovers = useMemo(() => (ownerKey ? allCovers.filter((c) => c.owner.toBase58() === ownerKey) : []), [allCovers, ownerKey]);

  // Celebrate payouts that happen while the app is open.
  useEffect(() => {
    const fresh = [];
    for (const c of myCovers) {
      const key = c.address.toBase58();
      if (lastStatus.current.get(key) === 0 && c.status === 1) fresh.push(c);
      lastStatus.current.set(key, c.status);
    }
    if (fresh.length) setPayouts((p) => [...fresh, ...p]);
  }, [myCovers]);

  const dismissPayout = (address) => setPayouts((p) => p.filter((c) => !c.address.equals(address)));
  return { protocol, prices, account, myCovers, allCovers, error, refresh, wallet, connection, payouts, dismissPayout };
}
