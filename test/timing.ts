// Shared tolerances for the performance regression tests. They run in parallel with the rest of
// the suite, so wall-clock time varies with load: absolute ceilings get a slack factor, and
// growth ratios a floor (a sub-millisecond baseline makes "8× the small input" meaninglessly
// tight). Every regression these tests guard was measured well above both.

/** Multiplier for absolute time ceilings (override with TIMING_SLACK=1 for a strict local run). */
export const SLACK = Number(process.env.TIMING_SLACK ?? 2.5);

/** The most a 4×-larger input may take: 8× the smaller one (linear ≈ 4×, quadratic ≈ 16×). */
export const linearCeiling = (small: number, factor = 8) => Math.max(small * factor, 30);
