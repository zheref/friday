export const metadata = { title: "Friday · offline" };

export default function Offline() {
  return (
    <main className="grid min-h-dvh place-items-center p-8">
      <div className="max-w-sm text-center">
        <div className="mx-auto mb-6 size-10 rounded-full border-2 border-cyan/70 shadow-[0_0_24px_rgb(34_211_238/0.35)]">
          <div className="mx-auto mt-[13px] size-2.5 rounded-full bg-amber" />
        </div>
        <h1 className="text-lg font-semibold tracking-tight">Friday is offline</h1>
        <p className="mt-2 text-sm text-muted">
          The local server isn’t reachable. Start it with <code className="font-mono text-ink-2">npm run start</code> and
          reload — your data is safe in <code className="font-mono text-ink-2">~/.friday-data</code>.
        </p>
      </div>
    </main>
  );
}
