import "server-only";

import { createStorage } from "./factory";
import type { StorageAdapter } from "./types";

export * from "./types";
export { SUPPORTED_ADAPTERS, UnsupportedStorageAdapterError, resolveAdapterName } from "./factory";

const g = globalThis as unknown as { __fridayStorage?: StorageAdapter };

/** Process-wide storage singleton (survives dev hot reloads). Backend chosen by FRIDAY_STORAGE_ADAPTER. */
export function getStorage(): StorageAdapter {
  return (g.__fridayStorage ??= createStorage());
}
