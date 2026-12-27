---
"@endora-commerce/mod-addresses": minor
---

An address can be updated against the version it was read at: the check is made under a lock on the row, so of two saves at the same moment one is refused. The phone number can be removed with `phone: null` (#1294).
