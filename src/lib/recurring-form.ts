// The recurring item form's values, and what saving them sends. Pure, so tests cover it directly.
import { DEFAULT_TIMEZONE, type RecurringItem } from "./recurring";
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
