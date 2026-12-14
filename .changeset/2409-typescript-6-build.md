---
"@endora-commerce/admin-kit": patch
"@endora-commerce/admin-shell": patch
"@endora-commerce/cms-components": patch
"@endora-commerce/contracts": patch
"@endora-commerce/mod-admin-users": patch
"@endora-commerce/mod-assets-library": patch
"@endora-commerce/mod-blog": patch
"@endora-commerce/mod-carts": patch
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-crm": patch
"@endora-commerce/mod-custom-fields": patch
"@endora-commerce/mod-customers": patch
"@endora-commerce/mod-delivery-methods": patch
"@endora-commerce/mod-document-templates": patch
"@endora-commerce/mod-forms": patch
"@endora-commerce/mod-import-export": patch
"@endora-commerce/mod-inventory": patch
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-megamenu": patch
"@endora-commerce/mod-mfa": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-organizations": patch
"@endora-commerce/mod-payment-methods": patch
"@endora-commerce/mod-price-lists": patch
"@endora-commerce/mod-product-feeds": patch
"@endora-commerce/mod-projects": patch
"@endora-commerce/mod-promotions": patch
"@endora-commerce/mod-pwa": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-related-payers": patch
"@endora-commerce/mod-returns": patch
"@endora-commerce/mod-sales-channels": patch
"@endora-commerce/mod-seo": patch
"@endora-commerce/mod-settings": patch
"@endora-commerce/mod-tasks": patch
"@endora-commerce/mod-transactional-emails": patch
"@endora-commerce/page-builder-admin": patch
"@endora-commerce/page-builder-core": patch
---

Built with TypeScript 6.0 (`typescript` `^6.0.3`, was `^5.9.3`). No exported symbol, signature
or type changes. What the published files differ in:

- **Declarations, `@endora-commerce/contracts` only.** A few `z.ZodEnum<…>` object types — in
  `megamenu`, `page-builder-props`, `product-feeds` and `promotions`, `megamenuPresentationSchema`
  among them — list their members in another order (`link` before `catalog`, for example).
  TypeScript treats the reordered object types as the same type, so code compiled against 0.115.0
  compiles unchanged. No other package's `.d.ts` changes.
- **JavaScript, every package listed here.** TypeScript 6 drops comments written inside JSX
  expressions, such as an `eslint-disable-next-line` before an element. Nothing else in the emitted
  code differs.

The declarations still compile under TypeScript 5.9, so a consumer does not have to move to read
them. One thing a TypeScript 6 consumer can meet that it did not before, though the files are as
0.115.0 shipped them: `PageBuilderEditor` (`@endora-commerce/mod-cms/admin-ui`) and the email
editor (`@endora-commerce/page-builder-admin`) import `@puckeditor/core/puck.css` and
`@endora-commerce/cms-components/styles.css` for their side effect, and `tsc` copies those imports
into the emitted `.d.ts`. TypeScript 6 checks them (`noUncheckedSideEffectImports`), so a program
compiling those declarations with `skipLibCheck: false` and no `*.css` declaration reports TS2882
there. A Vite program has one through `vite/client`; any other declares
`declare module '*.css';`.

The four module admin layers that import a stylesheet for its side effect (`cms`,
`document_templates`, `forms`, `newsletter`) declare it for their own build in a
`src/admin/stylesheets.d.ts`, which `tsc` does not emit.
