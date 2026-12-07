import { PublicKey } from "@solana/web3.js";
import idl from "./idl.json";

export const CLUSTER = "devnet";
export const RPC_URL = import.meta.env?.VITE_RPC_URL || "https://api.devnet.solana.com";
export const PROGRAM_ID = new PublicKey(idl.address);
export const PYTH_RECEIVER = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
export const USDC_DECIMALS = 6;
export const TRIGGER_GRACE = 600;
export const MAX_PRICE_AGE = 120;

// Pyth sponsored price accounts (shard 0) on Solana: owned by the Pyth
// receiver program, fully Wormhole-verified, updated continuously by Pyth.
export const MARKETS = [
  {
    symbol: "SOL",
    name: "Solana",
    feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    priceAccount: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
    volBps: 11000,
  },
  {
    symbol: "BTC",
    name: "Bitcoin",
    feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    priceAccount: new PublicKey("4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo"),
    volBps: 6000,
  },
  {
    symbol: "ETH",
    name: "Ethereum",
    feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    priceAccount: new PublicKey("42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC"),
    volBps: 8000,
  },
];

export const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
const enc = (s) => new TextEncoder().encode(s);
const hex = (h) => Uint8Array.from(h.match(/../g), (b) => parseInt(b, 16));
export const CONFIG_PDA = pda(enc("config"));
export const USDC_MINT = pda(enc("usdc"));
export const SHARE_MINT = pda(enc("shares"));
export const VAULT = pda(enc("vault"));
export const marketPda = (feedId) => pda(enc("market"), hex(feedId));
export const faucetPda = (user) => pda(enc("faucet"), user.toBytes());
export const coverPda = (owner, id) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(id), true);
  return pda(enc("cover"), owner.toBytes(), b);
};
export const pacificaCoverPda = (owner, id) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(id), true);
  return pda(enc("pacifica_cover"), owner.toBytes(), b);
};
export const pacificaAttestorPda = pda(enc("pacifica_attestor"));
export const pacificaEventPda = (owner, eventId) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(eventId), true);
  return pda(enc("pacifica_event"), owner.toBytes(), b);
};
export const explorer = (kind, value) => `https://explorer.solana.com/${kind}/${value}?cluster=${CLUSTER}`;
