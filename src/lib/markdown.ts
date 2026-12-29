// Copy-paste-all: deterministic, clean Markdown for a task or a whole project.
// Pure functions — no storage access — so they are trivially testable.

import type { Attachment, Decision, Note, Project, ProjectContext, Task, TaskStatus } from "./storage/types";

const STATUS_LABEL: Record<TaskStatus, string> = {
  in_progress: "In progress",
  blocked: "Blocked",
  todo: "To do",
  done: "Done",
  cancelled: "Cancelled",
};
const STATUS_ORDER: TaskStatus[] = ["in_progress", "blocked", "todo", "done", "cancelled"];

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");

function humanSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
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

function attachmentLine(a: Attachment) {
  return `- \`${a.filename}\` — ${humanSize(a.size)}, ${a.mimeType} (id: \`${a.id}\`)`;
}

function taskBlock(t: Task, level: number, attachments: Attachment[] = []) {
  const h = "#".repeat(level);
  const lines = [
    `${h} ${t.title}`,
    "",
    `- **ID:** \`${t.id}\``,
    `- **Status:** ${STATUS_LABEL[t.status]} · **Priority:** ${t.priority}`,
    `- **Deadline:** ${day(t.deadline)}`,
    `- **Assignees:** ${assigneeText(t)}`,
    `- **Updated:** ${day(t.updatedAt)}`,
  ];
  if (t.body.trim()) lines.push("", demote(t.body, level));
  if (attachments.length) lines.push("", `**Attachments**`, "", ...attachments.map(attachmentLine));
  return lines.join("\n");
}

export function taskToMarkdown(task: Task, project: Project | null, attachments: Attachment[] = []): string {
  const head = [
    `# Task: ${task.title}`,
    "",
    `- **ID:** \`${task.id}\``,
    `- **Project:** ${project ? `${project.name} (\`${project.id}\`)` : `\`${task.projectId}\``}`,
    `- **Status:** ${STATUS_LABEL[task.status]}`,
    `- **Priority:** ${task.priority}`,
    `- **Deadline:** ${day(task.deadline)}`,
    `- **Assignees:** ${assigneeText(task)}`,
    `- **Created:** ${day(task.createdAt)} · **Updated:** ${day(task.updatedAt)}`,
    "",
    "## Description",
    "",
    demote(task.body, 2) || "_No description._",
  ];
  if (attachments.length) head.push("", "## Attachments", "", ...attachments.map(attachmentLine));
  return head.join("\n") + "\n";
}

function noteBlock(n: Note) {
  return [`### ${n.title}`, "", `_Updated ${day(n.updatedAt)} · id \`${n.id}\`_`, "", demote(n.body, 3) || "_Empty._"].join("\n");
}

function decisionBlock(d: Decision) {
  const parts = [`### ${d.title}`, "", `- **Status:** ${d.status} · **Decided:** ${day(d.decidedAt)} · id \`${d.id}\``];
  if (d.context.trim()) parts.push("", "**Context**", "", demote(d.context, 3));
  if (d.decision.trim()) parts.push("", "**Decision**", "", demote(d.decision, 3));
  if (d.consequences.trim()) parts.push("", "**Consequences**", "", demote(d.consequences, 3));
  return parts.join("\n");
}

function metadataBlock(meta: Project["metadata"]) {
  const entries = Object.entries(meta ?? {});
  if (!entries.length) return null;
  return entries
    .map(([k, v]) => `- **${k}:** ${typeof v === "string" ? v : `\`${JSON.stringify(v)}\``}`)
    .join("\n");
}

export function projectToMarkdown(ctx: ProjectContext): string {
  const { project: p, tasks, notes, decisions, links, attachments } = ctx;
  const open = tasks.filter((t) => t.status !== "done" && t.status !== "cancelled").length;
  const out: string[] = [
    `# Project: ${p.name}`,
    "",
    `- **ID:** \`${p.id}\``,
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
  for (const status of STATUS_ORDER) {
    const group = tasks.filter((t) => t.status === status);
    if (!group.length) continue;
    out.push("", `### ${STATUS_LABEL[status]} (${group.length})`);
    for (const t of group) out.push("", taskBlock(t, 4, attByTask.get(t.id)));
  }

  out.push("", "## Decisions log");
  if (!decisions.length) out.push("", "_No decisions recorded._");
  for (const d of decisions) out.push("", decisionBlock(d));

  out.push("", "## Notes");
  if (!notes.length) out.push("", "_No notes._");
  for (const n of notes) out.push("", noteBlock(n));

  if (links.outgoing.length || links.incoming.length) {
    out.push("", "## Linked projects", "");
    for (const l of links.outgoing)
      out.push(`- this **${l.kind.replace(/_/g, " ")}** → ${l.project?.name ?? l.toProjectId} (\`${l.toProjectId}\`)${l.note ? ` — ${l.note}` : ""}`);
    for (const l of links.incoming)
      out.push(`- ${l.project?.name ?? l.fromProjectId} (\`${l.fromProjectId}\`) **${l.kind.replace(/_/g, " ")}** → this${l.note ? ` — ${l.note}` : ""}`);
  }

  const projectFiles = attachments.filter((a) => !a.taskId);
  if (projectFiles.length) out.push("", "## Attachments", "", ...projectFiles.map(attachmentLine));

  out.push("", "---", `_Exported from Friday on ${new Date().toISOString()}_`);
  return out.join("\n") + "\n";
}
