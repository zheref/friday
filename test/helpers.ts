import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { SqliteStorageAdapter } from "../src/lib/storage/sqlite.ts";

export interface TempStore {
  dir: string;
  dbPath: string;
  attachmentsDir: string;
  store: SqliteStorageAdapter;
  reopen(): SqliteStorageAdapter;
  cleanup(): void;
}

/** A fresh adapter on a throwaway data dir (outside the repo). */
export function tempStore(): TempStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-test-"));
  const dbPath = path.join(dir, "friday.db");
  const attachmentsDir = path.join(dir, "attachments");
  const t: TempStore = {
    dir,
    dbPath,
    attachmentsDir,
    store: new SqliteStorageAdapter(dbPath, attachmentsDir),
    reopen() {
      t.store.close();
      t.store = new SqliteStorageAdapter(dbPath, attachmentsDir);
      return t.store;
    },
    cleanup() {
      t.store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
  return t;
}

// ---- isolation from the developer's machine -------------------------------------------------

/** The env vars that switch the access gate on (a developer's shell may export any of them). */
export const GATE_ENV = ["FRIDAY_ACCESS_TOKEN", "FRIDAY_LAN_ENV_FILE", "FRIDAY_AUTH_LOOPBACK"] as const;

/**
 * Run route handlers against a throwaway workspace with the access gate off, whatever the
 * developer's environment says: a temp store in place of getStorage()'s lazily-opened default
 * (which would otherwise be ~/.friday-data), FRIDAY_DATA_DIR pointed at the temp dir as a
 * backstop, the gate env cleared and the cached access config reset. `restore()` puts back
 * exactly what was there.
 */
export async function isolateWorkspace(): Promise<{ t: TempStore; restore(): Promise<void> }> {
  const { resetAccessConfigForTests } = await import("../src/lib/auth.ts");
  const g = globalThis as { __fridayStorage?: unknown };
  const saved = { storage: g.__fridayStorage, dataDir: process.env.FRIDAY_DATA_DIR, gate: GATE_ENV.map((k) => [k, process.env[k]] as const) };
  const t = tempStore();
  g.__fridayStorage = t.store;
  process.env.FRIDAY_DATA_DIR = t.dir;
  for (const k of GATE_ENV) delete process.env[k];
  resetAccessConfigForTests();
  return {
    t,
    async restore() {
      g.__fridayStorage = saved.storage;
      const put = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
      put("FRIDAY_DATA_DIR", saved.dataDir);
      for (const [k, v] of saved.gate) put(k, v);
      resetAccessConfigForTests();
      t.cleanup();
    },
  };
}
