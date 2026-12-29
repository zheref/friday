#!/usr/bin/env node
// Production server for Friday: Next.js behind a thin Node http layer.
//
// Why not bare `next start`? The access gate needs the TRUE client address. Next only fills
// X-Forwarded-For when the client didn't send one, so a LAN client could claim 127.0.0.1.
// Here every request's x-friday-remote-addr is overwritten with the socket address, and
// X-Forwarded-For is reset to it too, before Next sees the request.
//
//   node scripts/serve.mjs [--hostname 127.0.0.1] [--port 3000]
//
// Optionally also HTTPS, alongside HTTP, with your own certificate (browsers install a PWA and
// allow the clipboard only on https:// or localhost): FRIDAY_TLS_CERT, FRIDAY_TLS_KEY and
// FRIDAY_TLS_PORT (default 3131), from the environment or FRIDAY_LAN_ENV_FILE.
//
// Env: PORT / FRIDAY_PORT, FRIDAY_HOSTNAME, plus everything the app reads (FRIDAY_DATA_DIR,
// FRIDAY_ACCESS_TOKEN / FRIDAY_LAN_ENV_FILE, FRIDAY_AUTH_LOOPBACK, FRIDAY_STORAGE_ADAPTER).

import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.NEXT_TELEMETRY_DISABLED = "1";
process.env.NODE_ENV = "production";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Files the app reads from this checkout (skills/), whatever directory it was started in.
process.env.FRIDAY_APP_ROOT = root;

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i !== -1) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq?.slice(name.length + 3);
}

const hostname = arg("hostname") || process.env.FRIDAY_HOSTNAME || "127.0.0.1";
const port = Number(arg("port") || process.env.FRIDAY_PORT || process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`friday: invalid port "${arg("port") ?? process.env.PORT}"`);
  process.exit(2);
}

if (!fs.existsSync(path.join(root, ".next", "BUILD_ID"))) {
  console.error("friday: no production build found. Run `npm run build` first.");
  process.exit(2);
}

// Vouch for REMOTE_ADDR_HEADER (overwritten on every request below). Route handlers run in this
// process and only honour the loopback exemption when this marker is present.
globalThis[Symbol.for("friday.trustedRemoteAddr")] = true;

// Load .env / .env.production / .env*.local exactly as Next.js will for the route handlers, so the
// gate reported below is the gate actually enforced (real env still wins over files).
const { loadNextEnv } = await import("./lib/next-env.mjs");
loadNextEnv(root);

// Report the gate exactly as the app will enforce it (same loader; never prints the token).
// Plain JS (no type stripping needed), so this works on every supported Node.
const { loadAccessConfig } = await import("../src/lib/access-config.mjs");
const gate = loadAccessConfig(process.env, undefined, true);
const loopbackBind = ["127.0.0.1", "::1", "localhost"].includes(hostname);
let gateStatus;
if (gate.error) {
  gateStatus = "access gate MISCONFIGURED — failing closed";
  console.error(`friday: ${gate.error}`);
} else if (gate.token) {
  gateStatus = `access gate on (token from ${gate.source}${gate.authLoopback ? ", loopback must authenticate" : ", loopback trusted"})`;
} else {
  gateStatus = "no access gate";
  if (!loopbackBind) {
    console.warn(
      `friday: WARNING — listening on ${hostname} with NO access token. Anyone who can reach this port can read and ` +
        `modify your workspace. Set FRIDAY_ACCESS_TOKEN or FRIDAY_LAN_ENV_FILE to require a token for LAN clients.`,
    );
  }
}

const { loadTlsConfig } = await import("./lib/tls-config.mjs");
const { default: next } = await import("next");
const app = next({ dev: false, dir: root, hostname, port });
const handle = app.getRequestHandler();
await app.prepare();

/** One listener's request handler. `proto` is what this listener speaks, never what a client claims. */
const serve = (proto) => (req, res) => {
  const remote = req.socket.remoteAddress ?? "";
  // Never trust client-supplied values for these.
  req.headers["x-friday-remote-addr"] = remote;
  req.headers["x-forwarded-for"] = remote;
  req.headers["x-forwarded-proto"] = proto;
  handle(req, res).catch((err) => {
    console.error("[friday] request failed", err);
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
    res.end("Internal error");
  });
};
const server = http.createServer(serve("http"));

server.on("error", (err) => {
  console.error(`friday: cannot listen on ${hostname}:${port} — ${err.code ?? err.message}`);
  process.exit(1);
});

const shownHost = hostname.includes(":") ? `[${hostname}]` : hostname;
server.listen(port, hostname, () => {
  console.log(`friday ready on http://${shownHost}:${port} — ${gateStatus}`);
});

// HTTPS is an addition: a missing or expired certificate, or a busy port, is reported and HTTP
// keeps serving.
let tlsServer = null;
const tls = loadTlsConfig(process.env);
if (tls?.error) console.error(`friday: HTTPS is off — ${tls.error}`);
else if (tls?.port === port) console.error(`friday: HTTPS is off — FRIDAY_TLS_PORT is the HTTP port (${port})`);
else if (tls) {
  try {
    tlsServer = https.createServer({ cert: tls.cert, key: tls.key }, serve("https"));
    tlsServer.on("error", (err) => console.error(`friday: HTTPS is off — cannot listen on ${hostname}:${tls.port} (${err.code ?? err.message})`));
    tlsServer.listen(tls.port, hostname, () => console.log(`friday ready on https://${shownHost}:${tls.port} — ${gateStatus}`));
  } catch (err) {
    console.error(`friday: HTTPS is off — the certificate or key was not accepted (${err.code ?? "invalid PEM"})`);
  }
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    let open = tlsServer?.listening ? 2 : 1;
    const closed = () => --open === 0 && process.exit(0);
    server.close(closed);
    if (tlsServer?.listening) tlsServer.close(closed);
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
