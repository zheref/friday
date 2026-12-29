"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ownerLabel } from "@/lib/assignments";
import { type BoardColumn, KeyedSerialQueue, OptimisticTasks, replaceTask, type TaskPatch } from "@/lib/board";
import { announceLocked, api, clearLocalApiCaches, copyText, onLockedElsewhere } from "@/lib/client";
import { deadlineBucket, localYmd } from "@/lib/dates";
import { activeFilterCount, filterTasks, filtersFromParams, filtersToParams, isFinished, type TaskFilters, withFinished } from "@/lib/filters";
import { buildSearchDocs, type SearchDoc, SEARCH_TYPES, type SearchType } from "@/lib/search";
import { PROJECT_STATUSES, type Project, type ProjectContext, type Task, type TaskStatus } from "@/lib/storage/types";
import {
  CoalescingSaver,
  cursorIndex,
  type DeepLink,
  EMPTY_INDEX,
  filterKey,
  freshest,
  indexComplete,
  type IndexPart,
  Latest,
  mergeIndex,
  moveCursor,
  tasksReady,
  type WorkspaceIndex,
} from "@/lib/workspace-state";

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
  // Keyed on the filter VALUES only: adding ?task= (opening a task) must not look like a filter
  // change (that reset the keyboard cursor, so `x` after Esc hit the wrong row).
  const fKey = filterKey(params);
  const filters = useMemo(() => filtersFromParams(new URLSearchParams(fKey)), [fKey]);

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
  const [index, setIndex] = useState<WorkspaceIndex>(EMPTY_INDEX);
  const [indexLoading, setIndexLoading] = useState(false);
  const [indexRev, setIndexRev] = useState(0);
  const [tab, setTab] = useState<Tab>("tasks");
  const [deepLink, setDeepLink] = useState<DeepLink | null>(null);
  // The keyboard cursor follows a TASK (by id), not a row number, across list changes.
  const [cursorId, setCursorId] = useState<string | null>(null);
  const optimistic = useRef(new OptimisticTasks()).current;
  const patchQueue = useRef(new KeyedSerialQueue()).current;
  const ctxLoads = useRef(new Latest()).current;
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
      setCursorId(null);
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
    // A ticket per load: an answer for a project no longer selected, or one overtaken by a later
    // refresh, is dropped instead of overwriting newer data.
    const ticket = ctxLoads.take();
    if (!selectedId) return setCtx(null);
    try {
      const next = await api.project(selectedId);
      if (!ctxLoads.isCurrent(ticket)) return;
      // Replay patches still in flight, so a refresh never undoes a pending move on screen.
      setCtx({ ...next, tasks: optimistic.overlayAll(next.tasks) });
    } catch (e) {
      if (!ctxLoads.isCurrent(ticket)) return;
      setCtx(null);
      if ((e as { status?: number }).status === 404) nav({ p: null, task: null });
    }
  }, [selectedId, nav, ctxLoads, optimistic]);

  // The cross-project index (Deadlines, Assignments, Search, palette) loads only when needed.
  const wantIndex = palette || view !== "project";
  // Four independent loads: a failed /links must not hold back the tasks Deadlines and
  // Assignments need. Failures are tracked (and retried on reconnect or by the user).
  useEffect(() => {
    if (!wantIndex) return;
    let live = true;
    setIndexLoading(true);
    const loads: Record<IndexPart, Promise<unknown[]>> = { tasks: api.tasks(), notes: api.notes(), decisions: api.decisions(), links: api.links() };
    const parts = Object.keys(loads) as IndexPart[];
    Promise.allSettled(parts.map((k) => loads[k])).then((settled) => {
      if (!live) return;
      const results = Object.fromEntries(parts.map((k, i) => [k, settled[i]])) as Record<IndexPart, PromiseSettledResult<unknown[]>>;
      setIndex((prev) => {
        const next = mergeIndex(prev, results);
        return next.tasks ? { ...next, tasks: optimistic.overlayAll(next.tasks) } : next;
      });
      setIndexLoading(false);
    });
    return () => {
      live = false;
    };
  }, [wantIndex, indexRev, optimistic]);
  const retryIndex = useCallback(() => setIndexRev((r) => r + 1), []);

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
        setIndex(EMPTY_INDEX);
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
    const on = () => (setOffline(false), setIndexRev((r) => r + 1));
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  // ---- optimistic task updates -------------------------------------------------------
  /**
   * Show the change at once everywhere the task appears, then persist it. A task's PATCHes go
   * out one at a time, in order; the ledger (lib/board.ts) keeps what's shown = last server copy
   * + every patch still pending, so overlapping edits, failures and refreshes compose correctly.
   */
  const patchTask = useCallback(
    (task: Task, patch: TaskPatch): Promise<boolean> => {
      const show = (t: Task | null) => {
        if (!t) return;
        setCtx((c) => c && { ...c, tasks: replaceTask(c.tasks, t) });
        setIndex((w) => (w.tasks ? { ...w, tasks: replaceTask(w.tasks, t) } : w));
      };
      const { seq, display } = optimistic.begin(task, patch);
      show(display);
      return patchQueue.run(task.id, async () => {
        try {
          const saved = await api.updateTask(task.id, patch);
          show(optimistic.succeed(task.id, seq, saved));
          return true;
        } catch (e) {
          show(optimistic.fail(task.id, seq));
          toast(`Couldn’t update “${task.title}” — ${(e as Error).message}. Change undone.`, "error");
          return false;
        }
      });
    },
    [toast, optimistic, patchQueue],
  );
  const moveTask = useCallback((t: Task, to: BoardColumn) => void patchTask(t, { status: to }), [patchTask]);

  // ---- derived ------------------------------------------------------------------------
  const allTasks = useMemo(() => index.tasks ?? [], [index.tasks]);
  const projectTasks = useMemo(() => ctx?.tasks ?? [], [ctx]);
  const visibleTasks = useMemo(
    () => (board ? filterTasks(projectTasks, { ...filters, status: [], done: true }, today) : filterTasks(projectTasks, filters, today)),
    [projectTasks, filters, board, today],
  );
  const cursor = cursorIndex(visibleTasks, cursorId);
  const owner = useMemo(() => ownerLabel(index.tasks ?? projectTasks), [index.tasks, projectTasks]);
  // The project context and the cross-project index are loaded separately; show whichever copy
  // of the task is NEWER (an agent may have changed it since the context loaded).
  const openTaskObj = freshest(ctx?.tasks.find((t) => t.id === openTaskId), index.tasks?.find((t) => t.id === openTaskId));
  const overdue = useMemo(() => allTasks.filter((t) => !isFinished(t.status) && deadlineBucket(t.deadline, today) === "overdue").length, [allTasks, today]);
  const docs = useMemo<SearchDoc[]>(
    () =>
      buildSearchDocs({
        projects: projects ?? [],
        tasks: index.tasks ?? undefined,
        notes: index.notes ?? undefined,
        decisions: index.decisions ?? undefined,
        links: index.links ?? undefined,
      }),
    [projects, index],
  );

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
      if (doc.type === "project") {
        setTab("tasks");
        nav({ view: null, p: doc.id, task: null });
      } else if (doc.type === "task") {
        setTab("tasks");
        nav({ view: null, p: doc.projectId, task: doc.id });
      } else if (doc.type === "note" || doc.type === "decision") {
        setTab(doc.type === "note" ? "notes" : "decisions");
        // The target lives in doc.projectId: the section waits for THAT context to load.
        setDeepLink({ kind: doc.type, id: doc.id, projectId: doc.projectId });
        nav({ view: null, p: doc.projectId, task: null });
      } else {
        setTab("links");
        nav({ view: null, p: doc.projectId, task: null });
      }
    },
    [nav],
  );
  const clearDeepLink = useCallback(
    (missing: boolean) => {
      setDeepLink(null);
      if (missing) toast("That item no longer exists", "error");
    },
    [toast],
  );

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
          if (listMode) (e.preventDefault(), setCursorId(moveCursor(visibleTasks, cursorId, 1)));
          break;
        case "k":
        case "ArrowUp":
          if (listMode) (e.preventDefault(), setCursorId(moveCursor(visibleTasks, cursorId, -1)));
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
  }, [projects, selectedId, select, copyProject, tab, visibleTasks, cursor, cursorId, openTaskId, palette, view, board, nav, goView, toggleFilters, focusNewTask, openTask, closeTask, patchTask, ctx]);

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
    setIndex(EMPTY_INDEX);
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

  async function patchProject(input: Partial<Project>): Promise<boolean> {
    if (!ctx) return false;
    try {
      await api.updateProject(ctx.project.id, input);
      refresh();
      return true;
    } catch (e) {
      toast((e as Error).message, "error");
      return false;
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
                {index.failed.length > 0 && !indexLoading && (tasksReady(index) || view === "search") && (
                  <IndexError partial offline={offline} onRetry={retryIndex} />
                )}
                {view === "search" ? (
                  <SearchView
                    // Whatever has loaded is searchable; after a failed round, at least the projects are.
                    docs={index.tasks || index.notes || index.decisions || index.links || (!indexLoading && index.failed.length) ? docs : null}
                    q={searchQ}
                    types={searchTypes}
                    onChange={(s, types) => nav({ s: s.trim() ? s : null, types: types.length ? types.join(",") : null })}
                    onPick={pick}
                  />
                ) : !tasksReady(index) ? (
                  index.failed.includes("tasks") && !indexLoading ? (
                    <IndexError offline={offline} onRetry={retryIndex} />
                  ) : (
                    <Empty>{offline ? "Offline — reconnect to load your workspace." : "Loading…"}</Empty>
                  )
                ) : view === "deadlines" ? (
                  <>
                    <FilterBar {...filterProps} deadlines={false} summary={summary(crossTasks({ ...filters, due: "all" }).length, allTasks.length)} />
                    <DeadlinesView tasks={crossTasks({ ...filters, due: "all" })} projects={projects ?? []} owner={owner} onPatch={patchTask} onOpen={openTask} />
                  </>
                ) : (
                  <>
                    <FilterBar {...filterProps} assignees={false} summary={summary(crossTasks({ ...filters, who: "all" }).length, allTasks.length)} />
                    <AssignmentsView
                      tasks={crossTasks(withFinished({ ...filters, who: "all" }))}
                      expandDone={filters.done || filters.status.some(isFinished)}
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
                            <TaskRow key={t.id} task={t} active={i === cursor} onOpen={() => (setCursorId(t.id), openTask(t))} onToggle={() => patchTask(t, { status: t.status === "done" ? "todo" : "done" })} />
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}
                {tab === "notes" && <NotesSection ctx={ctx} refresh={refresh} deepLink={deepLink} onOpened={clearDeepLink} />}
                {tab === "decisions" && <DecisionsSection ctx={ctx} refresh={refresh} deepLink={deepLink} onOpened={clearDeepLink} />}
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
          indexing={!indexComplete(index)}
          actions={actions}
          onPick={pick}
          onSeeAll={(s) => nav({ view: "search", s, task: null })}
        />
      )}
      {help && <HelpOverlay onClose={() => setHelp(false)} />}
    </div>
  );
}

function IndexError({ offline, onRetry, partial = false }: { offline: boolean; onRetry: () => void; partial?: boolean }) {
  return (
    <div role="alert" className="flex items-center gap-3 rounded-lg border border-amber/30 bg-amber/5 px-4 py-2.5 text-[13px] text-ink-2">
      <span className="size-1.5 rounded-full bg-amber" />
      {partial
        ? "Some of the workspace couldn’t load — search results may be incomplete."
        : offline
          ? "Offline — reconnect to load your workspace."
          : "Couldn’t load the workspace’s tasks."}
      <button className="btn ml-auto py-0.5 text-[12px]" onClick={onRetry}>
        Retry
      </button>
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

function ProjectDescription({ project, onSave }: { project: Project; onSave: (v: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(project.description);
  // What the overview SHOWS: ticking a checkbox updates it at once, and saves coalesce (one in
  // flight, the newest queued), each sending the whole current text — so two quick ticks can't
  // each compute a document from the stale description and undo one another.
  const [shown, setShown] = useState(project.description);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const saver = useRef<CoalescingSaver<string> | null>(null);
  saver.current ??= new CoalescingSaver(project.description, (v) => onSaveRef.current(v), (confirmed) => setShown(confirmed));
  useEffect(() => {
    // A refresh while saves are pending would show an intermediate value; wait for them.
    if (saver.current!.busy) return;
    saver.current!.reset(project.description);
    setShown(project.description);
    setValue(project.description);
  }, [project.description]);
  const toggle = useCallback((next: string) => {
    setShown(next);
    void saver.current!.push(next);
  }, []);
  const commit = () => {
    setEditing(false);
    if (value !== shown) {
      setShown(value);
      void saver.current!.push(value);
    }
  };
  const cancel = () => (setValue(shown), setEditing(false));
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
      {shown ? (
        <div className="max-h-28 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]">
          <MarkdownView source={shown} className="text-[13px]" onToggleTask={toggle} />
        </div>
      ) : (
        <button onClick={() => setEditing(true)} className="text-sm text-muted hover:text-ink">
          + Add an overview…
        </button>
      )}
      {shown && (
        <button onClick={() => (setValue(shown), setEditing(true))} className="btn-ghost absolute right-0 top-0 py-0.5 text-[11px] opacity-0 group-hover:opacity-100 focus:opacity-100">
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
