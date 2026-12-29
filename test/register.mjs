// Lets node:test import the app's TypeScript sources directly (Node >= 24 strips types natively):
//   * "@/x"            → <repo>/src/x
//   * extensionless    → tries .ts, .tsx, /index.ts
//   * "server-only"    → empty stub (that package throws outside React Server Components)
//   * "next/server"    → next/server.js (CommonJS, no exports map)
import { register } from "node:module";

register("./resolve-hooks.mjs", import.meta.url);
