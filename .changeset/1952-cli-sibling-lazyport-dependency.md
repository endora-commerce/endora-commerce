---
"@endora-commerce/cli": minor
---

**`endora generate` refuses a sibling overlay's port that the consumer does not declare** (issue #1952;
`specs/190-overlay-full-modules/contracts/overlay-ports.md` §5).

**Breaking change.** Suppose an overlay module resolves a name that a sibling overlay module of the
same deployment registers, and its manifest does not declare that sibling. It now gets a new
divergence finding, `undeclared-port-dependency`. The finding has severity `error`, so
`endora generate` and `check:divergence` exit non-zero, after writing their artefacts. It names the
consumer, the provider and the name, at the resolution's file and line.

The resolutions are read the way this repository's `check:port-dependencies` reads them, through
the shared `resolutionsIn` of `@endora-commerce/cli/lib/port-registrations.js`:

- `lazyPort(ctx, '<name>')` called by name, through an import alias (`import { lazyPort as lp }`),
  through a local binding of it, or through a namespace (`kernel.lazyPort(…)`);
- every container cradle read: `ctx.cradle<C>().name`, a destructured cradle, and a factory's cradle
  parameter.

The finding is raised whatever the consumer imports. That includes a consumer that uses a local copy
of the interface instead of `import type` from the sibling's `ports.ts`, which the overlay boundary
analysis never saw.

Before upgrading, declare the provider in the consumer's manifest:

```ts
export const manifest = defineModuleManifest({
  id: 'acme_reports',
  // New requirement: the overlay module that provides `loyaltyReadPort`.
  dependencies: ['acme_loyalty'],
  // …
});
```

Any of these also counts as declaring the provider, as in `check:port-dependencies`:

- a dependency reached through another overlay module;
- an `acknowledgedDependencies` entry on that name (`{ port }`);
- a `nonBindingDependencies` entry on that name (`{ name }`), whichever module it names.

Manifests are read as literals: a `dependencies` list or an entry that is not written as literals
declares nothing. Names consumed from core modules or installed packages are unchanged.

The divergence report now records a `port-consumed` entry for a core port resolved through an
aliased, rebound or namespaced `lazyPort`, which it used to miss. Such an entry needs a reason in
`divergence.ts`, as a bare `lazyPort` call always did.

API changes:

- `DivergenceFindingKind` and `DIVERGENCE_REMEDIES` (`@endora-commerce/cli/lib/divergence.js`) gain
  `'undeclared-port-dependency'`.
- `@endora-commerce/cli/lib/overlay-boundary.js` exports `readManifestPortEdges` and
  `ManifestPortEdge`.
- `@endora-commerce/cli/lib/port-registrations.js` exports `resolutionsIn`, `lazyPortCallees` and
  `isLazyPortCall`.
- `resolvedNames` now also reads an aliased, rebound or nested-namespace `lazyPort` call.
