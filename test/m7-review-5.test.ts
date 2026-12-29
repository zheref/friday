// M7 Codex pass 5 — regressions: the denylist notices every change to its file, and matches names
// whatever their case, in any script.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, test } from "node:test";

import { assertAllowedByDenylist, DENYLIST_MESSAGE, denylistTest } from "../src/lib/denylist.ts";
import { HttpError } from "../src/lib/http-error.ts";

let dir: string;
let list: string;
const saved = process.env.FRIDAY_DENYLIST_FILE;
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-deny-"));
  list = path.join(dir, "deny.txt");
  process.env.FRIDAY_DENYLIST_FILE = list;
});
after(() => {
  process.env.FRIDAY_DENYLIST_FILE = saved;
  fs.rmSync(dir, { recursive: true, force: true });
});
afterEach(() => fs.rmSync(list, { force: true }));

const status = (text: string) => {
  const log = console.error;
  console.error = () => {};
  try {
    assertAllowedByDenylist({ title: text });
    return 200;
  } catch (e) {
    assert.ok(e instanceof HttpError);
    if (e.status === 422) assert.equal(e.message, DENYLIST_MESSAGE);
    return e.status;
  } finally {
    console.error = log;
  }
};

describe("P1 · cached terms are never used past a change to the file", () => {
  test("losing read permission: 503 from the next write on, until it is given back", { skip: process.getuid?.() === 0 && "root reads everything" }, () => {
    fs.writeFileSync(list, "zorblatt\n");
    assert.deepEqual([status("fine"), status("Zorblatt")], [200, 422]); // cached now
    fs.chmodSync(list, 0o000);
    assert.deepEqual([status("fine"), status("fine")], [503, 503]);
    fs.chmodSync(list, 0o600);
    assert.deepEqual([status("fine"), status("Zorblatt")], [200, 422]);
  });

  test("an in-place edit of the same size with its modification time put back", async () => {
    const at = new Date("2026-01-01T00:00:00.000Z");
    fs.writeFileSync(list, "zorblatt\n");
    fs.utimesSync(list, at, at);
    const first = fs.statSync(list);
    assert.deepEqual([status("Zorblatt"), status("Quuxleys")], [422, 200]);
    await new Promise((r) => setTimeout(r, 20)); // past any coarse filesystem clock
    fs.writeFileSync(list, "quuxleys\n");
    fs.utimesSync(list, at, at);
    const second = fs.statSync(list);
    assert.deepEqual([second.mtimeMs, second.size, second.ino], [first.mtimeMs, first.size, first.ino], "nothing else tells them apart");
    assert.deepEqual([status("Zorblatt"), status("Quuxleys")], [200, 422]);
  });
});

describe("P1 · matching ignores case in any script", () => {
  const cases: [term: string, texts: string[]][] = [
    ["ΟΣ", ["ΟΣabc", "xος", "οσ", "Οσα"]], // final sigma depends on what follows
    ["οδός", ["ΟΔΌΣ", "ΟΔΌΣ-1"]],
    ["Straße", ["STRASSE", "strasse", "STRAẞE", "die Straßen"]],
    ["STRASSE", ["Straße", "straẞe"]],
    ["İzmir", ["izmir", "IZMIR", "İZMİR"]],
    ["Жуковский", ["ЖУКОВСКИЙ", "жуковский"]],
    ["Łódź", ["ŁÓDŹ", "ło\u0301dz\u0301"]], // composed or not
    ["Ünal", ["U\u0308NAL", "ünal"]],
    ["Աբև", ["ԱԲԵՒ"]], // an Armenian ligature
    ["ﬁrma", ["FIRMA", "Firma"]],
    ["ＡＢＣ", ["abc"]], // full width
    ["東京", ["東京支社"]],
    ["zorblatt", ["Zor\u200Bblatt", "ZOR\u00ADBLATT"]], // invisible characters
  ];
  test("a protected name is found in every case variant", () => {
    for (const [term, texts] of cases) {
      fs.writeFileSync(list, `${term}\n`);
      for (const text of texts) assert.equal(status(text), 422, `${term} in ${JSON.stringify(text)}`);
    }
  });

  test("other words still pass", () => {
    fs.writeFileSync(list, ["ΟΣ", "Straße", "Łódź", "İzmir"].join("\n"));
    for (const text of ["ΟΤΕ", "Strase", "Lodz", "İzmar", "plain text"]) assert.equal(status(text), 200, text);
  });

  test("every character matches its own upper and lower case", () => {
    const wrong: string[] = [];
    const letters = Array.from({ length: 0x1ffff }, (_, i) => i + 0x21)
      .filter((i) => i < 0xd800 || i > 0xdfff)
      .map((i) => String.fromCodePoint(i))
      .filter((c) => c.toLowerCase() !== c || c.toUpperCase() !== c);
    assert.ok(letters.length > 2500);
    // Each between two q's, so only a variant of a listed letter can match.
    fs.writeFileSync(list, letters.map((c) => `q${c}q`).join("\n"));
    const denied = denylistTest();
    for (const c of letters) for (const v of [c.toUpperCase(), c.toLowerCase()]) if (!denied(`q${v}q`)) wrong.push(c);
    assert.deepEqual([...new Set(wrong)], []);
  });
});
