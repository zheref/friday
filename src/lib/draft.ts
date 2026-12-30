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

/** For an input whose text was just sent: empties it, unless something else was typed meanwhile. */
export const clearSent = (sent: string) => (now: string) => (now === sent ? "" : now);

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

/** Forget the user's edits to these fields: they follow the server copy again. */
export function revertDraft<T extends object>(d: Draft<T>, fields: readonly (keyof T)[]): Draft<T> {
  const value = { ...d.value };
  const revs = { ...d.revs };
  for (const k of fields) {
    value[k] = d.base[k];
    delete revs[k];
  }
  return { ...d, value, revs };
}

export type DraftAction<T extends object> =
  | { t: "open"; base: T }
  | { t: "edit"; patch: Partial<T> }
  | { t: "revert"; fields: readonly (keyof T)[] }
  | { t: "rebase"; incoming: T }
  | { t: "confirm"; sent: Revs<T> };

/** The draft as a React reducer. */
export function draftReducer<T extends object>(d: Draft<T>, a: DraftAction<T>): Draft<T> {
  switch (a.t) {
    case "open":
      return openDraft(a.base);
    case "edit":
      return editDraft(d, a.patch);
    case "revert":
      return revertDraft(d, a.fields);
    case "rebase":
      return rebaseDraft(d, a.incoming);
    case "confirm":
      return confirmDraft(d, a.sent);
  }
}

/** The newer of two copies of a record, by version (updatedAt). */
/**
 * The copy an open editor moves to (rebasing its untouched fields), or null to stay: a newer
 * one — or, after the workspace was replaced, whatever copy the next load brings, since a
 * restored record carries an OLDER timestamp than the one being edited.
 */
export function nextCopy<T extends { updatedAt: string }>(cur: T, fresh: T | undefined, replacedSince: boolean): T | null {
  if (!fresh || fresh === cur) return null;
  return replacedSince || fresh.updatedAt > cur.updatedAt ? fresh : null;
}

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

/** What one Save asked for: the draft's value and edit revisions at the moment it was clicked. */
interface SaveSnapshot<T> {
  value: T;
  revs: Revs<T>;
}

export interface DraftSaverIO<T extends object> {
  /** The editor's draft now (as of its latest action, not its latest render). */
  draft: () => Draft<T>;
  /** Create the record (it is new): its id, and the saved copy as a form. */
  create: (value: T) => Promise<{ id: string; saved: T }>;
  /** Patch the record: the saved copy as a form. */
  update: (id: string, patch: Partial<T>) => Promise<T>;
  /** A save landed: rebase the draft on `saved`, confirm the revisions it sent. */
  applied: (saved: T, sent: Revs<T>) => void;
  /** The editor that asked is still open and mounted. */
  alive: () => boolean;
}

export type SaveOutcome = "done" | "dirty" | "queued" | "stale";

/**
 * Saves one open record (new or existing) so exactly what the user asked for lands, in order.
 *
 * - Each Save is a SNAPSHOT of the draft when it was clicked. A Save while one is in flight
 *   queues its snapshot (a later one replaces it); nothing typed after a click is ever sent
 *   unless the user saves again.
 * - Each snapshot is diffed against the copy the previous save returned (the draft's rebased
 *   base), so "B in flight, revert to A, save" sends A after B.
 * - A new record's queued snapshot becomes a PATCH to the id the POST returned.
 * - A failed request's outcome is unknown (the server may have committed it), so the baseline
 *   is no longer trusted: the next save sends every touched field, equal to the base or not.
 * - It resolves "done" when the draft matches the last saved copy (close the editor), "dirty"
 *   when the user edited after their last Save (keep it open), "stale" once the editor closed
 *   or unmounted (nothing further is sent), "queued" for a Save that joined one in flight.
 */
export class DraftSaver<T extends object> {
  private io: DraftSaverIO<T>;
  private id: string | null;
  private running = false;
  private queued: SaveSnapshot<T> | null = null;
  private uncertain = false;
  constructor(io: DraftSaverIO<T>, id: string | null) {
    this.io = io;
    this.id = id;
  }
  get busy(): boolean {
    return this.running;
  }

  async save(): Promise<SaveOutcome> {
    const d = this.io.draft();
    const snap: SaveSnapshot<T> = { value: d.value, revs: { ...d.revs } };
    if (this.running) {
      this.queued = snap;
      return "queued";
    }
    this.running = true;
    try {
      for (let next: SaveSnapshot<T> | null = snap; next; ) {
        if (!this.io.alive()) return "stale";
        await this.send(next);
        if (!this.io.alive()) return "stale";
        next = this.queued;
        this.queued = null;
      }
      const now = this.io.draft();
      return Object.keys(draftChanges(now, Object.keys(now.base) as (keyof T)[])).length ? "dirty" : "done";
    } finally {
      this.running = false;
      this.queued = null;
    }
  }

  private async send(snap: SaveSnapshot<T>): Promise<void> {
    if (this.id === null) {
      const r = await this.io.create(snap.value);
      this.id = r.id;
      // A late answer for an editor that closed (another record may be open in it now) must
      // not touch that editor's draft: rebasing would replace its fields, confirming would
      // clear its edit revisions.
      if (this.io.alive()) this.io.applied(r.saved, snap.revs);
      return;
    }
    const v: Draft<T> = { value: snap.value, base: this.io.draft().base, revs: snap.revs };
    let patch: Partial<T>;
    if (this.uncertain) {
      patch = {};
      for (const k of Object.keys(snap.revs) as (keyof T)[]) patch[k] = snap.value[k];
    } else patch = draftChanges(v, Object.keys(v.base) as (keyof T)[]);
    if (!Object.keys(patch).length) return;
    let saved: T;
    try {
      saved = await this.io.update(this.id, patch);
    } catch (err) {
      this.uncertain = true; // it may have committed: don't trust the base any more
      throw err;
    }
    this.uncertain = false;
    if (this.io.alive()) this.io.applied(saved, submittedRevs(v, patch)); // (see create, above)
  }
}
