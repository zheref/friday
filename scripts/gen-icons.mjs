#!/usr/bin/env node
// Generates the PWA icons (PNG) with no dependencies: obsidian tile, cyan ring, amber core.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const out = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "public", "icons");
fs.mkdirSync(out, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const BG = [11, 13, 18], BG2 = [20, 25, 34], CYAN = [34, 211, 238], AMBER = [245, 158, 11];

function render(size, { maskable }) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const c = size / 2;
  const radius = maskable ? size : size * 0.22; // corner radius of the tile
  const scale = maskable ? 0.72 : 1; // keep the mark inside the maskable safe zone
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const i = y * (size * 4 + 1) + 1 + x * 4;
      // rounded-rect alpha
      const dx = Math.max(Math.abs(x + 0.5 - c) - (c - radius), 0);
      const dy = Math.max(Math.abs(y + 0.5 - c) - (c - radius), 0);
      const inTile = maskable || Math.hypot(dx, dy) <= radius;
      if (!inTile) { raw.writeUInt32BE(0, i); continue; }
      let col = mix(BG2, BG, (y / size) * 0.9);
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c) / (size * 0.5 * scale);
      const ring = Math.abs(d - 0.62);
      if (ring < 0.06) col = mix(CYAN, col, ring / 0.06);
      else if (ring < 0.14) col = mix(col, CYAN, 0.18 * (1 - (ring - 0.06) / 0.08));
      if (d < 0.2) col = mix(AMBER, col, Math.max(0, (d - 0.14) / 0.06));
      raw[i] = col[0]; raw[i + 1] = col[1]; raw[i + 2] = col[2]; raw[i + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const [name, size, maskable] of [
  ["icon-192.png", 192, false],
  ["icon-512.png", 512, false],
  ["maskable-512.png", 512, true],
  ["apple-touch-icon.png", 180, true],
]) {
  fs.writeFileSync(path.join(out, name), render(size, { maskable }));
  console.log("wrote", path.join("public/icons", name));
}
