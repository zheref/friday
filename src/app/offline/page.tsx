import type { Metadata } from "next";

import { RetryButton } from "./RetryButton";

export const metadata: Metadata = { title: "Friday · offline", robots: { index: false } };

/**
 * Shown by the service worker when a page can't be reached and isn't in the app-shell cache —
 * and instead of the sign-in page, which is never cached. It holds no workspace data.
 */
export default function Offline() {
  return (
    <main className="grid min-h-dvh place-items-center p-8">
      <div className="max-w-sm text-center">
        <div className="mx-auto mb-6 size-10 rounded-full border-2 border-cyan/70 shadow-[0_0_24px_rgb(34_211_238/0.35)]">
          <div className="mx-auto mt-[13px] size-2.5 rounded-full bg-amber" />
        </div>
        <h1 className="text-lg font-semibold tracking-tight">Friday is offline</h1>
        <p className="mt-2 text-sm text-muted">
          This device can’t reach the Friday server right now — your network is down, or the server isn’t running. Nothing
          is lost: your workspace lives on the server, not in this browser.
        </p>
        <p className="mt-2 text-xs text-muted">
          Running it yourself? Start it with <code className="font-mono text-ink-2">npm run start</code> in the Friday folder.
        </p>
        <RetryButton />
      </div>
    </main>
  );
}
