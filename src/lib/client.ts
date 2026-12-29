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

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers: init.body && !(init.body instanceof FormData) ? { "content-type": "application/json", ...init.headers } : init.headers,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(res.status, json?.error?.message ?? `HTTP ${res.status}`);
  return json.data as T;
}

const body = (o: unknown) => JSON.stringify(o);

export const api = {
  health: () => call<{ status: string; version: string }>("/health"),

  projects: () => call<Project[]>("/projects"),
  project: (id: string) => call<ProjectContext>(`/projects/${id}?include=context`),
  createProject: (input: Partial<Project> & { name: string }) => call<Project>("/projects", { method: "POST", body: body(input) }),
  updateProject: (id: string, input: Partial<Project>) => call<Project>(`/projects/${id}`, { method: "PATCH", body: body(input) }),
  deleteProject: (id: string) => call(`/projects/${id}`, { method: "DELETE" }),
  exportProject: async (id: string) => {
    const res = await fetch(`/api/v1/projects/${id}/export`);
    if (!res.ok) throw new ApiError(res.status, "Export failed");
    return res.text();
  },

  createTask: (input: Partial<Task> & { projectId: string; title: string }) => call<Task>("/tasks", { method: "POST", body: body(input) }),
  updateTask: (id: string, input: Partial<Task>) => call<Task>(`/tasks/${id}`, { method: "PATCH", body: body(input) }),
  deleteTask: (id: string) => call(`/tasks/${id}`, { method: "DELETE" }),
  exportTask: async (id: string) => {
    const res = await fetch(`/api/v1/tasks/${id}/export`);
    if (!res.ok) throw new ApiError(res.status, "Export failed");
    return res.text();
  },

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
