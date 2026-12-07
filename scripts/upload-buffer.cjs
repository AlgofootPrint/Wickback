// Uploads a program binary into an upgradeable-loader buffer on devnet, without
// the CLI's local ELF pre-check (the Solana 2.3 CLI rejects SBPF versions that
// newer clusters require). The cluster still verifies the ELF at deploy time.
//   node scripts/upload-buffer.cjs <program.so>  -> prints the buffer address
const w3 = require("@solana/web3.js");
const fs = require("fs"), os = require("os");
const { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, ComputeBudgetProgram } = w3;
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const kp = (n) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${os.homedir()}/.tripwire-keys/${n}.json`))));

(async () => {
  const c = new Connection(process.env.RPC_URL || "https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
  const payer = kp("deployer");
  const elf = fs.readFileSync(process.argv[2]);
  const resume = process.argv[3] ? new PublicKey(process.argv[3]) : null;
  const buffer = resume ? { publicKey: resume } : Keypair.generate();
  const space = 37 + elf.length;
  if (!resume) {
  const init = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10000 }),
    SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: buffer.publicKey, lamports: await c.getMinimumBalanceForRentExemption(space), space, programId: LOADER }),
    new TransactionInstruction({ programId: LOADER, data: Buffer.from([0, 0, 0, 0]), keys: [{ pubkey: buffer.publicKey, isSigner: false, isWritable: true }, { pubkey: payer.publicKey, isSigner: false, isWritable: false }] }),
  );
  await w3.sendAndConfirmTransaction(c, init, [payer, buffer]);
  }
  console.error("buffer", buffer.publicKey.toBase58());
  const CHUNK = 900;
  const pending = new Set();
  const current = (await c.getAccountInfo(buffer.publicKey)).data.subarray(37);
  for (let off = 0; off < elf.length; off += CHUNK)
    if (!Buffer.from(current.subarray(off, off + CHUNK)).equals(elf.subarray(off, off + CHUNK))) pending.add(off);
  console.error("chunks to write", pending.size);
  for (let round = 0; round < 6 && pending.size; round++) {
    const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash();
    const sigs = [];
    for (const off of pending) {
      const bytes = elf.subarray(off, off + CHUNK);
      const data = Buffer.alloc(4 + 4 + 8 + bytes.length);
      data.writeUInt32LE(1, 0);
      data.writeUInt32LE(off, 4);
      data.writeBigUInt64LE(BigInt(bytes.length), 8);
      bytes.copy(data, 16);
      const tx = new Transaction().add(
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10000 }),
        new TransactionInstruction({ programId: LOADER, data, keys: [{ pubkey: buffer.publicKey, isSigner: false, isWritable: true }, { pubkey: payer.publicKey, isSigner: true, isWritable: false }] }),
      );
      tx.recentBlockhash = blockhash;
      tx.feePayer = payer.publicKey;
      tx.sign(payer);
      sigs.push([off, c.sendRawTransaction(tx.serialize(), { skipPreflight: true }).catch(() => null)]);
      await new Promise((r) => setTimeout(r, 300));
    }
    const sent = await Promise.all(sigs.map(async ([off, p]) => [off, await p]));
    console.error(`round ${round}: sent ${sent.filter(([, s]) => s).length}/${sent.length}`);
    await new Promise((r) => setTimeout(r, 12000));
    for (let i = 0; i < sent.length; i += 200) {
      await new Promise((r) => setTimeout(r, 500));
      const batch = sent.slice(i, i + 200);
      const st = await c.getSignatureStatuses(batch.map(([, s]) => s).filter(Boolean));
      let k = 0;
      for (const [off, s] of batch) {
        if (!s) continue;
        const v = st.value[k++];
        if (v && !v.err && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) pending.delete(off);
      }
    }
    console.error(`round ${round}: ${pending.size} chunks left`);
  }
  if (pending.size) throw new Error("upload incomplete");
  const acct = await c.getAccountInfo(buffer.publicKey);
  if (!Buffer.from(acct.data.subarray(37)).equals(elf)) throw new Error("buffer content mismatch");
  console.log(buffer.publicKey.toBase58());
})().catch((e) => { console.error(e); process.exit(1); });
