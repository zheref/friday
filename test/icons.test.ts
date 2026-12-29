// The icon set: one master SVG, every PNG / ICO the PWA, favicon and Apple touch icon need,
// rendered from it by scripts/gen-icons.mjs, and the in-app BrandMark kept in step with it.
// The pixels are checked too (a tiny PNG decoder below): maskable art stays inside the safe zone,
// the Apple icon is opaque, and the 16 px favicon still shows the cyan case and the amber core.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import zlib from "node:zlib";

import { ico as _ico, MARK_RADIUS, OUTPUTS, pngChunks, pngSize, SAFE_ZONE, SCALE, stripPng, SVG_OUTPUTS, variant } from "../scripts/lib/icons.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");
const bytes = (p: string) => fs.readFileSync(path.join(ROOT, p));
const master = read("public/icons/friday.svg");
const PALETTE = ["#0b0d12", "#0f1319", "#161b24", "#1a202b", "#22d3ee", "#323b4c", "#f59e0b"];

/** RGBA pixels of an 8-bit RGB / RGBA, non-interlaced PNG. */
function decode(buf: Buffer) {
  const [w, h] = pngSize(buf);
  const type = buf[25];
  assert.equal(buf[24], 8, "8-bit");
  assert.equal(buf[28], 0, "non-interlaced");
  const bpp = type === 6 ? 4 : type === 2 ? 3 : NaN;
  assert.ok(bpp, `colour type ${type}`);
  const idat: Buffer[] = [];
  for (let o = 8; o < buf.length; ) {
    const len = buf.readUInt32BE(o);
    if (buf.toString("latin1", o + 4, o + 8) === "IDAT") idat.push(buf.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const px = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      line[i] = (line[i] + pred) & 0xff;
    }
    for (let x = 0; x < w; x++) {
      const s = x * bpp, d = (y * w + x) * 4;
      px[d] = line[s]; px[d + 1] = line[s + 1]; px[d + 2] = line[s + 2]; px[d + 3] = bpp === 4 ? line[s + 3] : 255;
    }
    prev = line;
  }
  const at = (x: number, y: number) => [...px.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
  return { w, h, at };
}
const isCyan = ([r, g, b, a]: number[]) => a > 128 && b > 150 && g > 120 && r < 120;
// Amber by hue: warm and clearly red-leaning. At 16 px the core covers ~60% of its 2×2 pixels,
// so it is darker (≈ 154,102,14) than #f59e0b, but still unmistakably the amber core.
const isAmber = ([r, g, b, a]: number[]) => a > 128 && r > 130 && r > g * 1.3 && b < 80;
const isDark = ([r, g, b]: number[]) => Math.max(r, g, b) < 70;

function icoImages(buf: Buffer) {
  assert.deepEqual([buf.readUInt16LE(0), buf.readUInt16LE(2)], [0, 1], "an ICO");
  return Array.from({ length: buf.readUInt16LE(4) }, (_, i) => {
    const o = 6 + i * 16;
    const size = buf[o] || 256;
    const png = buf.subarray(buf.readUInt32LE(o + 12), buf.readUInt32LE(o + 12) + buf.readUInt32LE(o + 8));
    return { size, png };
  });
}

describe("icons · the master SVG", () => {
  test("a 512 tile + a mark built from named parts, palette colours only, no text, nothing personal", () => {
    assert.match(master, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 512 512"/);
    for (const id of ["tile", "rim", "mark", "handle", "case", "band", "halo", "ring", "core"]) assert.ok(master.includes(`id="${id}"`), id);
    assert.doesNotMatch(master, /<text|<image|href=|@import|<script/i, "no text, no external or embedded resources");
    const colours = new Set(master.match(/#[0-9a-f]{6}/gi)!.map((c) => c.toLowerCase()));
    for (const c of colours) assert.ok(PALETTE.includes(c), `${c} is not in the F.R.I.D.A.Y. palette`);
    for (const p of ["public/icons/friday.svg", "public/icons/friday-portal.svg", "scripts/gen-icons.mjs", "scripts/lib/icons.mjs"]) {
      assert.doesNotMatch(read(p), /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|@[a-z0-9-]+\.[a-z]{2,}|\/Users\//i, `${p}: no addresses, emails or home paths`);
    }
  });

  test("variants: maskable/apple/portal are full bleed with no rim; maskable art fits the W3C safe zone", () => {
    for (const kind of ["maskable", "apple", "portal"] as const) {
      const v = variant(master, kind);
      assert.match(v, /<rect id="tile" width="512" height="512" fill=/, `${kind}: square tile`);
      assert.doesNotMatch(v, /id="rim"/);
      assert.ok(v.includes(`scale(${SCALE[kind]})`), kind);
    }
    assert.ok(MARK_RADIUS * SCALE.maskable <= SAFE_ZONE * 512, "the mark's farthest corner is inside the 40% circle");
    const small = variant(master, "small");
    assert.doesNotMatch(small, /id="band"|id="rim"/, "the 16 px variant drops the fine details");
    assert.match(small, /id="case"[^>]* stroke-width="40"/);
    assert.match(small, /<g id="mark" transform="translate\(0 -16\) translate\(256 272\) scale\(1\.1\)/, "core centred on the pixel grid");
    assert.equal(variant(master, "any"), master);
    assert.throws(() => variant(master.replace('id="rim"', 'id="x"'), "maskable"), /#rim not found/, "a reworked master fails loudly");
    assert.throws(() => variant(master, "nope" as never), /unknown icon variant/);
  });

  test("the committed SVG variants are current (re-run npm run icons after editing the master)", () => {
    for (const [file, kind] of SVG_OUTPUTS as [string, "portal"][]) assert.equal(read(file), variant(master, kind), file);
  });
});

describe("icons · rendered files", () => {
  test("every output exists at its size; the favicon is an ICO of 16/32/48 PNGs", () => {
    for (const [file, , size] of OUTPUTS as [string, string, number | number[]][]) {
      const b = bytes(file);
      if (Array.isArray(size)) {
        const imgs = icoImages(b);
        assert.deepEqual(imgs.map((i) => i.size), size, file);
        for (const i of imgs) assert.deepEqual(pngSize(i.png), [i.size, i.size], `${file} ${i.size}`);
      } else assert.deepEqual(pngSize(b), [size, size], file);
    }
    // Pixels only: no EXIF / text / timestamp chunks in anything committed.
    const pngs = (OUTPUTS as [string, string, number | number[]][]).flatMap(([file, , size]) => (Array.isArray(size) ? icoImages(bytes(file)).map((i) => i.png) : [bytes(file)]));
    for (const png of pngs) for (const c of pngChunks(png)) assert.ok(["IHDR", "PLTE", "tRNS", "sRGB", "gAMA", "IDAT", "IEND"].includes(c), `chunk ${c}`);
    const withExif = Buffer.concat([bytes("public/icons/icon-192.png").subarray(0, 33), Buffer.from([0, 0, 0, 1]), Buffer.from("eXIf"), Buffer.from([0]), Buffer.alloc(4), bytes("public/icons/icon-192.png").subarray(33)]);
    assert.ok(pngChunks(withExif).includes("eXIf"));
    assert.deepEqual(pngChunks(stripPng(withExif)), pngChunks(bytes("public/icons/icon-192.png")), "stripPng drops it");
    // The ICO writer round-trips.
    const one = bytes("public/icons/icon-192.png");
    assert.deepEqual(icoImages(_ico([{ size: 192, png: one }])).map((i) => [i.size, i.png.length]), [[192, one.length]]);
  });

  test("any: a rounded tile (transparent corners) with the amber core at the centre", () => {
    const img = decode(bytes("public/icons/icon-512.png"));
    assert.equal(img.at(2, 2)[3], 0, "rounded: the corner is transparent");
    assert.ok(isAmber(img.at(256, 272)), `core ${img.at(256, 272)}`);
    assert.ok(isCyan(img.at(102, 300)), `case outline ${img.at(102, 300)}`);
  });

  test("maskable: full bleed, and nothing but background outside the safe zone", () => {
    for (const [file, n] of [["public/icons/maskable-512.png", 512], ["public/icons/maskable-192.png", 192]] as const) {
      const img = decode(bytes(file));
      const r = SAFE_ZONE * n;
      let outside = 0;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const p = img.at(x, y);
          assert.equal(p[3], 255, `${file} (${x},${y}) opaque`);
          if (Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) > r) {
            outside++;
            assert.ok(isDark(p), `${file} (${x},${y}) ${p} is art outside the safe zone`);
          }
        }
      }
      assert.ok(outside > n * n * 0.4);
    }
  });

  test("apple-touch-icon: opaque everywhere (iOS shows transparency as black), core visible", () => {
    const img = decode(bytes("public/icons/apple-touch-icon.png"));
    for (let y = 0; y < 180; y += 3) for (let x = 0; x < 180; x += 3) assert.equal(img.at(x, y)[3], 255, `(${x},${y})`);
    assert.ok(isAmber(img.at(90, 95)), `${img.at(90, 95)}`);
  });

  test("favicon: at 16 px the cyan case and the amber core are both still there", () => {
    for (const { size, png } of icoImages(bytes("src/app/favicon.ico"))) {
      const img = decode(png);
      let cyan = 0, amber = 0;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        if (isCyan(img.at(x, y))) cyan++;
        if (isAmber(img.at(x, y))) amber++;
      }
      assert.ok(cyan >= size * 1.5, `${size}px: ${cyan} cyan pixels`);
      assert.ok(amber >= 4, `${size}px: the core survives (${amber} amber pixels)`);
      // …and sits on the pixel grid: the four centre pixels are amber, symmetric about the middle.
      const c = size / 2;
      for (const [x, y] of [[c - 1, c - 1], [c, c - 1], [c - 1, c], [c, c]]) assert.ok(isAmber(img.at(x, y)), `${size}px (${x},${y}) ${img.at(x, y)}`);
    }
  });
});

describe("icons · wired into the app", () => {
  test("manifest lists the master and every PNG; the SW precaches all of them and bumped its version", async () => {
    const m = (await import("../src/app/manifest.ts")).default();
    const srcs = (m.icons ?? []).map((i) => i.src);
    assert.deepEqual(srcs, ["/icons/friday.svg", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-192.png", "/icons/maskable-512.png", "/icons/apple-touch-icon.png"]);
    for (const s of srcs) assert.ok(fs.existsSync(path.join(ROOT, "public", s)), s);
    const sw = read("public/sw.js");
    assert.match(sw, /const VERSION = "friday-v9";/, "installed PWAs drop the old icon caches");
    const pre = sw.slice(sw.indexOf("const PRECACHE = ["), sw.indexOf("];", sw.indexOf("const PRECACHE = [")));
    for (const s of [...srcs, "/favicon.ico"]) assert.ok(pre.includes(`"${s}"`), `${s} precached`);
    assert.ok(fs.existsSync(path.join(ROOT, "src/app/favicon.ico")) && fs.existsSync(path.join(ROOT, "src/app/icon.png")));
  });

  test("BrandMark draws the master's geometry (detailed) and the favicon's (optical); the old ring marks are gone", () => {
    const bm = read("src/components/BrandMark.tsx");
    const small = variant(master, "small");
    for (const d of master.match(/ d="[^"]+"/g)!) assert.ok(bm.includes(d.trim().replace(/^d=/, "")), `master path ${d}`);
    assert.ok(bm.includes(small.match(/id="handle" d="([^"]+)"/)![1]), "optical handle");
    for (const attr of ['x="102" y="178" width="308" height="216" rx="46"', 'cx="256" cy="272"']) assert.ok(bm.includes(attr) && master.includes(attr), attr);
    assert.match(bm, /r=\{detailed \? 44 : 50\}[^/]*strokeWidth=\{detailed \? 18 : 26\}/);
    assert.match(bm, /r=\{detailed \? 18 : 26\}/);
    assert.match(bm, /const stroke = detailed \? 28 : 40;/);
    assert.match(bm, /aria-hidden="true"/);
    for (const f of ["src/components/Workspace.tsx", "src/components/UnlockForm.tsx"]) {
      const s = read(f);
      assert.match(s, /<BrandMark /, f);
      assert.doesNotMatch(s, /rounded-full border-(?:\[1\.5px\]|2) border-cyan\/(?:70|80)/, `${f}: the old ring mark is replaced`);
    }
  });
});
