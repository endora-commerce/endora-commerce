---
"@endora-commerce/cli": patch
---

The overlay boundary analysis (`@endora-commerce/cli/lib/overlay-boundary.js`) reads an overlay
manifest's `dependencies` array written `[…] as const`, with `satisfies`, or in parentheses — and a
`manifest` object written in parentheses — the same as a bare literal. `readManifestDependencies`
used to answer `null` for those spellings, so `endora generate` and `check:module-boundary` reported a
correct `import type` from a declared sibling's `ports.ts` as `declared-dependency`. A list that is
not a literal underneath — a name or a spread, with or without `as const` — still answers `null` and
still fails closed.
