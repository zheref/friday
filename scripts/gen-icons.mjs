#!/usr/bin/env node
// Renders Friday's whole icon set from the master SVG (public/icons/friday.svg):
//   public/icons/icon-192.png, icon-512.png          manifest "any" (rounded tile)
//   public/icons/maskable-192.png, maskable-512.png  manifest "maskable" (full bleed, safe zone)
//   public/icons/apple-touch-icon.png                iOS home screen (180, opaque, full bleed)
//   src/app/icon.png                                 Next.js file-convention icon (192)
//   src/app/favicon.ico                              tab icon: 16 / 32 / 48, optical variant
//   public/icons/friday-portal.svg                   full-bleed SVG for a dashboard card
// The PNGs are committed, so building, testing and installing never need a renderer. This
// script needs one only to regenerate: macOS `sips` (built in), else @resvg/resvg-js if installed.
//
//   npm run icons
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ico, OUTPUTS, pngSize, stripPng, SVG_OUTPUTS, variant } from "./lib/icons.mjs";

const root = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const master = fs.readFileSync(path.join(root, "public/icons/friday.svg"), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-icons-"));

async function renderer() {
  if (process.platform === "darwin") {
    return (svg, size) => {
      const src = path.join(tmp, `in-${size}.svg`);
      const out = path.join(tmp, `out-${size}.png`);
      fs.writeFileSync(src, svg);
      execFileSync("sips", ["-s", "format", "png", "-z", String(size), String(size), src, "--out", out], { stdio: "ignore" });
      return fs.readFileSync(out);
    };
  }
  try {
    const { Resvg } = await import("@resvg/resvg-js");
    return (svg, size) => Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng());
  } catch {
    console.error("gen-icons: no SVG renderer. On macOS it uses sips; elsewhere: npm i --no-save @resvg/resvg-js");
    process.exit(1);
  }
}

try {
  const render = await renderer();
  const png = (kind, size) => {
    const buf = stripPng(render(variant(master, kind), size));
    const [w, h] = pngSize(buf);
    if (w !== size || h !== size) throw new Error(`rendered ${w}×${h}, wanted ${size}×${size}`);
    return buf;
  };
  for (const [file, kind, size] of OUTPUTS) {
    const data = Array.isArray(size) ? ico(size.map((s) => ({ size: s, png: png(kind, s) }))) : png(kind, size);
    fs.writeFileSync(path.join(root, file), data);
    console.log("wrote", file);
  }
  for (const [file, kind] of SVG_OUTPUTS) {
    fs.writeFileSync(path.join(root, file), variant(master, kind));
    console.log("wrote", file);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
