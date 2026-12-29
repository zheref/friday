// Friday's icon set, derived from ONE master SVG (public/icons/friday.svg). Pure string and byte
// work, so test/icons.test.ts checks the derivations without rendering; scripts/gen-icons.mjs
// renders them. Plain JS, Node >= 22.13, no dependencies.
//
// The master is a 512×512 rounded tile (#tile, #rim) around a mark (#mark: a briefcase whose
// clasp is the ring-and-amber AI core). Each variant edits it by element id; an id that's
// missing is an error, so a reworked master can't silently skip a step.

/** Centre of the mark's bounding box in the master (handle top 112 → case bottom 408). */
export const MARK_CENTER = [256, 260];
/** The mark's farthest point from MARK_CENTER (its bottom corners), for the maskable check. */
export const MARK_RADIUS = 224;
/** Maskable icons keep everything inside a centred circle of 40% of the size (W3C safe zone). */
export const SAFE_ZONE = 0.4;

function must(svg, re, what) {
  if (!re.test(svg)) throw new Error(`icon master: ${what} not found`);
  return svg;
}

function drop(svg, id) {
  const re = new RegExp(`\\s*<[a-z]+ id="${id}"[^>]*/>`);
  return must(svg, re, `#${id}`).replace(re, "");
}

/** Full bleed: a square tile with no rim, for platforms that apply their own mask. */
function fullBleed(svg) {
  svg = must(svg, /<rect id="tile"([^>]*?) rx="\d+"/, "#tile rx").replace(/<rect id="tile"([^>]*?) rx="\d+"/, '<rect id="tile"$1');
  return drop(svg, "rim");
}

/** Scale the mark about `about` (its centre by default), then move it by `shift`. */
function scaleMark(svg, k, about = MARK_CENTER, shift = [0, 0]) {
  const [cx, cy] = about;
  const move = shift[0] || shift[1] ? `translate(${shift[0]} ${shift[1]}) ` : "";
  return must(svg, /<g id="mark">/, "#mark").replace(
    /<g id="mark">/,
    `<g id="mark" transform="${move}translate(${cx} ${cy}) scale(${k}) translate(${-cx} ${-cy})">`,
  );
}

/** The AI core's centre in the master. */
export const CORE_CENTER = [256, 272];
/**
 * The small variant scales about the core and lifts it 16 units, so the core sits exactly on the
 * tile's centre: at 16 / 32 / 48 px that is a pixel boundary, and the core renders as a crisp
 * square of amber pixels instead of a half-pixel smear.
 */
export const SMALL_SHIFT = [0, 256 - CORE_CENTER[1]];

/** Heavier strokes and fewer details: the same mark, legible at 16–48 px. */
function optical(svg) {
  svg = drop(drop(svg, "rim"), "band");
  const set = (id, attr, from, to) => {
    const re = new RegExp(`(<[a-z]+ id="${id}"[^>]*?) ${attr}="${from}"`);
    return must(svg, re, `#${id} ${attr}`).replace(re, `$1 ${attr}="${to}"`);
  };
  svg = set("handle", "stroke-width", "28", "40");
  svg = set("case", "stroke-width", "28", "40");
  svg = set("ring", "r", "44", "50");
  svg = set("ring", "stroke-width", "18", "26");
  svg = set("core", "r", "18", "26");
  return svg;
}

/** How much each variant scales the mark. */
export const SCALE = { any: 1, maskable: 0.8, apple: 0.92, small: 1.1, portal: 0.86 };

/**
 * any: the master (rounded tile) · maskable: full bleed, mark inside the safe zone ·
 * apple: full bleed and opaque (iOS rounds it) · small: optical version for favicons ·
 * portal: full bleed for a dashboard card that rounds its own icon tile.
 */
export function variant(master, kind) {
  switch (kind) {
    case "any":
      return master;
    case "maskable":
    case "apple":
    case "portal":
      return scaleMark(fullBleed(master), SCALE[kind]);
    case "small":
      return scaleMark(optical(master), SCALE.small, CORE_CENTER, SMALL_SHIFT);
    default:
      throw new Error(`unknown icon variant: ${kind}`);
  }
}

/** Every file the generator writes: [path from the repo root, variant, size] (ICO: sizes). */
export const OUTPUTS = [
  ["public/icons/icon-192.png", "any", 192],
  ["public/icons/icon-512.png", "any", 512],
  ["public/icons/maskable-192.png", "maskable", 192],
  ["public/icons/maskable-512.png", "maskable", 512],
  ["public/icons/apple-touch-icon.png", "apple", 180],
  ["src/app/icon.png", "any", 192],
  ["src/app/favicon.ico", "small", [16, 32, 48]],
];
/** SVG variants written as files (not rendered). */
export const SVG_OUTPUTS = [["public/icons/friday-portal.svg", "portal"]];

/** An ICO holding PNG images (Vista+ format; every current browser reads it). */
export function ico(images) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size, png }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size;
    dir[o + 1] = size >= 256 ? 0 : size;
    dir[o + 2] = 0; // palette
    dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4); // planes
    dir.writeUInt16LE(32, o + 6); // bits per pixel
    dir.writeUInt32LE(png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });
  return Buffer.concat([head, dir, ...images.map((x) => x.png)]);
}

/** PNG chunks an icon needs; everything else (eXIf, tEXt, iCCP, tIME…) is dropped. */
const KEEP = new Set(["IHDR", "PLTE", "tRNS", "sRGB", "gAMA", "IDAT", "IEND"]);

/** The same PNG without metadata chunks, so the committed files carry pixels only. */
export function stripPng(buf) {
  pngSize(buf);
  const parts = [buf.subarray(0, 8)];
  for (let o = 8; o < buf.length; ) {
    const len = buf.readUInt32BE(o);
    if (KEEP.has(buf.toString("latin1", o + 4, o + 8))) parts.push(buf.subarray(o, o + 12 + len));
    o += 12 + len;
  }
  return Buffer.concat(parts);
}

/** PNG chunk types, in order. */
export function pngChunks(buf) {
  const out = [];
  for (let o = 8; o < buf.length; ) {
    const len = buf.readUInt32BE(o);
    out.push(buf.toString("latin1", o + 4, o + 8));
    o += 12 + len;
  }
  return out;
}

/** Width × height from a PNG's IHDR. */
export function pngSize(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.toString("latin1", 12, 16) !== "IHDR") throw new Error("not a PNG");
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
