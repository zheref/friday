// Types for the parts of the CLI that tests import (bin/friday.mjs stays plain JS).
export class UsageError extends Error {}
export type Flags = Record<string, string | boolean | string[]>;
export function parse(argv: string[]): { pos: string[]; flags: Flags };
export function switchesFor(resource?: string, action?: string): Set<string>;
export function positionalLimit(resource: string, action?: string): number;
export function resolve(argv: string[]): { help: true; flags: Flags } | { help?: undefined; fn: (ctx: { pos: string[]; flags: Flags }) => Promise<void>; pos: string[]; flags: Flags };
export function isEntryPoint(argv1?: string, moduleUrl?: string): boolean;
export function safeDownloadName(filename: unknown): string;
