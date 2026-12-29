import "server-only";

import { DEFAULT_MAX_UPLOAD_MB } from "./files";

/** The upload size cap: FRIDAY_MAX_UPLOAD_MB (default 50). */
export function maxUploadBytes(): number {
  const mb = Number(process.env.FRIDAY_MAX_UPLOAD_MB ?? DEFAULT_MAX_UPLOAD_MB);
  return Math.floor((Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_UPLOAD_MB) * 1024 * 1024);
}

/** The multi-project bundle size cap: FRIDAY_MAX_BUNDLE_MB (default 8). */
export function maxBundleBytes(): number {
  const mb = Number(process.env.FRIDAY_MAX_BUNDLE_MB ?? 8);
  return Math.floor((Number.isFinite(mb) && mb > 0 ? mb : 8) * 1024 * 1024);
}
