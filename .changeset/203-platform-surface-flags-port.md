---
"@endora-commerce/platform": minor
---

`_lifecycle` registers `surfaceFlagsReadPort`, the reader the module-presence payload's
`surfaceFlags` are built from, so a server-side consumer (the command palette) judges
`whenSetting` against the same values (`specs/203-quote-led-crm/` T057).
