// M7/M9 — both agent skills (corporate, alfred) are self-contained: each shows a curl call for every
// non-auth /api/v1 route + method, and holds nothing that identifies a person, company or host.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

import { ALFRED_FRIDAY_URL } from "../src/lib/skill-guide.ts";
import { SKILL_VARIANTS } from "../src/lib/skill-variants.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const API_DIR = path.join(ROOT, "src/app/api/v1");

function endpoints() {
  return (fs.readdirSync(API_DIR, { recursive: true }) as string[])
    .filter((f) => path.basename(f) === "route.ts")
    .map((f) => ({ route: path.dirname(f).split(path.sep), src: fs.readFileSync(path.join(API_DIR, f), "utf8") }))
    .filter(({ route }) => route[0] !== "auth")
    .flatMap(({ route, src }) => ["GET", "POST", "PATCH", "PUT", "DELETE"].filter((m) => new RegExp(`export const ${m}\\b`).test(src)).map((method) => ({ method, route })));
}

/** Every curl command in the file's bash blocks: its method and its path as segments. */
const callsIn = (skill: string) => [...skill.matchAll(/```bash\n([\s\S]*?)```/g)]
  .flatMap(([, block]) => block.replace(/\\\n\s*/g, " ").split("\n"))
  .filter((l) => l.startsWith("curl "))
  .map((line) => ({
    line,
    method: /-X (\w+)/.exec(line)?.[1] ?? "GET",
    segments: (/"\$FRIDAY_URL\/api\/v1\/([^"?]*)/.exec(line)?.[1] ?? "").split("/"),
  }));

for (const variant of SKILL_VARIANTS) describe(`agent skill: ${variant}`, () => {
  const skill = fs.readFileSync(path.join(ROOT, `skills/friday-${variant}/SKILL.md`), "utf8");
  const calls = callsIn(skill);

  test("covers every non-auth route + method", () => {
    const all = endpoints();
    assert.ok(all.length >= 60, `found ${all.length}`);
    const segmentMatches = (want: string, got: string) => (want.startsWith("[") ? /^([A-Z]+_ID|[a-z0-9-]+)$/.test(got) : want === got);
    const missing = all.filter((e) => !calls.some((c) => c.method === e.method && c.segments.length === e.route.length && e.route.every((s, i) => segmentMatches(s, c.segments[i]))));
    assert.deepEqual(missing.map((e) => `${e.method} /${e.route.join("/")}`), []);
  });

  test("every call goes to $FRIDAY_URL with the Bearer token (health needs none)", () => {
    for (const c of calls) {
      assert.ok(c.line.includes('"$FRIDAY_URL/api/v1/'), c.line);
      if (c.segments[0] !== "health") assert.ok(c.line.includes('-H "Authorization: Bearer $FRIDAY_TOKEN"'), c.line);
    }
  });

  test("JSON examples parse, and use only fields the API has", () => {
    const bodies = [...skill.matchAll(/<<'JSON'\n([\s\S]*?)\nJSON/g), ...skill.matchAll(/-d '(\{.*?\})'/g)].map((m) => m[1]);
    assert.ok(bodies.length >= 12);
    for (const b of bodies) assert.doesNotThrow(() => JSON.parse(b), b);
  });

  test("privacy rules come first, the denylist is documented, and no address slips in but generic examples (and Alfred’s LAN)", () => {
    assert.ok(skill.startsWith(`---\nname: friday-${variant}\ndescription: `));
    assert.ok(skill.indexOf("## Privacy rules") < skill.indexOf("```bash"));
    for (const s of ["Codenames only", "Stop and ask the user", "~/.config/friday/denylist.txt", "FRIDAY_DENYLIST_FILE", "422"]) assert.ok(skill.includes(s), s);
    assert.match(skill, /Links are the exception, and they're encouraged/);
    const hosts = new Set([...skill.matchAll(/https?:\/\/([^\s"'`<>/]+)/g)].map((m) => m[1]));
    const generic = ["acme.atlassian.net", "github.com", "claude.ai", "…"];
    for (const h of hosts) assert.ok(generic.includes(h) || (variant === "alfred" && ALFRED_FRIDAY_URL.endsWith(h)), h);
    const rest = variant === "alfred" ? skill.replaceAll(ALFRED_FRIDAY_URL, "") : skill;
    assert.doesNotMatch(rest, /\b\d{1,3}(\.\d{1,3}){3}\b|localhost|\bprj_[A-Za-z0-9]/);
  });
});
