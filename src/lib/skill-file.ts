import "server-only";

import fs from "node:fs/promises";
import path from "node:path";

/** Traced into a standalone build by outputFileTracingIncludes (next.config.ts). */
export const SKILL_PATH = "skills/friday-corporate/SKILL.md";

/** Read on every request, so the UI never shows an older copy; null when the file is missing. */
export async function readSkill(): Promise<string | null> {
  // scripts/serve.mjs says where the app is; it can be started from any directory.
  const root = process.env.FRIDAY_APP_ROOT || process.cwd();
  try {
    return await fs.readFile(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ root, SKILL_PATH), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}
