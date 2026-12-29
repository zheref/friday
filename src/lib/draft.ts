// An editor's draft with per-field edit revisions. Pure: components keep one in a reducer.
//
//   value  what the editor shows
//   base   the newest SERVER copy the draft is measured against
//   revs   for each field the user has touched, how many times it has been edited
//
// A field is "touched" from the user's first edit to it until a save confirms exactly that
// revision. Newer server copies (rebase) replace only untouched fields. Comparing values with
// the base can't tell "untouched" from "changed back to the original"; revisions can, so a
// correction typed while a save is in flight survives that save's confirmation.

export type Revs<T> = Partial<Record<keyof T, number>>;

export interface Draft<T extends object> {
  value: T;
  base: T;
  revs: Revs<T>;
}

export const openDraft = <T extends object>(base: T): Draft<T> => ({ value: base, base, revs: {} });

/** The user edited these fields. */
export function editDraft<T extends object>(d: Draft<T>, patch: Partial<T>): Draft<T> {
  const revs = { ...d.revs };
  for (const k of Object.keys(patch) as (keyof T)[]) revs[k] = (revs[k] ?? 0) + 1;
  return { ...d, value: { ...d.value, ...patch }, revs };
}

/** A newer server copy arrived: untouched fields follow it; touched ones keep the user's value. */
export function rebaseDraft<T extends object>(d: Draft<T>, incoming: T): Draft<T> {
  const value = { ...incoming };
  for (const k of Object.keys(d.revs) as (keyof T)[]) value[k] = d.value[k];
  return { value, base: incoming, revs: d.revs };
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * What a save should send: the touched fields (of `fields`) whose value differs from the base.
 * Fields the user never touched are never sent, so a save can't revert someone else's change.
 * `norm` maps a field's value before comparing and sending (e.g. "" → null).
 */
export function draftChanges<T extends object>(
  d: Draft<T>,
  fields: readonly (keyof T)[],
  norm: (k: keyof T, v: unknown) => unknown = (_k, v) => v,
): Partial<T> {
  const out: Partial<T> = {};
  for (const k of fields) {
    if (!(k in d.revs)) continue;
    const v = norm(k, d.value[k]);
    if (!same(v, norm(k, d.base[k]))) out[k] = v as T[keyof T];
  }
  return out;
}

/**
 * The revisions a save actually submits: those of the fields in `changes` only. A touched field
 * that isn't sent (edited back to the base value) must not be confirmed by this save — it is
 * still the user's, and a later edit to it must still be saved.
 */
export function submittedRevs<T extends object>(d: Draft<T>, changes: Partial<T>): Revs<T> {
  const out: Revs<T> = {};
  for (const k of Object.keys(changes) as (keyof T)[]) if (k in d.revs) out[k] = d.revs[k];
  return out;
}

/**
 * A save of the revisions in `sent` succeeded (and `rebaseDraft` has applied the saved copy).
 * Fields not edited again since are untouched once more; fields edited while the save was in
 * flight stay touched — their newer value is still the user's.
 */
export function confirmDraft<T extends object>(d: Draft<T>, sent: Revs<T>): Draft<T> {
  const revs = { ...d.revs };
  for (const k of Object.keys(sent) as (keyof T)[]) if (revs[k] === sent[k]) delete revs[k];
  return { ...d, revs };
}

export type DraftAction<T extends object> =
  | { t: "open"; base: T }
  | { t: "edit"; patch: Partial<T> }
  | { t: "rebase"; incoming: T }
  | { t: "confirm"; sent: Revs<T> };

/** The draft as a React reducer. */
export function draftReducer<T extends object>(d: Draft<T>, a: DraftAction<T>): Draft<T> {
  switch (a.t) {
    case "open":
      return openDraft(a.base);
    case "edit":
      return editDraft(d, a.patch);
    case "rebase":
      return rebaseDraft(d, a.incoming);
    case "confirm":
      return confirmDraft(d, a.sent);
  }
}

/** The newer of two copies of a record, by version (updatedAt). */
export function newer<T extends { updatedAt: string }>(a: T, b: T | null | undefined): T {
  return b && b.updatedAt > a.updatedAt ? b : a;
}

/**
 * One save at a time for an editor. A second Save (⌘S pressed again) while one is in flight is
 * refused rather than racing it: each save then confirms exactly the revisions IT submitted,
 * and whatever is still dirty afterwards is saved by the next one.
 */
export class SaveGate {
  private inFlight = false;
  get busy(): boolean {
    return this.inFlight;
  }
  /** Start a save; false if one is already running. */
  tryStart(): boolean {
    if (this.inFlight) return false;
    this.inFlight = true;
    return true;
  }
  end() {
    this.inFlight = false;
  }
}

/**
 * Saves an open record's draft so the LATEST desired state always lands. While a save is in
 * flight the draft's base is still the copy it opened from, so diffing a second save against
 * it is wrong: B in flight, the user reverts to A and saves — "A vs base A" is empty, the
 * editor would close, and the database would keep B. Instead a save requested mid-flight is
 * queued; when the first answers, the draft is rebased on the saved copy (base = B) and the
 * queued save diffs against THAT, sending A.
 *
 * After a save: clean → `done` (close the editor); still dirty without a new request → stays
 * open (the newer edits are the user's, unsaved). `alive` false (the editor closed or another
 * record opened) stops it before any further request.
 */
export class DraftSaver<T extends object> {
  private running = false;
  private again = false;
  private o: {
    draft: () => Draft<T>;
    send: (patch: Partial<T>) => Promise<T>;
    applied: (saved: T, sent: Revs<T>) => void;
    alive: () => boolean;
  };
  constructor(o: DraftSaver<T>["o"]) {
    this.o = o;
  }
  get busy(): boolean {
    return this.running;
  }

  /** Resolves "done" (clean: close), "dirty" (newer unsaved edits: keep open), "queued" or "stale". */
  async save(): Promise<"done" | "dirty" | "queued" | "stale"> {
    if (this.running) {
      this.again = true;
      return "queued";
    }
    this.running = true;
    try {
      for (;;) {
        this.again = false;
        if (!this.o.alive()) return "stale";
        const d = this.o.draft();
        const patch = draftChanges(d, Object.keys(d.base) as (keyof T)[]);
        if (!Object.keys(patch).length) return "done";
        const sent = submittedRevs(d, patch);
        const saved = await this.o.send(patch);
        if (!this.o.alive()) return "stale";
        this.o.applied(saved, sent);
        const after = confirmDraft(rebaseDraft(this.o.draft(), saved), sent);
        if (this.again) continue; // saved again mid-flight: send the latest (against base = saved)
        return Object.keys(draftChanges(after, Object.keys(after.base) as (keyof T)[])).length ? "dirty" : "done";
      }
    } finally {
      this.running = false;
      this.again = false;
    }
  }
}
