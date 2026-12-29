// Lets node:test import the app's TypeScript sources directly (Node >= 24 strips types natively):
//   * "@/x"            → <repo>/src/x
//   * extensionless    → tries .ts, .tsx, /index.ts
//   * "server-only"    → empty stub (that package throws outside React Server Components)
//   * "next/server"    → next/server.js (CommonJS, no exports map)
import { mkdtempSync, rmSync } from "node:fs";
import { register } from "node:module";
import os from "node:os";
import path from "node:path";

register("./resolve-hooks.mjs", import.meta.url);

// M6: every test process starts from a known environment, whatever the developer's shell exports.
// A test that needs one of these sets it itself, and restores it. Without this, an exported
// FRIDAY_ACCESS_TOKEN turns route tests into 401s, an exported limit changes the defaults they
// assert, and a lazily opened store could land in the real ~/.friday-data.
for (const name of [
  "FRIDAY_ACCESS_TOKEN", "FRIDAY_LAN_ENV_FILE", "FRIDAY_AUTH_LOOPBACK", "FRIDAY_STORAGE_ADAPTER",
  "FRIDAY_MAX_UPLOAD_MB", "FRIDAY_MAX_BUNDLE_MB", "FRIDAY_MAX_BACKUP_MB", "FRIDAY_URL",
  "FRIDAY_TLS_CERT", "FRIDAY_TLS_KEY", "FRIDAY_TLS_PORT",
]) delete process.env[name];
const dataDir = mkdtempSync(path.join(os.tmpdir(), "friday-test-data-"));
process.env.FRIDAY_DATA_DIR = dataDir;
// Never the developer's own ~/.config/friday/denylist.txt: a term in it would turn writes into 422s.
process.env.FRIDAY_DENYLIST_FILE = path.join(dataDir, "no-denylist.txt");
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
