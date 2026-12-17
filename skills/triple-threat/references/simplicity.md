# Simplicity

Use critical, subtractive reasoning through the lens of an unfamiliar maintainer or API consumer to find:

- Code or types that add unnecessary cognitive load.
- Defensive checks, overly wide internal signatures, and error plumbing for variants no caller supplies.
- Special cases, flags, modes, or guards added to an existing flow, whether for a feature or to patch individual symptoms (including earlier rounds' fixes), where a different state model or ownership boundary eliminates them or the bug class.
- Premature abstractions, wrappers, options, or indirection with no current use or a single use inline code serves as clearly.
- Duplicate logic, reimplemented repository helpers or standard-library/platform/dependency features, or dependencies added for a few lines.
- Unused exports, dead files, or redundant config entries.
- Redundant tests or tests coupled to private implementation details instead of observable behavior.

Always ask whether a structural simplification removes a class of issues. Follow the preservation boundaries in [Oracle checks](oracle-checks.md). Shorter is not simpler if it is harder to read.
