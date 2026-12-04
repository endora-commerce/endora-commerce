---
"@endora-commerce/cli": minor
---

**`endora generate` refuses a sibling overlay's port that the consumer does not declare** (issue #1952;
`specs/190-overlay-full-modules/contracts/overlay-ports.md` §5).

**Breaking change.** An overlay module that resolves `lazyPort(ctx, '<name>')`, where `<name>` is a
port a sibling overlay module of the same deployment provides, now gets a new divergence finding,
`undeclared-port-dependency`. It has severity `error`, so `endora generate` and `check:divergence`
exit non-zero, after writing their artefacts. The finding names the consumer, the provider and the
port, at the call's file and line. It is raised whatever the consumer imports, including when it
uses a local copy of the interface instead of `import type` from the sibling's `ports.ts`, which
the overlay boundary analysis never saw. Before upgrading, declare the provider in the consumer's
manifest:

```ts
export const manifest = defineModuleManifest({
  id: 'acme_reports',
  // New requirement: the overlay module that provides `loyaltyReadPort`.
  dependencies: ['acme_loyalty'],
  // …
});
```

A dependency reached through another overlay module also counts. So does an
`acknowledgedDependencies` entry (`{ moduleId, port }`) or a `nonBindingDependencies` entry
(`{ moduleId, name }`) for that port. This is the same rule as this repository's
`check:port-dependencies`. Manifests are read as literals: a `dependencies` list or an entry that
is not written as literals declares nothing. Ports consumed from core modules or installed
packages are unchanged.

`DivergenceFindingKind` and `DIVERGENCE_REMEDIES` (`@endora-commerce/cli/lib/divergence.js`) gain
`'undeclared-port-dependency'`. `@endora-commerce/cli/lib/overlay-boundary.js` exports
`readManifestPortEdges` and `ManifestPortEdge`.
