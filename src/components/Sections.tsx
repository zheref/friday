"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { api, workspaceEpoch } from "@/lib/client";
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
import { type DeepLink, resolveDeepLink } from "@/lib/workspace-state";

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
    if (!window.confirm(`Delete note “${n.title}”?`)) return;
    const s = ed.session;
    await api.deleteNote(n.id);
    ed.closeIf(s);
    refresh();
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
          {open.record && (
            <button className="btn-ghost ml-auto text-danger/80" onClick={() => remove(open.record!)}>
              Delete
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <button className="btn" onClick={() => userStart("new")}>
        + New note
      </button>
      {!ctx.notes.length && <Empty>Notes hold the project’s working memory — research, meeting notes, scratch.</Empty>}
      {ctx.notes.map((n) => (
        <button
          key={n.id}
          onClick={() => userStart(n)}
          className="block w-full rounded-lg border border-line bg-surface/60 px-4 py-3 text-left transition-colors hover:border-line-strong"
        >
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-medium">{n.title}</span>
            <span className="font-mono text-[11px] text-muted">{day(n.updatedAt)}</span>
          </div>
          {n.body && <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-sm text-muted">{n.body}</p>}
        </button>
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
          {open.record && (
            <button
              className="btn-ghost ml-auto text-danger/80"
              onClick={async () => {
                if (!window.confirm("Delete this decision?")) return;
                const s = ed.session;
                await api.deleteDecision(open.record!.id);
                ed.closeIf(s);
                refresh();
              }}
            >
              Delete
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <button className="btn" onClick={() => userStart("new")}>
        + Log decision
      </button>
      {!ctx.decisions.length && <Empty>A decisions log keeps the “why” — so you and your agents don’t relitigate it.</Empty>}
      <ol className="relative space-y-3 border-l border-line pl-5">
        {ctx.decisions.map((d) => (
          <li key={d.id} className="relative">
            <span
              className={`absolute -left-[25px] top-4 size-2 rounded-full ${
                d.status === "accepted" ? "bg-cyan" : d.status === "proposed" ? "bg-amber" : "bg-line-strong"
              }`}
            />
            <button onClick={() => userStart(d)} className="block w-full rounded-lg border border-line bg-surface/60 px-4 py-3 text-left hover:border-line-strong">
              <div className="flex items-baseline justify-between gap-3">
                <span className={`font-medium ${d.status === "superseded" || d.status === "rejected" ? "text-muted line-through" : ""}`}>{d.title}</span>
                <span className="font-mono text-[11px] text-muted">
                  {d.status} · {day(d.decidedAt ?? d.createdAt)}
                </span>
              </div>
              {d.decision && <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-sm text-muted">{d.decision}</p>}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---- Links ------------------------------------------------------------------

export function LinksSection({ ctx, refresh, projects, onOpen }: SectionProps & { projects: Project[]; onOpen: (id: string) => void }) {
  const toast = useToast();
  const others = projects.filter((p) => p.id !== ctx.project.id);
  const [to, setTo] = useState("");
  const [kind, setKind] = useState<LinkKind>("relates_to");
  const [note, setNote] = useState("");

  async function add() {
    if (!to) return;
    try {
      await api.createLink({ fromProjectId: ctx.project.id, toProjectId: to, kind, note });
      setTo("");
      setNote("");
      refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  const rows = [
    ...ctx.links.outgoing.map((l) => ({ l, dir: "out" as const, other: l.project, otherId: l.toProjectId })),
    ...ctx.links.incoming.map((l) => ({ l, dir: "in" as const, other: l.project, otherId: l.fromProjectId })),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 rounded-lg border border-line bg-surface/60 p-3">
        <select className="field w-40" value={kind} onChange={(e) => setKind(e.target.value as LinkKind)} aria-label="Link kind">
          {LINK_KINDS.map((k) => (
            <option key={k} value={k}>
              {k.replace(/_/g, " ")}
            </option>
          ))}
        </select>
        <select className="field w-56 flex-1" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Target project">
          <option value="">Choose project…</option>
          {others.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input className="field w-56 flex-1" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="btn-accent" onClick={add} disabled={!to}>
          Link
        </button>
      </div>
      {!rows.length && <Empty>Link related projects — dependencies, blockers, parents — so context crosses boundaries.</Empty>}
      {rows.map(({ l, dir, other, otherId }) => (
        <div key={l.id} className="flex items-center gap-3 rounded-lg border border-line px-4 py-2.5 text-sm">
          <span className="font-mono text-[11px] text-muted">{dir === "out" ? "this →" : "→ this"}</span>
          <span className="text-amber/90">{l.kind.replace(/_/g, " ")}</span>
          <button className="font-medium text-ink hover:text-cyan" onClick={() => onOpen(otherId)}>
            {other?.name ?? otherId}
          </button>
          {l.note && <span className="truncate text-muted">— {l.note}</span>}
          <button
            className="btn-ghost ml-auto text-xs"
            onClick={async () => {
              await api.deleteLink(l.id);
              refresh();
            }}
          >
            Unlink
          </button>
        </div>
      ))}
    </div>
  );
}

// ---- Files ------------------------------------------------------------------

export function FilesSection({ ctx, refresh }: SectionProps) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const taskTitle = new Map(ctx.tasks.map((t) => [t.id, t.title]));

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    try {
      for (const f of Array.from(files)) await api.upload(ctx.project.id, f);
      toast(`Uploaded ${files.length} file${files.length > 1 ? "s" : ""}`);
      refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => (e.preventDefault(), setDrag(true))}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => (e.preventDefault(), setDrag(false), upload(e.dataTransfer.files))}
        onClick={() => input.current?.click()}
        className={`cursor-pointer rounded-lg border border-dashed px-6 py-8 text-center text-sm transition-colors ${
          drag ? "border-cyan/60 bg-cyan/5 text-cyan" : "border-line text-muted hover:border-line-strong"
        }`}
      >
        Drop files or click to upload · stored in <span className="font-mono">$FRIDAY_DATA_DIR/attachments</span>
        <input ref={input} type="file" multiple hidden onChange={(e) => upload(e.target.files)} />
      </div>
      {ctx.attachments.map((a) => (
        <div key={a.id} className="flex items-center gap-3 rounded-lg border border-line px-4 py-2.5 text-sm">
          <a href={`/api/v1/attachments/${a.id}/content`} target="_blank" rel="noreferrer" className="truncate font-medium hover:text-cyan">
            {a.filename}
          </a>
          {a.taskId && <span className="truncate text-xs text-muted">↳ {taskTitle.get(a.taskId) ?? a.taskId}</span>}
          <span className="ml-auto shrink-0 font-mono text-[11px] text-muted">
            {Math.ceil(a.size / 1024)} KB · {day(a.createdAt)}
          </span>
          <button
            className="btn-ghost text-xs"
            onClick={async () => {
              if (!window.confirm(`Delete ${a.filename}?`)) return;
              await api.deleteAttachment(a.id);
              refresh();
            }}
          >
            Delete
          </button>
        </div>
      ))}
    </div>
  );
}
