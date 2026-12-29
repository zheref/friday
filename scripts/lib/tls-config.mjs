// Optional HTTPS for scripts/serve.mjs. Plain JavaScript, like access-config.mjs, so it runs on
// every supported Node. Types: tls-config.d.mts.

import fs from "node:fs";

import { expandHome, parseDotenv } from "../../src/lib/access-config.mjs";

export const DEFAULT_TLS_PORT = 3131;
const KEYS = ["FRIDAY_TLS_CERT", "FRIDAY_TLS_KEY", "FRIDAY_TLS_PORT"];

/**
 * FRIDAY_TLS_CERT / FRIDAY_TLS_KEY (PEM file paths) and FRIDAY_TLS_PORT, each from the environment
 * or else from FRIDAY_LAN_ENV_FILE. Null: not configured. `{ error }`: configured but unusable
 * (names the setting, never file contents).
 */
export function loadTlsConfig(env = process.env, readFile = (p) => fs.readFileSync(p, "utf8")) {
  const values = Object.fromEntries(KEYS.map((k) => [k, env[k]?.trim() || undefined]));
  const file = env.FRIDAY_LAN_ENV_FILE?.trim();
  if (file && KEYS.some((k) => !values[k])) {
    try {
      const parsed = parseDotenv(readFile(expandHome(file)));
      for (const k of KEYS) values[k] ??= parsed[k]?.trim() || undefined;
    } catch {
      /* the access gate reports an unreadable env file */
    }
  }
  const { FRIDAY_TLS_CERT: certPath, FRIDAY_TLS_KEY: keyPath, FRIDAY_TLS_PORT: rawPort } = values;
  if (!certPath && !keyPath) return null; // a port alone asks for nothing
  if (!certPath || !keyPath) return { error: `${certPath ? "FRIDAY_TLS_KEY" : "FRIDAY_TLS_CERT"} is not set (both are needed)` };

  const port = rawPort === undefined ? DEFAULT_TLS_PORT : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: "FRIDAY_TLS_PORT is not a valid port" };

  const pem = {};
  for (const [name, setting, p] of [["cert", "FRIDAY_TLS_CERT", certPath], ["key", "FRIDAY_TLS_KEY", keyPath]]) {
    try {
      pem[name] = readFile(expandHome(p));
    } catch (err) {
      return { error: `${setting} could not be read (${err?.code ?? "unreadable"})` };
    }
  }
  return { cert: pem.cert, key: pem.key, port };
}
