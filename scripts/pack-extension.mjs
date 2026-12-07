// Packs the Chrome extension: built app (extension-build/) + manifest + worker,
// then writes public/rehearsal-assets/wickback-extension.zip for download.
// Minimal zip writer (stored entries + CRC-32); no dependencies.
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve("extension-build");
await copyFile("extension/manifest.json", path.join(root, "manifest.json"));
await copyFile("extension/background.js", path.join(root, "background.js"));
await copyFile("public/rehearsal-assets/app-icon.png", path.join(root, "app-icon.png"));
// The extension has no use for the website's own downloads.
const selfZip = path.join(root, "wickback-extension.zip");
await stat(selfZip).then(() => import("node:fs/promises").then((fs) => fs.rm(selfZip)), () => {});
// Vite also copies the website's downloadable extension into public assets;
// exclude that previous archive to avoid nesting it inside the new archive.
const nestedZip = path.join(root, "rehearsal-assets", "wickback-extension.zip");
await stat(nestedZip).then(() => import("node:fs/promises").then((fs) => fs.rm(nestedZip)), () => {});

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

const files = (await walk(root)).sort();
const locals = [];
const centrals = [];
let offset = 0;
for (const file of files) {
  const name = Buffer.from(path.relative(root, file).split(path.sep).join("/"));
  const data = await readFile(file);
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(0, 8); // stored
  local.writeUInt32LE(0, 10); // time/date
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);
  locals.push(local, name, data);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(0, 12);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(offset, 42);
  centrals.push(central, name);
  offset += 30 + name.length + data.length;
}
const centralSize = centrals.reduce((n, b) => n + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralSize, 12);
end.writeUInt32LE(offset, 16);
const zip = Buffer.concat([...locals, ...centrals, end]);
await mkdir("public/rehearsal-assets", { recursive: true });
await writeFile("public/rehearsal-assets/wickback-extension.zip", zip);
console.log(`extension packed: ${files.length} files, ${(zip.length / 1024).toFixed(0)} KB -> public/rehearsal-assets/wickback-extension.zip`);
