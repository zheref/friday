import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const STUB = "data:text/javascript,export%20%7B%7D";

function tryFile(base) {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* next */
    }
  }
  return null;
}

export async function resolve(specifier, context, next) {
  if (specifier === "server-only") return { url: STUB, shortCircuit: true };
  // Next's entry points are CommonJS files without an "exports" map: ESM needs the extension.
  if (specifier === "next/server") return next("next/server.js", context);
  let target = null;
  if (specifier.startsWith("@/")) target = tryFile(path.join(SRC, specifier.slice(2)));
  else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
    const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    if (!path.extname(base) || !fs.existsSync(base)) target = tryFile(base);
  }
  if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
  return next(specifier, context);
}
