// Side-effect shim imported before `igc-xc-score`, whose dependency graph reads
// Node's `global` at module evaluation time in browser bundles.
(globalThis as { global?: unknown }).global ??= globalThis;

export {};
