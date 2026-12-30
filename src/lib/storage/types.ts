// Friday domain model + the storage contract every backend must honour.
// Nothing outside src/lib/storage should know which backend is in use.

import type { ImportReport, OptionalCollection, WorkspaceSnapshot } from "../backup";
import type { HistoryKind, UserHistoryKind } from "../history";
import { type FormerStatus, TASK_STATUSES, type TaskStatus } from "../task-status.mjs";
import type { PrProvider } from "../prs";
import type { RecurringItem, RecurringOccurrence, Schedule } from "../recurring";
import type { Effort } from "../task-fields";
import type { TicketProvider } from "../tickets";

export type { Effort, FormerStatus, HistoryKind, PrProvider, RecurringItem, RecurringOccurrence, TaskStatus, TicketProvider, UserHistoryKind };
export { TASK_STATUSES };

export const PROJECT_STATUSES = ["active", "paused", "completed", "archived"] as const;
export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export const ASSIGNEE_KINDS = ["self", "agent", "person"] as const;
export const DECISION_STATUSES = ["proposed", "accepted", "superseded", "rejected"] as const;
export const LINK_KINDS = ["relates_to", "depends_on", "blocks", "duplicates", "parent_of"] as const;

/** How a project's tasks are laid out. */
export const VIEW_MODES = ["list", "board"] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type AssigneeKind = (typeof ASSIGNEE_KINDS)[number];
export type DecisionStatus = (typeof DECISION_STATUSES)[number];
export type LinkKind = (typeof LINK_KINDS)[number];

export type Metadata = Record<string, unknown>;

export interface Project {
  id: string;
  /** Unique lowercase slug (see codename.ts): the handle used outside this machine. */
  codename: string;
  name: string;
  description: string; // Markdown
  status: ProjectStatus;
  metadata: Metadata;
  /** The task layout last chosen for it. A display preference: changing it alone leaves `updatedAt`. */
  viewMode: ViewMode;
  createdAt: string;
  updatedAt: string;
}

export interface Assignee {
  kind: AssigneeKind;
  name: string;
}

/** A Jira or GitHub ticket linked to a task (a reference only: Friday never calls either). */
export interface TaskTicket {
  id: string;
  taskId: string;
  provider: TicketProvider;
  key: string;
  url: string | null;
  title: string | null;
  createdAt: string;
}

/** A link to an AI session that worked on a task. */
export interface TaskSession {
  id: string;
  taskId: string;
  url: string;
  label: string | null;
  createdAt: string;
}

/** A link to a pull request (never fetched). `key` is short: "api#42". */
export interface TaskPr {
  id: string;
  taskId: string;
  provider: PrProvider;
  key: string;
  url: string;
  title: string | null;
  createdAt: string;
}

/** One item of a task's checklist. `position` is its index, from 0. */
export interface Subtask {
  id: string;
  taskId: string;
  title: string;
  done: boolean;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskHistoryEntry {
  id: string;
  taskId: string;
  kind: HistoryKind;
  body: string;
  createdAt: string;
  updatedAt: string;
  /** Set when the entry was (soft) deleted. */
  deletedAt: string | null;
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  body: string; // Markdown
  status: TaskStatus;
  priority: TaskPriority;
  deadline: string | null; // ISO date (YYYY-MM-DD) or datetime
  assignees: Assignee[];
  category: string | null;
  effort: Effort | null;
  estimateMinutes: number | null;
  /** The AI agent (and session) that works on it, e.g. "Claude Code · Yuno"; assignees are separate. */
  agent: string | null;
  // Links, oldest first.
  tickets: TaskTicket[];
  sessions: TaskSession[];
  prs: TaskPr[];
  /** Its checklist, in order. Independent of `status`: neither changes the other. */
  subtasks: Subtask[];
  createdAt: string;
  updatedAt: string;
}

export interface Note {
  id: string;
  projectId: string;
  title: string;
  body: string; // Markdown
  createdAt: string;
  updatedAt: string;
}

export interface Decision {
  id: string;
  projectId: string;
  title: string;
  status: DecisionStatus;
  context: string; // Markdown
  decision: string; // Markdown
  consequences: string; // Markdown
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectLink {
  id: string;
  fromProjectId: string;
  toProjectId: string;
  kind: LinkKind;
  note: string;
  createdAt: string;
}

export interface Attachment {
  id: string;
  projectId: string;
  taskId: string | null;
  filename: string;
  mimeType: string;
  size: number;
  sha256: string;
  createdAt: string;
}

// ---- inputs ---------------------------------------------------------------

/** Without a `codename`, a unique one is derived from the name. */
export type ProjectCreate = Pick<Project, "name"> & Partial<Pick<Project, "codename" | "description" | "status" | "metadata" | "viewMode">>;
export type ProjectUpdate = Partial<Pick<Project, "name" | "codename" | "description" | "status" | "metadata" | "viewMode">>;

/** Set when the caller asked for an older status: storage keeps what it said in the history. */
interface AsFormer {
  formerStatus?: FormerStatus;
}
type TaskFields = Pick<Task, "body" | "status" | "priority" | "deadline" | "assignees" | "category" | "effort" | "estimateMinutes" | "agent">;
export type TaskCreate = Pick<Task, "projectId" | "title"> & Partial<TaskFields> & AsFormer;
/** Records to create together; each names its project by position in `projects`. */
export interface SampleWorkspace {
  projects: ProjectCreate[];
  tasks: (Omit<TaskCreate, "projectId"> & { project: number })[];
  notes: (Omit<NoteCreate, "projectId"> & { project: number })[];
  decisions: (Omit<DecisionCreate, "projectId"> & { project: number })[];
  links: (Omit<LinkCreate, "fromProjectId" | "toProjectId"> & { from: number; to: number })[];
}

export type TaskUpdate = Partial<TaskFields & Pick<Task, "title" | "projectId">> & AsFormer;

export interface TaskFilter {
  projectId?: string;
  status?: TaskStatus[];
  assignee?: Assignee | { kind: AssigneeKind; name?: undefined };
  /** Only tasks with no assignee at all. */
  unassigned?: boolean;
  priority?: TaskPriority[];
  q?: string;
}

export type TicketCreate = Pick<TaskTicket, "provider" | "key"> & Partial<Pick<TaskTicket, "url" | "title">>;

export type SessionCreate = Pick<TaskSession, "url"> & Partial<Pick<TaskSession, "label">>;
export type PrCreate = Pick<TaskPr, "provider" | "key" | "url"> & Partial<Pick<TaskPr, "title">>;

export type SubtaskCreate = Pick<Subtask, "title"> & Partial<Pick<Subtask, "done">>;
export type SubtaskUpdate = Partial<Pick<Subtask, "title" | "done" | "position">>;

type RecurringFields = Schedule & Pick<RecurringItem, "notes" | "timeOfDay" | "timezone" | "active">;
export type RecurringCreate = Pick<RecurringItem, "projectId" | "title" | "cadence"> & Partial<RecurringFields>;
export type RecurringUpdate = Partial<RecurringFields & Pick<RecurringItem, "title">>;
export type OccurrenceMark = Pick<RecurringOccurrence, "periodKey" | "status"> & Partial<Pick<RecurringOccurrence, "note">>;

export interface HistoryFilter {
  kind?: HistoryKind[];
  limit?: number;
  includeDeleted?: boolean;
}
export interface HistoryCreate {
  kind?: UserHistoryKind;
  body: string;
}
export type HistoryUpdate = Partial<HistoryCreate>;
/** What a task's history amounts to, however long it is. Deleted entries don't count. */
export interface HistorySummary {
  entries: number;
  /** Every blocker entry, newest first. */
  blockers: TaskHistoryEntry[];
}

export type NoteCreate = Pick<Note, "projectId" | "title"> & Partial<Pick<Note, "body">>;
export type NoteUpdate = Partial<Pick<Note, "title" | "body">>;

export type DecisionCreate = Pick<Decision, "projectId" | "title"> &
  Partial<Pick<Decision, "status" | "context" | "decision" | "consequences" | "decidedAt">>;
export type DecisionUpdate = Partial<Pick<Decision, "title" | "status" | "context" | "decision" | "consequences" | "decidedAt">>;

export type LinkCreate = Pick<ProjectLink, "fromProjectId" | "toProjectId"> & Partial<Pick<ProjectLink, "kind" | "note">>;

export interface AttachmentCreate {
  projectId: string;
  taskId?: string | null;
  filename: string;
  mimeType?: string;
  data: Uint8Array;
}

export interface ProjectContext {
  project: Project;
  tasks: Task[];
  notes: Note[];
  decisions: Decision[];
  links: { outgoing: (ProjectLink & { project: Project | null })[]; incoming: (ProjectLink & { project: Project | null })[] };
  attachments: Attachment[];
  recurring: RecurringItem[];
}

export interface StorageHealth {
  ok: boolean;
  backend: string;
  dataDir: string;
  schemaVersion: number;
  counts: Record<string, number>;
}

/**
 * The single seam between Friday and its persistence. Implementations must be
 * safe to call from any route handler; methods are synchronous-or-async so a
 * future remote backend can implement the same contract.
 */
export interface StorageAdapter {
  readonly backend: string;
  health(): Promise<StorageHealth>;
  /** An id that changes whenever an import replaces the workspace's records (sent as x-friday-epoch). */
  workspaceEpoch(): Promise<string>;

  listProjects(filter?: { status?: ProjectStatus[] }): Promise<Project[]>;
  getProject(id: string): Promise<Project | null>;
  /** The id of the project with this id OR codename; null when there is none. */
  resolveProjectId(ref: string): Promise<string | null>;
  createProject(input: ProjectCreate): Promise<Project>;
  updateProject(id: string, input: ProjectUpdate): Promise<Project | null>;
  deleteProject(id: string): Promise<boolean>;

  listTasks(filter?: TaskFilter): Promise<Task[]>;
  getTask(id: string): Promise<Task | null>;
  createTask(input: TaskCreate): Promise<Task>;
  updateTask(id: string, input: TaskUpdate): Promise<Task | null>;
  deleteTask(id: string): Promise<boolean>;

  // Tickets, sessions, pull requests and history belong to one task: a task (or an entry of another
  // task) that doesn't exist is null / false. Linking, unlinking and tracked task changes record
  // `event` entries.
  listTickets(taskId: string): Promise<TaskTicket[] | null>;
  addTicket(taskId: string, input: TicketCreate): Promise<TaskTicket | null>;
  removeTicket(taskId: string, ticketId: string): Promise<boolean>;
  listSessions(taskId: string): Promise<TaskSession[] | null>;
  addSession(taskId: string, input: SessionCreate): Promise<TaskSession | null>;
  removeSession(taskId: string, sessionId: string): Promise<boolean>;
  listPrs(taskId: string): Promise<TaskPr[] | null>;
  addPr(taskId: string, input: PrCreate): Promise<TaskPr | null>;
  removePr(taskId: string, prId: string): Promise<boolean>;

  // Subtasks: adding, ticking, unticking and removing one records an `event` entry too.
  listSubtasks(taskId: string): Promise<Subtask[] | null>;
  /** Added at the end, in order: all of them or none. */
  addSubtasks(taskId: string, items: SubtaskCreate[]): Promise<Subtask[] | null>;
  /** `position` moves it there (clamped to the list); the others close up. */
  updateSubtask(taskId: string, subtaskId: string, input: SubtaskUpdate): Promise<Subtask | null>;
  removeSubtask(taskId: string, subtaskId: string): Promise<boolean>;
  /** Refuses (invalid) ids that aren't exactly the task's subtasks, each once. */
  reorderSubtasks(taskId: string, ids: string[]): Promise<Subtask[] | null>;

  // Recurring items are their own records, never tasks.
  listRecurring(filter?: { projectId?: string }): Promise<RecurringItem[]>;
  getRecurring(id: string): Promise<RecurringItem | null>;
  createRecurring(input: RecurringCreate): Promise<RecurringItem>;
  /** Refuses (invalid) a change that would leave no valid schedule. */
  updateRecurring(id: string, input: RecurringUpdate): Promise<RecurringItem | null>;
  deleteRecurring(id: string): Promise<boolean>;
  /** Newest period first. `since`: only periods from that day on. */
  listOccurrences(filter?: { recurringItemId?: string; projectId?: string; since?: string }): Promise<RecurringOccurrence[]>;
  /** Record a period as done or skipped, replacing what it had. Null: no such item. Refuses (invalid) a day the item isn't scheduled on. */
  markOccurrence(itemId: string, input: OccurrenceMark): Promise<{ occurrence: RecurringOccurrence; created: boolean } | null>;
  /** Undo: forget what was recorded for a period. */
  clearOccurrence(itemId: string, periodKey: string): Promise<boolean>;

  /** Newest first, without soft-deleted entries unless asked. */
  listHistory(taskId: string, filter?: HistoryFilter): Promise<TaskHistoryEntry[] | null>;
  /** Null: no such task. */
  historySummary(taskId: string): Promise<HistorySummary | null>;
  addHistory(taskId: string, input: HistoryCreate): Promise<TaskHistoryEntry | null>;
  /** Refuses (invalid) `event` entries; a deleted entry is null. */
  updateHistory(taskId: string, entryId: string, input: HistoryUpdate): Promise<TaskHistoryEntry | null>;
  /** Soft delete: the entry stays, with `deletedAt` set. Refuses (invalid) `event` entries. */
  deleteHistory(taskId: string, entryId: string): Promise<boolean>;

  listNotes(filter?: { projectId?: string }): Promise<Note[]>;
  getNote(id: string): Promise<Note | null>;
  createNote(input: NoteCreate): Promise<Note>;
  updateNote(id: string, input: NoteUpdate): Promise<Note | null>;
  deleteNote(id: string): Promise<boolean>;

  listDecisions(filter?: { projectId?: string }): Promise<Decision[]>;
  getDecision(id: string): Promise<Decision | null>;
  createDecision(input: DecisionCreate): Promise<Decision>;
  updateDecision(id: string, input: DecisionUpdate): Promise<Decision | null>;
  deleteDecision(id: string): Promise<boolean>;

  listLinks(filter?: { projectId?: string }): Promise<ProjectLink[]>;
  getLink(id: string): Promise<ProjectLink | null>;
  createLink(input: LinkCreate): Promise<ProjectLink>;
  deleteLink(id: string): Promise<boolean>;

  listAttachments(filter?: { projectId?: string; taskId?: string }): Promise<Attachment[]>;
  getAttachment(id: string): Promise<Attachment | null>;
  /** The file's bytes; with `maxBytes`, at most that many from the start (bounded previews). */
  readAttachment(id: string, opts?: { maxBytes?: number }): Promise<{ meta: Attachment; data: Uint8Array } | null>;
  createAttachment(input: AttachmentCreate): Promise<Attachment>;
  deleteAttachment(id: string): Promise<boolean>;

  getProjectContext(id: string): Promise<ProjectContext | null>;

  /** True when the workspace holds no projects (and therefore nothing else). */
  isEmpty(): Promise<boolean>;
  /** Create a set of linked records in one transaction: a refused one leaves nothing behind. */
  createSample(sample: SampleWorkspace): Promise<Project[]>;
  /** Every stored record that no list endpoint gives in one call (as a backup holds them). */
  countDetails(): Promise<Record<OptionalCollection, number>>;
  /** Full, consistent snapshot of every record (attachment metadata only). */
  exportWorkspace(appVersion: string): Promise<WorkspaceSnapshot>;
  /**
   * Restore a VALIDATED snapshot atomically, preserving ids and timestamps. Refuses (conflict)
   * when the workspace is not empty unless `replace` is set, which wipes existing records first. Also refuses (too_large) a workspace whose own backup
   * would then be over `maxBytes`.
   */
  importWorkspace(snapshot: WorkspaceSnapshot, opts?: { replace?: boolean; maxBytes?: number }): Promise<ImportReport>;
  /** Release resources (tests, shutdown). */
  close(): void;
}

/** Thrown for caller mistakes (bad references, constraint violations). Routes map it to 4xx. */
export class StorageError extends Error {
  readonly code: "not_found" | "conflict" | "invalid" | "too_large";
  constructor(message: string, code: "not_found" | "conflict" | "invalid" | "too_large" = "invalid") {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }
}
