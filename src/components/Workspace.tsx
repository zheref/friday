"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ownerLabel } from "@/lib/assignments";
import { applyOptimistic, type BoardColumn, confirm, rollback, type TaskPatch } from "@/lib/board";
import { announceLocked, api, clearLocalApiCaches, copyText, onLockedElsewhere } from "@/lib/client";
import { deadlineBucket, localYmd } from "@/lib/dates";
import { activeFilterCount, filterTasks, filtersFromParams, filtersToParams, isFinished, type TaskFilters } from "@/lib/filters";
import { buildSearchDocs, type SearchDoc, SEARCH_TYPES, type SearchType } from "@/lib/search";
import { type Decision, type Note, PROJECT_STATUSES, type Project, type ProjectContext, type ProjectLink, type Task, type TaskStatus } from "@/lib/storage/types";

import { Board } from "./Board";
import { CommandPalette, type PaletteAction } from "./CommandPalette";
import { FilterBar } from "./FilterBar";
import { MarkdownEditor, MarkdownView } from "./Markdown";
import { SearchView } from "./SearchView";
import { DecisionsSection, FilesSection, LinksSection, NotesSection } from "./Sections";
import { TaskPanel } from "./TaskPanel";
import { Assignees, deadlineInfo, Dot, Empty, PriorityBadge, TASK_STATUS_LABEL, ToastProvider, useToast } from "./ui";
import { AssignmentsView, DeadlinesView } from "./Views";

const TABS = ["tasks", "notes", "decisions", "links", "files"] as const;
type Tab = (typeof TABS)[number];

/** Top-level views. "project" is the default (no ?view=). */
const VIEWS = ["project", "deadlines", "assignments", "search"] as const;
type View = (typeof VIEWS)[number];

interface WorkspaceIndex {
  tasks: Task[];
  notes: Note[];
  decisions: Decision[];
  links: ProjectLink[];
}

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));

const csvTypes = (raw: string | null): SearchType[] =>
  raw ? (raw.split(",").filter((t) => (SEARCH_TYPES as readonly string[]).includes(t)) as SearchType[]) : [];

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

  // ---- URL state ------------------------------------------------------------------
  const selectedId = params.get("p");
  const viewParam = params.get("view");
  const view: View = (VIEWS as readonly string[]).includes(viewParam ?? "") ? (viewParam as View) : "project";
  const openTaskId = params.get("task");
  const board = params.get("mode") === "board";
  const searchQ = params.get("s") ?? "";
  const searchTypes = useMemo(() => csvTypes(params.get("types")), [params]);
  const filters = useMemo(() => filtersFromParams(params), [params]);

  /** Merge `patch` into the current URL (null removes a key). Replace, not push: no history spam. */
  const nav = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(window.location.search);
      for (const [k, v] of Object.entries(patch)) (v === null || v === "" ? next.delete(k) : next.set(k, v));
      const qs = next.toString();
      router.replace(qs ? `/?${qs}` : "/", { scroll: false });
    },
    [router],
  );
  const setFilters = useCallback(
    (f: TaskFilters) => {
      const next = filtersToParams(f, new URLSearchParams(window.location.search));
      const qs = next.toString();
      router.replace(qs ? `/?${qs}` : "/", { scroll: false });
    },
    [router],
  );

  // ---- data -----------------------------------------------------------------------
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [ctx, setCtx] = useState<ProjectContext | null>(null);
  const [index, setIndex] = useState<WorkspaceIndex | null>(null);
  const [indexRev, setIndexRev] = useState(0);
  const [tab, setTab] = useState<Tab>("tasks");
  const [deepLink, setDeepLink] = useState<{ kind: "note" | "decision"; id: string } | null>(null);
  const [cursor, setCursor] = useState(0);
  const [offline, setOffline] = useState(false);
  const [help, setHelp] = useState(false);
  const [palette, setPalette] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(() => activeFilterCount({ ...filters, q: "" }) > 0);
  const [session, setSession] = useState<{ authRequired: boolean; via: string | null } | null>(null);

  const newProjectRef = useRef<HTMLInputElement>(null);
  const newTaskRef = useRef<HTMLInputElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const today = localYmd();

  const select = useCallback(
    (id: string | null) => {
      setCursor(0);
      setDeepLink(null);
      nav({ p: id, task: null, view: null });
    },
    [nav],
  );
  const openTask = useCallback((t: Task) => nav({ p: t.projectId, task: t.id }), [nav]);
  const closeTask = useCallback(() => nav({ task: null }), [nav]);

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
      if ((e as { status?: number }).status === 404) nav({ p: null, task: null });
    }
  }, [selectedId, nav]);

  // The cross-project index (Deadlines, Assignments, Search, palette) loads only when needed.
  const wantIndex = palette || view !== "project";
  useEffect(() => {
    if (!wantIndex) return;
    let live = true;
    Promise.all([api.tasks(), api.notes(), api.decisions(), api.links()])
      .then(([tasks, notes, decisions, links]) => live && setIndex({ tasks, notes, decisions, links }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wantIndex, indexRev]);

  const refresh = useCallback(() => {
    loadProjects();
    loadCtx();
    setIndexRev((r) => r + 1);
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
        setCtx(null);
        setIndex(null);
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
    if (!selectedId && projects?.length) nav({ p: projects[0].id });
  }, [projects, selectedId, nav]);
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
  useEffect(() => setCursor(0), [filters]);

  // ---- optimistic task updates -------------------------------------------------------
  /** Apply at once everywhere the task is shown; persist; roll back (and say so) on failure. */
  const patchTask = useCallback(
    async (task: Task, patch: TaskPatch): Promise<boolean> => {
      setCtx((c) => c && { ...c, tasks: applyOptimistic(c.tasks, task.id, patch) });
      setIndex((w) => w && { ...w, tasks: applyOptimistic(w.tasks, task.id, patch) });
      try {
        const saved = await api.updateTask(task.id, patch);
        setCtx((c) => c && { ...c, tasks: confirm(c.tasks, saved, patch) });
        setIndex((w) => w && { ...w, tasks: confirm(w.tasks, saved, patch) });
        return true;
      } catch (e) {
        setCtx((c) => c && { ...c, tasks: rollback(c.tasks, task, patch) });
        setIndex((w) => w && { ...w, tasks: rollback(w.tasks, task, patch) });
        toast(`Couldn’t update “${task.title}” — ${(e as Error).message}. Change undone.`, "error");
        return false;
      }
    },
    [toast],
  );
  const moveTask = useCallback((t: Task, to: BoardColumn) => void patchTask(t, { status: to }), [patchTask]);

  // ---- derived ------------------------------------------------------------------------
  const allTasks = index?.tasks ?? [];
  const projectTasks = useMemo(() => ctx?.tasks ?? [], [ctx]);
  const visibleTasks = useMemo(
    () => (board ? filterTasks(projectTasks, { ...filters, status: [], done: true }, today) : filterTasks(projectTasks, filters, today)),
    [projectTasks, filters, board, today],
  );
  const owner = useMemo(() => ownerLabel(index?.tasks ?? projectTasks), [index, projectTasks]);
  const openTaskObj = (ctx?.tasks.find((t) => t.id === openTaskId) ?? index?.tasks.find((t) => t.id === openTaskId)) || null;
  const overdue = useMemo(() => allTasks.filter((t) => !isFinished(t.status) && deadlineBucket(t.deadline, today) === "overdue").length, [allTasks, today]);
  const docs = useMemo<SearchDoc[]>(() => buildSearchDocs({ projects: projects ?? [], ...index }), [projects, index]);

  const copyProject = useCallback(async () => {
    if (!ctx) return toast("Open a project first", "error");
    const md = await api.exportProject(ctx.project.id);
    if (await copyText(md)) toast(`Copied full context · ${md.length.toLocaleString()} chars`);
  }, [ctx, toast]);

  const exportBackup = useCallback(() => {
    const a = document.createElement("a");
    a.href = "/api/v1/backup?download";
    a.download = "";
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast("Backup download started");
  }, [toast]);

  const focusNewTask = useCallback(() => {
    if (!selectedId) {
      toast("Create a project first", "error");
      newProjectRef.current?.focus();
      return;
    }
    if (view !== "project") nav({ view: null, mode: null });
    else if (board) nav({ mode: null });
    setTab("tasks");
    setTimeout(() => newTaskRef.current?.focus(), 60);
  }, [selectedId, view, board, nav, toast]);

  const goView = useCallback((v: View) => nav({ view: v === "project" ? null : v, task: null }), [nav]);
  const toggleFilters = useCallback(() => {
    if (view === "search") goView("project");
    if (view === "project") setTab("tasks");
    setFiltersOpen((o) => !o);
  }, [view, goView]);

  const pick = useCallback(
    (doc: SearchDoc) => {
      setCursor(0);
      if (doc.type === "project") {
        setTab("tasks");
        nav({ view: null, p: doc.id, task: null });
      } else if (doc.type === "task") {
        setTab("tasks");
        nav({ view: null, p: doc.projectId, task: doc.id });
      } else if (doc.type === "note" || doc.type === "decision") {
        setTab(doc.type === "note" ? "notes" : "decisions");
        setDeepLink({ kind: doc.type, id: doc.id });
        nav({ view: null, p: doc.projectId, task: null });
      } else {
        setTab("links");
        nav({ view: null, p: doc.projectId, task: null });
      }
    },
    [nav],
  );
  const clearDeepLink = useCallback(() => setDeepLink(null), []);

  const actions = useMemo<PaletteAction[]>(
    () => [
      { id: "new-task", label: "New task", keywords: "add create todo", hint: "n", run: focusNewTask },
      { id: "new-project", label: "New project", keywords: "add create", hint: "p", run: () => setTimeout(() => newProjectRef.current?.focus(), 30) },
      { id: "go-projects", label: "Go to Projects", keywords: "switch view home", run: () => goView("project") },
      { id: "go-deadlines", label: "Go to Deadlines", keywords: "switch view due overdue today calendar", hint: "g d", run: () => goView("deadlines") },
      { id: "go-assignments", label: "Go to Assignments", keywords: "switch view who agents people assignee", hint: "g a", run: () => goView("assignments") },
      { id: "go-search", label: "Search everything", keywords: "switch view find", hint: "g s", run: () => goView("search") },
      {
        id: "toggle-board",
        label: board && view === "project" ? "Switch tasks to List" : "Switch tasks to Board",
        keywords: "switch view kanban columns list",
        hint: "b",
        run: () => (setTab("tasks"), nav({ view: null, mode: board && view === "project" ? null : "board" })),
      },
      { id: "copy-bundle", label: "Copy project bundle", keywords: "context markdown export clipboard", hint: "c", run: copyProject },
      { id: "export-backup", label: "Export backup", keywords: "download json save", run: exportBackup },
      { id: "toggle-filter", label: filtersOpen ? "Hide filters" : "Show filters", keywords: "toggle filter status priority assignee due", hint: "f", run: toggleFilters },
      ...(activeFilterCount(filters) ? [{ id: "clear-filters", label: "Clear filters", keywords: "reset filter", run: () => setFilters(filtersFromParams(new URLSearchParams())) }] : []),
      {
        id: "toggle-done",
        label: filters.done ? "Hide done tasks" : "Show done tasks",
        keywords: "toggle filter completed",
        run: () => setFilters({ ...filters, done: !filters.done }),
      },
      { id: "help", label: "Keyboard shortcuts", keywords: "help keys", hint: "?", run: () => setHelp(true) },
    ],
    [focusNewTask, goView, board, view, nav, copyProject, exportBackup, filtersOpen, toggleFilters, filters, setFilters],
  );

  // ---- keyboard -------------------------------------------------------------------
  const chord = useRef(0);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || palette) return;
      if (e.key === "Escape") {
        setHelp(false);
        if (openTaskId) closeTask();
        (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      if (isTyping(e.target) || openTaskId) return;
      // "g" then a letter: go to a view.
      if (Date.now() - chord.current < 900) {
        chord.current = 0;
        const v = ({ p: "project", d: "deadlines", a: "assignments", s: "search" } as const)[e.key as "p" | "d" | "a" | "s"];
        if (v) {
          e.preventDefault();
          goView(v);
          return;
        }
      }
      const list = projects ?? [];
      const idx = list.findIndex((p) => p.id === selectedId);
      const listMode = view === "project" && tab === "tasks" && !board;
      switch (e.key) {
        case "g":
          chord.current = Date.now();
          break;
        case "?":
          setHelp((h) => !h);
          break;
        case "/":
          e.preventDefault();
          if (view === "search") break;
          if (view === "project" && tab !== "tasks") setTab("tasks");
          setTimeout(() => filterRef.current?.focus(), 0);
          break;
        case "f":
          toggleFilters();
          break;
        case "b":
          if (view === "project") (setTab("tasks"), nav({ mode: board ? null : "board" }));
          break;
        case "p":
          e.preventDefault();
          newProjectRef.current?.focus();
          break;
        case "n":
          e.preventDefault();
          focusNewTask();
          break;
        case "c":
          if (ctx) copyProject();
          break;
        case "[":
          if (list.length) select(list[(idx - 1 + list.length) % list.length].id);
          break;
        case "]":
          if (list.length) select(list[(idx + 1) % list.length].id);
          break;
        case "j":
        case "ArrowDown":
          if (listMode) (e.preventDefault(), setCursor((c) => Math.min(c + 1, visibleTasks.length - 1)));
          break;
        case "k":
        case "ArrowUp":
          if (listMode) (e.preventDefault(), setCursor((c) => Math.max(c - 1, 0)));
          break;
        case "Enter":
          if (listMode && visibleTasks[cursor]) openTask(visibleTasks[cursor]);
          break;
        case "x":
          if (listMode && visibleTasks[cursor]) {
            const t = visibleTasks[cursor];
            patchTask(t, { status: t.status === "done" ? "todo" : "done" });
          }
          break;
        default:
          if (view === "project" && /^[1-5]$/.test(e.key)) setTab(TABS[Number(e.key) - 1]);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [projects, selectedId, select, copyProject, tab, visibleTasks, cursor, openTaskId, palette, view, board, nav, goView, toggleFilters, focusNewTask, openTask, closeTask, patchTask, ctx]);

  // ---- actions --------------------------------------------------------------------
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
    setCtx(null);
    setIndex(null);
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
  const filterProps = { filters, onChange: setFilters, owner, open: filtersOpen, onOpenChange: setFiltersOpen, searchRef: filterRef };
  const crossTasks = (f: TaskFilters) => filterTasks(allTasks, f, today);

  return (
    <div className="flex h-dvh overflow-hidden">
      {/* ---- sidebar ---- */}
      <nav className="flex w-64 shrink-0 flex-col border-r border-line bg-surface/70" aria-label="Workspace">
        <div className="flex items-center gap-2.5 px-4 pb-3 pt-4">
          <div className="grid size-6 place-items-center rounded-full border-[1.5px] border-cyan/80 shadow-[0_0_14px_rgb(34_211_238/0.35)]">
            <div className="size-1.5 rounded-full bg-amber" />
          </div>
          <span className="text-[13px] font-semibold tracking-[0.28em] text-ink">F.R.I.D.A.Y.</span>
        </div>

        <div className="px-3 pb-2">
          <button
            onClick={() => setPalette(true)}
            className="flex w-full items-center gap-2 rounded-md border border-line bg-surface-2 px-3 py-1.5 text-left text-[13px] text-muted transition-colors hover:border-line-strong hover:text-ink-2"
          >
            <span aria-hidden>⌕</span> Jump to…
            <span className="kbd ml-auto">⌘K</span>
          </button>
        </div>

        <ul className="space-y-px px-2 pb-2" aria-label="Views">
          {(
            [
              ["deadlines", "Deadlines", overdue ? <span className="ml-auto font-mono text-[10px] text-danger">{overdue}</span> : null],
              ["assignments", "Assignments", null],
              ["search", "Search", null],
            ] as const
          ).map(([v, label, extra]) => (
            <li key={v}>
              <button
                onClick={() => goView(v)}
                aria-current={view === v ? "page" : undefined}
                className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                  view === v ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"
                }`}
              >
                <span aria-hidden className={`w-2 text-center text-[10px] ${view === v ? "text-cyan" : "text-muted"}`}>
                  {v === "deadlines" ? "◷" : v === "assignments" ? "◎" : "⌕"}
                </span>
                {label}
                {extra}
              </button>
            </li>
          ))}
        </ul>

        <div className="label px-5 pb-1.5 pt-2">Projects</div>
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

        <ul className="flex-1 space-y-px overflow-y-auto px-2 pb-3" aria-label="Projects">
          {projects?.map((p) => {
            const on = p.id === selectedId && view === "project";
            return (
              <li key={p.id}>
                <button
                  onClick={() => select(p.id)}
                  aria-current={on ? "page" : undefined}
                  className={`group flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                    on ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"
                  }`}
                >
                  <Dot status={p.status} />
                  <span className={`truncate ${p.status === "archived" ? "text-muted" : ""}`}>{p.name}</span>
                  {on && <span className="ml-auto h-3.5 w-0.5 rounded-full bg-cyan" />}
                </button>
              </li>
            );
          })}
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
        {view !== "project" ? (
          <>
            <header className="border-b border-line px-8 pb-4 pt-6">
              <h1 className="text-2xl font-semibold tracking-tight">{{ deadlines: "Deadlines", assignments: "Assignments", search: "Search", project: "" }[view]}</h1>
              <p className="mt-1 text-xs text-muted">
                {view === "deadlines" && "Every project, by when it’s due. Tick to finish; edit dates inline."}
                {view === "assignments" && "Who’s on what — you, your agents, your people. Reassign inline."}
                {view === "search" && "Tasks, notes, decisions, links and projects — ranked together."}
              </p>
            </header>
            <section className="flex-1 overflow-y-auto px-8 py-6">
              <div className="max-w-4xl space-y-5">
                {view === "search" ? (
                  <SearchView
                    docs={index ? docs : null}
                    q={searchQ}
                    types={searchTypes}
                    onChange={(s, types) => nav({ s: s.trim() ? s : null, types: types.length ? types.join(",") : null })}
                    onPick={pick}
                  />
                ) : !index ? (
                  <Empty>{offline ? "Offline — reconnect to load your workspace." : "Loading…"}</Empty>
                ) : view === "deadlines" ? (
                  <>
                    <FilterBar {...filterProps} deadlines={false} summary={summary(crossTasks({ ...filters, due: "all" }).length, allTasks.length)} />
                    <DeadlinesView tasks={crossTasks({ ...filters, due: "all" })} projects={projects ?? []} owner={owner} onPatch={patchTask} onOpen={openTask} />
                  </>
                ) : (
                  <>
                    <FilterBar {...filterProps} assignees={false} summary={summary(crossTasks({ ...filters, who: "all" }).length, allTasks.length)} />
                    <AssignmentsView
                      tasks={crossTasks({ ...filters, who: "all" })}
                      allTasks={allTasks}
                      projects={projects ?? []}
                      owner={owner}
                      onPatch={patchTask}
                      onOpen={openTask}
                    />
                  </>
                )}
              </div>
            </section>
          </>
        ) : !ctx ? (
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
              <div className={board && tab === "tasks" ? "max-w-6xl" : "max-w-4xl"}>
                {tab === "tasks" && (
                  <div className="space-y-3">
                    <div className="flex gap-2">
                      <form
                        className="flex-1"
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
                      <div className="flex rounded-md border border-line p-0.5 text-[12px]" role="tablist" aria-label="Task layout">
                        {(["list", "board"] as const).map((m) => (
                          <button
                            key={m}
                            role="tab"
                            aria-selected={(m === "board") === board}
                            onClick={() => nav({ mode: m === "board" ? "board" : null })}
                            className={`rounded px-2.5 capitalize transition-colors ${(m === "board") === board ? "bg-surface-3 text-ink" : "text-muted hover:text-ink-2"}`}
                            title={`${m} (b)`}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </div>
                    <FilterBar {...filterProps} statuses={!board} summary={activeFilterCount(filters) ? summary(visibleTasks.length, projectTasks.length) : undefined} />
                    {board ? (
                      <>
                        <p className="text-xs text-muted">
                          Drag cards between columns · or focus a card: <span className="kbd">←→↑↓</span> move · <span className="kbd">⇧←/→</span> or{" "}
                          <span className="kbd">1–4</span> change status · <span className="kbd">↵</span> open
                        </p>
                        {projectTasks.length ? <Board tasks={visibleTasks} onMove={moveTask} onOpen={openTask} /> : <Empty>No tasks yet. Add one above.</Empty>}
                      </>
                    ) : (
                      <>
                        <div className="flex items-center justify-between text-xs text-muted">
                          <span>
                            <span className="kbd">j</span>/<span className="kbd">k</span> move · <span className="kbd">↵</span> open · <span className="kbd">x</span> toggle done ·{" "}
                            <span className="kbd">/</span> filter
                          </span>
                          {!filters.status.length && (
                            <label className="flex cursor-pointer items-center gap-1.5">
                              <input type="checkbox" checked={filters.done} onChange={(e) => setFilters({ ...filters, done: e.target.checked })} className="accent-cyan-400" />
                              show done
                            </label>
                          )}
                        </div>
                        {!visibleTasks.length && (
                          <Empty>{activeFilterCount(filters) ? "No tasks match these filters." : "No open tasks. Add one above — or let an agent do it via the CLI."}</Empty>
                        )}
                        <ul className="space-y-1.5">
                          {visibleTasks.map((t, i) => (
                            <TaskRow key={t.id} task={t} active={i === cursor} onOpen={() => (setCursor(i), openTask(t))} onToggle={() => patchTask(t, { status: t.status === "done" ? "todo" : "done" })} />
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}
                {tab === "notes" && <NotesSection ctx={ctx} refresh={refresh} openId={deepLink?.kind === "note" ? deepLink.id : null} onOpened={clearDeepLink} />}
                {tab === "decisions" && <DecisionsSection ctx={ctx} refresh={refresh} openId={deepLink?.kind === "decision" ? deepLink.id : null} onOpened={clearDeepLink} />}
                {tab === "links" && <LinksSection ctx={ctx} refresh={refresh} projects={projects ?? []} onOpen={select} />}
                {tab === "files" && <FilesSection ctx={ctx} refresh={refresh} />}
              </div>
            </section>
          </>
        )}
      </main>

      {openTaskObj && (
        <TaskPanel
          key={openTaskObj.id}
          task={openTaskObj}
          attachments={ctx && ctx.project.id === openTaskObj.projectId ? ctx.attachments.filter((a) => a.taskId === openTaskObj.id) : null}
          onClose={closeTask}
          onChanged={refresh}
          onPatch={(patch) => patchTask(openTaskObj, patch)}
        />
      )}

      {palette && (
        <CommandPalette
          onClose={() => setPalette(false)}
          docs={docs}
          indexing={!index}
          actions={actions}
          onPick={pick}
          onSeeAll={(s) => nav({ view: "search", s, task: null })}
        />
      )}
      {help && <HelpOverlay onClose={() => setHelp(false)} />}
    </div>
  );
}

const summary = (shown: number, total: number) => `${shown} of ${total} task${total === 1 ? "" : "s"}`;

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
        <li>· Jump to anything with <span className="kbd">⌘K</span></li>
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

function TaskRow({ task, active, onOpen, onToggle }: { task: Task; active: boolean; onOpen: () => void; onToggle: () => void }) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const dl = deadlineInfo(task.deadline);
  const finished = isFinished(task.status);
  return (
    <li
      ref={ref}
      className={`flex items-center gap-3 rounded-lg border px-4 py-2.5 transition-colors ${
        active ? "border-cyan/40 bg-surface-2" : "border-line bg-surface/60 hover:border-line-strong"
      }`}
    >
      <button
        className="grid size-4 shrink-0 place-items-center rounded-full"
        onClick={onToggle}
        aria-label={task.status === "done" ? `Reopen “${task.title}”` : `Mark “${task.title}” done`}
        title={`${TASK_STATUS_LABEL[task.status]} — click to ${task.status === "done" ? "reopen" : "finish"}`}
      >
        <Dot status={task.status} />
      </button>
      <button onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span className={`min-w-0 flex-1 truncate text-sm ${finished ? "text-muted line-through" : ""}`}>{task.title}</span>
        {task.status === "blocked" && <span className="text-[11px] text-danger">{TASK_STATUS_LABEL.blocked}</span>}
        <Assignees assignees={task.assignees} />
        {dl && !finished && <span className={`font-mono text-[11px] ${dl.tone}`}>{dl.text}</span>}
        <PriorityBadge priority={task.priority} />
      </button>
    </li>
  );
}

function ProjectDescription({ project, onSave }: { project: Project; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(project.description);
  useEffect(() => setValue(project.description), [project.description]);
  const commit = () => {
    setEditing(false);
    if (value !== project.description) onSave(value);
  };
  const cancel = () => (setValue(project.description), setEditing(false));
  if (editing) {
    return (
      <div
        className="mt-3 space-y-2"
        // Save when focus leaves the editor entirely (toolbar and mode buttons stay inside).
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && commit()}
      >
        <MarkdownEditor
          autoFocus
          label="Overview"
          minHeight="min-h-28"
          value={value}
          onChange={setValue}
          placeholder="Project overview (Markdown) — goals, constraints, where things live…"
          onKeyDown={(e) => {
            if (e.key === "Escape") (e.stopPropagation(), cancel());
            if ((e.metaKey || e.ctrlKey) && (e.key === "Enter" || e.key === "s")) (e.preventDefault(), commit());
          }}
        />
        <div className="flex gap-2 text-[11px]">
          <button className="btn-accent py-1 text-[12px]" onMouseDown={(e) => e.preventDefault()} onClick={commit}>
            Save
          </button>
          <button className="btn py-1 text-[12px]" onMouseDown={(e) => e.preventDefault()} onClick={cancel}>
            Cancel
          </button>
          <span className="self-center text-muted">
            <span className="kbd">⌘↵</span> save · <span className="kbd">Esc</span> cancel
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="group relative mt-3">
      {project.description ? (
        <div className="max-h-28 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]">
          <MarkdownView source={project.description} className="text-[13px]" onToggleTask={onSave} />
        </div>
      ) : (
        <button onClick={() => setEditing(true)} className="text-sm text-muted hover:text-ink">
          + Add an overview…
        </button>
      )}
      {project.description && (
        <button onClick={() => setEditing(true)} className="btn-ghost absolute right-0 top-0 py-0.5 text-[11px] opacity-0 group-hover:opacity-100 focus:opacity-100">
          Edit
        </button>
      )}
    </div>
  );
}

function HelpOverlay({ onClose }: { onClose: () => void }) {
  const rows: [string, string][] = [
    ["⌘K", "Command palette"],
    ["p", "New project"],
    ["n", "New task"],
    ["[ / ]", "Previous / next project"],
    ["1–5", "Switch tab"],
    ["g d / g a / g s", "Deadlines / Assignments / Search"],
    ["/", "Filter tasks"],
    ["f", "Show / hide filters"],
    ["b", "Board / list"],
    ["j / k", "Move through tasks"],
    ["↵", "Open task"],
    ["x", "Toggle task done"],
    ["⇧← / ⇧→", "Move card (board)"],
    ["c", "Copy full project context"],
    ["⌘B ⌘I ⌘E", "Bold / italic / code (editor)"],
    ["⌘S", "Save (in editors)"],
    ["Esc", "Close / blur"],
  ];
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-obsidian/70 backdrop-blur-sm" onClick={onClose}>
      <div className="w-96 rounded-xl border border-line bg-surface p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="label mb-3">Keyboard</h2>
        <dl className="space-y-2 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <dt className="text-ink-2">{v}</dt>
              <dd className="kbd whitespace-nowrap">{k}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
