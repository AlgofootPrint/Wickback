import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { resolve as resolvePath } from "node:path";
// Absolute module URL: the bundled config runs from a temp folder, so relative imports break.
const apiModule = (name) => pathToFileURL(resolvePath(process.cwd(), "api", `${name}.js`)).href;

// Local only: serve /api/airdrop in dev and preview (Vercel serves api/airdrop.js in production).
function localApi() {
  const install = (server, preview) => {
    const local = `${homedir()}/.tripwire-keys/sponsor.json`;
    if (!process.env.SPONSOR_KEYPAIR && existsSync(local)) process.env.SPONSOR_KEYPAIR = readFileSync(local, "utf8");
    const attestorKey = `${homedir()}/.tripwire-keys/pacifica-attestor.json`;
    if (!process.env.PACIFICA_ATTESTOR_KEYPAIR && existsSync(attestorKey)) process.env.PACIFICA_ATTESTOR_KEYPAIR = readFileSync(attestorKey, "utf8");
    // Pacifica check / settle: run the Vercel-style handlers locally.
    for (const name of ["pacifica-liquidation-check", "pacifica-settle"]) {
      server.middlewares.use(`/api/${name}`, async (req, res) => {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const mod = preview ? await import(apiModule(name)) : await server.ssrLoadModule(`/api/${name}.js`);
        const vres = {
          statusCode: 200,
          setHeader: (k, v) => res.setHeader(k, v),
          status(code) {
            this.statusCode = code;
            return this;
          },
          json(body) {
            res.statusCode = this.statusCode;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(body));
          },
        };
        try {
          req.body = raw ? JSON.parse(raw) : {};
          await mod.default(req, vres);
        } catch (e) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: e.message }));
        }
      });
    }
    server.middlewares.use("/api/airdrop", async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      try {
        const { airdrop } = preview ? await import(apiModule("airdrop")) : await server.ssrLoadModule("/api/airdrop.js");
        const r = await airdrop(JSON.parse(raw || "{}").address, req.socket.remoteAddress);
        res.statusCode = r.status;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(r.body));
      } catch (e) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: e.message }));
      }
    });
  };
  return {
    name: "tripwire-local-api",
    configureServer: (server) => install(server, false),
    configurePreviewServer: (server) => install(server, true),
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), localApi()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: { "process.env": {} },
  build: { chunkSizeWarningLimit: 2000 },
});
