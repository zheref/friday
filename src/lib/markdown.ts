// Copy-paste-all: deterministic, clean Markdown for a task, a project, or several projects.
// Pure functions — no storage access — so they are trivially testable. Deterministic: the same
// records always give byte-identical Markdown (explicit orderings with id tie-breaks, no clock).

import { taskProgress } from "./subtasks";
import { HISTORY_LABEL } from "./history";
import { urlHost } from "./external-url";
import { PR_PROVIDER_LABEL } from "./prs";
import { describeSchedule } from "./recurring";
import type { Attachment, Decision, Note, Project, ProjectContext, RecurringItem, Task, TaskHistoryEntry, TaskTicket } from "./storage/types";
import { formatEstimate } from "./task-fields";
import { isFinished, TASK_LIST_ORDER, TASK_STATUS_LABEL } from "./task-status.mjs";

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");

function humanSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** An inline code span that survives backticks inside `s` (CommonMark: a longer fence, padded). */
export function codeSpan(s: string): string {
  const longest = Math.max(0, ...Array.from(s.matchAll(/`+/g), (m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  const pad = longest > 0 && (s.startsWith("`") || s.endsWith("`")) ? " " : "";
  return `${fence}${pad}${s}${pad}${fence}`;
}

/** Titles are single-line in the UI; one that arrived with newlines (API, CLI) stays on one. */
const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, " ").trim();

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const desc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
const PRIORITY_RANK: Record<Task["priority"], number> = { urgent: 0, high: 1, medium: 2, low: 3 };

function sortTasks(tasks: Task[]) {
  return [...tasks].sort(
    (a, b) =>
      TASK_LIST_ORDER.indexOf(a.status) - TASK_LIST_ORDER.indexOf(b.status) ||
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      Number(a.deadline === null) - Number(b.deadline === null) ||
      (a.deadline ?? "").localeCompare(b.deadline ?? "") ||
      desc(a.updatedAt, b.updatedAt) ||
      byId(a, b),
  );
}
const sortNotes = (ns: Note[]) => [...ns].sort((a, b) => desc(a.updatedAt, b.updatedAt) || byId(a, b));
const sortDecisions = (ds: Decision[]) => [...ds].sort((a, b) => desc(a.decidedAt ?? a.createdAt, b.decidedAt ?? b.createdAt) || byId(a, b));
const sortAttachments = (as: Attachment[]) => [...as].sort((a, b) => desc(a.createdAt, b.createdAt) || byId(a, b));

/** The newest change among a project and its records: the snapshot's "as of" (not the clock). */
function asOf(ctx: ProjectContext) {
  let latest = ctx.project.updatedAt;
  for (const r of [...ctx.tasks, ...ctx.notes, ...ctx.decisions, ...ctx.recurring]) if (r.updatedAt > latest) latest = r.updatedAt;
  for (const a of ctx.attachments) if (a.createdAt > latest) latest = a.createdAt;
  return latest;
}

/** Push a section's Markdown down `by` heading levels so it nests under ours. */
function demote(md: string, by: number) {
  const trimmed = md.trim();
  if (!trimmed) return "";
  let inFence = false;
  return trimmed
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
      if (inFence) return line;
      return line.replace(/^(#{1,6})(\s)/, (_, h: string, s: string) => `${"#".repeat(Math.min(6, h.length + by))}${s}`);
    })
    .join("\n");
}

const assigneeText = (t: Task) =>
  t.assignees.length ? t.assignees.map((a) => `${a.name} (${a.kind})`).join(", ") : "unassigned";

/** A Markdown link whose text and URL can't end it early. */
const mdLink = (text: string, url: string) => `[${oneLine(text).replace(/[\\[\]]/g, "\\$&")}](${url.replace(/\(/g, "%28").replace(/\)/g, "%29")})`;

/** Category, effort, estimate, agent, pull requests and sessions: only the ones that are set. */
function planningLines(t: Task): string[] {
  const facts = [
    ["Category", t.category && oneLine(t.category)],
    ["Effort", t.effort],
    ["Estimate", formatEstimate(t.estimateMinutes)],
  ].filter(([, v]) => v);
  return [
    ...(facts.length ? [`- ${facts.map(([k, v]) => `**${k}:** ${v}`).join(" · ")}`] : []),
    ...(t.agent ? [`- **Agent:** ${oneLine(t.agent)}`] : []),
    ...(t.prs.length ? [`- **Pull requests:** ${t.prs.map((p) => `${mdLink(p.key, p.url)} (${PR_PROVIDER_LABEL[p.provider]})${p.title ? ` — ${oneLine(p.title)}` : ""}`).join(", ")}`] : []),
    ...(t.sessions.length ? [`- **Sessions:** ${t.sessions.map((s) => mdLink(s.label ?? urlHost(s.url), s.url)).join(", ")}`] : []),
  ];
}

/** "- **Progress:** 3/5 subtasks (60%)", or just the percentage. */
function progressLine(t: Task): string {
  const { total, percent, label } = taskProgress(t);
  return `- **Progress:** ${total ? `${label} subtask${total === 1 ? "" : "s"} (${percent}%)` : label}`;
}
const checklist = (t: Task) => t.subtasks.map((s) => `- [${s.done ? "x" : " "}] ${oneLine(s.title)}`);

/** Schedules only: what is due depends on the clock, and exports don't. */
function recurringBlock(items: RecurringItem[]): string[] {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => Number(b.active) - Number(a.active) || a.title.localeCompare(b.title) || byId(a, b));
  return [
    "",
    "## Recurring",
    "",
    ...sorted.map((r) => {
      const notes = r.notes.trim() ? `\n  ${demote(r.notes, 2).replace(/\n(?=[^\n])/g, "\n  ")}` : "";
      return `- **${oneLine(r.title)}** — ${describeSchedule(r)} (${r.timezone})${r.active ? "" : " · paused"} · id \`${r.id}\`${notes}`;
    }),
  ];
}

/** "[ABC-123](url) (jira) — title, owner/repo#45 (github)" */
function ticketText(tickets: TaskTicket[]) {
  return tickets
    .map((t) => {
      const ref = t.url ? `[${t.key}](${t.url.replace(/\(/g, "%28").replace(/\)/g, "%29")})` : t.key;
      return `${ref} (${t.provider})${t.title ? ` — ${oneLine(t.title)}` : ""}`;
    })
    .join(", ");
}
const ticketLine = (t: Task) => (t.tickets.length ? [`- **Ticket:** ${ticketText(t.tickets)}`] : []);

export const CATCH_UP_ENTRIES = 10;
const CATCH_UP_BLOCKERS = 3;

/** One history entry as a list item; later lines are indented so they stay inside it. */
function historyItem(h: TaskHistoryEntry) {
  const at = `${h.createdAt.slice(0, 10)} ${h.createdAt.slice(11, 16)} UTC`;
  return `- **${at} · ${HISTORY_LABEL[h.kind]}:** ${demote(h.body, 2).replace(/\n(?=[^\n])/g, "\n  ")}`;
}

/** What happened lately, newest first: the latest blockers on their own, then the latest entries. */
function catchUp(history: TaskHistoryEntry[]): string[] {
  const live = history.filter((h) => !h.deletedAt).sort((a, b) => desc(a.createdAt, b.createdAt) || byId(a, b));
  if (!live.length) return [];
  const out = ["", "## Catch up"];
  const blockers = live.filter((h) => h.kind === "blocker").slice(0, CATCH_UP_BLOCKERS);
  if (blockers.length) out.push("", "**Blockers**", "", ...blockers.map(historyItem), "", "**Latest activity**");
  out.push("", ...live.slice(0, CATCH_UP_ENTRIES).map(historyItem));
  return out;
}

function attachmentLine(a: Attachment) {
  return `- ${codeSpan(a.filename)} — ${humanSize(a.size)}, ${a.mimeType} (id: \`${a.id}\`)`;
}

function taskBlock(t: Task, level: number, attachments: Attachment[] = []) {
  const h = "#".repeat(level);
  const lines = [
    `${h} ${oneLine(t.title)}`,
    "",
    `- **ID:** \`${t.id}\``,
    ...ticketLine(t),
    `- **Status:** ${TASK_STATUS_LABEL[t.status]} · **Priority:** ${t.priority}`,
    `- **Deadline:** ${day(t.deadline)}`,
    `- **Assignees:** ${assigneeText(t)}`,
    progressLine(t),
    ...planningLines(t),
    `- **Updated:** ${day(t.updatedAt)}`,
  ];
  if (t.body.trim()) lines.push("", demote(t.body, level));
  if (t.subtasks.length) lines.push("", "**Subtasks**", "", ...checklist(t));
  if (attachments.length) lines.push("", `**Attachments**`, "", ...sortAttachments(attachments).map(attachmentLine));
  return lines.join("\n");
}

export function taskToMarkdown(task: Task, project: Project | null, attachments: Attachment[] = [], history: TaskHistoryEntry[] = []): string {
  const head = [
    `# Task: ${oneLine(task.title)}`,
    "",
    `- **ID:** \`${task.id}\``,
    ...ticketLine(task),
    `- **Project:** ${project ? `${oneLine(project.name)} (\`${project.id}\`)` : `\`${task.projectId}\``}`,
    `- **Status:** ${TASK_STATUS_LABEL[task.status]}`,
    `- **Priority:** ${task.priority}`,
    `- **Deadline:** ${day(task.deadline)}`,
    `- **Assignees:** ${assigneeText(task)}`,
    progressLine(task),
    ...planningLines(task),
    `- **Created:** ${day(task.createdAt)} · **Updated:** ${day(task.updatedAt)}`,
    ...catchUp(history),
    "",
    "## Description",
    "",
    demote(task.body, 2) || "_No description._",
  ];
  if (task.subtasks.length) head.push("", "## Subtasks", "", ...checklist(task));
  if (attachments.length) head.push("", "## Attachments", "", ...sortAttachments(attachments).map(attachmentLine));
  return head.join("\n") + "\n";
}

function noteBlock(n: Note, level = 3) {
  return [`${"#".repeat(level)} ${oneLine(n.title)}`, "", `_Updated ${day(n.updatedAt)} · id \`${n.id}\`_`, "", demote(n.body, level) || "_Empty._"].join("\n");
}

function decisionBlock(d: Decision, level = 3) {
  const parts = [`${"#".repeat(level)} ${oneLine(d.title)}`, "", `- **Status:** ${d.status} · **Decided:** ${day(d.decidedAt)} · id \`${d.id}\``];
  if (d.context.trim()) parts.push("", "**Context**", "", demote(d.context, level));
  if (d.decision.trim()) parts.push("", "**Decision**", "", demote(d.decision, level));
  if (d.consequences.trim()) parts.push("", "**Consequences**", "", demote(d.consequences, level));
  return parts.join("\n");
}

/** One note as standalone Markdown (Notes section → Copy). */
export function noteToMarkdown(n: Note, project?: Pick<Project, "id" | "name"> | null): string {
  const head = project ? `\n\n- **Project:** ${oneLine(project.name)} (\`${project.id}\`)` : "";
  return `# Note: ${noteBlock(n, 1).slice(2)}`.replace(/\n\n/, `${head}\n\n`) + "\n";
}

/** One decision record as standalone Markdown (Decisions section → Copy). */
export function decisionToMarkdown(d: Decision, project?: Pick<Project, "id" | "name"> | null): string {
  const head = project ? `\n\n- **Project:** ${oneLine(project.name)} (\`${project.id}\`)` : "";
  return `# Decision: ${decisionBlock(d, 1).slice(2)}`.replace(/\n\n/, `${head}\n\n`) + "\n";
}

function metadataBlock(meta: Project["metadata"]) {
  const entries = Object.entries(meta ?? {});
  if (!entries.length) return null;
  return entries
    .map(([k, v]) => `- **${k}:** ${typeof v === "string" ? v : `\`${JSON.stringify(v)}\``}`)
    .join("\n");
}

const isOpen = (t: Task) => !isFinished(t.status);

/** The project's Markdown without the export footer (shared by single and multi-project). */
function projectBody(ctx: ProjectContext): string {
  const { project: p, links } = ctx;
  const tasks = sortTasks(ctx.tasks);
  const notes = sortNotes(ctx.notes);
  const decisions = sortDecisions(ctx.decisions);
  const attachments = sortAttachments(ctx.attachments);
  const open = tasks.filter(isOpen).length;
  const out: string[] = [
    `# Project: ${oneLine(p.name)}`,
    "",
    `- **ID:** \`${p.id}\``,
    `- **Codename:** \`${p.codename}\``,
    `- **Status:** ${p.status}`,
    `- **Tasks:** ${open} open / ${tasks.length} total · **Notes:** ${notes.length} · **Decisions:** ${decisions.length}`,
    `- **Created:** ${day(p.createdAt)} · **Updated:** ${day(p.updatedAt)}`,
  ];
  const meta = metadataBlock(p.metadata);
  if (meta) out.push("", "## Metadata", "", meta);
  out.push("", "## Overview", "", demote(p.description, 2) || "_No description._");

  out.push("", "## Tasks");
  if (!tasks.length) out.push("", "_No tasks._");
  const attByTask = new Map<string, Attachment[]>();
  for (const a of attachments) if (a.taskId) attByTask.set(a.taskId, [...(attByTask.get(a.taskId) ?? []), a]);
  for (const status of TASK_LIST_ORDER) {
    const group = tasks.filter((t) => t.status === status);
    if (!group.length) continue;
    out.push("", `### ${TASK_STATUS_LABEL[status]} (${group.length})`);
    for (const t of group) out.push("", taskBlock(t, 4, attByTask.get(t.id)));
  }

  out.push(...recurringBlock(ctx.recurring));

  out.push("", "## Decisions log");
  if (!decisions.length) out.push("", "_No decisions recorded._");
  for (const d of decisions) out.push("", decisionBlock(d));

  out.push("", "## Notes");
  if (!notes.length) out.push("", "_No notes._");
  for (const n of notes) out.push("", noteBlock(n));

  if (links.outgoing.length || links.incoming.length) {
    out.push("", "## Linked projects", "");
    const name = (l: { project: Project | null }, id: string) => oneLine(l.project?.name ?? id);
    const byOther = <L extends { kind: string; id: string; project: Project | null }>(ls: L[], other: (l: L) => string) =>
      [...ls].sort((a, b) => a.kind.localeCompare(b.kind) || name(a, other(a)).localeCompare(name(b, other(b))) || byId(a, b));
    for (const l of byOther(links.outgoing, (l) => l.toProjectId))
      out.push(`- this **${l.kind.replace(/_/g, " ")}** → ${name(l, l.toProjectId)} (\`${l.toProjectId}\`)${l.note ? ` — ${oneLine(l.note)}` : ""}`);
    for (const l of byOther(links.incoming, (l) => l.fromProjectId))
      out.push(`- ${name(l, l.fromProjectId)} (\`${l.fromProjectId}\`) **${l.kind.replace(/_/g, " ")}** → this${l.note ? ` — ${oneLine(l.note)}` : ""}`);
  }

  const projectFiles = attachments.filter((a) => !a.taskId);
  if (projectFiles.length) out.push("", "## Attachments", "", ...projectFiles.map(attachmentLine));
  return out.join("\n");
}

export function projectToMarkdown(ctx: ProjectContext): string {
  return `${projectBody(ctx)}\n\n---\n_Exported from Friday · as of ${asOf(ctx)}_\n`;
}

/**
 * Several projects as one LLM-ready document: a summary and contents list, then each project
 * (headings one level down, under the bundle's title), in the order given.
 */
export function bundleToMarkdown(ctxs: ProjectContext[]): string {
  const tasks = ctxs.flatMap((c) => c.tasks);
  const latest = ctxs.map(asOf).reduce((a, b) => (b > a ? b : a), "");
  const out = [
    "# Friday context bundle",
    "",
    `- **Projects:** ${ctxs.length} · **Tasks:** ${tasks.filter(isOpen).length} open / ${tasks.length} total · **Notes:** ${ctxs.reduce((n, c) => n + c.notes.length, 0)} · **Decisions:** ${ctxs.reduce((n, c) => n + c.decisions.length, 0)}`,
    "",
    "## Contents",
    "",
    ...(ctxs.length
      ? ctxs.map((c, i) => `${i + 1}. ${oneLine(c.project.name)} (\`${c.project.id}\`) — ${c.project.status}, ${c.tasks.filter(isOpen).length} open task${c.tasks.filter(isOpen).length === 1 ? "" : "s"}`)
      : ["_No projects._"]),
  ];
  for (const c of ctxs) out.push("", "---", "", demote(projectBody(c), 1));
  out.push("", "---", `_Exported from Friday · ${ctxs.length} project${ctxs.length === 1 ? "" : "s"}${latest ? ` · as of ${latest}` : ""}_`);
  return out.join("\n") + "\n";
}
