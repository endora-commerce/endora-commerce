---
"@endora-commerce/platform": patch
---

The platform's `@asteasolutions/zod-to-openapi` dependency moves from `^8.5.0` to `^9.1.0`. It is used only
to generate the OpenAPI document from the route schemas, and the generated document does not change.
Nothing a module or an overlay compiles against changes.
