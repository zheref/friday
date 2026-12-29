"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { announceLocked, api, clearLocalApiCaches, copyText, onLockedElsewhere } from "@/lib/client";
import { PROJECT_STATUSES, type Project, type ProjectContext, type Task, type TaskStatus } from "@/lib/storage/types";

import { DecisionsSection, FilesSection, LinksSection, NotesSection } from "./Sections";
import { TaskPanel } from "./TaskPanel";
import { deadlineInfo, Dot, Empty, PriorityBadge, TASK_STATUS_LABEL, ToastProvider, useToast } from "./ui";

const TABS = ["tasks", "notes", "decisions", "links", "files"] as const;
type Tab = (typeof TABS)[number];

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));

export function Workspace() {
  return (
    <ToastProvider>
      <WorkspaceInner />
    </ToastProvider>
  );
}

function WorkspaceInner() {
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const selectedId = params.get("p");

  const [projects, setProjects] = useState<Project[] | null>(null);
  const [ctx, setCtx] = useState<ProjectContext | null>(null);
  const [tab, setTab] = useState<Tab>("tasks");
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [showDone, setShowDone] = useState(false);
  const [offline, setOffline] = useState(false);
  const [help, setHelp] = useState(false);
  const [session, setSession] = useState<{ authRequired: boolean; via: string | null } | null>(null);

  const newProjectRef = useRef<HTMLInputElement>(null);
  const newTaskRef = useRef<HTMLInputElement>(null);

  const select = useCallback(
    (id: string | null) => {
      setOpenTaskId(null);
      setCursor(0);
      router.replace(id ? `/?p=${encodeURIComponent(id)}` : "/", { scroll: false });
    },
    [router],
  );

  const loadProjects = useCallback(async () => {
    try {
      setProjects(await api.projects());
      setOffline(false);
    } catch {
      setOffline(true);
      setProjects((p) => p ?? []);
    }
  }, []);

  const loadCtx = useCallback(async () => {
    if (!selectedId) return setCtx(null);
    try {
      setCtx(await api.project(selectedId));
    } catch (e) {
      setCtx(null);
      if ((e as { status?: number }).status === 404) select(null);
    }
  }, [selectedId, select]);

  const refresh = useCallback(() => {
    loadProjects();
    loadCtx();
  }, [loadProjects, loadCtx]);

  useEffect(() => {
    loadProjects();
    api.session().then(setSession).catch(() => {});
  }, [loadProjects]);
  useEffect(
    // Another tab locked this browser: the session cookie is gone for every tab, so drop what
    // this tab is showing right away rather than leaving workspace data on screen until next fetch.
    () =>
      onLockedElsewhere(() => {
        setOpenTaskId(null);
        setCtx(null);
        setProjects(null);
        const here = `${window.location.pathname}${window.location.search}`;
        window.location.replace(`/unlock?next=${encodeURIComponent(here)}`);
      }),
    [],
  );
  useEffect(() => {
    loadCtx();
  }, [loadCtx]);
  useEffect(() => {
    // Auto-select the first project on first load.
    if (!selectedId && projects?.length) select(projects[0].id);
  }, [projects, selectedId, select]);
  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  const visibleTasks = useMemo(
    () => (ctx?.tasks ?? []).filter((t) => showDone || (t.status !== "done" && t.status !== "cancelled")),
    [ctx, showDone],
  );
  const openTask = ctx?.tasks.find((t) => t.id === openTaskId) ?? null;

  const copyProject = useCallback(async () => {
    if (!ctx) return;
    const md = await api.exportProject(ctx.project.id);
    if (await copyText(md)) toast(`Copied full context · ${md.length.toLocaleString()} chars`);
  }, [ctx, toast]);

  // ---- keyboard -------------------------------------------------------------
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") {
        setHelp(false);
        setOpenTaskId(null);
        (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      if (isTyping(e.target) || openTaskId) return;
      const list = projects ?? [];
      const idx = list.findIndex((p) => p.id === selectedId);
      switch (e.key) {
        case "?":
          setHelp((h) => !h);
          break;
        case "p":
          e.preventDefault();
          newProjectRef.current?.focus();
          break;
        case "n":
          e.preventDefault();
          setTab("tasks");
          setTimeout(() => newTaskRef.current?.focus(), 0);
          break;
        case "c":
          copyProject();
          break;
        case "[":
          if (list.length) select(list[(idx - 1 + list.length) % list.length].id);
          break;
        case "]":
          if (list.length) select(list[(idx + 1) % list.length].id);
          break;
        case "j":
        case "ArrowDown":
          if (tab === "tasks") (e.preventDefault(), setCursor((c) => Math.min(c + 1, visibleTasks.length - 1)));
          break;
        case "k":
        case "ArrowUp":
          if (tab === "tasks") (e.preventDefault(), setCursor((c) => Math.max(c - 1, 0)));
          break;
        case "Enter":
          if (tab === "tasks" && visibleTasks[cursor]) setOpenTaskId(visibleTasks[cursor].id);
          break;
        case "x":
          if (tab === "tasks" && visibleTasks[cursor]) {
            const t = visibleTasks[cursor];
            api.updateTask(t.id, { status: t.status === "done" ? "todo" : "done" }).then(refresh);
          }
          break;
        default:
          if (/^[1-5]$/.test(e.key)) setTab(TABS[Number(e.key) - 1]);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [projects, selectedId, select, copyProject, tab, visibleTasks, cursor, openTaskId, refresh]);

  // ---- actions --------------------------------------------------------------
  async function createProject(name: string) {
    try {
      const p = await api.createProject({ name });
      await loadProjects();
      select(p.id);
      toast(`Project “${p.name}” created`);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function loadSample() {
    try {
      const r = await api.seed();
      await loadProjects();
      if (r.projects[0]) select(r.projects[0].id);
      toast("Sample workspace loaded");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function lock() {
    // Local first: cached reads go regardless of whether the server can be reached.
    await clearLocalApiCaches().catch(() => {});
    try {
      await api.logout();
    } catch {
      toast("Couldn’t reach the server to sign out — this browser’s session is still valid. Try again when online.", "error");
      return;
    }
    announceLocked();
    setOpenTaskId(null);
    setCtx(null);
    setProjects(null);
    window.location.assign("/unlock");
  }

  async function createTask(title: string) {
    if (!ctx) return;
    try {
      await api.createTask({ projectId: ctx.project.id, title, assignees: [] });
      refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function patchProject(input: Partial<Project>) {
    if (!ctx) return;
    try {
      await api.updateProject(ctx.project.id, input);
      refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  const counts = (status: TaskStatus) => ctx?.tasks.filter((t) => t.status === status).length ?? 0;

  return (
    <div className="flex h-dvh overflow-hidden">
      {/* ---- sidebar ---- */}
      <nav className="flex w-64 shrink-0 flex-col border-r border-line bg-surface/70" aria-label="Projects">
        <div className="flex items-center gap-2.5 px-4 pb-3 pt-4">
          <div className="grid size-6 place-items-center rounded-full border-[1.5px] border-cyan/80 shadow-[0_0_14px_rgb(34_211_238/0.35)]">
            <div className="size-1.5 rounded-full bg-amber" />
          </div>
          <span className="text-[13px] font-semibold tracking-[0.28em] text-ink">F.R.I.D.A.Y.</span>
        </div>

        <form
          className="px-3 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            const v = newProjectRef.current?.value.trim();
            if (v) {
              createProject(v);
              newProjectRef.current!.value = "";
            }
          }}
        >
          <input ref={newProjectRef} className="field py-1.5 text-[13px]" placeholder="New project…  (p)" aria-label="New project name" />
        </form>

        <ul className="flex-1 space-y-px overflow-y-auto px-2 pb-3">
          {projects?.map((p) => (
            <li key={p.id}>
              <button
                onClick={() => select(p.id)}
                className={`group flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                  p.id === selectedId ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"
                }`}
              >
                <Dot status={p.status} />
                <span className={`truncate ${p.status === "archived" ? "text-muted" : ""}`}>{p.name}</span>
                {p.id === selectedId && <span className="ml-auto h-3.5 w-0.5 rounded-full bg-cyan" />}
              </button>
            </li>
          ))}
          {projects && !projects.length && <li className="px-3 py-4 text-xs text-muted">No projects yet. Type a name above.</li>}
        </ul>

        <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[11px] text-muted">
          <span className="flex items-center gap-1.5">
            <span className={`size-1.5 rounded-full ${offline ? "bg-amber" : "bg-ok"}`} />
            {offline ? "offline · reconnect to sync" : "local · online"}
          </span>
          <span className="flex items-center gap-3">
            {session?.authRequired && session.via === "session" && (
              <button className="hover:text-amber" onClick={lock} title="Lock this browser (sign out)">
                lock
              </button>
            )}
            <button className="hover:text-ink" onClick={() => setHelp(true)}>
              <span className="kbd">?</span> keys
            </button>
          </span>
        </div>
      </nav>

      {/* ---- main ---- */}
      <main className="flex min-w-0 flex-1 flex-col">
        {!ctx ? (
          <div className="grid flex-1 place-items-center p-10">
            {projects && !projects.length && !offline ? (
              <Onboarding onCreate={() => newProjectRef.current?.focus()} onSample={loadSample} />
            ) : (
              <Empty>{projects === null ? "Loading…" : offline ? "Offline — reconnect to load your workspace." : "Select a project."}</Empty>
            )}
          </div>
        ) : (
          <>
            <header className="border-b border-line px-8 pb-0 pt-6">
              <div className="flex items-start gap-4">
                <div className="min-w-0 flex-1">
                  <input
                    key={`name-${ctx.project.id}-${ctx.project.updatedAt}`}
                    defaultValue={ctx.project.name}
                    onBlur={(e) => e.target.value.trim() && e.target.value !== ctx.project.name && patchProject({ name: e.target.value.trim() })}
                    onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                    className="w-full bg-transparent text-2xl font-semibold tracking-tight outline-none"
                    aria-label="Project name"
                  />
                  <div className="mt-1.5 flex items-center gap-3 text-xs text-muted">
                    <span className="font-mono">{ctx.project.id}</span>
                    <span>·</span>
                    <span>
                      <span className="text-cyan">{counts("in_progress")}</span> active · {counts("todo")} to do ·{" "}
                      <span className={counts("blocked") ? "text-danger" : ""}>{counts("blocked")} blocked</span> · {counts("done")} done
                    </span>
                  </div>
                </div>
                <select
                  value={ctx.project.status}
                  onChange={(e) => patchProject({ status: e.target.value as Project["status"] })}
                  className="field w-32 py-1.5 text-[13px]"
                  aria-label="Project status"
                >
                  {PROJECT_STATUSES.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                <button className="btn-accent" onClick={copyProject} title="Copy full project context as Markdown (c)">
                  Copy context <span className="kbd border-cyan/30 text-cyan/80">c</span>
                </button>
                <a className="btn" href={`/api/v1/projects/${ctx.project.id}/export?download`} title="Download .md">
                  .md
                </a>
              </div>

              <ProjectDescription key={`desc-${ctx.project.id}`} project={ctx.project} onSave={(description) => patchProject({ description })} />

              <div className="mt-4 flex gap-1" role="tablist">
                {TABS.map((t, i) => {
                  const n = { tasks: ctx.tasks.length, notes: ctx.notes.length, decisions: ctx.decisions.length, links: ctx.links.incoming.length + ctx.links.outgoing.length, files: ctx.attachments.length }[t];
                  return (
                    <button
                      key={t}
                      role="tab"
                      aria-selected={tab === t}
                      onClick={() => setTab(t)}
                      className={`relative px-3 pb-2.5 pt-1 text-[13px] capitalize transition-colors ${tab === t ? "text-ink" : "text-muted hover:text-ink-2"}`}
                    >
                      {t} <span className="ml-0.5 font-mono text-[10px] text-muted">{n || ""}</span>
                      <span className="sr-only"> (key {i + 1})</span>
                      {tab === t && <span className="absolute inset-x-2 -bottom-px h-px bg-cyan shadow-[0_0_8px_rgb(34_211_238/0.8)]" />}
                    </button>
                  );
                })}
              </div>
            </header>

            <section className="flex-1 overflow-y-auto px-8 py-6">
              <div className="max-w-4xl">
                {tab === "tasks" && (
                  <div className="space-y-3">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const v = newTaskRef.current?.value.trim();
                        if (v) {
                          createTask(v);
                          newTaskRef.current!.value = "";
                        }
                      }}
                    >
                      <input ref={newTaskRef} className="field" placeholder="Add a task and press Enter…  (n)" aria-label="New task title" />
                    </form>
                    <div className="flex items-center justify-between text-xs text-muted">
                      <span>
                        <span className="kbd">j</span>/<span className="kbd">k</span> move · <span className="kbd">↵</span> open ·{" "}
                        <span className="kbd">x</span> toggle done
                      </span>
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} className="accent-cyan-400" />
                        show done
                      </label>
                    </div>
                    {!visibleTasks.length && <Empty>No open tasks. Add one above — or let an agent do it via the CLI.</Empty>}
                    <ul className="space-y-1.5">
                      {visibleTasks.map((t, i) => (
                        <TaskRow key={t.id} task={t} active={i === cursor} onOpen={() => (setCursor(i), setOpenTaskId(t.id))} />
                      ))}
                    </ul>
                  </div>
                )}
                {tab === "notes" && <NotesSection ctx={ctx} refresh={refresh} />}
                {tab === "decisions" && <DecisionsSection ctx={ctx} refresh={refresh} />}
                {tab === "links" && <LinksSection ctx={ctx} refresh={refresh} projects={projects ?? []} onOpen={select} />}
                {tab === "files" && <FilesSection ctx={ctx} refresh={refresh} />}
              </div>
            </section>
          </>
        )}
      </main>

      {openTask && ctx && (
        <TaskPanel
          key={openTask.id}
          task={openTask}
          attachments={ctx.attachments.filter((a) => a.taskId === openTask.id)}
          onClose={() => setOpenTaskId(null)}
          onChanged={refresh}
        />
      )}

      {help && <HelpOverlay onClose={() => setHelp(false)} />}
    </div>
  );
}

function Onboarding({ onCreate, onSample }: { onCreate: () => void; onSample: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="w-full max-w-lg rounded-2xl border border-line bg-surface/70 p-8 shadow-xl">
      <div className="flex items-center gap-3">
        <div className="grid size-9 place-items-center rounded-full border-2 border-cyan/70 shadow-[0_0_20px_rgb(34_211_238/0.3)]">
          <div className="size-2 rounded-full bg-amber" />
        </div>
        <div>
          <p className="text-[11px] font-semibold tracking-[0.3em] text-muted">F.R.I.D.A.Y.</p>
          <h2 className="text-lg font-semibold tracking-tight">Welcome. Your workspace is empty.</h2>
        </div>
      </div>
      <p className="mt-4 text-sm leading-relaxed text-ink-2">
        Friday keeps projects, tasks, notes and decisions on this machine, shared by you and your local agents through the{" "}
        <code className="font-mono text-cyan/90">friday</code> CLI.
      </p>
      <ul className="mt-4 space-y-1.5 text-sm text-muted">
        <li>· Copy a whole project as clean Markdown with <span className="kbd">c</span></li>
        <li>· Assign tasks to yourself, an agent, or a teammate</li>
        <li>· Back up everything as JSON from the API or CLI</li>
      </ul>
      <div className="mt-6 flex flex-wrap gap-2">
        <button className="btn-accent" onClick={onCreate}>
          Create first project <span className="kbd border-cyan/30 text-cyan/80">p</span>
        </button>
        <button
          className="btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onSample();
            setBusy(false);
          }}
        >
          {busy ? "Loading…" : "Load sample workspace"}
        </button>
      </div>
    </div>
  );
}

function TaskRow({ task, active, onOpen }: { task: Task; active: boolean; onOpen: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const dl = deadlineInfo(task.deadline);
  const finished = task.status === "done" || task.status === "cancelled";
  return (
    <li>
      <button
        ref={ref}
        onClick={onOpen}
        className={`flex w-full items-center gap-3 rounded-lg border px-4 py-2.5 text-left transition-colors ${
          active ? "border-cyan/40 bg-surface-2" : "border-line bg-surface/60 hover:border-line-strong"
        }`}
      >
        <Dot status={task.status} />
        <span className={`min-w-0 flex-1 truncate text-sm ${finished ? "text-muted line-through" : ""}`}>{task.title}</span>
        {task.status === "blocked" && <span className="text-[11px] text-danger">{TASK_STATUS_LABEL.blocked}</span>}
        {task.assignees.slice(0, 3).map((a) => (
          <span key={`${a.kind}:${a.name}`} className={`text-[11px] ${a.kind === "agent" ? "text-cyan/80" : a.kind === "self" ? "text-amber/80" : "text-ink-2"}`}>
            @{a.name}
          </span>
        ))}
        {dl && <span className={`font-mono text-[11px] ${dl.tone}`}>{dl.text}</span>}
        <PriorityBadge priority={task.priority} />
      </button>
    </li>
  );
}

function ProjectDescription({ project, onSave }: { project: Project; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(project.description);
  useEffect(() => setValue(project.description), [project.description]);
  if (editing) {
    return (
      <textarea
        autoFocus
        className="field mt-3 min-h-24 font-mono text-[13px]"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (value !== project.description) onSave(value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") (e.stopPropagation(), setValue(project.description), setEditing(false));
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") (e.target as HTMLTextAreaElement).blur();
        }}
        placeholder="Project overview (Markdown) — goals, constraints, where things live…"
      />
    );
  }
  return (
    <button onClick={() => setEditing(true)} className="mt-3 block w-full text-left text-sm text-ink-2 hover:text-ink">
      {project.description ? (
        <p className="line-clamp-3 whitespace-pre-wrap">{project.description}</p>
      ) : (
        <span className="text-muted">+ Add an overview…</span>
      )}
    </button>
  );
}

function HelpOverlay({ onClose }: { onClose: () => void }) {
  const rows: [string, string][] = [
    ["p", "New project"],
    ["n", "New task"],
    ["[ / ]", "Previous / next project"],
    ["1–5", "Switch tab"],
    ["j / k", "Move through tasks"],
    ["↵", "Open task"],
    ["x", "Toggle task done"],
    ["c", "Copy full project context"],
    ["⌘S", "Save (in editors)"],
    ["Esc", "Close / blur"],
  ];
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-obsidian/70 backdrop-blur-sm" onClick={onClose}>
      <div className="w-80 rounded-xl border border-line bg-surface p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="label mb-3">Keyboard</h2>
        <dl className="space-y-2 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between">
              <dt className="text-ink-2">{v}</dt>
              <dd className="kbd">{k}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
