"use client";

import {
  Bot,
  CalendarClock,
  Copy,
  DatabaseBackup,
  Download,
  FolderKanban,
  FolderPlus,
  Layers,
  Link2,
  ListChecks,
  Lock,
  type LucideIcon,
  Paperclip,
  Plus,
  Repeat,
  Scale,
  Search,
  Sparkles,
  SquareKanban,
  StickyNote,
  Users,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { assignmentsDisplay, ownerLabel } from "@/lib/assignments";
import { type BoardColumn, KeyedSerialQueue, type TaskPatch } from "@/lib/board";
import { announceLocked, api, serverMaybeReachable, clearLocalApiCaches, copyText, onLockedElsewhere, workspaceEpoch } from "@/lib/client";
import {
  EMPTY_INDEX_STATE,
  type IndexPart,
  type IndexState,
  contextFailure,
  Navigator,
  editorChange,
  missingTask,
  stalePatch,
  overviewToSend,
  reentersIndex,
  returnsToProject,
  type OverviewChange,
  OverviewSaves,
  ProjectLoads,
  projectTaskList,
  settlePart,
  statusCounts,
  Generation,
  type ProjectsStatus,
  searchSummary,
  startRound,
  summarize,
  TaskStore,
  OFFLINE_WRITE_MESSAGE,
} from "@/lib/client-store";
import { CODENAME_RULE, isCodename, MAX_CODENAME } from "@/lib/codename";
import { deadlineBucket } from "@/lib/dates";
import { useFocusTrap } from "@/lib/focus-trap";
import { activeFilterCount, filterTasks, filterWithFinished, filtersFromParams, filtersToParams, isFinished, type TaskFilters } from "@/lib/filters";
import { distinctValues } from "@/lib/task-fields";
import { buildSearchDocs, type SearchDoc, SEARCH_TYPES, type SearchType } from "@/lib/search";
import type { Decision, Note, ProjectLink } from "@/lib/storage/types";
import { PROJECT_STATUSES, type Project, type ProjectContext, type Task, type ViewMode } from "@/lib/storage/types";
import { TASK_STATUS_INFO, toggledStatus } from "@/lib/task-status.mjs";
import { draftReducer, openDraft } from "@/lib/draft";
import { isComposing, isInteractive } from "@/lib/keys";
import { closePane } from "@/lib/recurring-due";
import { viewModeParam, ViewModes } from "@/lib/view-mode";
import { cursorIndex, type DeepLink, filterKey, moveCursor, seeAllResults } from "@/lib/workspace-state";

import { BackupDialog } from "./BackupDialog";
import { Board } from "./Board";
import { BrandMark } from "./BrandMark";
import { BundleDialog } from "./BundleDialog";
import { CommandPalette, type PaletteAction } from "./CommandPalette";
import { FilterBar } from "./FilterBar";
import { Glyph, ProjectStatusIcon, TaskStatusIcon } from "./icons";
import { MarkdownEditor, MarkdownView } from "./Markdown";
import { RecurringDueView, RecurringLane } from "./Recurring";
import { RecurringPanel } from "./RecurringPanel";
import { SearchView } from "./SearchView";
import { DecisionsSection, FilesSection, LinksSection, NotesSection } from "./Sections";
import { SkillDialog } from "./SkillDialog";
import { TaskPanel } from "./TaskPanel";
import { TicketChips } from "./Tickets";
import { Assignees, deadlineInfo, Empty, PriorityBadge, StatusWord, TASK_STATUS_LABEL, TaskProgress, ToastProvider, useToast, useToday } from "./ui";
import { AssignmentsView, DeadlinesView } from "./Views";

const TABS = ["tasks", "notes", "decisions", "links", "files"] as const;
type Tab = (typeof TABS)[number];
const TAB_ICON: Record<Tab, LucideIcon> = { tasks: ListChecks, notes: StickyNote, decisions: Scale, links: Link2, files: Paperclip };

/** Top-level views. "project" is the default (no ?view=). */
const VIEWS = ["project", "deadlines", "recurring", "assignments", "search"] as const;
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
  // Each project remembers its layout (lib/view-mode.ts); an explicit ?mode= wins over that.
  const [, modesChanged] = useReducer((n: number) => n + 1, 0);
  const viewModes = useRef<ViewModes | null>(null);
  viewModes.current ??= new ViewModes({
    storage: () => (typeof window === "undefined" ? null : window.localStorage),
    save: (id, viewMode) => api.updateProject(id, { viewMode }),
    epoch: () => workspaceEpoch.current,
    changed: modesChanged,
  });
  const modes = viewModes.current;
  const board = (viewModeParam(params.get("mode")) ?? (selectedId ? modes.mode(selectedId) : "list")) === "board";
  const searchQ = params.get("s") ?? "";
  const searchTypes = useMemo(() => csvTypes(params.get("types")), [params]);
  // Keyed on the filter VALUES only: adding ?task= (opening a task) must not look like a filter
  // change (that reset the keyboard cursor, so `x` after Esc hit the wrong row).
  const fKey = filterKey(params);
  const filters = useMemo(() => filtersFromParams(new URLSearchParams(fKey)), [fKey]);

  // Bumped by every navigation (not a query-only sync): async lookups started earlier (search
  // jumps) then stand down.
  const navGen = useRef(new Navigator()).current;
  /** Merge `patch` into the current URL (null removes a key). Replace, not push: no history spam. */
  const nav = useCallback(
    (patch: Record<string, string | null>) => {
      navGen.url(patch);
      const next = new URLSearchParams(window.location.search);
      // An explicit ?mode= was for the project it came with: another one opens in its own layout.
      if (next.get("p") && patch.p !== undefined && patch.p !== next.get("p")) next.delete("mode");
      for (const [k, v] of Object.entries(patch)) (v === null || v === "" ? next.delete(k) : next.set(k, v));
      const qs = next.toString();
      router.replace(qs ? `/?${qs}` : "/", { scroll: false });
    },
    [router, navGen],
  );
  /** The user switched layouts: shown at once and saved to the project, so no ?mode= is needed. */
  const switchMode = useCallback(
    (m: ViewMode) => {
      if (selectedId) void modes.choose(selectedId, m);
      nav({ view: null, mode: null });
    },
    [nav, modes, selectedId],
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
  //
  // Server data is stored only as it arrived (ctxState, index) — never with optimistic edits
  // mixed in. The TaskStore keeps the newest server copy of every task (by updatedAt) plus the
  // patches in flight; views render store.view(task). See lib/client-store.ts.
  const [projects, setProjects] = useState<Project[] | null>(null);
  // The last /projects load failed (the list shown may be empty or stale): Search and the
  // palette say their results are partial, with a Retry.
  const [projectsStatus, setProjectsStatus] = useState<ProjectsStatus>("loading");
  // Only the latest /projects load is applied: a slow earlier answer can't overwrite a newer
  // list or flip the status back.
  const projectLoads = useRef(new Generation()).current;
  const [ctxState, setCtx] = useState<ProjectContext | null>(null);
  /** The project whose last context load failed (not 404): what's loaded stays on screen. */
  const [ctxFailed, setCtxFailed] = useState<string | null>(null);
  // A context load is in flight: until it settles, a task missing from the context on screen
  // may just be newer than it (see missingTask).
  const [ctxLoading, setCtxLoading] = useState(false);
  const [index, setIndex] = useState<IndexState>(EMPTY_INDEX_STATE);
  const [indexRev, setIndexRev] = useState(0);
  const [tab, setTabState] = useState<Tab>("tasks");
  // Switching tabs moves the user: a search jump's lookup still pending must not then open its
  // editor over the tab they went to (Navigator.tab).
  const setTab = useCallback(
    (t: Tab) => {
      navGen.tab();
      setTabState(t);
    },
    [navGen],
  );
  const [deepLink, setDeepLink] = useState<DeepLink | null>(null);
  // The keyboard cursor follows a TASK (by id), not a row number, across list changes.
  const [cursorId, setCursorId] = useState<string | null>(null);
  // Bumped by j/k: the highlighted row then takes keyboard focus (its open button), so Enter —
  // handled natively by the focused button — opens the task you see highlighted, wherever focus
  // was before (a sidebar or filter button). Clicks and Tab move focus on their own.
  const [cursorMoves, setCursorMoves] = useState(0);
  const [storeRev, bump] = useReducer((x: number) => x + 1, 0);
  const store = useRef(new TaskStore()).current;
  const patchQueue = useRef(new KeyedSerialQueue()).current;
  const indexRound = useRef(0);
  const [offline, setOffline] = useState(false);
  const [help, setHelp] = useState(false);
  const [bundle, setBundle] = useState(false);
  const [backup, setBackup] = useState(false);
  const [skill, setSkill] = useState(false);
  const [palette, setPalette] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(() => activeFilterCount({ ...filters, q: "" }) > 0);
  const [session, setSession] = useState<{ authRequired: boolean; via: string | null } | null>(null);

  const newCodenameRef = useRef<HTMLInputElement>(null);
  const newProjectRef = useRef<HTMLInputElement>(null);
  const newTaskRef = useRef<HTMLInputElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const today = useToday(); // moves on at local midnight: buckets, due filters, overdue badge

  // The selection RIGHT NOW, for async callbacks that outlive the render that created them.
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const ctxLoads = useRef(new ProjectLoads(() => selectedRef.current)).current;
  // Only ever render the context of the selected project.
  const ctx = ctxState && ctxState.project.id === selectedId ? ctxState : null;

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

  /** Resolves true when THIS load's answer was applied (a newer load superseding it: false). */
  const loadProjects = useCallback(async (): Promise<boolean> => {
    const load = projectLoads.next();
    setProjectsStatus("loading");
    const at = modes.start();
    try {
      const list = await api.projects();
      if (!projectLoads.isCurrent(load)) return false;
      modes.seen(list, at);
      setProjects(list);
      setOffline(false);
      setProjectsStatus("ok");
      return true;
    } catch {
      if (!projectLoads.isCurrent(load)) return false;
      setOffline(true);
      setProjects((p) => p ?? []);
      setProjectsStatus("failed");
      return false;
    }
  }, [projectLoads, modes]);

  /**
   * Load the context of the CURRENTLY selected project (read at call time, so a callback from
   * an old project's save refreshes the project on screen, never the old one). Its answer is
   * applied only if it's still the latest load and the project is still selected.
   */
  const loadCtx = useCallback(async (): Promise<boolean> => {
    const ticket = ctxLoads.start();
    if (!ticket.projectId) return (setCtx(null), setCtxLoading(false), true);
    setCtxLoading(true);
    const at = modes.start();
    try {
      const next = await api.project(ticket.projectId);
      if (!ctxLoads.accept(ticket)) return false;
      modes.seen([next.project], at);
      setCtxLoading(false);
      store.ingest(next.tasks);
      setCtx(next);
      setCtxFailed(null);
      return true;
    } catch (e) {
      if (!ctxLoads.accept(ticket)) return false;
      setCtxLoading(false);
      if (contextFailure(e) === "gone") {
        setCtx(null);
        setCtxFailed(null);
        nav({ p: null, task: null });
        return true;
      }
      // A transient failure (offline, 503): keep the loaded context — and every editor open
      // on it — on screen, and say so with a Retry.
      setCtxFailed(ticket.projectId);
      return false;
    }
  }, [nav, ctxLoads, store, modes]);

  // The cross-project index (Deadlines, Assignments, Search, palette) loads only when needed.
  // Each part is published the moment IT settles: a slow or failed /links never holds back the
  // tasks the Deadlines and Assignments views need.
  const wantIndex = palette || view !== "project";
  // Replacement recovery (reloadReplaced) owns the /projects load while it runs: an index
  // round's own load would supersede it, and recovery would never settle.
  const recovering = useRef(false);
  const wantIndexRef = useRef(wantIndex);
  wantIndexRef.current = wantIndex;
  useEffect(() => {
    if (!wantIndex) return;
    const round = ++indexRound.current;
    setIndex((prev) => startRound(prev, round));
    // Projects are part of what Search and the palette search: refresh them with the rest, so
    // one created meanwhile (by an agent's CLI, another tab) shows up, and a failed load recovers.
    if (!recovering.current) void loadProjects();
    const loads: Record<IndexPart, () => Promise<unknown[]>> = { tasks: api.tasks, notes: api.notes, decisions: api.decisions, links: api.links };
    for (const part of Object.keys(loads) as IndexPart[]) {
      loads[part]().then(
        (value) => {
          if (part === "tasks") store.ingest(value as Task[]);
          setIndex((prev) => settlePart(prev, round, part, { ok: true, value }));
        },
        () => setIndex((prev) => settlePart(prev, round, part, { ok: false })),
      );
    }
  }, [wantIndex, indexRev, store, loadProjects]);
  const retryIndex = useCallback(() => setIndexRev((r) => r + 1), []);
  // Entering another cross-project view (Deadlines → Search, opening ⌘K over Assignments…)
  // reloads the index too, not only the first one: agents change things in between.
  // Back to the project view on the SAME project (sidebar click, Esc from Search): reload its
  // context — tasks and links may have been added or deleted meanwhile. (Another project loads
  // through the selection effect.)
  const lastEntry = useRef({ view, palette, p: selectedId });
  useEffect(() => {
    const prev = lastEntry.current;
    lastEntry.current = { view, palette, p: selectedId };
    if (reentersIndex(prev, { view, palette })) setIndexRev((r) => r + 1);
    if (returnsToProject(prev, { view, p: selectedId })) void loadCtx();
  }, [view, palette, selectedId, loadCtx]);

  const refresh = useCallback(() => {
    if (!wantIndexRef.current) loadProjects(); // otherwise the index round below loads them
    loadCtx();
    setIndexRev((r) => r + 1);
  }, [loadProjects, loadCtx]);

  // Overview saves live here, per project, so they survive the overview unmounting.
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const overviews = useRef<OverviewSaves | null>(null);
  overviews.current ??= new OverviewSaves(
    async (projectId, description) => {
      const saved = await api.updateProject(projectId, { description });
      refreshRef.current(); // refreshes whatever is selected NOW
      return saved;
    },
    (_id, e) => toastRef.current(`Couldn’t save the overview — ${(e as Error).message}`, "error"),
  );

  useEffect(() => store.subscribe(bump), [store]);
  useEffect(() => overviews.current!.subscribe(bump), []);
  // An import replaced the workspace (here, from the CLI or another tab): its records came back
  // with older timestamps, so start the newest-copy stores over and reload what's on screen.
  // Until the restored workspace's project list and selected project have loaded, what's on
  // screen is the OLD workspace's: say so, and keep writes blocked (client.ts) — even if the
  // reload fails; Retry tries again. The cross-project index is dropped outright (it reloads).
  const [staleData, setStaleData] = useState(false);
  const loadProjectsRef = useRef(loadProjects);
  loadProjectsRef.current = loadProjects;
  const loadCtxRef = useRef(loadCtx);
  loadCtxRef.current = loadCtx;
  const reloadReplaced = useCallback(async () => {
    const gen = workspaceEpoch.generation;
    recovering.current = true;
    setIndexRev((r) => r + 1);
    try {
      const [projectsOk, ctxOk] = await Promise.all([loadProjectsRef.current(), loadCtxRef.current()]);
      if (projectsOk && ctxOk && workspaceEpoch.generation === gen) {
        workspaceEpoch.settle(gen);
        setStaleData(false);
      }
    } finally {
      recovering.current = false;
    }
  }, []);
  useEffect(
    () =>
      workspaceEpoch.subscribe(() => {
        store.reset();
        overviews.current!.reset();
        setIndex(EMPTY_INDEX_STATE); // old rounds' answers no longer match: ignored
        setStaleData(true);
        void reloadReplaced();
        modes.reset();
      }),
    [store, modes, reloadReplaced],
  );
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
        setIndex(EMPTY_INDEX_STATE);
        setProjects(null);
        const here = `${window.location.pathname}${window.location.search}`;
        window.location.replace(`/unlock?next=${encodeURIComponent(here)}`);
      }),
    [],
  );
  useEffect(() => {
    void loadCtx();
  }, [selectedId, loadCtx]);
  useEffect(() => {
    // Auto-select the first project on first load.
    if (!selectedId && projects?.length) nav({ p: projects[0].id });
  }, [projects, selectedId, nav]);
  useEffect(() => {
    const on = () => (setOffline(false), setIndexRev((r) => r + 1), modes.retry());
    // The browser lost its network: only "offline" if the server isn't this machine (a loopback
    // workspace keeps working — real request failures still flag it).
    const off = () => !serverMaybeReachable() && setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, [modes]);

  // ---- optimistic task updates -------------------------------------------------------
  /**
   * Show the change at once (store.begin), persist it, then confirm or drop it. A task's
   * PATCHes go out one at a time, in order. Resolves false (after a toast) if it failed.
   */
  const patchTask = useCallback(
    (task: Task, patch: TaskPatch): Promise<boolean> => {
      // The workspace was replaced and hasn't reloaded: `task` is the OLD workspace's. Refuse
      // before begin() — it would put that copy back into the store, or queue a stale edit.
      if (workspaceEpoch.stale) {
        toast("The workspace was just restored from a backup — wait for it to load, then try again", "error");
        return Promise.resolve(false);
      }
      // Offline: refuse before begin() too — an optimistic change that can't be sent would show
      // as saved, then snap back.
      if (!serverMaybeReachable()) {
        toast(OFFLINE_WRITE_MESSAGE, "error");
        return Promise.resolve(false);
      }
      const seq = store.begin(task, patch);
      const gen = workspaceEpoch.generation;
      return patchQueue.run(task.id, async () => {
        // Still queued when an import replaced the workspace: never send it to the restored task
        // that reuses this id (store.reset already dropped it from the screen). The task panel
        // keeps the user's text in its draft, Save enabled, to apply deliberately.
        if (stalePatch(gen, workspaceEpoch.generation)) {
          toast(`Not saved: the workspace was replaced while “${task.title}” was waiting to save`, "error");
          return false;
        }
        try {
          store.succeed(task.id, seq, await api.updateTask(task.id, patch));
          return true;
        } catch (e) {
          store.fail(task.id, seq);
          toast(`Couldn’t update “${task.title}” — ${(e as Error).message}. Change undone.`, "error");
          return false;
        }
      });
    },
    [toast, store, patchQueue],
  );
  const moveTask = useCallback((t: Task, to: BoardColumn) => void patchTask(t, { status: to }), [patchTask]);

  // ---- derived ------------------------------------------------------------------------
  const indexTasks = index.data.tasks as Task[] | null;
  // storeRev is in the deps on purpose: re-derive whenever the task store changes.
  const allTasks = useMemo(() => (indexTasks ?? []).map(store.view), [indexTasks, store, storeRev]);
  // Membership is reconciled too: a task an agent moved to another project (seen in a newer
  // copy from the index) leaves this list at once, instead of staying actionable here.
  const projectTasks = useMemo(
    () => (ctx ? projectTaskList(ctx.tasks, ctx.project.id, store.view) : []),
    [ctx, store, storeRev],
  );
  const visibleTasks = useMemo(
    () => (board ? filterTasks(projectTasks, { ...filters, status: [], done: true }, today) : filterTasks(projectTasks, filters, today)),
    [projectTasks, filters, board, today],
  );
  const cursor = cursorIndex(visibleTasks, cursorId);
  const owner = useMemo(() => ownerLabel(indexTasks ? allTasks : projectTasks), [indexTasks, allTasks, projectTasks]);
  // The panel edits against the newest SERVER copy (from either list, whichever is newer): its
  // draft never rebases onto an optimistic copy, so a failed save leaves the draft intact.
  const openRaw = ctx?.tasks.find((t) => t.id === openTaskId) ?? indexTasks?.find((t) => t.id === openTaskId);
  const openTaskObj = openRaw ? store.confirmedCopy(openRaw) : null;
  // ?task= names a task that the selected project's freshly loaded context doesn't have (deleted,
  // or a bad link): drop it — the shortcuts are off while a task is "open".
  const taskMissing = missingTask({ openTaskId, found: !!openRaw, ctxProjectId: ctx?.project.id ?? null, selectedId, loading: ctxLoading, failed: !!ctxFailed });
  useEffect(() => {
    if (!taskMissing) return;
    toast("That task no longer exists", "error");
    nav({ task: null });
  }, [taskMissing, toast, nav]);
  const indexSummary = searchSummary(summarize(index), projectsStatus);
  const overdue = useMemo(() => allTasks.filter((t) => !isFinished(t.status) && deadlineBucket(t.deadline, today) === "overdue").length, [allTasks, today]);
  const docs = useMemo<SearchDoc[]>(
    () =>
      buildSearchDocs({
        projects: projects ?? [],
        tasks: indexTasks ? allTasks : undefined,
        notes: (index.data.notes as Note[] | null) ?? undefined,
        decisions: (index.data.decisions as Decision[] | null) ?? undefined,
        links: (index.data.links as ProjectLink[] | null) ?? undefined,
      }),
    [projects, index, indexTasks, allTasks],
  );

  const copyProject = useCallback(async () => {
    if (!ctx) return toast("Open a project first", "error");
    try {
      const md = await api.exportProject(ctx.project.id);
      if (await copyText(md)) toast(`Copied full context · ${md.length.toLocaleString()} chars`);
    } catch (e) {
      toast((e as Error).message, "error");
    }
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
    if (view !== "project") nav({ view: null }); // the box is above both layouts
    setTab("tasks");
    setTimeout(() => newTaskRef.current?.focus(), 60);
  }, [selectedId, view, nav, toast]);

  const goView = useCallback((v: View) => nav({ view: v === "project" ? null : v, task: null }), [nav]);
  const toggleFilters = useCallback(() => {
    if (view === "search") goView("project");
    if (view === "project") setTab("tasks");
    setFiltersOpen((o) => !o);
  }, [view, goView]);

  const pick = useCallback(
    (doc: SearchDoc) => {
      // A result may be newer than the context on screen (an agent added the task or link,
      // changed the overview): a jump within the selected project reloads it, as one to
      // another project does by selecting it.
      const jump = (projectId: string, task: string | null) => {
        if (projectId === selectedRef.current) void loadCtx();
        nav({ view: null, p: projectId, task });
      };
      if (doc.type === "project") {
        setTab("tasks");
        jump(doc.id, null);
      } else if (doc.type === "task") {
        setTab("tasks");
        jump(doc.projectId, doc.id);
      } else if (doc.type === "note" || doc.type === "decision") {
        // Fetch the record itself: the search index or the loaded context may hold an older
        // copy (or none, for a note an agent just created). The section opens THIS copy once
        // its project's context is on screen.
        // A navigation of its own: any later one (another pick, a task opened, a project
        // selected) makes this lookup stand down when it answers.
        const kind = doc.type;
        const gen = navGen.lookup();
        (kind === "note" ? api.note(doc.id) : api.decision(doc.id)).then(
          (item: Note | Decision) => {
            if (!navGen.isCurrent(gen)) return;
            setTabState(kind === "note" ? "notes" : "decisions"); // the jump itself: no bump
            setDeepLink({ kind, item, projectId: item.projectId });
            if (item.projectId === selectedRef.current) void loadCtx();
            nav({ view: null, p: item.projectId, task: null });
          },
          (e: { status?: number; message?: string }) =>
            navGen.isCurrent(gen) &&
            toast(e.status === 404 ? "That item no longer exists" : `Couldn’t open it — ${e.message}`, "error"),
        );
      } else {
        setTab("links");
        jump(doc.projectId, null);
      }
    },
    [nav, loadCtx, toast, navGen],
  );
  const clearDeepLink = useCallback(() => setDeepLink(null), []);
  const userOpenedRecord = useCallback(() => navGen.record(), [navGen]);

  const actions = useMemo<PaletteAction[]>(
    () => [
      { id: "new-task", label: "New task", keywords: "add create todo", hint: "n", run: focusNewTask },
      { id: "new-project", label: "New project", keywords: "add create", hint: "p", run: () => setTimeout(() => newProjectRef.current?.focus(), 30) },
      { id: "go-projects", label: "Go to Projects", keywords: "switch view home", run: () => goView("project") },
      { id: "go-deadlines", label: "Go to Deadlines", keywords: "switch view due overdue today calendar", hint: "g d", run: () => goView("deadlines") },
      { id: "go-recurring", label: "Go to Today / This Week", keywords: "switch view recurring due overdue daily weekly monthly", hint: "g r", run: () => goView("recurring") },
      { id: "go-assignments", label: "Go to Assignments", keywords: "switch view who agents people assignee", hint: "g a", run: () => goView("assignments") },
      { id: "go-search", label: "Search everything", keywords: "switch view find", hint: "g s", run: () => goView("search") },
      {
        id: "toggle-board",
        label: board && view === "project" ? "Switch tasks to List" : "Switch tasks to Board",
        keywords: "switch view kanban columns list",
        hint: "b",
        run: () => (setTab("tasks"), switchMode(board && view === "project" ? "list" : "board")),
      },
      { id: "copy-bundle", label: "Copy project bundle", keywords: "context markdown export clipboard", hint: "c", run: copyProject },
      {
        id: "copy-multi-bundle",
        label: "Copy multi-project bundle…",
        keywords: "context markdown export clipboard several projects all llm download",
        run: () => setBundle(true),
      },
      { id: "export-backup", label: "Export backup", keywords: "download json save", run: exportBackup },
      { id: "backup-restore", label: "Backup & restore…", keywords: "import restore upload json replace workspace", run: () => setBackup(true) },
      { id: "agent-skill", label: "Agent skill (SKILL.md)…", keywords: "corporate alfred intranet ai agent copy download curl markdown", run: () => setSkill(true) },
      { id: "toggle-filter", label: filtersOpen ? "Hide filters" : "Show filters", keywords: "toggle filter status priority assignee due", hint: "f", run: toggleFilters },
      ...(activeFilterCount(filters) ? [{ id: "clear-filters", label: "Clear filters", keywords: "reset filter", run: () => setFilters(filtersFromParams(new URLSearchParams())) }] : []),
      {
        id: "toggle-done",
        label: filters.done ? "Hide completed tasks" : "Show completed tasks",
        keywords: "toggle filter done",
        run: () => setFilters({ ...filters, done: !filters.done }),
      },
      { id: "help", label: "Keyboard shortcuts", keywords: "help keys", hint: "?", run: () => setHelp(true) },
    ],
    [focusNewTask, goView, board, view, switchMode, copyProject, exportBackup, filtersOpen, toggleFilters, filters, setFilters],
  );

  // ---- the recurring item's pane ----------------------------------------------------
  /** The open item, and what opened it (focus goes back there). One pane at a time. */
  const [recurring, setRecurring] = useState<{ id: string; opener: HTMLElement | null } | null>(null);
  const openRecurring = useCallback(
    (id: string, opener: HTMLElement | null) => {
      setRecurring({ id, opener });
      nav({ task: null });
    },
    [nav],
  );
  const closeRecurring = useCallback(() => setRecurring(null), []);
  const recurringId = recurring?.id;
  const closeOpened = useCallback(() => void (recurringId && setRecurring(closePane(recurringId))), [recurringId]);
  useEffect(() => closeRecurring(), [selectedId, view, closeRecurring]);
  useEffect(() => {
    if (openTaskId) closeRecurring();
  }, [openTaskId, closeRecurring]);

  // ---- keyboard -------------------------------------------------------------------
  const chord = useRef(0);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isComposing({ nativeEvent: e, keyCode: e.keyCode })) return; // the IME's key, wherever it was typed
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || skill || palette || bundle || backup || help) return;
      if (e.key === "Escape") {
        setHelp(false);
        if (openTaskId) closeTask();
        setRecurring(null);
        (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      if (isTyping(e.target) || openTaskId || recurring) return;
      // "g" then a letter: go to a view.
      if (Date.now() - chord.current < 900) {
        chord.current = 0;
        const v = ({ p: "project", d: "deadlines", r: "recurring", a: "assignments", s: "search" } as const)[e.key as "p" | "d" | "r" | "a" | "s"];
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
          if (view === "project") (setTab("tasks"), switchMode(board ? "list" : "board"));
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
          if (listMode) (e.preventDefault(), setCursorId(moveCursor(visibleTasks, cursorId, 1)), setCursorMoves((n) => n + 1));
          break;
        case "k":
        case "ArrowUp":
          if (listMode) (e.preventDefault(), setCursorId(moveCursor(visibleTasks, cursorId, -1)), setCursorMoves((n) => n + 1));
          break;
        case "Enter":
          // A focused button, link, checkbox… handles its own Enter: never also open a task.
          if (listMode && !isInteractive(e.target) && visibleTasks[cursor]) openTask(visibleTasks[cursor]);
          break;
        case "x":
          if (listMode && visibleTasks[cursor]) {
            const t = visibleTasks[cursor];
            patchTask(t, { status: toggledStatus(t.status) });
          }
          break;
        default:
          if (view === "project" && /^[1-5]$/.test(e.key)) setTab(TABS[Number(e.key) - 1]);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [projects, selectedId, select, copyProject, tab, visibleTasks, cursor, cursorId, openTaskId, palette, view, board, nav, goView, toggleFilters, focusNewTask, openTask, closeTask, patchTask, ctx, bundle, backup, skill, help, switchMode, recurring]);

  // ---- actions --------------------------------------------------------------------
  async function createProject(name: string, codename?: string): Promise<boolean> {
    try {
      const p = await api.createProject({ name, codename });
      await loadProjects();
      select(p.id);
      toast(`Project “${p.name}” created`);
      return true;
    } catch (e) {
      toast((e as Error).message, "error");
      return false;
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
    setIndex(EMPTY_INDEX_STATE);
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

  // The header counts what the list and board show (server copies + pending changes).
  const statusTally = useMemo(() => statusCounts(projectTasks), [projectTasks]);
  // What the filters and the task panel offer: the values in use, here or in every project.
  const planningOf = (list: Task[]) => ({ categories: distinctValues(list.map((t) => t.category)), agents: distinctValues(list.map((t) => t.agent)) });
  const filterOptions = useMemo(() => planningOf(view === "project" ? projectTasks : allTasks), [view, projectTasks, allTasks]);
  const filterProps = { ...filterOptions, filters, onChange: setFilters, owner, open: filtersOpen, onOpenChange: setFiltersOpen, searchRef: filterRef };
  // The cross-project views filter once per change (summary and list share the pass).
  const deadlineTasks = useMemo(
    () => (view === "deadlines" ? filterTasks(allTasks, { ...filters, due: "all" }, today) : []),
    [view, allTasks, filters, today],
  );
  const assigned = useMemo(
    () => (view === "assignments" ? filterWithFinished(allTasks, { ...filters, who: "all" }, today) : { all: [], matching: [] }),
    [view, allTasks, filters, today],
  );

  return (
    <div className="flex h-dvh overflow-hidden">
      {/* First stop for keyboard users: past the sidebar, straight to the content. */}
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      {/* ---- sidebar ---- */}
      <nav className="flex w-64 shrink-0 flex-col border-r border-line bg-surface/70" aria-label="Workspace">
        <div className="flex items-center gap-2.5 px-4 pb-3 pt-4">
          <BrandMark className="size-6 drop-shadow-[0_0_8px_rgb(34_211_238/0.35)]" />
          <span className="text-[13px] font-semibold tracking-[0.28em] text-ink">F.R.I.D.A.Y.</span>
          <button
            className="btn-ghost ml-auto px-1.5 py-0.5 text-[11px]"
            onClick={() => setBundle(true)}
            title="Copy several projects as one Markdown bundle"
            aria-label="Copy multi-project bundle"
          >
            <Glyph icon={Layers} /> Bundle
          </button>
        </div>

        <div className="px-3 pb-2">
          <button
            onClick={() => setPalette(true)}
            className="flex w-full items-center gap-2 rounded-md border border-line bg-surface-2 px-3 py-1.5 text-left text-[13px] text-muted transition-colors hover:border-line-strong hover:text-ink-2"
          >
            <Glyph icon={Search} /> Jump to…
            <span className="kbd ml-auto">⌘K</span>
          </button>
        </div>

        <ul className="space-y-px px-2 pb-2" aria-label="Views">
          {(
            [
              ["deadlines", "Deadlines", overdue ? <span className="ml-auto font-mono text-[10px] text-danger">{overdue}</span> : null],
              ["recurring", "Today / This Week", null],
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
                <Glyph icon={v === "deadlines" ? CalendarClock : v === "recurring" ? Repeat : v === "assignments" ? Users : Search} className={view === v ? "text-cyan" : "text-muted"} />
                {label}
                {extra}
              </button>
            </li>
          ))}
          <li>
            <button
              onClick={() => setSkill(true)}
              aria-haspopup="dialog"
              title="Step-by-step setup and the skill that teaches an AI on another machine to use this Friday"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
            >
              <Glyph icon={Bot} className="text-muted" />
              Agent skill
            </button>
          </li>
        </ul>

        <div className="label flex items-center gap-2 px-5 pb-1.5 pt-2">
          <Glyph icon={FolderKanban} /> Projects
        </div>
        <form
          className="px-3 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            const v = newProjectRef.current?.value.trim();
            const code = newCodenameRef.current?.value.trim();
            if (!v) return;
            if (code && !isCodename(code)) return toast(`Codename: ${CODENAME_RULE}`, "error");
            void createProject(v, code || undefined).then((ok) => {
              if (!ok) return; // a taken codename, offline…: keep what was typed
              newProjectRef.current!.value = "";
              newCodenameRef.current!.value = "";
            });
          }}
        >
          <input ref={newProjectRef} className="peer field py-1.5 text-[13px]" placeholder="New project…  (p)" aria-label="New project name" />
          {/* Appears once a name is being typed. */}
          <div className="mt-1.5 flex gap-1.5 peer-placeholder-shown:hidden">
            <input ref={newCodenameRef} className="field min-w-0 flex-1 py-1 font-mono text-[12px]" placeholder="codename (auto)" maxLength={MAX_CODENAME} aria-label="Codename (optional)" title={CODENAME_RULE} />
            <button type="submit" className="btn-accent px-2 py-1" aria-label="Create project" title="Create project (↵)">
              <Glyph icon={FolderPlus} />
            </button>
          </div>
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
                  <ProjectStatusIcon status={p.status} />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${p.status === "archived" ? "text-muted" : ""}`}>{p.name}</span>
                    <span className="block truncate font-mono text-[10px] text-muted">{p.codename}</span>
                  </span>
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
              <button className="inline-flex items-center gap-1 hover:text-amber" onClick={lock} title="Lock this browser (sign out)">
                <Glyph icon={Lock} /> lock
              </button>
            )}
            <button className="inline-flex items-center gap-1 hover:text-ink" onClick={() => setBackup(true)} title="Download a backup, or restore one">
              <Glyph icon={DatabaseBackup} /> backup
            </button>
            <button className="hover:text-ink" onClick={() => setHelp(true)}>
              <span className="kbd">?</span> keys
            </button>
          </span>
        </div>
      </nav>

      {/* ---- main ---- */}
      <main id="main" tabIndex={-1} aria-label="Content" className="flex min-w-0 flex-1 flex-col outline-none">
        {offline && <OfflineBanner onRetry={() => void loadProjects()} />}
        {staleData && (
          <div className="px-8 pt-4">
            <ReplacedNotice onRetry={() => void reloadReplaced()} />
          </div>
        )}
        {view !== "project" ? (
          <>
            <header className="border-b border-line px-8 pb-4 pt-6">
              <h1 className="text-2xl font-semibold tracking-tight">{{ deadlines: "Deadlines", recurring: "Today / This Week", assignments: "Assignments", search: "Search", project: "" }[view]}</h1>
              <p className="mt-1 text-xs text-muted">
                {view === "deadlines" && "Every project, by when it’s due. Tick to finish; edit dates inline."}
                {view === "recurring" && "Recurring items in every project: overdue, due, and coming up."}
                {view === "assignments" && "Who’s on what — you, your agents, your people. Reassign inline."}
                {view === "search" && "Tasks, notes, decisions, links and projects — ranked together."}
              </p>
            </header>
            <section className="flex-1 overflow-y-auto px-8 py-6">
              <div className="max-w-4xl space-y-5">
                {indexSummary === "partial" && (indexTasks || view === "search") && <IndexError partial offline={offline} onRetry={retryIndex} />}
                {view === "search" ? (
                  <SearchView
                    // Whatever has loaded is searchable; once the round has settled, at least the projects are.
                    docs={indexSummary !== "loading" || Object.values(index.data).some(Boolean) ? docs : null}
                    q={searchQ}
                    types={searchTypes}
                    onChange={(s, types) => nav({ s: s.trim() ? s : null, types: types.length ? types.join(",") : null })}
                    onPick={pick}
                  />
                ) : view === "recurring" ? (
                  <RecurringDueView projects={projects ?? []} rev={indexRev} onOpenProject={select} onOpen={openRecurring} />
                ) : !indexTasks ? (
                  index.status.tasks === "failed" ? (
                    <IndexError offline={offline} onRetry={retryIndex} />
                  ) : (
                    <Empty>{offline ? "Offline — reconnect to load your workspace." : "Loading…"}</Empty>
                  )
                ) : view === "deadlines" ? (
                  <>
                    <FilterBar {...filterProps} deadlines={false} summary={summary(deadlineTasks.length, allTasks.length)} />
                    <DeadlinesView tasks={deadlineTasks} projects={projects ?? []} owner={owner} onPatch={patchTask} onOpen={openTask} />
                  </>
                ) : (
                  <>
                    <FilterBar {...filterProps} assignees={false} summary={summary(assigned.matching.length, allTasks.length)} />
                    <AssignmentsView
                      tasks={assigned.all}
                      {...assignmentsDisplay(filters)}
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
            ) : selectedId && ctxFailed === selectedId ? (
              <LoadError message={offline ? "Offline — reconnect to load this project." : "Couldn’t load this project."} onRetry={loadCtx} />
            ) : (
              <Empty>{projects === null || selectedId ? "Loading…" : offline ? "Offline — reconnect to load your workspace." : "Select a project."}</Empty>
            )}
          </div>
        ) : (
          <>
            <header className="border-b border-line px-8 pb-0 pt-6">
              {ctxFailed === ctx.project.id && (
                <div className="mb-3">
                  <LoadError message="Couldn’t refresh this project — showing what was loaded. Your open edits are kept." onRetry={loadCtx} />
                </div>
              )}
              <div className="flex items-start gap-4">
                <div className="min-w-0 flex-1">
                  {/* The visible name is an editable field: screen readers still get a heading. */}
                  <h1 className="sr-only">{ctx.project.name}</h1>
                  <input
                    key={`name-${ctx.project.id}-${ctx.project.updatedAt}`}
                    defaultValue={ctx.project.name}
                    onBlur={(e) => e.target.value.trim() && e.target.value !== ctx.project.name && patchProject({ name: e.target.value.trim() })}
                    onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                    className="w-full bg-transparent text-2xl font-semibold tracking-tight outline-none"
                    aria-label="Project name"
                  />
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    <input
                      key={`codename-${ctx.project.id}-${ctx.project.updatedAt}`}
                      defaultValue={ctx.project.codename}
                      size={Math.max(8, ctx.project.codename.length)}
                      maxLength={MAX_CODENAME}
                      onBlur={(e) => {
                        const el = e.currentTarget;
                        const v = el.value.trim();
                        if (v === ctx.project.codename) return;
                        if (!isCodename(v)) {
                          toast(`Codename: ${CODENAME_RULE}`, "error");
                          el.value = ctx.project.codename;
                          return;
                        }
                        void patchProject({ codename: v }).then((ok) => !ok && (el.value = ctx.project.codename));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                        if (e.key === "Escape") e.currentTarget.value = ctx.project.codename;
                      }}
                      className="max-w-full rounded border border-line bg-surface-2 px-1.5 py-px font-mono text-cyan/90 outline-none focus:border-cyan/60"
                      aria-label="Project codename"
                      title="Codename: how agents and the CLI refer to this project"
                    />
                    <span className="font-mono">{ctx.project.id}</span>
                    <span>·</span>
                    <span>
                      {TASK_STATUS_INFO.map(({ id, label, tone }, i) => (
                        <span key={id}>
                          {i > 0 && " · "}
                          <span className={statusTally[id] ? tone : ""}>{statusTally[id]}</span> {label.toLowerCase()}
                        </span>
                      ))}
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
                  <Glyph icon={Copy} /> Copy context <span className="kbd border-cyan/30 text-cyan/80">c</span>
                </button>
                <a className="btn" href={`/api/v1/projects/${ctx.project.id}/export?download`} title="Download .md">
                  <Glyph icon={Download} /> .md
                </a>
              </div>

              <ProjectDescription
                key={`desc-${ctx.project.id}`}
                shown={overviews.current!.shown(ctx.project)}
                failed={overviews.current!.failedDraft(ctx.project.id)}
                onSave={(description, change) => void overviews.current!.push(ctx.project, description, change)}
                onToggle={(description) => void overviews.current!.push(ctx.project, description, "toggle")}
                onRetry={() => void overviews.current!.retry(ctx.project)}
                onDiscard={() => overviews.current!.discard(ctx.project.id)}
              />

              <div className="mt-4 flex gap-1" role="tablist">
                {TABS.map((t, i) => {
                  const n = { tasks: ctx.tasks.length, notes: ctx.notes.length, decisions: ctx.decisions.length, links: ctx.links.incoming.length + ctx.links.outgoing.length, files: ctx.attachments.length }[t];
                  return (
                    <button
                      key={t}
                      role="tab"
                      aria-selected={tab === t}
                      onClick={() => setTab(t)}
                      className={`relative inline-flex items-center gap-1.5 px-3 pb-2.5 pt-1 text-[13px] capitalize transition-colors ${tab === t ? "text-ink" : "text-muted hover:text-ink-2"}`}
                    >
                      <Glyph icon={TAB_ICON[t]} /> {t} <span className="font-mono text-[10px] text-muted">{n || ""}</span>
                      <span className="sr-only"> (key {i + 1})</span>
                      {tab === t && <span className="absolute inset-x-2 -bottom-px h-px bg-cyan shadow-[0_0_8px_rgb(34_211_238/0.8)]" />}
                    </button>
                  );
                })}
              </div>
            </header>

            <section className="flex-1 overflow-y-auto px-8 py-6">
              <div className={board && tab === "tasks" ? "max-w-[110rem]" : "max-w-4xl"}>
                {tab === "tasks" && (
                  <div className="space-y-3">
                    <div className="flex gap-2">
                      <form
                        className="flex flex-1 gap-2"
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
                        <button type="submit" className="btn-accent shrink-0">
                          <Glyph icon={Plus} /> New task
                        </button>
                      </form>
                      <div className="flex rounded-md border border-line p-0.5 text-[12px]" role="tablist" aria-label="Task layout">
                        {(["list", "board"] as const).map((m) => (
                          <button
                            key={m}
                            role="tab"
                            aria-selected={(m === "board") === board}
                            onClick={() => switchMode(m)}
                            className={`inline-flex items-center gap-1.5 rounded px-2.5 capitalize transition-colors ${(m === "board") === board ? "bg-surface-3 text-ink" : "text-muted hover:text-ink-2"}`}
                            title={`${m} (b)`}
                          >
                            <Glyph icon={m === "board" ? SquareKanban : ListChecks} /> {m}
                          </button>
                        ))}
                      </div>
                    </div>
                    <FilterBar {...filterProps} statuses={!board} summary={activeFilterCount(filters) ? summary(visibleTasks.length, projectTasks.length) : undefined} />
                    {board ? (
                      <>
                        <p className="text-xs text-muted">
                          Drag cards between columns · or focus a card: <span className="kbd">←→↑↓</span> move · <span className="kbd">⇧←/→</span> or{" "}
                          <span className="kbd">1–6</span> change status · <span className="kbd">↵</span> open
                        </p>
                        <div className="flex min-w-0 flex-col gap-3 xl:flex-row">
                          <div className="min-w-0 flex-1">
                            {projectTasks.length ? <Board tasks={visibleTasks} onMove={moveTask} onOpen={openTask} /> : <Empty icon={ListChecks}>No tasks yet. Add one above.</Empty>}
                          </div>
                          <RecurringLane key={ctx.project.id} projectId={ctx.project.id} items={ctx.recurring} onChanged={refresh} onOpen={openRecurring} />
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="flex items-center justify-between text-xs text-muted">
                          <span>
                            <span className="kbd">j</span>/<span className="kbd">k</span> move · <span className="kbd">↵</span> open · <span className="kbd">x</span> toggle completed ·{" "}
                            <span className="kbd">/</span> filter
                          </span>
                          {!filters.status.length && (
                            <label className="flex cursor-pointer items-center gap-1.5">
                              <input type="checkbox" checked={filters.done} onChange={(e) => setFilters({ ...filters, done: e.target.checked })} className="accent-cyan-400" />
                              show completed
                            </label>
                          )}
                        </div>
                        {!visibleTasks.length && (
                          <Empty icon={ListChecks}>{activeFilterCount(filters) ? "No tasks match these filters." : "No open tasks. Add one above — or let an agent do it via the CLI."}</Empty>
                        )}
                        <ul className="space-y-1.5">
                          {visibleTasks.map((t, i) => (
                            <TaskRow key={t.id} task={t} active={i === cursor} focusKey={i === cursor ? cursorMoves : 0} onOpen={() => (setCursorId(t.id), openTask(t))} onToggle={() => patchTask(t, { status: toggledStatus(t.status) })} />
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}
                {tab === "notes" && <NotesSection ctx={ctx} refresh={refresh} deepLink={deepLink} onOpened={clearDeepLink} onUserOpen={userOpenedRecord} />}
                {tab === "decisions" && <DecisionsSection ctx={ctx} refresh={refresh} deepLink={deepLink} onOpened={clearDeepLink} onUserOpen={userOpenedRecord} />}
                {tab === "links" && <LinksSection ctx={ctx} refresh={refresh} projects={projects ?? []} onOpen={select} />}
                {tab === "files" && <FilesSection ctx={ctx} refresh={refresh} />}
              </div>
            </section>
          </>
        )}
      </main>

      {recurring && !openTaskObj && <RecurringPanel key={recurring.id} id={recurring.id} opener={recurring.opener} projects={projects ?? []} onClose={closeOpened} onChanged={refresh} />}
      {openTaskObj && (
        <TaskPanel
          shownStatus={store.view(openTaskObj).status}
          key={openTaskObj.id}
          task={openTaskObj}
          attachments={ctx && ctx.project.id === openTaskObj.projectId ? ctx.attachments.filter((a) => a.taskId === openTaskObj.id) : null}
          {...planningOf((ctx?.project.id === openTaskObj.projectId ? projectTasks : allTasks).filter((t) => t.projectId === openTaskObj.projectId))}
          onClose={closeTask}
          onChanged={refresh}
          onPatch={(patch) => patchTask(openTaskObj, patch)}
        />
      )}

      {palette && (
        <CommandPalette
          onClose={() => setPalette(false)}
          docs={docs}
          index={indexSummary}
          onRetry={retryIndex}
          actions={actions}
          onPick={pick}
          onSeeAll={(s) => nav(seeAllResults(s))}
        />
      )}
      {help && <HelpOverlay onClose={() => setHelp(false)} />}
      {backup && <BackupDialog onClose={() => setBackup(false)} onRestored={() => void loadProjects()} />}
      {skill && <SkillDialog onClose={() => setSkill(false)} />}
      {bundle && <BundleDialog projects={projects ?? []} initial={selectedId ? [selectedId] : []} onClose={() => setBundle(false)} />}
    </div>
  );
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex items-center gap-3 rounded-lg border border-amber/30 bg-amber/5 px-4 py-2.5 text-[13px] text-ink-2">
      <span className="size-1.5 rounded-full bg-amber" />
      {message}
      <button className="btn ml-auto py-0.5 text-[12px]" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

/** The workspace was restored while open: the data shown is old until it reloads. */
function ReplacedNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="status" className="flex items-center gap-3 rounded-lg border border-amber/30 bg-amber/5 px-4 py-2.5 text-[13px] text-amber">
      <span className="flex-1">This workspace was just restored from a backup. Loading its current data — changes are paused until then.</span>
      <button className="btn py-1 text-[12px]" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

/** Offline: what's on screen is what was loaded; nothing can be saved until the server answers. */
function OfflineBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-3 border-b border-amber/30 bg-amber/10 px-8 py-2 text-[13px] text-amber">
      <span aria-hidden className="size-1.5 rounded-full bg-amber" />
      <span>
        <strong className="font-medium">Offline</strong> — showing what was last loaded. Changes are paused until this device reaches the
        Friday server again.
      </span>
      <button className="btn-ghost ml-auto text-xs text-amber" onClick={onRetry}>
        Retry
      </button>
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
        <BrandMark detailed className="size-9 drop-shadow-[0_0_12px_rgb(34_211_238/0.3)]" />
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
          <Glyph icon={FolderPlus} /> Create first project <span className="kbd border-cyan/30 text-cyan/80">p</span>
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
          <Glyph icon={Sparkles} /> {busy ? "Loading…" : "Load sample workspace"}
        </button>
      </div>
    </div>
  );
}

function TaskRow({ task, active, focusKey, onOpen, onToggle }: { task: Task; active: boolean; focusKey: number; onOpen: () => void; onToggle: () => void }) {
  const ref = useRef<HTMLLIElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  // The cursor moved here by keyboard (focusKey > 0, new on each move): focus follows it.
  useEffect(() => {
    if (active && focusKey > 0) openRef.current?.focus({ preventScroll: true });
  }, [active, focusKey]);
  const dl = deadlineInfo(task.deadline);
  const finished = isFinished(task.status);
  return (
    <li
      ref={ref}
      className={`flex min-w-0 items-center gap-3 overflow-hidden rounded-lg border px-4 py-2.5 transition-colors ${
        active ? "border-cyan/40 bg-surface-2" : "border-line bg-surface/60 hover:border-line-strong"
      }`}
    >
      <button
        className="grid size-4 shrink-0 place-items-center rounded-full"
        onClick={onToggle}
        aria-label={finished ? `Reopen “${task.title}”` : `Mark “${task.title}” completed`}
        title={`${TASK_STATUS_LABEL[task.status]} — click to ${finished ? "reopen" : "complete"}`}
      >
        <TaskStatusIcon status={task.status} md />
      </button>
      <button ref={openRef} onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span title={task.title} className={`line-clamp-2 min-w-0 break-words [overflow-wrap:anywhere] flex-1 text-sm ${finished ? "text-muted line-through" : ""}`}>{task.title}</span>
        <StatusWord status={task.status} />
        <TaskProgress task={task} className="w-20 shrink-0" />
        <span className="flex min-w-0 max-w-[45%] shrink-0 items-center gap-3 overflow-hidden">
          <TicketChips tickets={task.tickets} max={2} />
          <Assignees assignees={task.assignees} />
        </span>
        {dl && !finished && <span className={`shrink-0 font-mono text-[11px] ${dl.tone}`}>{dl.text}</span>}
        <span className="shrink-0">
          <PriorityBadge priority={task.priority} />
        </span>
      </button>
    </li>
  );
}

/**
 * The overview. `shown` and the saves live at the workspace level (OverviewSaves), so they
 * survive this component unmounting. The editor's draft is the user's alone: it starts from
 * what's shown when Edit is opened and nothing (a refresh, a finished save) replaces it.
 */
function ProjectDescription({
  shown,
  failed,
  onSave,
  onToggle,
  onRetry,
  onDiscard,
}: {
  shown: string;
  /** The user's text from a save that failed (kept so it is never lost), or null. */
  failed: string | null;
  /** The editor's text, and whether it was typed ("edit") or only preview-ticked ("toggle"). */
  onSave: (v: string, change: OverviewChange) => void;
  /** A checkbox ticked in the rendered overview. */
  onToggle: (v: string) => void;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  // The editor's draft remembers what it opened from and whether the user typed (draft.ts): a
  // newer overview arriving while it's open replaces an untouched draft, and leaving an
  // untouched editor saves nothing — it can never revert someone else's newer text.
  const [editing, setEditing] = useState(false);
  // Editing the failed text: it stays kept (cancel loses nothing) until this editor saves.
  const [restoring, setRestoring] = useState(false);
  const [d, dispatch] = useReducer(draftReducer<{ text: string }>, { text: shown }, openDraft);
  useEffect(() => {
    if (editing) dispatch({ t: "rebase", incoming: { text: shown } });
  }, [shown, editing]);
  const value = d.value.text;
  // Whether the user typed, vs only ticked checkboxes in the editor's preview (editorChange).
  const typed = useRef(false);
  const setValue = (text: string) => {
    typed.current = true;
    dispatch({ t: "edit", patch: { text } });
  };
  const tickInPreview = (text: string) => dispatch({ t: "edit", patch: { text } });
  const open = (restore?: string) => {
    typed.current = false;
    closing.current = false;
    dispatch({ t: "open", base: { text: shown } });
    if (restore !== undefined) dispatch({ t: "edit", patch: { text: restore } });
    setRestoring(restore !== undefined);
    setEditing(true);
  };
  const toggle = onToggle;
  const commit = () => {
    closing.current = true;
    const text = overviewToSend(d, restoring);
    setEditing(false);
    if (restoring) onDiscard();
    if (text !== undefined) onSave(text, editorChange(typed.current, restoring));
  };
  // Closing (cancel or save) is decided: a blur as the editor unmounts must not commit again.
  const closing = useRef(false);
  const cancel = () => {
    closing.current = true;
    setEditing(false);
  };
  // The whole editor, not just its textarea: Escape / ⌘S from the Split/Preview buttons or a
  // preview checkbox must cancel or save too (focus there, the textarea never sees the key).
  const onEditorKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") (e.stopPropagation(), e.preventDefault(), cancel());
    else if ((e.metaKey || e.ctrlKey) && (e.key === "Enter" || e.key === "s")) (e.preventDefault(), commit());
  };
  if (editing) {
    return (
      <div
        className="mt-3 space-y-2"
        // Save when focus leaves the editor entirely (toolbar and mode buttons stay inside).
        onBlur={(e) => !closing.current && !e.currentTarget.contains(e.relatedTarget as Node | null) && commit()}
        onKeyDown={onEditorKey}
      >
        <MarkdownEditor
          autoFocus
          label="Overview"
          minHeight="min-h-28"
          value={value}
          onChange={setValue}
          onToggleTask={tickInPreview}
          placeholder="Project overview (Markdown) — goals, constraints, where things live…"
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
      {failed !== null && (
        <div role="alert" className="mb-2 flex items-center gap-2 rounded-md border border-amber/30 bg-amber/5 px-3 py-1.5 text-[12px] text-ink-2">
          Your overview changes couldn’t be saved.
          <button className="btn ml-auto py-0.5 text-[11px]" onClick={onRetry}>
            Retry
          </button>
          <button className="btn py-0.5 text-[11px]" onClick={() => open(failed)}>
            Edit
          </button>
          <button className="btn-ghost py-0.5 text-[11px]" onClick={onDiscard}>
            Discard
          </button>
        </div>
      )}
      {shown ? (
        <div className="max-h-28 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]">
          <MarkdownView source={shown} className="text-[13px]" onToggleTask={toggle} />
        </div>
      ) : (
        <button onClick={() => open()} className="text-sm text-muted hover:text-ink">
          + Add an overview…
        </button>
      )}
      {shown && (
        <button onClick={() => open()} className="btn-ghost absolute right-0 top-0 py-0.5 text-[11px] opacity-0 group-hover:opacity-100 focus:opacity-100">
          Edit
        </button>
      )}
    </div>
  );
}

function HelpOverlay({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  // Before the focus effect (and a layout effect besides): giving focus back never races the trap.
  useFocusTrap(dialog, onClose);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    return () => back?.focus?.();
  }, []);
  const rows: [string, string][] = [
    ["⌘K", "Command palette"],
    ["p", "New project"],
    ["n", "New task"],
    ["[ / ]", "Previous / next project"],
    ["1–5", "Switch tab"],
    ["g d / g r / g a / g s", "Deadlines / Today / Assignments / Search"],
    ["/", "Filter tasks"],
    ["f", "Show / hide filters"],
    ["b", "Board / list"],
    ["j / k", "Move through tasks"],
    ["↵", "Open task"],
    ["x", "Toggle task completed"],
    ["⇧← / ⇧→ / 1–6", "Move card (board)"],
    ["c", "Copy full project context"],
    ["⌘K → bundle", "Copy several projects as one bundle"],
    ["⌘B ⌘I ⌘E", "Bold / italic / code (editor)"],
    ["⌘S", "Save (in editors)"],
    ["Esc", "Close / blur"],
  ];
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-obsidian/70 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        ref={dialog}
        tabIndex={-1}
        className="w-96 rounded-xl border border-line bg-surface p-5 shadow-2xl outline-none"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation(); // never reaches the workspace (which would also close the task panel)
          if (e.key === "Escape") onClose();
        }}
      >
        <div className="mb-3 flex items-center">
          <h2 id="help-title" className="label">
            Keyboard
          </h2>
          <button ref={closeBtn} className="btn-ghost ml-auto text-xs" onClick={onClose} aria-label="Close keyboard shortcuts (Esc)">
            ✕
          </button>
        </div>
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
