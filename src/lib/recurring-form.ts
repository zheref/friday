// The recurring item form's values, and what saving them sends. Pure, so tests cover it directly.
import { DEFAULT_TIMEZONE, type RecurringItem } from "./recurring";
import type { Draft, SaveGate } from "./draft";
import type { InlineField } from "./inline-edit";
import type { RecurringUpdate } from "./storage/types";

export type RecurringFormValue = Pick<RecurringItem, "title" | "notes" | "cadence" | "weekdays" | "timezone" | "active"> & {
  /** As typed; only used by a monthly item. */
  monthDay: string;
  /** "" for any time. */
  timeOfDay: string;
};

export const recurringForm = (item: RecurringItem | null): RecurringFormValue => ({
  title: item?.title ?? "",
  notes: item?.notes ?? "",
  cadence: item?.cadence ?? "weekly",
  weekdays: item?.weekdays.length ? item.weekdays : [1],
  monthDay: String(item?.monthDay ?? 1),
  timeOfDay: item?.timeOfDay ?? "",
  timezone: item?.timezone ?? DEFAULT_TIMEZONE,
  active: item?.active ?? true,
});

/** Why this schedule can't be saved, in the form's words; null when it can. The server has the last word. */
export function formProblem({ cadence, monthDay, weekdays, timezone }: RecurringFormValue): string | null {
  const day = Number(monthDay);
  if (cadence === "monthly" && !(Number.isInteger(day) && day >= 1 && day <= 31)) return "The day of the month is 1 to 31";
  if (cadence === "weekly" && !weekdays.length) return "Pick at least one weekday";
  // The server knows which zones exist; this browser may not.
  return timezone.trim() ? null : "The timezone is a name like America/Bogota";
}

/**
 * What to send. A new item (`opened` null) sends everything; an edit sends only the fields that
 * differ from what the form opened with, so it never undoes a change made elsewhere meanwhile. The
 * days go along with a new cadence, which can't do without them.
 */
export function recurringChanges(opened: RecurringFormValue | null, form: RecurringFormValue): RecurringUpdate {
  const differs = (k: keyof RecurringFormValue) => !opened || String(form[k]).trim() !== String(opened[k]).trim();
  const cadence = differs("cadence");
  return {
    ...(differs("title") && { title: form.title.trim() }),
    ...(differs("notes") && { notes: form.notes }),
    ...(cadence && { cadence: form.cadence }),
    ...(form.cadence === "weekly" && (cadence || differs("weekdays")) && { weekdays: form.weekdays }),
    ...(form.cadence === "monthly" && (cadence || differs("monthDay")) && { monthDay: Number(form.monthDay) }),
    ...(differs("timeOfDay") && { timeOfDay: form.timeOfDay || null }),
    ...(differs("timezone") && { timezone: form.timezone.trim() }),
    ...(differs("active") && { active: form.active }),
  };
}

type TextDraft = Draft<{ title: string; body: string }>;
export interface SaveTextIO {
  /** The draft now, as of its latest render. */
  draft: () => TextDraft;
  gate: SaveGate;
  /** PATCH the item; false when it was refused or failed. */
  send: (input: RecurringUpdate) => Promise<boolean>;
  refused: (why: string) => void;
}

/**
 * Save the title and notes being edited in an item's pane. The fields that follow the server again;
 * null when nothing was saved. While a save is on its way nothing counts as unchanged: the draft may
 * equal the copy from before it, and be the correction of what it is storing.
 */
export async function saveText(fields: readonly InlineField[], { draft, gate, send, refused }: SaveTextIO): Promise<InlineField[] | null> {
  if (gate.busy) return null;
  const { value, base, revs } = draft();
  const title = value.title.trim();
  if (fields.includes("title") && !title) return refused("Title can’t be empty"), null;
  const input: RecurringUpdate = {
    ...(fields.includes("title") && title !== base.title && { title }),
    ...(fields.includes("body") && value.body !== base.body && { notes: value.body }),
  };
  if (Object.keys(input).length) {
    gate.tryStart();
    if (!(await send(input).finally(() => gate.end()))) return null;
  }
  // Stored, or never different; not what was typed in since.
  return fields.filter((f) => draft().revs[f] === revs[f]);
}
