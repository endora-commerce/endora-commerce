---
'@endora-commerce/contracts': minor
---

`UrlAddressSource` has an optional `changedIds(event, payload)` method. It answers which entities of the source's type a change event may have moved: a list of ids, `[]` when the event cannot move an address, or `'*'` for every entity of the type. A source without it behaves as before, and each of its change events counts for the whole type. `parseUrlAddressSource` refuses a `changedIds` that is not a method.

The `page` variant of `CmsContentChange` has an optional `pageIds`: the ids of the pages a write wrote, and of the descendants whose address it can move.
