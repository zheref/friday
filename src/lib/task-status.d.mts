export type TaskStatus = "backlog" | "pending" | "ongoing" | "reviewing" | "testing" | "completed";
export type TaskStatusGlyph = "CircleDashed" | "Circle" | "CircleDot" | "ScanEye" | "FlaskConical" | "CircleCheck";
/** An old status that the six can't express; it is recorded in the task's history instead. */
export type FormerStatus = "blocked" | "cancelled";

export interface TaskStatusInfo {
  id: TaskStatus;
  label: string;
  description: string;
  glyph: TaskStatusGlyph;
  tone: string;
}
export declare const TASK_STATUS_INFO: readonly TaskStatusInfo[];
export declare const TASK_STATUSES: readonly TaskStatus[];
export declare const TASK_STATUS_LABEL: Readonly<Record<TaskStatus, string>>;
export declare const DEFAULT_TASK_STATUS: TaskStatus;
export declare const TASK_LIST_ORDER: readonly TaskStatus[];
export declare function isFinished(status: TaskStatus): boolean;
export declare function toggledStatus(status: TaskStatus): TaskStatus;
export declare function parseTaskStatus(value: unknown): { status: TaskStatus; former?: FormerStatus } | null;
