// Types for the parts of the CLI that tests import (bin/friday.mjs stays plain JS).
export class UsageError extends Error {}
export type Flags = Record<string, string | boolean | string[]>;
export type Resolved =
  | { help: true; topic?: string; flags: Flags }
  | { help?: undefined; fn: (ctx: { pos: string[]; flags: Flags }) => Promise<void>; pos: string[]; flags: Flags };
export function parse(argv: string[]): { pos: string[]; flags: Flags };
export function switchesFor(resource?: string, action?: string): Set<string>;
export function positionalLimit(resource: string, action?: string): number;
export function resolve(argv: string[]): Resolved;
export function isEntryPoint(argv1?: string, moduleUrl?: string): boolean;
export function safeDownloadName(filename: unknown): string;
/** "METHOD /route/:id" → the `friday` command that calls it. */
export const ROUTE_COVERAGE: Record<string, string>;
export const HELP_SECTIONS: Record<string, string>;
export function helpText(resource?: string): string;
/** Validated server base URL (origin + path); throws UsageError for a query, fragment, credentials or non-http(s) URL. */
export function parseServerUrl(raw: string, source?: string): string;
