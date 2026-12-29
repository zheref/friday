export const DEFAULT_TLS_PORT: number;
export type TlsConfig = { cert: string; key: string; port: number; error?: undefined } | { error: string; port?: undefined };
export function loadTlsConfig(env?: Record<string, string | undefined>, readFile?: (path: string) => string): TlsConfig | null;
