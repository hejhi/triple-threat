# Correctness and design

Find defects, design flaws, and coverage gaps with a concrete consequence:

- Subtle bugs: boundary/empty inputs, error paths, ordering, concurrency/races, resource leaks, invalid state transitions, data loss or corruption, dropped validation/error handling, and broken callers or invariants.
- Contract gaps: behavior contradicting an authored spec, type signature, or stated intent.
- Performance: realistic bottlenecks (repeated I/O, N+1 queries, superlinear work on unbounded input, blocking hot paths, unbounded memory growth).
- Accessibility (UI code): semantics, labels, keyboard access, focus, contrast, motion.
- Test coverage: untested non-trivial branches, error or state paths, and tautological tests that cannot fail.
- Design: logic in the wrong layer, leaky internals, invariants left to convention where types or signatures can enforce them, and departures from project conventions.
