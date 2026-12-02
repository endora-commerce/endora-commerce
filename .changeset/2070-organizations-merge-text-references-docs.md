---
"@endora-commerce/mod-organizations": patch
---

The module documentation states that an Organization reference held as text, or behind a
discriminator column, is not detected by the merge coverage check and must be declared in
`merge.participates` (with `polymorphic: { discriminator, value }` where it applies), with an
example, in English and Polish.
