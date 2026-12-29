// Load the project's dotenv files the way `next start` does (production mode), via Next's own
// loader, so scripts see the same environment as the route handlers. Plain JS, Node >= 22.13.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** Mutates process.env like Next.js does; values already in the environment are never overridden. */
export function loadNextEnv(dir) {
  const { loadEnvConfig } = require("@next/env");
  return loadEnvConfig(dir, false, { info() {}, error: (...a) => console.error(...a) }).loadedEnvFiles.map((f) => f.path);
}
