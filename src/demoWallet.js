// Devnet-only demo wallet: a fresh keypair kept in this browser so anyone can
// try Wickback without installing a wallet. Never use it for real funds.
import { BaseSignerWalletAdapter, WalletReadyState } from "@solana/wallet-adapter-base";
import { Keypair } from "@solana/web3.js";

const KEY = "tripwire.demo-wallet.v1";
export const DemoWalletName = "Demo wallet (devnet)";
const ICON =
  "data:image/svg+xml;base64," +
  btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#c2f25f"/><path d="M6 20h20" stroke="#0d1404" stroke-width="2.6" stroke-dasharray="3 2.5" stroke-linecap="round"/><path d="M8 15l5-5 4 3 7-6" fill="none" stroke="#0d1404" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`);

function loadKeypair() {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(saved)));
  } catch {}
  const kp = Keypair.generate();
  try {
    localStorage.setItem(KEY, JSON.stringify(Array.from(kp.secretKey)));
  } catch {}
  return kp;
}

export class DemoWalletAdapter extends BaseSignerWalletAdapter {
  name = DemoWalletName;
  url = "https://solana.com/docs/core/accounts";
  icon = ICON;
  supportedTransactionVersions = new Set(["legacy", 0]);
  _keypair = null;
  _connecting = false;

  get publicKey() {
    return this._keypair?.publicKey ?? null;
  }
  get connecting() {
    return this._connecting;
  }
  get readyState() {
    if (typeof window === "undefined") return WalletReadyState.Unsupported;
    // Once created, behave like an installed wallet so it reconnects on reload.
    try {
      if (localStorage.getItem(KEY)) return WalletReadyState.Installed;
    } catch {}
    return WalletReadyState.Loadable;
  }
  async connect() {
    this._connecting = true;
    this._keypair = loadKeypair();
    this._connecting = false;
    this.emit("connect", this._keypair.publicKey);
  }
  async disconnect() {
    this._keypair = null;
    this.emit("disconnect");
  }
  async signTransaction(tx) {
    if (!this._keypair) throw new Error("Demo wallet is not connected.");
    if ("version" in tx) tx.sign([this._keypair]);
    else tx.partialSign(this._keypair);
    return tx;
  }
  async signAllTransactions(txs) {
    return Promise.all(txs.map((t) => this.signTransaction(t)));
  }
}
