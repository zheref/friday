// Backend selection. Add new adapters (postgres, supabase, …) to ADAPTERS; nothing else changes.

import { getDataPaths } from "../config";
import { SqliteStorageAdapter } from "./sqlite";
import type { StorageAdapter } from "./types";

type Factory = (env: Record<string, string | undefined>) => StorageAdapter;

const ADAPTERS: Record<string, Factory> = {
  sqlite: () => {
    const { dbPath, attachmentsDir } = getDataPaths();
    return new SqliteStorageAdapter(dbPath, attachmentsDir);
  },
};

/** Planned adapters get a specific message so the error says "not yet", not "typo". */
const PLANNED = new Set(["postgres", "supabase"]);

export const SUPPORTED_ADAPTERS = Object.keys(ADAPTERS);

export class UnsupportedStorageAdapterError extends Error {
  constructor(name: string) {
    super(
      PLANNED.has(name)
        ? `FRIDAY_STORAGE_ADAPTER="${name}" is planned but not implemented yet. Supported: ${SUPPORTED_ADAPTERS.join(", ")}.`
        : `FRIDAY_STORAGE_ADAPTER="${name}" is not a known storage adapter. Supported: ${SUPPORTED_ADAPTERS.join(", ")}. ` +
            `Unset it to use the default (sqlite).`,
    );
    this.name = "UnsupportedStorageAdapterError";
  }
}

export function resolveAdapterName(env: Record<string, string | undefined> = process.env): string {
  return (env.FRIDAY_STORAGE_ADAPTER?.trim().toLowerCase() || "sqlite");
}

export function createStorage(env: Record<string, string | undefined> = process.env): StorageAdapter {
  const name = resolveAdapterName(env);
  const factory = Object.hasOwn(ADAPTERS, name) ? ADAPTERS[name] : undefined;
  if (!factory) throw new UnsupportedStorageAdapterError(name);
  return factory(env);
}
