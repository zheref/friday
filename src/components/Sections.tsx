"use client";

import { Copy, FilePlus2, Link2, Scale, StickyNote, Trash2, Unlink, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { api, copyText, workspaceEpoch } from "@/lib/client";
import {
  DECISION_STATUSES,
  type Decision,
  LINK_KINDS,
  type LinkKind,
  type Note,
  type Project,
  type ProjectContext,
} from "@/lib/storage/types";

import { Generation } from "@/lib/client-store";
import { type DraftAction, DraftSaver, draftReducer, newer, nextCopy, openDraft, type SaveOutcome } from "@/lib/draft";
import { linkLabel, linkProblem, LINK_VERB } from "@/lib/links";
import { decisionToMarkdown, noteToMarkdown } from "@/lib/markdown";
import { DECISION_SORTS, type DecisionSort, filterDecisions, filterNotes, NOTE_SORTS, type NoteSort, SORT_LABEL } from "@/lib/records";
import { type DeepLink, resolveDeepLink } from "@/lib/workspace-state";

import { AttachmentList, DropOverlay, UploadQueue, uploadHint, useFileDrop, usePasteFiles, useUploader } from "./Attachments";
import { Glyph, ProjectStatusIcon } from "./icons";
import { MarkdownEditor } from "./Markdown";
import { Empty, useToast } from "./ui";

type SectionProps = { ctx: ProjectContext; refresh: () => void };
/**
 * A jump from the palette or search. Acted on only once the target's OWN project context is
 * loaded (resolveDeepLink); then the item opens (or is confirmed missing) and is acknowledged.
 */
type DeepLinkProps = {
  deepLink?: DeepLink | null;
  onOpened?: () => void;
  /** The user opened a record (or a new one) here themselves: a navigation (Navigator.record). */
  onUserOpen?: () => void;
};

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");

/** Copy one record as Markdown, with a toast either way. */
function useCopyMarkdown() {
  const toast = useToast();
  return useCallback(
    async (md: string, what: string) => {
      if (await copyText(md)) toast(`${what} copied as Markdown`);
      else toast("Couldn’t copy — the clipboard isn’t available here", "error");
    },
    [toast],
  );
}

/** Filter box + sort menu above a record list (Escape clears the filter). */
function ListTools<S extends string>({
  what,
  query,
  onQuery,
  sort,
  sorts,
  onSort,
  children,
}: {
  what: string;
  query: string;
  onQuery: (q: string) => void;
  sort: S;
  sorts: readonly S[];
  onSort: (s: S) => void;
  children?: React.ReactNode;
}) {
  return (
    <>
      <input
        type="search"
        className="field w-48 flex-1 py-1.5 text-[13px]"
        placeholder={`Filter ${what}…`}
        aria-label={`Filter ${what}`}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && query) {
            e.stopPropagation();
            onQuery("");
          }
        }}
      />
      {children}
      <select className="field w-44 py-1.5 text-[13px]" aria-label={`Sort ${what}`} value={sort} onChange={(e) => onSort(e.target.value as S)}>
        {sorts.map((x) => (
          <option key={x} value={x}>
            {SORT_LABEL[x as keyof typeof SORT_LABEL]}
          </option>
        ))}
      </select>
    </>
  );
}

/**
 * An open editor for one record of a project's list (a note, a decision). It opens the NEWER of
 * the copy it was given (e.g. freshly fetched by a search jump) and the list's copy; while open,
 * a newer copy arriving in the list updates every field the user hasn't touched; Save sends only
 * touched fields. So an agent's change is neither hidden from the editor nor reverted by it.
 */
function useRecordEditor<R extends { id: string; updatedAt: string }, F extends object>(
  list: readonly R[],
  toForm: (r: R) => F,
  empty: F,
  api: { create: (form: F) => Promise<R>; update: (id: string, patch: Partial<F>) => Promise<R> },
) {
  const [open, setOpen] = useState<{ record: R | null } | null>(null); // record null = new
  const [draft, dispatchState] = useReducer(draftReducer<F>, empty, openDraft);
  // The draft as of the latest action, not the latest render: an async save reads it right
  // after applying its result (DraftSaver). The reducer is pure, so React computes the same.
  const latest = useRef(draft);
  const dispatch = useCallback(
    (a: DraftAction<F>) => {
      latest.current = draftReducer(latest.current, a);
      dispatchState(a);
    },
    [dispatchState],
  );
  const toFormRef = useRef(toForm);
  toFormRef.current = toForm;
  const apiRef = useRef(api);
  apiRef.current = api;
  // Unmounted (switched tab): an old editor's queued saves must not overwrite newer ones.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Each opening (and closing) is a new editor session; async completions carry theirs.
  const sessions = useRef(new Generation()).current;
  const [session, setSession] = useState(0);
  const saver = useRef<{ s: number; v: DraftSaver<F> } | null>(null);

  const start = useCallback(
    (r: R | "new") => {
      const record = r === "new" ? null : newer(r, list.find((x) => x.id === r.id));
      setSession(sessions.next());
      setOpen({ record });
      dispatch({ t: "open", base: record ? toFormRef.current(record) : empty });
    },
    [list, empty, sessions, dispatch],
  );
  // An import replaced the workspace: the list on screen then is still the old workspace's, and
  // the next one loaded is the restored one — accepted though its timestamps are older.
  const [generation, setGeneration] = useState(workspaceEpoch.generation);
  useEffect(() => workspaceEpoch.subscribe(() => setGeneration(workspaceEpoch.generation)), []);
  const seenGeneration = useRef(generation);
  const listAtReplace = useRef<readonly R[] | null>(null);
  useEffect(() => {
    if (generation !== seenGeneration.current) {
      seenGeneration.current = generation;
      listAtReplace.current = list;
    }
    const replacedSince = listAtReplace.current !== null && list !== listAtReplace.current;
    if (replacedSince) listAtReplace.current = null;
    const cur = open?.record;
    if (!cur) return;
    const next = nextCopy(cur, list.find((x) => x.id === cur.id), replacedSince);
    if (next) {
      setOpen({ record: next });
      dispatch({ t: "rebase", incoming: toFormRef.current(next) }); // edited fields keep the user's text
    }
  }, [list, open, dispatch, generation]);

  return {
    open,
    draft,
    form: draft.value,
    start,
    session,
    close: () => (sessions.next(), setOpen(null)),
    /** Close only if session `s` is still the open editor (not one opened since). */
    closeIf: (s: number) => {
      if (!sessions.isCurrent(s)) return;
      sessions.next();
      setOpen(null);
    },
    edit: (patch: Partial<F>) => dispatch({ t: "edit", patch }),
    /**
     * Save what the editor holds now (DraftSaver: snapshots, queued in order, a new record's
     * queued saves PATCH the id its POST returned). One saver per editor session.
     */
    save: (): Promise<SaveOutcome> => {
      if (saver.current?.s !== session) {
        const s = session;
        const alive = () => mounted.current && sessions.isCurrent(s);
        saver.current = {
          s,
          v: new DraftSaver<F>(
            {
              draft: () => latest.current,
              create: async (form) => {
                const r = await apiRef.current.create(form);
                if (alive()) setOpen({ record: r }); // the editor now edits the created record
                return { id: r.id, saved: toFormRef.current(r) };
              },
              update: async (id, patch) => toFormRef.current(await apiRef.current.update(id, patch)),
              applied: (saved, sent) => {
                dispatch({ t: "rebase", incoming: saved });
                dispatch({ t: "confirm", sent });
              },
              alive,
            },
            open?.record?.id ?? null,
          ),
        };
      }
      return saver.current.v.save();
    },
  };
}

// ---- Notes ------------------------------------------------------------------

export function NotesSection({ ctx, refresh, deepLink, onOpened, onUserOpen }: SectionProps & DeepLinkProps) {
  const toast = useToast();
  const projectId = ctx.project.id;
  const ed = useRecordEditor(ctx.notes, noteForm, EMPTY_NOTE, {
    create: (f) => api.createNote({ projectId, ...f }),
    update: (id, patch) => api.updateNote(id, patch),
  });
  const { open, start } = ed;
  // A pending palette lookup must not then replace the editor the user opened (Navigator).
  const userStart = (r: Note | "new") => (onUserOpen?.(), start(r));
  const { title, body } = ed.form;
  const copy = useCopyMarkdown();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<NoteSort>("updated");
  const shown = useMemo(() => filterNotes(ctx.notes, query, sort), [ctx.notes, query, sort]);

  useEffect(() => {
    const n = resolveDeepLink<Note>(deepLink ?? null, ctx.project.id, "note");
    if (!n) return;
    start(n);
    onOpened?.();
  }, [deepLink, ctx.project.id, onOpened, start]);

  async function save() {
    if (!title.trim()) return toast("Title required", "error");
    const s = ed.session;
    try {
      // New or existing, first save or queued behind one in flight (DraftSaver).
      const r = await ed.save();
      if (r === "done") ed.closeIf(s); // never the editor opened since (e.g. note B via the palette)
      if (r !== "queued") refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function remove(n: Note) {
    if (!window.confirm(`Delete note “${n.title}”? This can’t be undone.`)) return;
    const s = ed.session;
    try {
      await api.deleteNote(n.id);
      toast("Note deleted");
      ed.closeIf(s);
      refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  if (open) {
    return (
      <div className="space-y-3" onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "s" && (e.preventDefault(), save())}>
        <input autoFocus className="field text-base font-medium" placeholder="Note title" value={title} onChange={(e) => ed.edit({ title: e.target.value })} />
        <MarkdownEditor value={body} onChange={(v) => ed.edit({ body: v })} placeholder="Markdown — headings, lists, - [ ] checklists, tables, code…" minHeight="min-h-80" />
        <div className="flex gap-2">
          <button className="btn-accent" onClick={save}>
            Save note
          </button>
          <button className="btn" onClick={ed.close}>
            Cancel
          </button>
          <button
            className="btn-ghost ml-auto"
            disabled={!title.trim()}
            onClick={() => copy(noteToMarkdown({ ...(open.record ?? { id: "(unsaved)", projectId, createdAt: "", updatedAt: "" }), title, body } as Note, ctx.project), "Note")}
            title="Copy this note as Markdown (as edited)"
          >
            <Glyph icon={Copy} /> Copy Markdown
          </button>
          {open.record && (
            <button className="btn-ghost text-danger/80" onClick={() => remove(open.record!)}>
              <Glyph icon={Trash2} /> Delete
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn" onClick={() => userStart("new")}>
          <Glyph icon={FilePlus2} /> New note
        </button>
        {ctx.notes.length > 1 && <ListTools what="notes" query={query} onQuery={setQuery} sort={sort} sorts={NOTE_SORTS} onSort={setSort} />}
      </div>
      {!ctx.notes.length && <Empty icon={StickyNote}>Notes hold the project’s working memory — research, meeting notes, scratch.</Empty>}
      {query && (
        <p className="text-xs text-muted" aria-live="polite">
          {shown.length} of {ctx.notes.length} notes
        </p>
      )}
      {shown.map((n) => (
        <div key={n.id} className="flex min-w-0 items-start overflow-hidden rounded-lg border border-line bg-surface/60 transition-colors hover:border-line-strong">
          <button onClick={() => userStart(n)} className="min-w-0 flex-1 px-4 py-3 text-left">
            <div className="flex min-w-0 items-baseline justify-between gap-3">
              <span title={n.title} className="line-clamp-2 min-w-0 break-words [overflow-wrap:anywhere] font-medium">{n.title}</span>
              <span className="shrink-0 font-mono text-[11px] text-muted">{day(sort === "created" ? n.createdAt : n.updatedAt)}</span>
            </div>
            {n.body && <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere] text-muted">{n.body}</p>}
          </button>
          <button className="btn-ghost m-2 shrink-0 text-xs" onClick={() => copy(noteToMarkdown(n, ctx.project), "Note")} aria-label={`Copy note “${n.title}” as Markdown`} title="Copy as Markdown">
            <Glyph icon={Copy} /> Copy
          </button>
        </div>
      ))}
    </div>
  );
}

// ---- Decisions --------------------------------------------------------------

const EMPTY_NOTE = { title: "", body: "" };
const noteForm = (n: Note) => ({ title: n.title, body: n.body });

const EMPTY_DECISION = { title: "", status: "accepted" as Decision["status"], context: "", decision: "", consequences: "" };
const decisionForm = (d: Decision) => ({ title: d.title, status: d.status, context: d.context, decision: d.decision, consequences: d.consequences });

export function DecisionsSection({ ctx, refresh, deepLink, onOpened, onUserOpen }: SectionProps & DeepLinkProps) {
  const toast = useToast();
  const projectId = ctx.project.id;
  const ed = useRecordEditor(ctx.decisions, decisionForm, EMPTY_DECISION, {
    create: (f) => api.createDecision({ projectId, ...f }),
    update: (id, patch) => api.updateDecision(id, patch),
  });
  const { open, start, form } = ed;
  const userStart = (r: Decision | "new") => (onUserOpen?.(), start(r));
  const copy = useCopyMarkdown();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<DecisionSort>("decided");
  const [status, setStatus] = useState<Decision["status"] | "all">("all");
  const shown = useMemo(() => filterDecisions(ctx.decisions, query, sort, status), [ctx.decisions, query, sort, status]);

  useEffect(() => {
    const d = resolveDeepLink<Decision>(deepLink ?? null, ctx.project.id, "decision");
    if (!d) return;
    start(d);
    onOpened?.();
  }, [deepLink, ctx.project.id, onOpened, start]);

  async function save() {
    if (!form.title.trim()) return toast("Title required", "error");
    const s = ed.session;
    try {
      // New or existing, first save or queued behind one in flight (DraftSaver).
      const r = await ed.save();
      if (r === "done") ed.closeIf(s); // never the editor opened since (e.g. note B via the palette)
      if (r !== "queued") refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  if (open) {
    return (
      <div className="space-y-3" onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "s" && (e.preventDefault(), save())}>
        <div className="flex gap-2">
          <input autoFocus className="field text-base font-medium" placeholder="Decision title" value={form.title} onChange={(e) => ed.edit({ title: e.target.value })} />
          <select className="field w-36" value={form.status} onChange={(e) => ed.edit({ status: e.target.value as Decision["status"] })}>
            {DECISION_STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>
        {(["context", "decision", "consequences"] as const).map((k) => (
          <MarkdownEditor key={k} label={k} value={form[k]} onChange={(v) => ed.edit({ [k]: v })} minHeight="min-h-24" />
        ))}
        <div className="flex gap-2">
          <button className="btn-accent" onClick={save}>
            Save decision
          </button>
          <button className="btn" onClick={ed.close}>
            Cancel
          </button>
          <button
            className="btn-ghost ml-auto"
            disabled={!form.title.trim()}
            onClick={() =>
              copy(
                decisionToMarkdown({ ...(open.record ?? { id: "(unsaved)", projectId, createdAt: "", updatedAt: "", decidedAt: null }), ...form } as Decision, ctx.project),
                "Decision",
              )
            }
            title="Copy this decision as Markdown (as edited)"
          >
            <Glyph icon={Copy} /> Copy Markdown
          </button>
          {open.record && (
            <button
              className="btn-ghost text-danger/80"
              onClick={async () => {
                if (!window.confirm(`Delete decision “${open.record!.title}”? This can’t be undone.`)) return;
                const s = ed.session;
                try {
                  await api.deleteDecision(open.record!.id);
                  toast("Decision deleted");
                  ed.closeIf(s);
                  refresh();
                } catch (e) {
                  toast((e as Error).message, "error");
                }
              }}
            >
              <Glyph icon={Trash2} /> Delete
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn" onClick={() => userStart("new")}>
          <Glyph icon={Scale} /> Log decision
        </button>
        {ctx.decisions.length > 1 && (
          <ListTools what="decisions" query={query} onQuery={setQuery} sort={sort} sorts={DECISION_SORTS} onSort={setSort}>
            <select className="field w-36 py-1.5 text-[13px]" aria-label="Decision status" value={status} onChange={(e) => setStatus(e.target.value as Decision["status"] | "all")}>
              <option value="all">Any status</option>
              {DECISION_STATUSES.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </ListTools>
        )}
      </div>
      {!ctx.decisions.length && <Empty icon={Scale}>A decisions log keeps the “why” — so you and your agents don’t relitigate it.</Empty>}
      {(query || status !== "all") && (
        <p className="text-xs text-muted" aria-live="polite">
          {shown.length} of {ctx.decisions.length} decisions
        </p>
      )}
      <ol className="relative space-y-3 border-l border-line pl-5">
        {shown.map((d) => (
          <li key={d.id} className="relative">
            <span
              className={`absolute -left-[25px] top-4 size-2 rounded-full ${
                d.status === "accepted" ? "bg-cyan" : d.status === "proposed" ? "bg-amber" : "bg-line-strong"
              }`}
            />
            <div className="flex min-w-0 items-start overflow-hidden rounded-lg border border-line bg-surface/60 hover:border-line-strong">
              <button onClick={() => userStart(d)} className="min-w-0 flex-1 px-4 py-3 text-left">
                <div className="flex min-w-0 items-baseline justify-between gap-3">
                  <span title={d.title} className={`line-clamp-2 min-w-0 break-words [overflow-wrap:anywhere] font-medium ${d.status === "superseded" || d.status === "rejected" ? "text-muted line-through" : ""}`}>{d.title}</span>
                  <span className="shrink-0 font-mono text-[11px] text-muted">
                    {d.status} · {day(d.decidedAt ?? d.createdAt)}
                  </span>
                </div>
                {d.decision && <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere] text-muted">{d.decision}</p>}
              </button>
              <button className="btn-ghost m-2 shrink-0 text-xs" onClick={() => copy(decisionToMarkdown(d, ctx.project), "Decision")} aria-label={`Copy decision “${d.title}” as Markdown`} title="Copy as Markdown">
                <Glyph icon={Copy} /> Copy
              </button>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---- Links ------------------------------------------------------------------

type LinkRow = ProjectContext["links"]["outgoing"][number] & { dir: "out" | "in"; otherId: string };

export function LinksSection({ ctx, refresh, projects, onOpen }: SectionProps & { projects: Project[]; onOpen: (id: string) => void }) {
  const toast = useToast();
  const here = ctx.project.id;
  const others = projects.filter((p) => p.id !== here);
  const [to, setTo] = useState("");
  const [kind, setKind] = useState<LinkKind>("relates_to");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const all = useMemo(() => [...ctx.links.outgoing, ...ctx.links.incoming], [ctx.links]);
  const problem = to ? linkProblem(all, here, to, kind) : null;

  async function add() {
    const p = linkProblem(all, here, to, kind);
    if (p) return toast(p, "error");
    setBusy("add");
    try {
      await api.createLink({ fromProjectId: here, toProjectId: to, kind, note: note.trim() });
      toast(`Linked: this project ${LINK_VERB[kind]} ${others.find((o) => o.id === to)?.name ?? to}`);
      setTo("");
      setNote("");
      refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }

  async function unlink(l: LinkRow) {
    setBusy(l.id);
    try {
      await api.deleteLink(l.id);
      toast("Link removed");
      refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }

  const byName = (a: LinkRow, b: LinkRow) => (a.project?.name ?? a.otherId).localeCompare(b.project?.name ?? b.otherId) || a.kind.localeCompare(b.kind);
  const outgoing: LinkRow[] = ctx.links.outgoing.map((l) => ({ ...l, dir: "out" as const, otherId: l.toProjectId })).sort(byName);
  const incoming: LinkRow[] = ctx.links.incoming.map((l) => ({ ...l, dir: "in" as const, otherId: l.fromProjectId })).sort(byName);

  const group = (title: string, hint: string, rows: LinkRow[]) => (
    <section aria-label={title} className="space-y-1.5">
      <h3 className="label flex items-baseline gap-2">
        {title} <span className="font-mono normal-case tracking-normal text-muted">{rows.length}</span>
        <span className="normal-case tracking-normal text-muted/80">· {hint}</span>
      </h3>
      {!rows.length && <p className="px-1 text-xs text-muted">None.</p>}
      {rows.map((l) => (
        <div key={l.id} className="flex min-w-0 items-center gap-2 overflow-hidden rounded-lg border border-line px-4 py-2.5 text-sm">
          <span className="shrink-0 text-muted">This project</span>
          <span className="shrink-0 font-medium text-amber/90">{linkLabel(l.kind, l.dir)}</span>
          <button className="inline-flex min-w-0 items-center gap-1.5 font-medium text-ink underline-offset-2 hover:text-cyan hover:underline" onClick={() => onOpen(l.otherId)} title="Go to this project">
            {l.project && <ProjectStatusIcon status={l.project.status} />}
            <span className="truncate">{l.project?.name ?? l.otherId} →</span>
          </button>
          {l.note && <span className="min-w-0 truncate text-muted">— {l.note}</span>}
          <button className="btn-ghost ml-auto shrink-0 text-xs" disabled={busy === l.id} onClick={() => unlink(l)} aria-label={`Unlink ${l.project?.name ?? l.otherId}`}>
            <Glyph icon={Unlink} /> {busy === l.id ? "…" : "Unlink"}
          </button>
        </div>
      ))}
    </section>
  );

  return (
    <div className="space-y-5">
      <form
        className="space-y-2 rounded-lg border border-line bg-surface/60 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">This project</span>
          <select className="field w-44" value={kind} onChange={(e) => setKind(e.target.value as LinkKind)} aria-label="Relationship">
            {LINK_KINDS.map((k) => (
              <option key={k} value={k}>
                {LINK_VERB[k]}
              </option>
            ))}
          </select>
          <select className="field w-56 flex-1" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Target project">
            <option value="">Choose project…</option>
            {others.map((p) => {
              const linked = !!linkProblem(all, here, p.id, kind);
              return (
                <option key={p.id} value={p.id} disabled={linked}>
                  {p.name}
                  {linked ? " (already linked)" : ""}
                </option>
              );
            })}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input className="field w-56 flex-1" placeholder="Note (optional) — why they’re related" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} aria-label="Link note" />
          <button className="btn-accent" type="submit" disabled={!to || !!problem || busy === "add"}>
            <Glyph icon={Link2} /> {busy === "add" ? "Linking…" : "Link"}
          </button>
        </div>
        {problem && <p className="text-xs text-danger/90">{problem}</p>}
        {!others.length && <p className="text-xs text-muted">Create another project to link it here.</p>}
      </form>
      {!outgoing.length && !incoming.length ? (
        <Empty icon={Link2}>Link related projects — dependencies, blockers, parents — so context crosses boundaries.</Empty>
      ) : (
        <>
          {group("Outgoing", "links this project made", outgoing)}
          {group("Incoming", "links other projects made to this one", incoming)}
        </>
      )}
    </div>
  );
}

// ---- Files ------------------------------------------------------------------

export function FilesSection({ ctx, refresh }: SectionProps) {
  const input = useRef<HTMLInputElement>(null);
  const taskTitle = useMemo(() => new Map(ctx.tasks.map((t) => [t.id, t.title])), [ctx.tasks]);
  const uploader = useUploader({ projectId: ctx.project.id }, refresh);
  const drop = useFileDrop(uploader.add);
  usePasteFiles(uploader.add);

  return (
    <div className="relative space-y-3" {...drop.props}>
      <DropOverlay show={drop.dragging} label="Drop to upload to this project" />
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="block w-full rounded-lg border border-dashed border-line px-6 py-7 text-center text-sm text-muted transition-colors hover:border-line-strong hover:text-ink-2"
      >
        <Glyph icon={Upload} md className="mx-auto mb-2 opacity-70" />
        <span className="font-medium text-ink-2">Drop files, paste with ⌘V, or click to upload</span>
        <span className="mt-1 block text-xs">{uploadHint(uploader.limits)}</span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => (uploader.add(Array.from(e.target.files ?? [])), (e.target.value = ""))}
      />
      <UploadQueue items={uploader.items} onDismiss={uploader.dismiss} />
      <AttachmentList attachments={ctx.attachments} onDeleted={refresh} taskTitle={(id) => taskTitle.get(id)} />
    </div>
  );
}
