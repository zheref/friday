import "server-only";

import { NextResponse } from "next/server";

import {
  ASSIGNEE_KINDS,
  type Assignee,
  DECISION_STATUSES,
  LINK_KINDS,
  PROJECT_STATUSES,
  StorageError,
  TASK_PRIORITIES,
  TASK_STATUSES,
} from "./storage";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const ok = (data: unknown, status = 200) => NextResponse.json({ data }, { status });
export const notFound = (what: string) => new HttpError(404, `${what} not found`);

type Ctx<P> = { params: Promise<P> };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Browsers attach Origin to cross-site writes; a page on another site must not be able to
 * mutate the local DB (CSRF against 127.0.0.1). Non-browser clients (CLI, agents) send no
 * Origin and pass. Same-origin browser writes pass.
 */
function assertSameOrigin(req: Request) {
  if (SAFE_METHODS.has(req.method)) return;
  const origin = req.headers.get("origin");
  if (!origin) {
    if (req.headers.get("sec-fetch-site") === "cross-site") throw new HttpError(403, "Cross-site request refused");
    return;
  }
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, "Cross-site request refused");
  }
  if (!host || originHost !== host) throw new HttpError(403, "Cross-site request refused");
}

/** Wrap a route handler: uniform JSON errors, StorageError → 4xx. */
export function handle<P = Record<string, never>>(fn: (req: Request, params: P) => Promise<Response>) {
  return async (req: Request, ctx: Ctx<P>) => {
    try {
      assertSameOrigin(req);
      return await fn(req, (await ctx?.params) ?? ({} as P));
    } catch (err) {
      if (err instanceof HttpError) {
        return NextResponse.json({ error: { message: err.message, details: err.details } }, { status: err.status });
      }
      if (err instanceof StorageError) {
        const status = err.code === "not_found" ? 404 : err.code === "conflict" ? 409 : 400;
        return NextResponse.json({ error: { message: err.message, code: err.code } }, { status });
      }
      console.error("[friday] unhandled API error", err);
      return NextResponse.json({ error: { message: "Internal error" } }, { status: 500 });
    }
  };
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) throw new HttpError(415, "Expected Content-Type: application/json");
  try {
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Body must be a JSON object");
  }
}

// ---- tiny validators (no deps) ---------------------------------------------

type Body = Record<string, unknown>;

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
  if (opts.required && !v.trim()) throw new HttpError(400, `"${key}" must not be empty`);
  return opts.required ? v.trim() : v;
}

export function oneOf<T extends string>(b: Body, key: string, allowed: readonly T[]): T | undefined {
  const v = b[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !allowed.includes(v as T)) {
    throw new HttpError(400, `"${key}" must be one of: ${allowed.join(", ")}`);
  }
  return v as T;
}

export function nullableDate(b: Body, key: string): string | null | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) throw new HttpError(400, `"${key}" must be an ISO date or null`);
  return v;
}

export function metadata(b: Body): Record<string, unknown> | undefined {
  const v = b.metadata;
  if (v === undefined) return undefined;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, `"metadata" must be an object`);
  return v as Record<string, unknown>;
}

/** Accepts [{kind,name}] or shorthand strings like "agent:claude", "self", "person:Ana". */
export function assignees(b: Body): Assignee[] | undefined {
  const v = b.assignees;
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw new HttpError(400, `"assignees" must be an array`);
  return v.map(parseAssignee);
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
    throw new HttpError(400, `assignee kind must be one of: ${ASSIGNEE_KINDS.join(", ")}`);
  }
  if (typeof name !== "string" || !name.trim() || name.length > 120) {
    throw new HttpError(400, "assignee name must be a non-empty string (≤120 chars)");
  }
  return { kind: kind as Assignee["kind"], name: name.trim() };
}

export function csvParam<T extends string>(url: URL, key: string, allowed: readonly T[]): T[] | undefined {
  const raw = url.searchParams.get(key);
  if (!raw) return undefined;
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) if (!allowed.includes(p as T)) throw new HttpError(400, `"${key}" must be among: ${allowed.join(", ")}`);
  return parts as T[];
}

export const ENUMS = { PROJECT_STATUSES, TASK_STATUSES, TASK_PRIORITIES, DECISION_STATUSES, LINK_KINDS };

export function markdownResponse(md: string, filename: string, download: boolean) {
  return new Response(md, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      ...(download ? { "content-disposition": `attachment; filename="${filename.replace(/[^\w.-]+/g, "-")}"` } : {}),
    },
  });
}
