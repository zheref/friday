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
import { BACKUP_FORMAT } from "./backup";
import { HISTORY_KINDS } from "./history";
import { HttpError } from "./http-error";
import { ASSIGNEE_KINDS, DECISION_STATUSES, LINK_KINDS, PROJECT_STATUSES, TASK_PRIORITIES } from "./storage/types";
import { parseTaskStatus } from "./task-status.mjs";
import { TICKET_PROVIDERS } from "./tickets";

export const DENYLIST_MESSAGE = "Request blocked by privacy denylist: use project codenames instead of protected names.";

export function denylistPath(env: Record<string, string | undefined> = process.env): string {
  const configured = env.FRIDAY_DENYLIST_FILE?.trim();
  return configured ? expandHome(configured) : path.join(os.homedir(), ".config", "friday", "denylist.txt");
}

/**
 * One non-ASCII character, case-folded on its own: lowercasing a whole text depends on context
 * (a final Σ becomes ς, not σ) and leaves ß unlike SS. Through upper case and back, every case
 * variant of a character meets in one form (ẞ, ß → ss; Σ, σ, ς → σ).
 */
const foldChar = (c: string) => Array.from(c.toLowerCase().toUpperCase(), (x) => x.toLowerCase()).join("");

/**
 * The form both sides are compared in, close to Unicode's NFKC_Casefold. Control characters go
 * first: the validators strip them before storing, so "Ac\u0000me" would otherwise pass here and be
 * stored as "Acme". Invisible characters (zero-width space, soft hyphen) hide nothing either, and
 * the dotted İ matches a plain i.
 */
const normalize = (s: string) => {
  const text = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  if (/^[\u0000-\u007f]*$/.test(text)) return text.toLowerCase();
  return text
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .normalize("NFKC")
    .replace(/[^\u0000-\u007f]/gu, foldChar)
    .toLowerCase()
    .replace(/i\u0307/g, "i")
    .normalize("NFKC");
};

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
  let fd: number | undefined;
  try {
    // Opened every time, so a file that has become unreadable is noticed even when its terms are
    // cached. The change time covers what the others miss: an edit that keeps the size and restores
    // the modification time.
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd, { bigint: true });
    const stamp = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs, st.mode].join(":");
    if (cached?.file !== file || cached.stamp !== stamp) cached = { file, stamp, terms: parseDenylist(fs.readFileSync(fd, "utf8")) };
    return cached.terms;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    // It exists but can't be read: whoever wrote it expects protection, so don't go on without.
    console.error(`[friday] the privacy denylist can't be read (${code ?? "error"}); refusing writes`);
    throw new HttpError(503, "The privacy denylist can't be read on the server; writes are refused until it is fixed");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Whether one text holds a protected name, by the list as it is now. Throws 503 when it can't be read. */
export function denylistTest(): (text: string) => boolean {
  const terms = loadTerms();
  return (s) => {
    const n = terms.length ? normalize(s) : "";
    return terms.some((t) => n.includes(t));
  };
}

/**
 * Generated ids and checksums are random characters, not names: a short term would match some of
 * them by chance, and nobody could fix that record. Only their exact generated shape is exempt.
 */
const MACHINE_FIELD = /^(?:id|projectId|taskId|fromProjectId|toProjectId|sha256)$/;
/**
 * Likewise the schema's own words ("Eve" is not in a history entry of kind "event"): exempt only
 * in the field that takes them and only when equal to one, so no other text passes this way.
 */
const SCHEMA_WORDS = new Map<string, ReadonlySet<string>>([
  ["status", new Set([...PROJECT_STATUSES, ...DECISION_STATUSES])],
  ["priority", new Set(TASK_PRIORITIES)],
  ["kind", new Set([...ASSIGNEE_KINDS, ...LINK_KINDS, ...HISTORY_KINDS])],
  ["provider", new Set(TICKET_PROVIDERS)],
]);
const isSchemaWord = (k: string, x: string) => !!SCHEMA_WORDS.get(k)?.has(x) || (k === "status" && parseTaskStatus(x) !== null);
/** The backup's envelope, which no record has: `format`, and `app` as this app writes it. */
const isEnvelope = (k: string, x: unknown) =>
  (k === "format" && x === BACKUP_FORMAT) || (k === "app" && !!x && typeof x === "object" && (x as { name?: unknown }).name === "friday" && Object.keys(x).every((f) => /^(?:name|version|schemaVersion)$/.test(f)) && /^[\d.]{1,20}$/.test(String((x as { version?: unknown }).version)));
const MACHINE_VALUE = /^(?:[a-z]{2,6}_[A-Za-z0-9_-]{12}|[a-f0-9]{64})$/;

/** Every text in a JSON value: string values, plus the keys inside `metadata` (free text too). */
function matches(value: unknown, hit: (text: string) => boolean): boolean {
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
        if (!keys && typeof x === "string" && ((MACHINE_FIELD.test(k) && MACHINE_VALUE.test(x)) || isSchemaWord(k, x))) continue;
        if (v === value && isEnvelope(k, x)) continue;
        stack.push({ v: x, keys: keys || k === "metadata" });
      }
    }
  }
  return false;
}

/** Throws 422 when any text in `payload` contains a protected name (case-insensitive). */
export function assertAllowedByDenylist(payload: unknown): void {
  if (matches(payload, denylistTest())) throw new HttpError(422, DENYLIST_MESSAGE);
}

/**
 * Where a backup holds protected names: "tasks[0] (tsk_…).title", never the text. Null when it
 * holds none, i.e. exactly when assertAllowedByDenylist() would accept it back.
 */
export function protectedInBackup(snap: object, max = 200): string[] | null {
  const hit = denylistTest();
  if (!matches(snap, hit)) return null;
  const found: string[] = [];
  for (const [collection, rows] of Object.entries(snap)) {
    if (!Array.isArray(rows)) continue;
    for (const [i, row] of rows.entries()) {
      for (const [field, value] of Object.entries(row as object)) {
        if (!matches({ [field]: value }, hit)) continue;
        const id = String((row as { id?: unknown }).id);
        found.push(`${collection}[${i}]${MACHINE_VALUE.test(id) ? ` (${id})` : ""}.${field} holds a protected name`);
        if (found.length >= max) return found;
      }
    }
  }
  return found;
}

export const PROTECTED_NAME = "[protected name]";

/**
 * Whether a stored text holds a protected name. Throws 503 when the list can't be read: a "no"
 * would let a delete that should erase the text only hide it.
 */
export const holdsProtectedName = (text: string): boolean => denylistTest()(text);

/**
 * For the texts Friday writes itself (history events). These describe data stored before a name
 * was listed, often while it is being removed, so they are redacted instead of refused.
 */
export function eventPrivacy(): { redact: (name: string) => string; line: (text: string) => string | null } {
  let hit: ((text: string) => boolean) | null = null;
  try {
    hit = denylistTest();
  } catch {
    /* unreadable: nothing can be vouched for, so only the generic wording is recorded */
  }
  return {
    redact: (name) => (hit && !hit(name) ? name : PROTECTED_NAME),
    line: (text) => {
      if (hit && !hit(text)) return text;
      const generic = /^(?:\w+ changed|Ticket (?:un)?linked)/.exec(text)?.[0];
      return generic && !hit?.(generic) ? generic : null;
    },
  };
}
