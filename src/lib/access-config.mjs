// Access-gate configuration loader. Plain JavaScript on purpose: scripts/serve.mjs loads it
// directly to report the gate at startup, and it must run on every supported Node (>= 22.13),
// including versions without TypeScript type stripping. Types: access-config.d.mts.
// The app imports it through ./auth.ts, so there is exactly one implementation.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const REMOTE_ADDR_HEADER = "x-friday-remote-addr";
export const MIN_TOKEN_LENGTH = 16;

/** Set on globalThis by scripts/serve.mjs, which overwrites REMOTE_ADDR_HEADER on every request. */
export const TRUSTED_WRAPPER_MARK = Symbol.for("friday.trustedRemoteAddr");

export function trustedWrapperActive() {
  return globalThis[TRUSTED_WRAPPER_MARK] === true;
}

// ---- dotenv -------------------------------------------------------------------

const ESCAPES = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\" };

/**
 * Minimal, safe dotenv parser: KEY=value lines, optional `export `, '#' comments, single or
 * double quotes (double-quoted values honour \n \r \t \" \\). No variable expansion, no command
 * substitution, nothing is ever evaluated.
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseDotenv(text) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const rawLine of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, rest] = m;
    let value = rest;
    if (value.startsWith('"')) {
      const end = findClosingQuote(value, '"');
      value = value.slice(1, end === -1 ? undefined : end).replace(/\\([nrt"\\])/g, (_, c) => ESCAPES[c]);
    } else if (value.startsWith("'")) {
      const end = value.indexOf("'", 1);
      value = value.slice(1, end === -1 ? undefined : end);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    out[key] = value;
  }
  return out;
}

function findClosingQuote(s, q) {
  for (let i = 1; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === q) return i;
  }
  return -1;
}

/** @param {string} p */
export function expandHome(p) {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

const truthy = (v) => v === "1" || v?.toLowerCase() === "true" || v?.toLowerCase() === "yes";

/**
 * Resolve the access configuration. Direct env wins over the env file. The file is read only for
 * the FRIDAY_* keys this module understands; its other contents are ignored and never echoed.
 */
export function loadAccessConfig(
  env = process.env,
  readFile = (p) => fs.readFileSync(p, "utf8"),
  trustedRemoteAddr = trustedWrapperActive(),
) {
  let token = env.FRIDAY_ACCESS_TOKEN?.trim() || null;
  // An empty variable means "unset" (so it never shadows the env file's value).
  let authLoopbackRaw = env.FRIDAY_AUTH_LOOPBACK?.trim() || undefined;
  let source = token ? "env" : "none";

  const file = env.FRIDAY_LAN_ENV_FILE?.trim();
  if (file && (!token || authLoopbackRaw === undefined)) {
    let parsed;
    try {
      parsed = parseDotenv(readFile(expandHome(file)));
    } catch (err) {
      const code = err?.code ?? "unreadable";
      return {
        token: null,
        authLoopback: true,
        source: "file",
        trustedRemoteAddr,
        error: `FRIDAY_LAN_ENV_FILE could not be read (${code}); refusing non-loopback access until fixed`,
      };
    }
    if (!token && parsed.FRIDAY_ACCESS_TOKEN?.trim()) {
      token = parsed.FRIDAY_ACCESS_TOKEN.trim();
      source = "file";
    }
    if (authLoopbackRaw === undefined) authLoopbackRaw = parsed.FRIDAY_AUTH_LOOPBACK?.trim() || undefined;
    // Pointing at an env file is a declaration of intent to gate: one that yields no token is a
    // misconfiguration (empty file, misspelled key), never an intentionally open deployment.
    if (!token) {
      return {
        token: null,
        authLoopback: true,
        source: "file",
        trustedRemoteAddr,
        error: "FRIDAY_LAN_ENV_FILE does not define FRIDAY_ACCESS_TOKEN; refusing non-loopback access until fixed",
      };
    }
  }

  if (token && token.length < MIN_TOKEN_LENGTH) {
    return {
      token: null,
      authLoopback: true,
      source,
      trustedRemoteAddr,
      error: `FRIDAY_ACCESS_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters; refusing access until fixed`,
    };
  }
  return { token, authLoopback: truthy(authLoopbackRaw), error: null, source, trustedRemoteAddr };
}
