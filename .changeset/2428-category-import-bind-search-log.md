---
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-search": patch
---

A category import now binds each category it creates to the default sales channel inside the import itself, as a single create does. If one bind fails, no row of the file is applied, and a retry creates and binds every category again. A re-import also binds an existing category the file names when that category is in no sales channel. A `category.deleted.v1` event whose payload does not match its schema is now logged by `search` under the event name, with the reasons, instead of being dropped without a trace.
