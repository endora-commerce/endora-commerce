---
'@endora-commerce/platform': minor
---

**An undeclared side table is refused** (`specs/187-side-table-extensions/` FR-031, OR-8, T060; issue #1837; announced in 0.113.0).

**Breaking change.** `ENTITY_EXTENSION_UNDECLARED_POLICY` (on `./db`) is now `'refuse'`; it was `'warn'` in 0.113.0. A table whose primary key is a cascading foreign key to a custom-field host's primary key, mapped by an entity of a composed module whose manifest does not declare it, now fails `migrateUpVerified` (the run rolls back) and the boot (`composeApp` refuses to start) with `EntityExtensionDriftError`, rule `undeclared-entity-extension`. The finding names the module, the table and the entry to add. Declare it in the owning module's manifest before upgrading:

```ts
export const manifest = defineModuleManifest({
  id: 'acme_erp',
  // The host's module must be a dependency, directly or through another one (rule `host-not-a-dependency`).
  dependencies: ['organizations'],
  // New: one entry per side table, `<ownerModuleId>.<EntityClassName>` and the table name.
  extends: [{ entity: 'organizations.Organization', table: 'acme_erp_organization_keys' }],
  // …
});
```

Under 0.113.0 every such table was logged as an `undeclared-entity-extension` warning and listed with status `undeclared` by `module:schema-extensions list`, so you can find all of them before you upgrade. A table no composed module maps (`unowned-entity-extension`) is still only a warning. The `warn` value remains in `EntityExtensionUndeclaredPolicy` and stays injectable through the `policy` option of `inspectEntityExtensions`, `verifyEntityExtensions` and `migrateUpVerified` (`EntityExtensionMigrateOptions`). There is no environment variable or boot option to restore `warn` at boot, so an instance that cannot declare its tables yet stays on 0.113.x until it has. Under `refuse` the finding's text no longer ends in "— it is refused from the next release".
