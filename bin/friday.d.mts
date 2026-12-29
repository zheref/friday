// Types for the parts of the CLI that tests import (bin/friday.mjs stays plain JS).
export class UsageError extends Error {}
export function parse(argv: string[]): { pos: string[]; flags: Record<string, string | boolean | string[]> };
export function safeDownloadName(filename: unknown): string;
