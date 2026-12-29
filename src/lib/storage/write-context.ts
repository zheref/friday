// Which workspace a write was made for, carried from the API route into storage transactions
// (AsyncLocalStorage follows the request across awaits). Storage checks it INSIDE each write
// transaction: an import that replaced the workspace after the request started — even while its
// body was still being parsed — makes the write fail with a conflict instead of landing on a
// restored record that reuses the id. The CLI and agents set nothing and are never refused.
import { AsyncLocalStorage } from "node:async_hooks";

const writeEpoch = new AsyncLocalStorage<string>();

/** Run `fn` (a route handler) as a write made for workspace `epoch` (null: unconditioned). */
export function forWorkspace<T>(epoch: string | null, fn: () => T): T {
  return epoch ? writeEpoch.run(epoch, fn) : fn();
}

/** The workspace epoch the current write was made for, if the request said. */
export const expectedEpoch = (): string | undefined => writeEpoch.getStore();

export const STALE_WRITE_MESSAGE = "The workspace was replaced (restored from a backup) — reload to continue";
