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
