import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import { SEED_MARKER, seedSampleWorkspace } from "../src/lib/seed.ts";
import { createStorage, resolveAdapterName, SUPPORTED_ADAPTERS, UnsupportedStorageAdapterError } from "../src/lib/storage/factory.ts";
import { tempStore, type TempStore } from "./helpers.ts";

describe("storage factory", () => {
  test("defaults to sqlite and normalises the name", () => {
    assert.equal(resolveAdapterName({}), "sqlite");
    assert.equal(resolveAdapterName({ FRIDAY_STORAGE_ADAPTER: "  SQLite " }), "sqlite");
    assert.deepEqual(SUPPORTED_ADAPTERS, ["sqlite"]);
  });

  test("planned and unknown adapters throw descriptive errors", () => {
    assert.throws(() => createStorage({ FRIDAY_STORAGE_ADAPTER: "postgres" }), (e: unknown) => {
      assert.ok(e instanceof UnsupportedStorageAdapterError);
      assert.match(e.message, /"postgres" is planned but not implemented yet\. Supported: sqlite/);
      return true;
    });
    assert.throws(() => createStorage({ FRIDAY_STORAGE_ADAPTER: "mongo" }), /not a known storage adapter.*Unset it to use the default \(sqlite\)/);
    assert.throws(() => createStorage({ FRIDAY_STORAGE_ADAPTER: "toString" }), UnsupportedStorageAdapterError, "no prototype lookups");
  });
});

describe("sample workspace seed", () => {
  let t: TempStore;
  beforeEach(() => {
    t = tempStore();
  });
  afterEach(() => t.cleanup());

  test("creates two linked projects exercising every entity and assignee kind", async () => {
    const r = await seedSampleWorkspace(t.store);
    assert.deepEqual(r.counts, { projects: 2, tasks: 6, notes: 2, decisions: 2, links: 1 });
    const h = await t.store.health();
    assert.deepEqual(h.counts, { projects: 2, tasks: 6, notes: 2, decisions: 2, project_links: 1, attachments: 0 });
    for (const p of r.projects) assert.equal(p.metadata.sample, SEED_MARKER);
    const kinds = new Set((await t.store.listTasks()).flatMap((x) => x.assignees.map((a) => a.kind)));
    assert.deepEqual([...kinds].sort(), ["agent", "person", "self"]);
    const statuses = new Set((await t.store.listTasks()).map((x) => x.status));
    for (const s of ["backlog", "pending", "ongoing", "reviewing", "testing", "completed"]) assert.ok(statuses.has(s as never), s);
  });
});
