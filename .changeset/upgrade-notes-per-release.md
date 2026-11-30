---
"@endora-commerce/cli": patch
---

`endora upgrade` (and `upgrade --finish`), reporting a wiring file it left alone because it was
edited by hand, now links the steps of the 0.113.0 upgrade notes —
https://docs.commerce.endora.software/upgrading-an-instance/0.113.0/#after-0-113-0-steps — instead
of naming "the 0.113.0 upgrade note". Each release's upgrade notes are now a page of their own on
the documentation site; *Upgrading an instance* keeps the general guide, lists every release
newest first, and keeps the old `#after-0-1xx-0` and section anchors as links to the new pages.
