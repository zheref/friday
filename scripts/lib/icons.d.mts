// Types for scripts/lib/icons.mjs (plain JS, imported by test/icons.test.ts).
export type IconVariant = "any" | "maskable" | "apple" | "small" | "portal";
export declare const MARK_CENTER: [number, number];
export declare const MARK_RADIUS: number;
export declare const SAFE_ZONE: number;
export declare const CORE_CENTER: [number, number];
export declare const SMALL_SHIFT: [number, number];
export declare const SCALE: Record<IconVariant, number>;
export declare function variant(master: string, kind: IconVariant): string;
export declare const OUTPUTS: [string, IconVariant, number | number[]][];
export declare const SVG_OUTPUTS: [string, IconVariant][];
export declare function ico(images: { size: number; png: Buffer }[]): Buffer;
export declare function pngSize(buf: Buffer): [number, number];
export declare function stripPng(buf: Buffer): Buffer;
export declare function pngChunks(buf: Buffer): string[];
