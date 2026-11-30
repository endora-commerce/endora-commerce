---
'@endora-commerce/platform': patch
---

**The side-table verifier no longer refuses to boot after `module:uninstall --hard` of a package that declares `extends`** (issue #1982). A hard uninstall runs the package's `down()`, which drops its side tables, and deletes its `module_registrations` row. The package was still discovered, so its declaration still resolved, and the next boot stopped with `table-missing`.

`table-missing` is now exempt for a package whose schema is absent by design. The package must have no registration row, and none of its own migrations may be recorded in `mikro_orm_migrations`. The verifier reads the migration ownership from the ORM configuration. Every other rule still applies to every package: a broken foreign key, a missing cascade and an undeclared side table are refused as before. A package that is migrated but not yet installed is fully checked, and so is a module whose registration row is in any state. A core or overlay module is never exempt. The `module:schema-extensions list` row keeps its status. The exemption is looked up only when a package's table is missing, so the success path is still one catalog query.
