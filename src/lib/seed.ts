// Sample workspace for onboarding: two linked projects exercising every entity type.

import type { Project, SampleWorkspace, StorageAdapter } from "./storage/types";

export const SEED_MARKER = "friday-sample";

const isoDay = (offsetDays: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

export interface SeedResult {
  projects: Project[];
  counts: { projects: number; tasks: number; notes: number; decisions: number; links: number };
}

/** The sample records; tasks, notes, decisions and links name projects by position (APP, SYNC). */
function sampleWorkspace(): SampleWorkspace {
  const [APP, SYNC] = [0, 1];
  const app: SampleWorkspace["projects"][number] = {
    name: "Atlas — mobile app relaunch",
    status: "active",
    description: [
      "Relaunch the Atlas companion app with offline sync and a redesigned onboarding.",
      "",
      "## Goals",
      "- Ship v2.0 to TestFlight by the end of the quarter",
      "- Cut cold-start time below 1.5 s on mid-range devices",
      "",
      "## Where things live",
      "- Repo: `~/Code/atlas-app`",
      "- Designs: Figma › Atlas v2",
    ].join("\n"),
    metadata: { sample: SEED_MARKER, repo: "~/Code/atlas-app", stack: "React Native", owner: "me" },
  };

  const api: SampleWorkspace["projects"][number] = {
    name: "Atlas — sync API",
    status: "active",
    description: "Backend for Atlas offline sync: change feeds, conflict resolution and auth tokens.",
    metadata: { sample: SEED_MARKER, repo: "~/Code/atlas-api", stack: "Node + Postgres" },
  };

  const tasks: SampleWorkspace["tasks"] = [
    {
      project: APP,
      title: "Implement offline queue for writes",
      status: "ongoing",
      priority: "high",
      deadline: isoDay(5),
      assignees: [{ kind: "self", name: "me" }, { kind: "agent", name: "claude" }],
      body: [
        "Queue mutations while offline and replay them in order once connectivity returns.",
        "",
        "## Acceptance criteria",
        "- [x] Mutations persist across app restarts",
        "- [ ] Replay is idempotent (server dedupes by client op id)",
        "- [ ] Conflicts surface in the UI with a retry action",
      ].join("\n"),
    },
    {
      project: APP,
      title: "Redesign onboarding flow",
      status: "backlog",
      priority: "medium",
      deadline: isoDay(14),
      assignees: [{ kind: "person", name: "Ana" }],
      body: "Three screens max. Defer permissions prompts until the feature that needs them.",
    },
    {
      project: APP,
      title: "Profile cold start on Pixel 6a",
      status: "testing",
      priority: "urgent",
      deadline: isoDay(2),
      assignees: [{ kind: "agent", name: "codex" }],
      body: "Measure five cold starts on a release build; the target is under 1.5 s.",
    },
    {
      project: APP,
      title: "Set up crash reporting",
      status: "completed",
      priority: "low",
      assignees: [{ kind: "self", name: "me" }],
    },
    {
      project: SYNC,
      title: "Design change-feed endpoint",
      status: "reviewing",
      priority: "high",
      deadline: isoDay(3),
      assignees: [{ kind: "agent", name: "claude" }, { kind: "person", name: "Luis" }],
      body: "Cursor-based `GET /changes?since=<cursor>`; page size 500; include tombstones.",
    },
    {
      project: SYNC,
      title: "Add /bootstrap endpoint",
      status: "pending",
      priority: "urgent",
      deadline: isoDay(2),
      assignees: [{ kind: "self", name: "me" }],
      body: "Minimal payload for app cold start: user, feature flags, last cursor.",
    },
  ];

  const notes: SampleWorkspace["notes"] = [
    {
      project: APP,
      title: "Offline sync research",
      body: "- CRDTs are overkill for our data shape; last-writer-wins per field is enough.\n- Keep op log ≤ 5k entries; compact on replay.",
    },
    {
      project: SYNC,
      title: "Rate limits",
      body: "Per-device token bucket: 60 req/min burst, 10 req/s sustained.",
    },
  ];

  const decisions: SampleWorkspace["decisions"] = [
    {
      project: APP,
      title: "Last-writer-wins per field for conflicts",
      status: "accepted",
      context: "Users rarely edit the same record on two devices at once.",
      decision: "Resolve conflicts per field by server timestamp; surface overwritten values in history.",
      consequences: "Simple server logic; rare silent overwrites are recoverable from history.",
    },
    {
      project: SYNC,
      title: "Cursor pagination for change feeds",
      status: "proposed",
      context: "Offset pagination skips rows under concurrent writes.",
      decision: "Opaque, monotonic cursors derived from the commit sequence.",
    },
  ];

  const links: SampleWorkspace["links"] = [
    { from: APP, to: SYNC, kind: "depends_on", note: "Offline sync needs the change feed" },
  ];

  return { projects: [app, api], tasks, notes, decisions, links };
}

/** Load it in one transaction: refused (by the privacy denylist, say), it leaves nothing behind. */
export async function seedSampleWorkspace(s: StorageAdapter): Promise<SeedResult> {
  const sample = sampleWorkspace();
  const projects = await s.createSample(sample);
  const { tasks, notes, decisions, links } = sample;
  return {
    projects,
    counts: { projects: projects.length, tasks: tasks.length, notes: notes.length, decisions: decisions.length, links: links.length },
  };
}
