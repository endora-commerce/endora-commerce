---
"@endora-commerce/contracts": minor
---

`AuditReferenceResolver.resolve(ids, language?)` and `AuditReferenceRegistryPort.resolve(referenceType, ids, language?)` take an optional trailing `language`, the language the reader is answered in (any language enabled on the Languages screen). The recent-activity card passes the request's language, so a resolver can name a row in it.

An existing resolver compiles and behaves as before: `resolve: async (ids) => …` keeps working and simply ignores the language. A resolver that names rows per language reads it: `resolve: async (ids, language) => rows.map((row) => ({ id: row.id, label: pickLocalized(row.name, language) || row.code, url }))`. A caller of the registry may keep `registry.resolve('product', ids)`, or pass `registry.resolve('product', ids, await request.responseLanguage())`.
