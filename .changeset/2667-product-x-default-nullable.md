---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

**Breaking.** The product detail response's `paths.xDefault` (`productPagePathsSchema`) is now `string | null`. The catalog sends `null` when the product is not available to anonymous visitors in the channel's default language: that address answers 404, so no `hreflang="x-default"` should point at it. The sitemap already left it out in that case.

**Breaking (ruling D-307).** Code that assigns `paths.xDefault` to a `string` no longer compiles against this release of `@endora-commerce/contracts`. That includes the product page of a storefront scaffolded before it: `alternateLanguages` in `app/(catalog)/p/[slug]/resolution.ts` returns `Record<string, string>` and holds `'x-default': paths.xDefault`. Replace that line with a guard:

```ts
...(paths.xDefault !== null ? { 'x-default': paths.xDefault } : {}),
```

A storefront already built against the previous release keeps working, because Next skips a `null` entry in `alternates.languages`. An older backend always sends a string.
