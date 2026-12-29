// Browser-side REST client for /api/v1. The UI uses exactly the API agents use.
import type {
  Attachment,
  Decision,
  Note,
  Project,
  ProjectContext,
  ProjectLink,
  Task,
} from "./storage/types";

import { WorkspaceEpoch } from "./client-store";

/** The workspace epoch every response reports: subscribe to learn of a replaced workspace. */
export const workspaceEpoch = new WorkspaceEpoch();

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Send the browser to /unlock when the access gate rejects us, then come back here. */
export function redirectToUnlock() {
  if (typeof window === "undefined" || window.location.pathname === "/unlock") return;
  const next = window.location.pathname + window.location.search;
  window.location.assign(`/unlock?next=${encodeURIComponent(next)}`);
}

/** Writes still allowed while the restored workspace's data loads: restore again, sign out. */
const ALLOWED_WHILE_STALE = /^\/(backup|auth)(\/|\?|$)/;

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (init.method && init.method !== "GET" && workspaceEpoch.stale && !ALLOWED_WHILE_STALE.test(path)) {
    throw new ApiError(409, "The workspace was just restored from a backup — wait for it to load, then try again");
  }
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    credentials: "same-origin",
    headers: {
      ...(init.body && !(init.body instanceof FormData) ? { "content-type": "application/json" } : {}),
      // Writes say which workspace they were made for: one made before an import is refused
      // (409) instead of landing on a restored record that reuses the id.
      ...(init.method && init.method !== "GET" && workspaceEpoch.current ? { "x-friday-epoch": workspaceEpoch.current } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text();
  // Before anything uses the data: a replaced workspace resets the client stores first, and an
  // answer from before the replacement is discarded (409: the caller's usual failure path).
  if (!workspaceEpoch.see(res.headers.get("x-friday-epoch"))) throw new ApiError(409, "The workspace was replaced — reloading");
  let json: { data?: unknown; error?: { message?: string } } = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    /* non-JSON error page */
  }
  if (res.status === 401) {
    redirectToUnlock();
    throw new ApiError(401, json?.error?.message ?? "Authentication required");
  }
  if (!res.ok) throw new ApiError(res.status, json?.error?.message ?? `HTTP ${res.status}`);
  return json.data as T;
}

async function text(path: string, what: string) {
  const res = await fetch(`/api/v1${path}`, { credentials: "same-origin" });
  if (res.status === 401) {
    redirectToUnlock();
    throw new ApiError(401, "Authentication required");
  }
  if (!res.ok) throw new ApiError(res.status, `${what} failed`);
  return res.text();
}

const body = (o: unknown) => JSON.stringify(o);

export const api = {
  session: () => call<{ authRequired: boolean; authenticated: boolean; via: string | null }>("/auth/session"),
  login: (token: string) => call<{ authenticated: boolean }>("/auth/login", { method: "POST", body: body({ token }) }),
  logout: () => call<{ authenticated: boolean }>("/auth/logout", { method: "POST" }),
  seed: () => call<{ projects: Project[] }>("/seed", { method: "POST" }),

  projects: () => call<Project[]>("/projects"),
  project: (id: string) => call<ProjectContext>(`/projects/${id}?include=context`),
  createProject: (input: Partial<Project> & { name: string }) => call<Project>("/projects", { method: "POST", body: body(input) }),
  updateProject: (id: string, input: Partial<Project>) => call<Project>(`/projects/${id}`, { method: "PATCH", body: body(input) }),
  deleteProject: (id: string) => call(`/projects/${id}`, { method: "DELETE" }),
  exportProject: (id: string) => text(`/projects/${id}/export`, "Export"),

  /** Every task in the workspace (Deadlines / Assignments views, palette index). */
  tasks: () => call<Task[]>("/tasks"),
  notes: () => call<Note[]>("/notes"),
  decisions: () => call<Decision[]>("/decisions"),
  links: () => call<ProjectLink[]>("/links"),

  createTask: (input: Partial<Task> & { projectId: string; title: string }) => call<Task>("/tasks", { method: "POST", body: body(input) }),
  updateTask: (id: string, input: Partial<Task>) => call<Task>(`/tasks/${id}`, { method: "PATCH", body: body(input) }),
  deleteTask: (id: string) => call(`/tasks/${id}`, { method: "DELETE" }),
  exportTask: (id: string) => text(`/tasks/${id}/export`, "Export"),

  note: (id: string) => call<Note>(`/notes/${id}`),
  decision: (id: string) => call<Decision>(`/decisions/${id}`),
  createNote: (input: { projectId: string; title: string; body?: string }) => call<Note>("/notes", { method: "POST", body: body(input) }),
  updateNote: (id: string, input: Partial<Note>) => call<Note>(`/notes/${id}`, { method: "PATCH", body: body(input) }),
  deleteNote: (id: string) => call(`/notes/${id}`, { method: "DELETE" }),

  createDecision: (input: Partial<Decision> & { projectId: string; title: string }) =>
    call<Decision>("/decisions", { method: "POST", body: body(input) }),
  updateDecision: (id: string, input: Partial<Decision>) => call<Decision>(`/decisions/${id}`, { method: "PATCH", body: body(input) }),
  deleteDecision: (id: string) => call(`/decisions/${id}`, { method: "DELETE" }),

  createLink: (input: { fromProjectId: string; toProjectId: string; kind?: string; note?: string }) =>
    call<ProjectLink>("/links", { method: "POST", body: body(input) }),
  deleteLink: (id: string) => call(`/links/${id}`, { method: "DELETE" }),

  upload: (projectId: string, file: File, taskId?: string) => {
    const fd = new FormData();
    fd.set("file", file);
    fd.set("projectId", projectId);
    if (taskId) fd.set("taskId", taskId);
    return call<Attachment>("/attachments", { method: "POST", body: fd });
  },
  deleteAttachment: (id: string) => call(`/attachments/${id}`, { method: "DELETE" }),
};

// ---- cross-tab session signal ---------------------------------------------------

const SESSION_CHANNEL = "friday-session";

/** Tell every other open tab of this origin that the browser was just locked. */
export function announceLocked() {
  try {
    const ch = new BroadcastChannel(SESSION_CHANNEL);
    ch.postMessage({ type: "locked", at: Date.now() });
    ch.close();
  } catch {
    /* BroadcastChannel unavailable */
  }
}

/** Run `onLocked` when another tab locks. Returns an unsubscribe function. */
export function onLockedElsewhere(onLocked: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const ch = new BroadcastChannel(SESSION_CHANNEL);
  ch.onmessage = (e) => {
    if ((e.data as { type?: string } | null)?.type === "locked") onLocked();
  };
  return () => ch.close();
}

/**
 * The service worker never caches /api/* (network-only), so there are no live API caches. This
 * still drops any LEGACY ones an older worker left behind, in case it hasn't been replaced yet.
 */
export async function clearLocalApiCaches() {
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: "friday:clear-runtime" });
  } catch {
    /* no SW */
  }
  if (typeof caches !== "undefined") {
    for (const k of await caches.keys()) {
      if (/^friday-/.test(k) && /(?:-api-|-runtime$|-gate$)/.test(k)) await caches.delete(k);
    }
  }
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for non-secure contexts (e.g. intranet over plain http).
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}
