---
'@endora-commerce/contracts': minor
'@endora-commerce/admin-kit': patch
---

**`@endora-commerce/contracts` and `@endora-commerce/admin-kit`.** `Puzzle` joins the admin icon allowlist: `KnownIconNameSchema` gains the name and `resolveIcon` maps it to the lucide component, the pair a declared icon needs in one change. A consumer holding its own exhaustive `Record<KnownIconName, …>` adds an entry for it.
