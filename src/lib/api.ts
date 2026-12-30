import "server-only";

import { NextResponse } from "next/server";

import { authRequired, decideAccess, getAccessConfig } from "./auth";
import { BackupValidationError } from "./backup";
import { CODENAME_RULE, isCodename, isProjectRef } from "./codename";
import { assertAllowedByDenylist } from "./denylist";
import { HISTORY_KINDS, USER_HISTORY_KINDS } from "./history";
import { HttpError } from "./http-error";
import { isIsoDate, MAX_ASSIGNEE_NAME, MAX_ASSIGNEES, MAX_METADATA_BYTES, MAX_METADATA_DEPTH, metadataBytes, metadataDepth } from "./limits";
import {
  ASSIGNEE_KINDS,
  type Assignee,
  DECISION_STATUSES,
  LINK_KINDS,
  PROJECT_STATUSES,
  type RecurringUpdate,
  StorageError,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type TaskUpdate,
  UnsupportedStorageAdapterError,
  VIEW_MODES,
  type SubtaskCreate,
  getStorage,
} from "./storage";
import { forWorkspace, STALE_WRITE_MESSAGE } from "./storage/write-context";
import { type FormerStatus, parseTaskStatus, type TaskStatus } from "./task-status.mjs";
import { isExternalUrl, MAX_URL } from "./external-url";
import { CADENCES, isMonthDay, isTimeOfDay, isTimeZone, isWeekdays, isYmd, MAX_RECURRING_NOTES, OCCURRENCE_STATUSES } from "./recurring";
import { EFFORTS, ESTIMATE_HINT, isEstimate, MAX_AGENT, MAX_CATEGORY, MAX_ESTIMATE, parseEstimate } from "./task-fields";
import { MAX_SUBTASK_TITLE, MAX_SUBTASKS } from "./subtasks";
import { TICKET_PROVIDERS } from "./tickets";

export { HttpError };

export const ok = (data: unknown, status = 200) => NextResponse.json({ data }, { status });
export const notFound = (what: string) => new HttpError(404, `${what} not found`);

type Ctx<P> = { params: Promise<P> };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Browsers attach Origin to cross-site writes; a page on another site must not be able to
 * mutate the local DB (CSRF against 127.0.0.1). Non-browser clients (CLI, agents) send no
 * Origin and pass. Same-origin browser writes pass.
 */
export function assertSameOrigin(req: Request) {
  if (SAFE_METHODS.has(req.method)) return;
  const origin = req.headers.get("origin");
  if (!origin) {
    if (req.headers.get("sec-fetch-site") === "cross-site") throw new HttpError(403, "Cross-site request refused");
    return;
  }
  const host = req.headers.get("host");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, "Cross-site request refused");
  }
  if (!host || originHost !== host) throw new HttpError(403, "Cross-site request refused");
}

function assertAccess(req: Request) {
  const decision = decideAccess(req.headers, getAccessConfig());
  if (!decision.allowed) {
    throw new HttpError(decision.status, decision.reason, { authRequired: true, unlock: "/unlock" });
  }
}

export interface HandleOptions {
  /** Skip the access gate (health, auth endpoints). The same-origin write guard still applies. */
  public?: boolean;
}

/** Wrap a route handler: CSRF guard, access gate, uniform JSON errors, StorageError → 4xx. */
export function handle<P = Record<string, never>>(fn: (req: Request, params: P) => Promise<Response>, opts: HandleOptions = {}) {
  return async (req: Request, ctx: Ctx<P>) => {
    let res: Response;
    let epoch: string | null = null;
    let sentFor: string | null = null;
    try {
      assertSameOrigin(req);
      if (!opts.public) assertAccess(req);
      // Read BEFORE the route runs, so a response under the NEW epoch never carries data from
      // before the import: a client that has seen it can reject late answers under an old one.
      // Public routes (/health, /auth/*) skip it: they must answer even when storage can't
      // open (health reports that as a 503; logout must still clear the cookie).
      if (!opts.public) {
        epoch = await readEpoch();
        // A write made for an older workspace (queued or in flight across an import) must not
        // land on the restored records that reuse its ids. Refused here early, and — what makes
        // it airtight — re-checked inside the storage transaction that writes (write-context):
        // an import can still run while this request's body is being read.
        const isWrite = req.method !== "GET" && req.method !== "HEAD";
        sentFor = isWrite && /^\d+$/.test(req.headers.get("x-friday-epoch") ?? "") ? req.headers.get("x-friday-epoch") : null;
        if (epoch && sentFor && Number(sentFor) < Number(epoch)) throw new HttpError(409, STALE_WRITE_MESSAGE);
      }
      const params = (await ctx?.params) ?? ({} as P);
      res = await forWorkspace(sentFor, () => fn(req, params));
    } catch (err) {
      res = errorResponse(err);
    }
    if (epoch) {
      try {
        res.headers.set("x-friday-epoch", epoch);
      } catch {
        /* immutable headers */
      }
    }
    // Workspace data is never cacheable, gate or no gate: a route that says nothing gets
    // no-store (the service worker never stores /api either — this covers the browser's own cache).
    try {
      if (!res.headers.has("cache-control")) res.headers.set("cache-control", "no-store");
    } catch {
      /* immutable headers */
    }
    // With a gate on, nothing an API route returns may be stored by the browser or the service
    // worker: cached reads would outlive the session (offline replay after logout/expiry).
    if (authRequired(getAccessConfig())) {
      try {
        res.headers.set("cache-control", "private, no-store");
        // Tells the service worker this workspace is gated: it then drops every cached API read.
        res.headers.set("x-friday-auth", "required");
      } catch {
        /* immutable headers (shouldn't happen for our responses) */
      }
    }
    return res;
  };
}

/** The workspace epoch, or null if storage can't be opened (never throws: getStorage() can). */
async function readEpoch(): Promise<string | null> {
  try {
    return await getStorage().workspaceEpoch();
  } catch {
    return null;
  }
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    const res = NextResponse.json({ error: { message: err.message, details: err.details } }, { status: err.status });
    if (err.status === 401) res.headers.set("www-authenticate", 'Bearer realm="friday"');
    return res;
  }
  if (err instanceof StorageError) {
    const status = err.code === "not_found" ? 404 : err.code === "conflict" ? 409 : err.code === "too_large" ? 413 : 400;
    return NextResponse.json({ error: { message: err.message, code: err.code } }, { status });
  }
  if (err instanceof BackupValidationError) {
    return NextResponse.json({ error: { message: err.message, issues: err.issues.slice(0, 100) } }, { status: 400 });
  }
  if (err instanceof UnsupportedStorageAdapterError) {
    return NextResponse.json({ error: { message: err.message } }, { status: 500 });
  }
  console.error("[friday] unhandled API error", err);
  return NextResponse.json({ error: { message: "Internal error" } }, { status: 500 });
}

export { authRequired, getAccessConfig };

// ---- body parsing ------------------------------------------------------------

const MAX_JSON_BYTES = 1024 * 1024;

const sizeLabel = (bytes: number) => (bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.round(bytes / 1024)} KB`);

/**
 * Read a request body with a hard cap, streaming: stops consuming (and cancels the stream) as
 * soon as `max` bytes are exceeded, whether or not Content-Length was sent or is truthful.
 */
export async function readBodyLimited(req: Request, max: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > max) throw new HttpError(413, `Body exceeds ${sizeLabel(max)}`);
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, `Body exceeds ${sizeLabel(max)}`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function readTextLimited(req: Request, max: number): Promise<string> {
  return new TextDecoder().decode(await readBodyLimited(req, max));
}

/** multipart/form-data with the same hard cap (formData() alone would buffer without limit). */
export async function readFormLimited(req: Request, max: number): Promise<FormData> {
  const bytes = await readBodyLimited(req, max);
  try {
    return await new Response(bytes as unknown as BodyInit, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch {
    throw new HttpError(400, "Malformed multipart body");
  }
}

/**
 * A JSON object body: size-capped, unknown fields refused, and checked against the privacy
 * denylist (`denylist: false` only for a body that is never stored — the login token).
 * `links` names the canonical link fields of this body, which are stored verbatim and not checked:
 * the route must refuse any value there that isn't a URL or a key.
 */
export async function readJson(req: Request, opts: { allowed?: readonly string[]; maxBytes?: number; denylist?: boolean; links?: readonly string[] } = {}): Promise<Record<string, unknown>> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) throw new HttpError(415, "Expected Content-Type: application/json");
  const text = await readTextLimited(req, opts.maxBytes ?? MAX_JSON_BYTES);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Body is not valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Body must be a JSON object");
  if (opts.allowed) {
    const unknown = Object.keys(body).filter((k) => !opts.allowed!.includes(k));
    if (unknown.length) {
      throw new HttpError(400, `Unknown field(s): ${unknown.join(", ")}. Allowed: ${opts.allowed.join(", ")}`);
    }
  }
  if (opts.denylist !== false) assertAllowedByDenylist(body, opts.links);
  return body as Record<string, unknown>;
}

// ---- tiny validators (no deps) ---------------------------------------------

type Body = Record<string, unknown>;

const ID_RE = /^[a-z]{2,6}_[A-Za-z0-9_-]{4,64}$/;

/** Path/query ids: malformed ids are simply "not found" — never reach SQL or the filesystem. */
export function idParam(id: string, what: string, prefix: string): string {
  if (!ID_RE.test(id) || !id.startsWith(`${prefix}_`)) throw notFound(what);
  return id;
}

export function optionalId(b: Body, key: string, prefix: string, required = false): string | undefined {
  const v = b[key];
  if (v === undefined || v === null || v === "") {
    if (required) throw new HttpError(400, `"${key}" is required`);
    return undefined;
  }
  if (typeof v !== "string" || !ID_RE.test(v) || !v.startsWith(`${prefix}_`)) {
    throw new HttpError(400, `"${key}" must be an id like ${prefix}_xxxxxxxx`);
  }
  return v;
}
export const requiredId = (b: Body, key: string, prefix: string) => optionalId(b, key, prefix, true)!;

export function queryId(url: URL, key: string, prefix: string): string | undefined {
  const v = url.searchParams.get(key);
  if (!v) return undefined;
  if (!ID_RE.test(v) || !v.startsWith(`${prefix}_`)) throw new HttpError(400, `"${key}" must be an id like ${prefix}_xxxxxxxx`);
  return v;
}

// ---- projects by id or codename ------------------------------------------------

/** A path parameter → the project's id; anything that names no project is a 404. */
export async function projectParam(ref: string): Promise<string> {
  const id = isProjectRef(ref) ? await getStorage().resolveProjectId(ref) : null;
  if (!id) throw notFound("Project");
  return id;
}

/** An id is passed through as before (storage says whether it exists); a codename is looked up. */
export async function resolveProjectRef(key: string, ref: string): Promise<string> {
  if (!isProjectRef(ref)) throw new HttpError(400, `"${key}" must be an id like prj_xxxxxxxx or a project's codename`);
  if (!isCodename(ref)) return ref;
  const id = await getStorage().resolveProjectId(ref);
  if (!id) throw new HttpError(400, `"${key}" must be an id like prj_xxxxxxxx or a project's codename: no project is called "${ref}"`);
  return id;
}

export async function optionalProject(b: Body, key: string): Promise<string | undefined> {
  const v = b[key];
  if (v === undefined || v === null || v === "") return undefined;
  return resolveProjectRef(key, typeof v === "string" ? v : "");
}

export async function requiredProject(b: Body, key: string): Promise<string> {
  const id = await optionalProject(b, key);
  if (!id) throw new HttpError(400, `"${key}" is required`);
  return id;
}

export async function queryProject(url: URL, key = "projectId"): Promise<string | undefined> {
  const v = url.searchParams.get(key);
  return v ? resolveProjectRef(key, v) : undefined;
}

export function codename(b: Body): string | undefined {
  const v = b.codename;
  if (v === undefined) return undefined;
  if (!isCodename(v)) throw new HttpError(400, `"codename" must be ${CODENAME_RULE}`);
  return v;
}

export function str(b: Body, key: string, opts: { required: true; max?: number }): string;
export function str(b: Body, key: string, opts?: { required?: false; max?: number }): string | undefined;
export function str(b: Body, key: string, opts: { required?: boolean; max?: number } = {}) {
  const v = b[key];
  if (v === undefined || v === null) {
    if (opts.required) throw new HttpError(400, `"${key}" is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new HttpError(400, `"${key}" must be a string`);
  const max = opts.max ?? 200_000;
  if (v.length > max) throw new HttpError(400, `"${key}" exceeds ${max} characters`);
  // Strip NULs and other C0 controls except tab/newline/CR, THEN check emptiness on what is stored.
  const clean = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
  if (opts.required && !clean.trim()) throw new HttpError(400, `"${key}" must not be empty`);
  return opts.required ? clean.trim() : clean;
}

/** For PATCH: present → must be valid & non-empty; absent → undefined. */
export const requiredIfPresent = (b: Body, key: string, max: number) =>
  b[key] === undefined ? undefined : str(b, key, { required: true, max });

export function oneOf<T extends string>(b: Body, key: string, allowed: readonly T[]): T | undefined {
  const v = b[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !allowed.includes(v as T)) {
    throw new HttpError(400, `"${key}" must be one of: ${allowed.join(", ")}`);
  }
  return v as T;
}

/** A task's status, by its id or an older name for it ("todo", "blocked"…): what to store. */
export function taskStatus(b: Body): { status?: TaskStatus; formerStatus?: FormerStatus } {
  const v = b.status;
  if (v === undefined || v === null) return {};
  const s = parseTaskStatus(v);
  if (!s) throw new HttpError(400, `"status" must be one of: ${TASK_STATUSES.join(", ")}`);
  return { status: s.status, formerStatus: s.former };
}

export function queryTaskStatuses(url: URL): TaskStatus[] | undefined {
  const parts = (url.searchParams.get("status") ?? "").split(",").filter((s) => s.trim());
  if (!parts.length) return undefined;
  return parts.map((p) => {
    const s = parseTaskStatus(p);
    if (!s) throw new HttpError(400, `"status" must be among: ${TASK_STATUSES.join(", ")}`);
    return s.status;
  });
}

export function nullableDate(b: Body, key: string): string | null | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (!isIsoDate(v)) {
    throw new HttpError(400, `"${key}" must be a date (YYYY-MM-DD), an ISO datetime, or null`);
  }
  return v;
}

export function metadata(b: Body): Record<string, unknown> | undefined {
  const v = b.metadata;
  if (v === undefined) return undefined;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, `"metadata" must be an object`);
  if (metadataDepth(v) > MAX_METADATA_DEPTH) throw new HttpError(400, `"metadata" nests deeper than ${MAX_METADATA_DEPTH} levels`);
  if (metadataBytes(v) > MAX_METADATA_BYTES) throw new HttpError(400, `"metadata" exceeds ${MAX_METADATA_BYTES} bytes`);
  return v as Record<string, unknown>;
}

/** Accepts [{kind,name}] or shorthand strings like "agent:claude", "self", "person:Ana". */
export function assignees(b: Body): Assignee[] | undefined {
  const v = b.assignees;
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw new HttpError(400, `"assignees" must be an array`);
  if (v.length > MAX_ASSIGNEES) throw new HttpError(400, `"assignees" accepts at most ${MAX_ASSIGNEES} entries`);
  // Checked again as stored: shorthand expands to text the body didn't hold ("self" → "me").
  const list = v.map(parseAssignee);
  assertAllowedByDenylist(list);
  return list;
}

export function parseAssignee(v: unknown): Assignee {
  let kind: unknown;
  let name: unknown;
  if (typeof v === "string") {
    const i = v.indexOf(":");
    kind = i === -1 ? v : v.slice(0, i);
    name = i === -1 ? (v === "self" ? "me" : "") : v.slice(i + 1);
  } else if (v && typeof v === "object") {
    ({ kind, name } = v as { kind?: unknown; name?: unknown });
    if (kind === "self" && (name === undefined || name === "")) name = "me";
  }
  if (typeof kind !== "string" || !(ASSIGNEE_KINDS as readonly string[]).includes(kind)) {
    throw new HttpError(400, `assignee kind must be one of: ${ASSIGNEE_KINDS.join(", ")} (e.g. "agent:claude")`);
  }
  if (typeof name !== "string" || !name.trim() || name.length > MAX_ASSIGNEE_NAME) {
    throw new HttpError(400, `assignee name must be a non-empty string (≤${MAX_ASSIGNEE_NAME} chars), e.g. "${kind}:name"`);
  }
  return { kind: kind as Assignee["kind"], name: name.trim() };
}

/** A short label that `null` or "" clears: one line, and checked as stored (joined lines can spell a name). */
function label(b: Body, key: string, max: number): string | null | undefined {
  if (b[key] === null) return null;
  // Room for the spaces around it: the limit is on what is stored.
  const v = str(b, key, { max: max * 4 })?.replace(/\s+/g, " ").trim();
  if (v === undefined) return undefined;
  if (v.length > max) throw new HttpError(400, `"${key}" exceeds ${max} characters`);
  assertAllowedByDenylist(v);
  return v || null;
}

/** `estimateMinutes` (a number) or `estimate` ("2h 30m"); null or "" clears. */
function estimate(b: Body): number | null | undefined {
  const { estimateMinutes: minutes, estimate: text } = b;
  if (minutes !== undefined && text !== undefined) throw new HttpError(400, 'Send either "estimateMinutes" or "estimate", not both');
  if (minutes === null || text === null) return null;
  if (minutes !== undefined) {
    if (!isEstimate(minutes)) throw new HttpError(400, `"estimateMinutes" must be a whole number from 1 to ${MAX_ESTIMATE}, or null`);
    return minutes;
  }
  if (text === undefined) return undefined;
  const parsed = typeof text === "string" ? parseEstimate(text) : undefined;
  if (parsed === undefined) throw new HttpError(400, `"estimate" must be a duration ${ESTIMATE_HINT}`);
  return parsed;
}

/** Everything a task holds besides its project and title: the fields every task route accepts. */
export const TASK_FIELDS = ["title", "body", "status", "priority", "deadline", "assignees", "category", "effort", "estimateMinutes", "estimate", "agent"] as const;
export function taskFields(b: Body): Omit<TaskUpdate, "title" | "projectId"> {
  return {
    body: str(b, "body"),
    ...taskStatus(b),
    priority: oneOf(b, "priority", TASK_PRIORITIES),
    deadline: nullableDate(b, "deadline"),
    assignees: assignees(b),
    category: label(b, "category", MAX_CATEGORY),
    effort: b.effort === null || b.effort === "" ? null : oneOf(b, "effort", EFFORTS),
    estimateMinutes: estimate(b),
    agent: label(b, "agent", MAX_AGENT),
  };
}

/** An http(s) link, stored exactly as sent. */
export function externalUrl(b: Body, key = "url"): string {
  const url = str(b, key, { required: true, max: MAX_URL });
  if (!isExternalUrl(url)) throw new HttpError(400, `"${key}" must be an http(s) URL without credentials`);
  return url;
}

/** A subtask's title: one line, checked as stored. Undefined when absent. */
export function subtaskTitle(b: Body, key = "title"): string | undefined {
  if (b[key] === undefined) return undefined;
  const v = label(b, key, MAX_SUBTASK_TITLE);
  if (!v) throw new HttpError(400, `"${key}" must not be empty`);
  return v;
}

export function boolean(b: Body, key: string): boolean | undefined {
  const v = b[key];
  if (v !== undefined && typeof v !== "boolean") throw new HttpError(400, `"${key}" must be true or false`);
  return v;
}

/** What to add: one `title` (`many` false), or a list as `titles` or `items`. Exactly one of the three. */
export function newSubtasks(b: Body): { many: boolean; items: SubtaskCreate[] } {
  const given = ["title", "titles", "items"].filter((k) => b[k] !== undefined);
  if (given.length !== 1) throw new HttpError(400, 'Send one of "title", "titles" or "items"');
  if (given[0] === "title") return { many: false, items: [{ title: subtaskTitle(b)!, done: boolean(b, "done") }] };
  if (b.done !== undefined) throw new HttpError(400, '"done" goes with "title", or inside each of "items"');
  const key = given[0];
  const list = b[key];
  if (!Array.isArray(list) || !list.length || list.length > MAX_SUBTASKS) throw new HttpError(400, `"${key}" must be an array of 1 to ${MAX_SUBTASKS} subtasks`);
  const items = list.map((x, i) => {
    const row: unknown = key === "titles" ? { title: x } : x;
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new HttpError(400, `"items[${i}]" must be an object like { "title": "…" }`);
    const extra = Object.keys(row).filter((k) => k !== "title" && k !== "done");
    if (extra.length) throw new HttpError(400, `Unknown field(s) in "items[${i}]": ${extra.join(", ")}. Allowed: title, done`);
    const title = subtaskTitle(row as Body);
    if (title === undefined) throw new HttpError(400, `"${key}[${i}]" needs a title`);
    return { title, done: boolean(row as Body, "done") };
  });
  return { many: true, items };
}

export const RECURRING_FIELDS = ["title", "notes", "cadence", "weekdays", "monthDay", "timeOfDay", "timezone", "active"] as const;
export function recurringFields(b: Body): Omit<RecurringUpdate, "title"> {
  const check = <T>(key: string, valid: (v: unknown) => v is T, rule: string): T | undefined => {
    const v = b[key];
    if (v === undefined) return undefined;
    if (!valid(v)) throw new HttpError(400, `"${key}" must be ${rule}`);
    return v;
  };
  const clears = b.timeOfDay === null || b.timeOfDay === "";
  return {
    notes: str(b, "notes", { max: MAX_RECURRING_NOTES }),
    cadence: oneOf(b, "cadence", CADENCES),
    weekdays: b.weekdays === null ? [] : check("weekdays", isWeekdays, "an array of distinct integers from 0 (Sunday) to 6 (Saturday)"),
    monthDay: b.monthDay === null ? null : check("monthDay", isMonthDay, "an integer from 1 to 31"),
    timeOfDay: clears ? null : check("timeOfDay", isTimeOfDay, 'a 24-hour time like "09:00", or null'),
    timezone: check("timezone", (v): v is string => isTimeZone(v as string), "an IANA timezone name, e.g. America/Bogota"),
    active: check("active", (v): v is boolean => typeof v === "boolean", "true or false"),
  };
}

export function csvParam<T extends string>(url: URL, key: string, allowed: readonly T[]): T[] | undefined {
  const raw = url.searchParams.get(key);
  if (!raw) return undefined;
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) if (!allowed.includes(p as T)) throw new HttpError(400, `"${key}" must be among: ${allowed.join(", ")}`);
  return parts as T[];
}

export const ENUMS = { PROJECT_STATUSES, TASK_STATUSES, TASK_PRIORITIES, DECISION_STATUSES, LINK_KINDS, HISTORY_KINDS, USER_HISTORY_KINDS, TICKET_PROVIDERS, CADENCES, OCCURRENCE_STATUSES, EFFORTS, VIEW_MODES };
export { isYmd };

export function markdownResponse(md: string, filename: string, download: boolean) {
  return new Response(md, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      ...(download ? { "content-disposition": `attachment; filename="${filename.replace(/[^\w.-]+/g, "-")}"` } : {}),
    },
  });
}
