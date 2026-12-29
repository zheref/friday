import "server-only";

import fs from "node:fs/promises";
import path from "node:path";

import type { SkillVariant } from "./skill-variants";

/** Traced into a standalone build by outputFileTracingIncludes (next.config.ts). */
export const SKILL_PATHS: Record<SkillVariant, string> = {
  corporate: "skills/friday-corporate/SKILL.md",
  alfred: "skills/friday-alfred/SKILL.md",
};

/** Read on every request, so the UI never shows an older copy; null when the file is missing. */
export async function readSkill(variant: SkillVariant): Promise<string | null> {
  // scripts/serve.mjs says where the app is; it can be started from any directory.
  const root = process.env.FRIDAY_APP_ROOT || process.cwd();
  try {
    return await fs.readFile(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ root, SKILL_PATHS[variant]), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}
