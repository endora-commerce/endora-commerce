---
"@endora-commerce/mod-seo": minor
"@endora-commerce/mod-import-export": minor
---

The admin screens of the SEO metadata sheet of categories and CMS pages (`specs/216-seo-metadata-import-export/`, PR-4b, first part).

- `@endora-commerce/mod-seo`: the SEO screen gains a **Recent imports** section at `/seo#recent-imports`. It lists the 20 most recent sheet imports with the time, the file, who imported it, the created, updated and removed counts and the status. **Undo import** asks first, stating the counts it is about to undo, then lists the overrides it left as they are because they changed since the import, each linking to the SEO editor of its page. An undo that restored nothing keeps the import undoable, and its button stays. A refused undo shows the `409 SEO_META_IMPORT_NOT_REVERTIBLE` sentence in the dialog and reads the list again. The section needs `catalog:write` and says so to an administrator without it. It keeps working while `import_export` is off; only its link to the import centre goes. English and Polish.
- `@endora-commerce/mod-seo` and `@endora-commerce/mod-import-export`: the command palette finds the SEO screen and the import/export centre by "SEO import", "SEO export" and "meta", and in Polish by "import SEO", "eksport SEO" and "metadane".
- `@endora-commerce/mod-seo`: the module page documents undoing an import, in English and Polish.
