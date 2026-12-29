// The privacy denylist: an optional local file of names (employers, clients, people) that must
// never be stored in Friday. Every write is checked against it; a hit is refused with 422 and
// the matched term is never repeated back (not in the answer, not in a log).
//
//   FRIDAY_DENYLIST_FILE, else ~/.config/friday/denylist.txt — one term per line, "#" comments.
//
// No file, or an empty one: no check. Re-read whenever the file (or the configured path) changes.
import "server-only";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expandHome } from "./access-config.mjs";
import { HttpError } from "./http-error";

export const DENYLIST_MESSAGE = "Request blocked by privacy denylist: use project codenames instead of protected names.";

export function denylistPath(env: Record<string, string | undefined> = process.env): string {
  const configured = env.FRIDAY_DENYLIST_FILE?.trim();
  return configured ? expandHome(configured) : path.join(os.homedir(), ".config", "friday", "denylist.txt");
}

/**
 * The form both sides are compared in. Control characters go first: the validators strip them
 * before storing, so "Ac\u0000me" would otherwise pass here and be stored as "Acme".
 */
const normalize = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").normalize("NFKC").toLowerCase();

export function parseDenylist(text: string): string[] {
  const terms = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => normalize(l).trim())
    .filter(Boolean);
  return [...new Set(terms)];
}

let cached: { file: string; stamp: string; terms: string[] } | null = null;

function loadTerms(): string[] {
  const file = denylistPath();
  try {
    const st = fs.statSync(file);
    const stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
    if (cached?.file !== file || cached.stamp !== stamp) cached = { file, stamp, terms: parseDenylist(fs.readFileSync(file, "utf8")) };
    return cached.terms;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    // It exists but can't be read: whoever wrote it expects protection, so don't go on without.
    console.error(`[friday] the privacy denylist can't be read (${code ?? "error"}); refusing writes`);
    throw new HttpError(503, "The privacy denylist can't be read on the server; writes are refused until it is fixed");
  }
}

/** Every text in a JSON value: string values, plus the keys inside `metadata` (free text too). */
function matches(value: unknown, terms: string[]): boolean {
  const hit = (s: string) => {
    const n = normalize(s);
    return terms.some((t) => n.includes(t));
  };
  const stack: { v: unknown; keys: boolean }[] = [{ v: value, keys: false }]; // iterative: safe on deep input
  while (stack.length) {
    const { v, keys } = stack.pop()!;
    if (typeof v === "string") {
      if (hit(v)) return true;
    } else if (Array.isArray(v)) {
      for (const x of v) stack.push({ v: x, keys });
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (keys && hit(k)) return true;
        stack.push({ v: x, keys: keys || k === "metadata" });
      }
    }
  }
  return false;
}

/** Throws 422 when any text in `payload` contains a protected name (case-insensitive). */
export function assertAllowedByDenylist(payload: unknown): void {
  const terms = loadTerms();
  if (terms.length && matches(payload, terms)) throw new HttpError(422, DENYLIST_MESSAGE);
}
