---
'@endora-commerce/mod-assets-library': minor
---

New port `storedObjectErasurePort`: another module's erasure pass deletes a file that module stored, one by one. It gets no access to the store; a file whose locator does not begin with the module's id is refused.
