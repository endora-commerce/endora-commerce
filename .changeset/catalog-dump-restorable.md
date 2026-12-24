---
"@endora-commerce/mod-catalog": patch
---

A dump of the database restores with its products. The function behind the admin's product name keys no longer looks its helper up by a bare name, which `pg_restore` could not find. A migration replaces the function; it does not rewrite the products table.
