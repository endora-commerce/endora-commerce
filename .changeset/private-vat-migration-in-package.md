---
"@endora-commerce/mod-organizations": patch
---

The migration that makes existing private persons `vat_payer` also runs where the module is installed
from its package. It was missing from the package's `migrations` array, so such an instance would have
skipped it.
