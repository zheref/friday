"use client";

import { Pencil } from "lucide-react";

import { isComposing } from "@/lib/keys";

import { Glyph } from "./icons";
import { MarkdownEditor, MarkdownView } from "./Markdown";

export interface InlineFieldProps {
  editing: boolean;
  value: string;
  /** A save is in flight: no second one, and no cancelling it. */
  saving: boolean;
  onEdit: () => void;
  onChange: (v: string) => void;
  onSave: () => void;
  onCancel: () => void;
  /** The edit button, so focus can return to it. */
  editRef?: React.Ref<HTMLButtonElement>;
}

/** Selecting text to copy, or using a link, isn't asking to edit. */
function clickToEdit(e: React.MouseEvent, onEdit: () => void) {
  if ((e.target as Element | null)?.closest?.("a, button, input, label")) return;
  if (typeof window !== "undefined" && window.getSelection?.()?.toString()) return;
  onEdit();
}

function EditButton({ what, onEdit, editRef }: { what: string; onEdit: () => void; editRef?: React.Ref<HTMLButtonElement> }) {
  return (
    <button ref={editRef} type="button" className="btn-ghost shrink-0 px-1.5 py-1" onClick={onEdit} aria-label={`Edit ${what}`} title={`Edit ${what}`}>
      <Glyph icon={Pencil} />
    </button>
  );
}

function Actions({ what, saving, onSave, onCancel, keys }: { what: string; saving: boolean; onSave: () => void; onCancel: () => void; keys: string }) {
  return (
    <div className="flex items-center gap-2">
      <button type="button" className="btn-accent py-1 text-xs" disabled={saving} onClick={onSave} aria-label={`Save ${what}`}>
        {saving ? "Saving…" : "Save"}
      </button>
      <button type="button" className="btn-ghost text-xs" disabled={saving} onClick={onCancel} aria-label={`Cancel editing ${what}`}>
        Cancel
      </button>
      <span className="text-[11px] text-muted">
        <span className="kbd">{keys}</span> save · <span className="kbd">Esc</span> cancel
      </span>
    </div>
  );
}

/** Escape leaves the editor, not the panel around it. */
function onEscape(e: React.KeyboardEvent, onCancel: () => void) {
  if (e.key !== "Escape" || isComposing(e)) return false;
  e.preventDefault();
  e.stopPropagation();
  onCancel();
  return true;
}

export function TitleField({ editing, value, saving, onEdit, onChange, onSave, onCancel, editRef }: InlineFieldProps) {
  if (!editing) {
    return (
      <div className="flex min-w-0 items-start gap-2">
        <h2
          className="min-w-0 flex-1 cursor-text break-words text-lg font-semibold tracking-tight text-ink [overflow-wrap:anywhere]"
          onClick={(e) => clickToEdit(e, onEdit)}
          title="Click to edit"
        >
          {value}
        </h2>
        <EditButton what="title" onEdit={onEdit} editRef={editRef} />
      </div>
    );
  }
  return (
    <div
      className="space-y-2"
      onKeyDown={(e) => {
        if (onEscape(e, onCancel)) return;
        if (e.key !== "Enter" || isComposing(e) || (e.target as Element).tagName === "BUTTON") return;
        e.preventDefault();
        e.stopPropagation();
        onSave();
      }}
    >
      <input autoFocus className="field text-base font-semibold" value={value} maxLength={300} onChange={(e) => onChange(e.target.value)} aria-label="Title" />
      <Actions what="title" saving={saving} onSave={onSave} onCancel={onCancel} keys="↵" />
    </div>
  );
}

interface BodyFieldProps extends InlineFieldProps {
  /** What it is called: "body" of a task, "notes" of a recurring item. */
  what?: string;
  empty?: string;
  placeholder?: string;
}

export function BodyField({
  editing,
  value,
  saving,
  onEdit,
  onChange,
  onSave,
  onCancel,
  editRef,
  what = "body",
  empty = "No description. Click to add one.",
  placeholder = "Context, acceptance criteria, - [ ] checklists, links…",
}: BodyFieldProps) {
  const label = what[0].toUpperCase() + what.slice(1);
  if (!editing) {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="label">{label}</span>
          <EditButton what={what} onEdit={onEdit} editRef={editRef} />
        </div>
        <div className="min-w-0 cursor-text break-words rounded-md border border-line bg-surface-2/50 px-4 py-3 [overflow-wrap:anywhere]" onClick={(e) => clickToEdit(e, onEdit)} data-task-body>
          {value.trim() ? <MarkdownView source={value} /> : <p className="text-sm text-muted">{empty}</p>}
        </div>
      </div>
    );
  }
  return (
    <div
      className="space-y-2"
      onKeyDown={(e) => {
        if (onEscape(e, onCancel)) return;
        if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || isComposing(e)) return;
        e.preventDefault();
        e.stopPropagation(); // the panel's own ⌘↵ would save a second time
        onSave();
      }}
    >
      <MarkdownEditor autoFocus label={label} value={value} placeholder={placeholder} onChange={onChange} />
      <Actions what={what} saving={saving} onSave={onSave} onCancel={onCancel} keys="⌘↵" />
    </div>
  );
}
