import "server-only";

import { getDataPaths } from "../config";
import { SqliteStorageAdapter } from "./sqlite";
import type { StorageAdapter } from "./types";

export * from "./types";

const g = globalThis as unknown as { __fridayStorage?: StorageAdapter };

/** Process-wide storage singleton (survives dev hot reloads). Swap the backend here. */
export function getStorage(): StorageAdapter {
  if (!g.__fridayStorage) {
    const { dbPath, attachmentsDir } = getDataPaths();
    g.__fridayStorage = new SqliteStorageAdapter(dbPath, attachmentsDir);
  }
  return g.__fridayStorage;
}
