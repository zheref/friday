export declare const REMOTE_ADDR_HEADER: "x-friday-remote-addr";
export declare const MIN_TOKEN_LENGTH: 16;
export declare const TRUSTED_WRAPPER_MARK: unique symbol;
export declare function trustedWrapperActive(): boolean;

export interface AccessConfig {
  /** The configured token, or null when the gate is off. Never log or return this. */
  token: string | null;
  /** When true, loopback requests must authenticate too. */
  authLoopback: boolean;
  /** Set when configuration exists but is unusable; the gate then fails closed. */
  error: string | null;
  /** Where the token came from (for diagnostics; never the value). */
  source: "env" | "file" | "none";
  /** True only when scripts/serve.mjs vouches for REMOTE_ADDR_HEADER; otherwise no loopback exemption. */
  trustedRemoteAddr: boolean;
}

export declare function parseDotenv(text: string): Record<string, string>;
export declare function expandHome(p: string): string;
export declare function loadAccessConfig(
  env?: Record<string, string | undefined>,
  readFile?: (p: string) => string,
  trustedRemoteAddr?: boolean,
): AccessConfig;
