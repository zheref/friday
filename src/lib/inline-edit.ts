// The task panel's click-to-edit fields. Pure, so tests drive exactly what the panel runs: a field
// is shown until the user asks to edit it, and only a save or a cancel closes its editor.

export const INLINE_FIELDS = ["title", "body"] as const;
export type InlineField = (typeof INLINE_FIELDS)[number];
/** The fields open in an editor. A task always opens with none. */
export type Editing = Readonly<Record<InlineField, boolean>>;
export const VIEWING: Editing = Object.freeze({ title: false, body: false });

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
