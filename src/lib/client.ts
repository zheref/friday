// Browser-side REST client for /api/v1. The UI uses exactly the API agents use.
import type { UserHistoryKind } from "./history";
import type { DueOccurrence, DueWindow, OccurrenceStatus } from "./recurring";
import type { SkillVariant } from "./skill-variants";
import type {
  Attachment,
  Decision,
  Note,
  Project,
  ProjectContext,
  ProjectLink,
  RecurringItem,
  RecurringOccurrence,
  RecurringUpdate,
  Subtask,
  SubtaskUpdate,
  Task,
  HistorySummary,
  TaskHistoryEntry,
  TaskPr,
  TaskSession,
  TaskTicket,
} from "./storage/types";

import { OFFLINE_WRITE_MESSAGE, serverMaybeReachable as reachable, WorkspaceEpoch, writeBlocked } from "./client-store";
import type { ImportReport, OptionalCollection } from "./backup";
import { FOCUS_TRAP_ALLOW } from "./focus-trap";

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

/**
 * False only when the browser says it has no network AND the server isn't on this machine
 * (a loopback page keeps working without Wi-Fi). True where there is no navigator (SSR, tests).
 */
export const serverMaybeReachable = () =>
  typeof navigator === "undefined" || reachable(navigator.onLine, typeof location === "undefined" ? undefined : location.hostname);

/** Why a write can't be sent right now (offline, or a restore still loading), or null. */
export function writeRefusal(path = ""): string | null {
  return writeBlocked({ online: serverMaybeReachable(), stale: workspaceEpoch.stale && !ALLOWED_WHILE_STALE.test(path) });
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (init.method && init.method !== "GET") {
    const refusal = writeRefusal(path);
    if (refusal) throw new ApiError(refusal === OFFLINE_WRITE_MESSAGE ? 503 : 409, refusal);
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

async function text(path: string, what: string, type?: string) {
  const res = await fetch(`/api/v1${path}`, { credentials: "same-origin" });
  if (res.status === 401) {
    redirectToUnlock();
    throw new ApiError(401, "Authentication required");
  }
  if (!res.ok) throw new ApiError(res.status, (await errorMessage(res)) ?? `${what} failed`);
  // A 200 from something else (a proxy's or captive portal's HTML page) isn't the document asked for.
  if (type && (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== type) {
    throw new ApiError(res.status, `${what}: the server sent something else. Check the connection, then retry`);
  }
  return res.text();
}

async function errorMessage(res: Response): Promise<string | null> {
  try {
    return ((await res.json()) as { error?: { message?: string } }).error?.message ?? null;
  } catch {
    return null;
  }
}

export interface UploadLimits {
  maxBytes: number;
  textPreviewBytes: number;
  inlineImageTypes: string[];
}

export interface TextPreview {
  text: string;
  truncated: boolean;
  totalBytes: number;
}

/**
 * Upload one file with progress (fetch can't report upload progress; XHR can). Same contract as
 * call(): refused while a restored workspace loads, sends the epoch, follows the access gate.
 */
export function uploadWithProgress(
  input: { projectId: string; taskId?: string; file: File },
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<Attachment> {
  const refusal = writeRefusal("/attachments");
  if (refusal) return Promise.reject(new ApiError(refusal === OFFLINE_WRITE_MESSAGE ? 503 : 409, refusal));
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.set("file", input.file);
    fd.set("projectId", input.projectId);
    if (input.taskId) fd.set("taskId", input.taskId);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/v1/attachments");
    xhr.withCredentials = true;
    if (workspaceEpoch.current) xhr.setRequestHeader("x-friday-epoch", workspaceEpoch.current);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.min(1, e.loaded / e.total));
    xhr.onerror = () => reject(new ApiError(0, "Network error — the upload didn't reach Friday"));
    xhr.onabort = () => reject(new ApiError(0, "Upload cancelled"));
    xhr.onload = () => {
      if (!workspaceEpoch.see(xhr.getResponseHeader("x-friday-epoch"))) return reject(new ApiError(409, "The workspace was replaced — reloading"));
      let json: { data?: Attachment; error?: { message?: string } } = {};
      try {
        json = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        /* non-JSON error page */
      }
      if (xhr.status === 401) {
        redirectToUnlock();
        return reject(new ApiError(401, json.error?.message ?? "Authentication required"));
      }
      if (xhr.status === 413 && !json.error) return reject(new ApiError(413, `${input.file.name} is too large for this server`));
      if (xhr.status < 200 || xhr.status >= 300) return reject(new ApiError(xhr.status, json.error?.message ?? `Upload failed (HTTP ${xhr.status})`));
      onProgress(1);
      resolve(json.data as Attachment);
    };
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(fd);
  });
}

const body = (o: unknown) => JSON.stringify(o);

export const api = {
  session: () => call<{ authRequired: boolean; authenticated: boolean; via: string | null }>("/auth/session"),
  login: (token: string) => call<{ authenticated: boolean }>("/auth/login", { method: "POST", body: body({ token }) }),
  logout: () => call<{ authenticated: boolean }>("/auth/logout", { method: "POST" }),
  seed: () => call<{ projects: Project[] }>("/seed", { method: "POST" }),

  /** The restore size limit and backup format this server accepts. */
  /** Tickets, history (events and deleted entries too), sessions, PRs, recurring, subtasks: what a restore would replace. */
  backupCounts: () => call<{ counts: Record<OptionalCollection, number> }>("/backup/limits?counts").then((r) => r.counts),
  backupLimits: () => call<{ maxBytes: number; format: string; version: number }>("/backup/limits"),
  /** The whole workspace as backup JSON (text), checked before any download starts. */
  backupText: () => text("/backup", "Backup"),
  /** Restore a backup: into an empty workspace, or (replace) over everything in it. */
  // `expectedEpoch`: the epoch the user confirmed against. Sent as x-friday-epoch, so the server
  // refuses (409) a restore confirmed for a workspace that has since been replaced — even one
  // this tab hasn't heard about yet. (The check re-runs inside the import transaction.)
  restoreBackup: (json: string, replace: boolean, expectedEpoch?: string | null) =>
    call<ImportReport>(`/backup${replace ? "?mode=replace" : ""}`, {
      method: "POST",
      body: json,
      headers: expectedEpoch ? { "x-friday-epoch": expectedEpoch } : undefined,
    }),

  projects: () => call<Project[]>("/projects"),
  project: (id: string) => call<ProjectContext>(`/projects/${id}?include=context`),
  createProject: (input: Partial<Project> & { name: string }) => call<Project>("/projects", { method: "POST", body: body(input) }),
  updateProject: (id: string, input: Partial<Project>) => call<Project>(`/projects/${id}`, { method: "PATCH", body: body(input) }),
  deleteProject: (id: string) => call(`/projects/${id}`, { method: "DELETE" }),
  exportProject: (id: string) => text(`/projects/${id}/export`, "Export"),
  /** Several projects as one Markdown bundle; null = every project. */
  exportBundle: (projectIds: string[] | null) => text(`/export${projectIds ? `?projectIds=${projectIds.map(encodeURIComponent).join(",")}` : ""}`, "Bundle"),

  /** An agent skill, as Markdown. */
  skill: (variant: SkillVariant) => text(`/skill?variant=${variant}`, "Agent skill", "text/markdown"),

  /** Every task in the workspace (Deadlines / Assignments views, palette index). */
  tasks: () => call<Task[]>("/tasks"),
  notes: () => call<Note[]>("/notes"),
  decisions: () => call<Decision[]>("/decisions"),
  links: () => call<ProjectLink[]>("/links"),

  createTask: (input: Partial<Task> & { projectId: string; title: string }) => call<Task>("/tasks", { method: "POST", body: body(input) }),
  updateTask: (id: string, input: Partial<Task>) => call<Task>(`/tasks/${id}`, { method: "PATCH", body: body(input) }),
  deleteTask: (id: string) => call(`/tasks/${id}`, { method: "DELETE" }),
  /** `input`: a pasted key or URL (parseTicketReference). */
  addTicket: (taskId: string, input: { input: string; title?: string }) => call<TaskTicket>(`/tasks/${taskId}/tickets`, { method: "POST", body: body(input) }),
  removeTicket: (taskId: string, ticketId: string) => call(`/tasks/${taskId}/tickets/${ticketId}`, { method: "DELETE" }),
  addSession: (taskId: string, input: { url: string; label?: string }) => call<TaskSession>(`/tasks/${taskId}/sessions`, { method: "POST", body: body(input) }),
  removeSession: (taskId: string, id: string) => call(`/tasks/${taskId}/sessions/${id}`, { method: "DELETE" }),
  addPr: (taskId: string, input: { url: string; title?: string }) => call<TaskPr>(`/tasks/${taskId}/prs`, { method: "POST", body: body(input) }),
  removePr: (taskId: string, id: string) => call(`/tasks/${taskId}/prs/${id}`, { method: "DELETE" }),

  addSubtask: (taskId: string, title: string) => call<Subtask>(`/tasks/${taskId}/subtasks`, { method: "POST", body: body({ title }) }),
  updateSubtask: (taskId: string, id: string, input: SubtaskUpdate) => call<Subtask>(`/tasks/${taskId}/subtasks/${id}`, { method: "PATCH", body: body(input) }),
  removeSubtask: (taskId: string, id: string) => call(`/tasks/${taskId}/subtasks/${id}`, { method: "DELETE" }),

  recurringDue: (window: DueWindow, projectId?: string) => call<DueOccurrence[]>(`/recurring/due?window=${window}${projectId ? `&projectId=${projectId}` : ""}`),
  recurringItem: (id: string) => call<RecurringItem & { history: RecurringOccurrence[]; timeline: Omit<DueOccurrence, "item">[] }>(`/recurring/${id}`),
  /** A project's recurring items, paused ones too. */
  recurringItems: (projectId: string) => call<RecurringItem[]>(`/projects/${projectId}/recurring`),
  createRecurring: (projectId: string, input: RecurringUpdate) => call<RecurringItem>(`/projects/${projectId}/recurring`, { method: "POST", body: body(input) }),
  updateRecurring: (id: string, input: RecurringUpdate) => call<RecurringItem>(`/recurring/${id}`, { method: "PATCH", body: body(input) }),
  deleteRecurring: (id: string) => call(`/recurring/${id}`, { method: "DELETE" }),
  markOccurrence: (id: string, input: { periodKey: string; status: OccurrenceStatus; note?: string }) =>
    call<RecurringOccurrence>(`/recurring/${id}/occurrences`, { method: "POST", body: body(input) }),
  undoOccurrence: (id: string, periodKey: string) => call(`/recurring/${id}/occurrences/${periodKey}`, { method: "DELETE" }),
  history: (taskId: string, limit: number) => call<TaskHistoryEntry[]>(`/tasks/${taskId}/history?limit=${limit}`),
  historySummary: (taskId: string) => call<HistorySummary>(`/tasks/${taskId}/history?summary=1`),
  addHistory: (taskId: string, input: { kind: UserHistoryKind; body: string }) => call<TaskHistoryEntry>(`/tasks/${taskId}/history`, { method: "POST", body: body(input) }),
  updateHistory: (taskId: string, id: string, input: { kind?: UserHistoryKind; body?: string }) =>
    call<TaskHistoryEntry>(`/tasks/${taskId}/history/${id}`, { method: "PATCH", body: body(input) }),
  deleteHistory: (taskId: string, id: string) => call(`/tasks/${taskId}/history/${id}`, { method: "DELETE" }),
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
  attachments: (filter: { projectId?: string; taskId?: string }) =>
    call<Attachment[]>(`/attachments?${new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][])}`),
  uploadLimits: () => call<UploadLimits>("/attachments/limits"),
  /** The first 256 KB of a text-like attachment. */
  attachmentText: async (id: string): Promise<TextPreview> => {
    const res = await fetch(`/api/v1/attachments/${id}/content?preview=text`, { credentials: "same-origin" });
    if (res.status === 401) {
      redirectToUnlock();
      throw new ApiError(401, "Authentication required");
    }
    if (!res.ok) throw new ApiError(res.status, (await errorMessage(res)) ?? "Preview failed");
    return { text: await res.text(), truncated: res.headers.get("x-friday-truncated") === "1", totalBytes: Number(res.headers.get("x-friday-total-bytes") ?? 0) };
  },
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

/** Save text the page already holds as a file. */
export function saveText(text: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for non-secure contexts (e.g. intranet over plain http).
    return fallbackCopy(document as unknown as CopyDocument, text);
  }
}

/** The slice of `document` the clipboard fallback uses (a structural type, so tests can fake it). */
export interface CopyDocument {
  activeElement: unknown;
  body: CopyHost;
  createElement(tag: "textarea"): CopyTextarea;
  execCommand(command: "copy"): boolean;
}
interface CopyHost {
  appendChild(node: unknown): unknown;
}
interface CopyTextarea {
  value: string;
  style: Record<string, string>;
  setAttribute(name: string, value: string): void;
  select(): void;
  remove(): void;
}

/**
 * execCommand("copy") from a hidden textarea. Mounted inside the open dialog (if focus is in one)
 * and marked FOCUS_TRAP_ALLOW, so a modal's focus trap never pulls focus away before the copy
 * runs; focus goes back where it was afterwards.
 */
export function fallbackCopy(doc: CopyDocument, text: string): boolean {
  const prev = doc.activeElement as { focus?: () => void; closest?: (sel: string) => unknown } | null;
  const dialog = typeof prev?.closest === "function" ? (prev.closest('[role="dialog"]') as CopyHost | null) : null;
  const ta = doc.createElement("textarea");
  ta.value = text;
  ta.setAttribute(FOCUS_TRAP_ALLOW, "");
  ta.setAttribute("aria-hidden", "true");
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.left = "0";
  ta.style.opacity = "0";
  (dialog ?? doc.body).appendChild(ta);
  let ok = false;
  try {
    ta.select();
    ok = doc.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    ta.remove();
    prev?.focus?.();
  }
  return ok;
}
