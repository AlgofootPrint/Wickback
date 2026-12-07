import "./polyfills.js";
import React, { useMemo } from "react";
import { createRoot } from "react-dom/client";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import "@solana/wallet-adapter-react-ui/styles.css";
import "./index.css";
import { RPC_URL } from "./config.js";
import App from "./App.jsx";
import { ToastProvider } from "./toast.jsx";
import { DemoWalletAdapter } from "./demoWallet.js";

function Root() {
  // Wallet Standard wallets (Phantom, Backpack, Solflare extension) are
  // detected automatically; the Solflare adapter adds its web and mobile flow.
  const wallets = useMemo(() => [new SolflareWalletAdapter({ network: "devnet" }), new DemoWalletAdapter()], []);
  return (
    <ConnectionProvider endpoint={RPC_URL} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <ToastProvider>
            <App />
          </ToastProvider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

createRoot(document.getElementById("root")).render(<Root />);
