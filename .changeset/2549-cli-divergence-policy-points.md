---
"@endora-commerce/cli": patch
---

`endora generate` now gives an instance's divergence analysis what the installed module packages'
manifests declare. Before, an overlay module that contributed to a core policy point
(`policyContributions` with `ctx.policyParticipants`) failed `generate`, and so the admin build,
with `[unowned-policy-point] … which no manifest in the tree declares`, although the composed
instance evaluates the participant.

- Each installed package's manifest is imported through its `.` export, as palette coverage and
  the admin forms already do. Four maps are built from it: the declared policy points with their
  combiners, the core modules (a package whose name and module id are in this CLI's release
  index, the boot's `core` origin), the hookable actions and the field sets. An overlay
  participation is recorded as a `policy-participant` entry owned by the point's module, and a
  `command-hook` or `form-override` entry now names the module that declares its subject instead
  of `null`. A manifest that cannot be imported stops `generate` with exit 2 and names the package.
- `readDivergenceDeclaration` (`@endora-commerce/cli/lib/divergence-artefacts.js`) reads
  `policyParticipantGrants`, which it dropped before. Grants are recorded, and a grant naming a core
  module is `policy-grant-not-a-package`. `formOverrideGrants` and `policyParticipantGrants` share
  one reader and a new `GrantTable` type.
- `INSTANCE_BOUNDARY_NOTES` no longer lists the hooked action's owner or the overridden field
  set's owner as unrecorded, because an instance report now records both.
