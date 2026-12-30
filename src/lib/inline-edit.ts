// The task panel's click-to-edit fields. Pure, so tests drive exactly what the panel runs: a field
// is shown until the user asks to edit it, and only a save or a cancel closes its editor.
import { isComposing } from "./keys";

export const INLINE_FIELDS = ["title", "body"] as const;
export type InlineField = (typeof INLINE_FIELDS)[number];
/** The fields open in an editor. A task always opens with none. */
export type Editing = Readonly<Record<InlineField, boolean>>;
export const VIEWING: Editing = Object.freeze({ title: false, body: false });

/** What the user has going in the panel, taken when "save everything" starts and again when it's done. */
export interface PanelState {
  revs: Partial<Record<string, number>>;
  editing: Editing;
  /** The estimate as typed; null when it isn't being typed. */
  estimateText: string | null;
}

/** What stays open once everything in `start` is saved: whatever was opened or typed since. */
export function afterSave(start: PanelState, end: PanelState): Pick<PanelState, "editing" | "estimateText"> {
  const typed = (f: InlineField) => end.revs[f] !== undefined && end.revs[f] !== start.revs[f];
  const open = (f: InlineField) => end.editing[f] && (!start.editing[f] || typed(f));
  return { editing: { title: open("title"), body: open("body") }, estimateText: end.estimateText === start.estimateText ? null : end.estimateText };
}

/** Save every open field. What is open afterwards, or null when nothing was saved. */
export async function saveOpen(now: () => PanelState, save: (fields: readonly InlineField[]) => Promise<boolean>): Promise<Editing | null> {
  const start = now();
  const open = INLINE_FIELDS.filter((f) => start.editing[f]);
  if (!open.length || !(await save(open))) return null;
  return afterSave(start, now()).editing;
}

type PanelKey = Parameters<typeof isComposing>[0] & { key: string; metaKey: boolean; ctrlKey: boolean; preventDefault(): void; stopPropagation(): void };
/** The panel's own shortcuts. Keys of an IME composition are the IME's: they stop here. */
export function panelKeys(e: PanelKey, on: { save: () => void; escape: () => void }) {
  if (isComposing(e)) return e.stopPropagation();
  if ((e.metaKey || e.ctrlKey) && (e.key === "s" || e.key === "Enter")) {
    e.preventDefault();
    on.save();
  }
  if (e.key === "Escape") {
    e.stopPropagation();
    on.escape();
  }
}

export interface InlineEditIO {
  editing: () => Editing;
  setEditing: (next: Editing) => void;
  /** Whether a save is in flight: its text is on the way, so it can't be cancelled any more. */
  saving: () => boolean;
  /** Put the field's draft back to the saved value. */
  revert: (field: InlineField) => void;
  /** Save these fields' drafts. True: stored (or nothing had changed); false: refused or failed. */
  save: (fields: readonly InlineField[]) => Promise<boolean>;
}

export class InlineEdit {
  private readonly io: InlineEditIO;
  constructor(io: InlineEditIO) {
    this.io = io;
  }
  open(field: InlineField) {
    this.io.setEditing({ ...this.io.editing(), [field]: true });
  }
  /** Back to viewing, without the changes. False when there was nothing to cancel. */
  cancel(field: InlineField): boolean {
    if (!this.io.editing()[field] || this.io.saving()) return false;
    this.io.revert(field);
    this.io.setEditing({ ...this.io.editing(), [field]: false });
    return true;
  }
  /** Save and go back to viewing; a save that fails keeps the editor open with what was typed. */
  async save(field: InlineField): Promise<boolean> {
    const ok = await this.io.save([field]);
    if (ok) this.io.setEditing({ ...this.io.editing(), [field]: false });
    return ok;
  }
}
