---
"@endora-commerce/admin-kit": patch
---

`DeclaredFormNotices` now always renders its polite live region (`role="status"`,
`aria-live="polite"`), empty and visually hidden until there is a notice (issue #2060). It used to
render nothing until a notice arrived, so the region was mounted already carrying its text — a
module switched off, a slot discarded on `COMMAND_EXTENSION_UNCLAIMED` — and screen readers did
not reliably announce it (WCAG 4.1.3). The notice is now written into the region that was already
there; the warning banner inside it is static, so it is announced once. No prop or export changes;
a host keeps rendering `<DeclaredFormNotices />` where it did.
