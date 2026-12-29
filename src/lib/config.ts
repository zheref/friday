import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const APP_VERSION = "0.1.0";

function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Walk up from `start` to find the enclosing git checkout (repo or worktree). */
function findRepoRoot(start: string): string | null {
  let dir = path.resolve(/*turbopackIgnore: true*/ start);
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

let cached: { dataDir: string; dbPath: string; attachmentsDir: string } | null = null;

/**
 * Resolve FRIDAY_DATA_DIR (default ~/.friday-data). Refuses any location inside
 * the source checkout so the DB and attachments can never be committed.
 */
export function getDataPaths() {
  if (cached) return cached;
  const raw = process.env.FRIDAY_DATA_DIR?.trim() || "~/.friday-data";
  const dataDir = path.resolve(/*turbopackIgnore: true*/ expandHome(raw));

  const repoRoot = findRepoRoot(process.cwd());
  // A dotfiles repo at $HOME is not "the source checkout"; don't let it veto ~/.friday-data.
  if (repoRoot && repoRoot !== os.homedir()) {
    let realData = dataDir;
    try {
      realData = fs.realpathSync(/*turbopackIgnore: true*/ dataDir);
    } catch {
      /* not created yet */
    }
    if (isInside(realData, repoRoot) || isInside(dataDir, repoRoot)) {
      throw new Error(
        `FRIDAY_DATA_DIR (${dataDir}) is inside the source checkout (${repoRoot}). ` +
          `Friday data must live outside the repo — use the default ~/.friday-data or another path.`,
      );
    }
  }

  const attachmentsDir = path.join(dataDir, "attachments");
  fs.mkdirSync(attachmentsDir, { recursive: true, mode: 0o700 });
  cached = { dataDir, dbPath: path.join(dataDir, "friday.db"), attachmentsDir };
  return cached;
}
