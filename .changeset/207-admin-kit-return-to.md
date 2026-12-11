---
"@endora-commerce/admin-kit": patch
---

`readReturnTo` and `withReturnTo` refuse a return address that carries a control character or whitespace. A browser drops tabs and line breaks from a URL before reading it, so `/<tab>/evil.example` was followed as `//evil.example`, another host. Addresses the admin builds are percent-encoded and unaffected.
