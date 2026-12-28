---
"@endora-commerce/platform": patch
"@endora-commerce/page-builder-core": patch
"@endora-commerce/cms-components": patch
---

The production dependencies moved to newer patch and minor versions. `@endora-commerce/platform` now depends on `@fastify/cookie` ^11.1.6, `@fastify/helmet` ^13.2.1, `argon2` ^0.45.3 and `@asteasolutions/zod-to-openapi` ^9.3.0; `@endora-commerce/page-builder-core` bundles `postcss` ^8.5.35; `@endora-commerce/cms-components` depends on `lucide-react` ^1.95.0. The module packages' development ranges follow the applications: Fastify ^5.12.10, MikroORM ^7.2.16, `@fastify/multipart` ^10.1.10, `pdfmake` ^0.3.16, `file-type` ^22.4.0, the AWS S3 client ^3.1195.0, `react-router-dom` ^7.18.8 and `lucide-react` ^1.95.0. Their peer ranges are unchanged. Tiptap and Meilisearch stay where they were.

**A malformed `Content-Type` is refused.** From Fastify 5.12.10, a request whose `Content-Type` header carries a parameter outside the HTTP grammar is answered `415 Unsupported Media Type` instead of being read as if the parameter were absent. `application/json; charset=utf-8` and `application/json;charset=UTF-8` are accepted as before; `application/json; charset = utf-8` (spaces around `=`), `application/json; charset` (a parameter with no value) and `application/json; charset=utf-8, text/plain` are refused. An ERP, PIM or API-key client that sends such a header has to correct it.

**PDF layout, in one case.** `pdfmake` 0.3.16 no longer lets long text in a cell that spans the whole row widen the automatic columns of a table that also has a fill column. Invoices are unaffected: their tables have no such row, and an invoice renders identically. A quote whose items table has spare width, such as one with no discounts, now gives that width to the product column, a few points wider, instead of spreading it over the other columns; wrapping, page breaks and figures are unchanged. A quote whose columns already fill the page, such as one with discount columns, renders identically. The update also moves line breaking to Unicode 18 and corrects breaking across differently styled runs of text, so a long line can wrap at a different word.

**Narrower ones.** Uploads to the assets library are typed by `file-type` 22.4.0, which recognises `newc` and `crc` cpio archives and no longer reports an IFF `FORM` file other than AIFF or AIFC as `audio/aiff`; such a file is stored with the type its upload declared. A cookie given a fractional `maxAge` is rounded down to whole seconds by `@fastify/cookie` 11.1.6 rather than refused.

No other change a shop or an operator would notice was found: cookie parsing, the response headers `@fastify/helmet` sends, multipart size limits and password hashing are unchanged, the OpenAPI document is byte-for-byte the same, no `lucide-react` icon the packages import was removed or renamed, and none of the MikroORM 7.2.14–7.2.16 corrections touches a query shape the platform was found to use.
