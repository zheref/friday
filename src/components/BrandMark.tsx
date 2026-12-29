// Friday's mark (the briefcase with the AI-core clasp) for use inside the app: the same geometry
// as #mark in public/icons/friday.svg, without the tile. Small sizes (the sidebar) get the
// optical variant the favicon uses: heavier strokes, no band. test/icons.test.ts keeps this
// in step with the master.

export function BrandMark({ className = "", detailed = false }: { className?: string; detailed?: boolean }) {
  const stroke = detailed ? 28 : 40;
  return (
    <svg viewBox="80 84 352 352" className={className} aria-hidden="true" focusable="false">
      <path
        d={detailed ? "M200 178v-24a28 28 0 0 1 28-28h56a28 28 0 0 1 28 28v24" : "M196 178v-24a28 28 0 0 1 28-28h64a28 28 0 0 1 28 28v24"}
        fill="none"
        stroke="#22d3ee"
        strokeWidth={stroke}
        strokeLinecap="round"
      />
      <rect x="102" y="178" width="308" height="216" rx="46" fill="none" stroke="#22d3ee" strokeWidth={stroke} />
      {detailed && <path d="M118 272h88M306 272h88" stroke="#22d3ee" strokeOpacity="0.5" strokeWidth="14" strokeLinecap="round" />}
      <circle cx="256" cy="272" r={detailed ? 44 : 50} fill="#0b0d12" stroke="#22d3ee" strokeWidth={detailed ? 18 : 26} />
      <circle cx="256" cy="272" r={detailed ? 18 : 26} fill="#f59e0b" />
    </svg>
  );
}
