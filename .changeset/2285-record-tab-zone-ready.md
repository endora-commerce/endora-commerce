---
"@endora-commerce/admin-kit": minor
"@endora-commerce/mod-catalog": patch
---

Add optional `ready` to `useRecordTabZone` so a host can defer count loaders until its
zone props are filled in. Omit it or pass `true` for the previous behaviour. The product
editor passes `ready: type !== null`, so a contributed tab without `match` no longer runs
its count twice on first load (`productType: ''` then the real type).
