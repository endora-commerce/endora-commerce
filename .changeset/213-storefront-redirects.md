---
'@endora-commerce/mod-url-redirects': patch
---

The module page describes how redirect rules answer on the reference storefront, which now applies them.

- **In force within about 15 seconds.** The storefront reads each channel's public map from `GET /api/v1/storefront/url-redirects/map` and asks again at most every 15 seconds, with `If-None-Match`. A rule answers before the language redirect, the sign-in page of a closed shop and the blog's own redirects, so an old address takes one redirect. A permanent answer carries `Cache-Control: public, max-age=3600`, a temporary one `private, no-store`.
- **`410`** answers the new page `/gone` (*This page no longer exists*, English and Polish) with status `410` and `X-Robots-Tag: noindex`. Only a `410` rule reaches it; a request for `/gone` itself answers the ordinary not-found page.
- **Trailing slash.** An address ending in `/` is matched without it, in one redirect. With no rule the storefront sends the same `308` to the address without the slash as before.
- **Rules only some buyers may follow.** On a would-be not-found product, category, blog or CMS address, a signed-in buyer's request asks `POST /api/v1/storefront/url-redirects/resolve` once: a `301` or `308` rule answers `308`, a `302` or `307` rule `307`. Negative answers are kept for 60 seconds per channel, address and session.
- **Off.** With the module off, or on with no rule, the storefront answers every address as it did before.

Upgrading a storefront built from the reference: take `middleware.ts`, `lib/redirects/`, `app/gone/page.tsx`, the `content.gone` messages in `lib/i18n/messages/content.ts` and the four routes that now call `notFoundOrRedirect()` (`app/(catalog)/c/[slug]/page.tsx`, `app/(catalog)/p/[slug]/resolution.ts`, `app/(content)/[...slug]/page.tsx`, `app/blog/[[...slug]]/page.tsx`); set `skipTrailingSlashRedirect: true` and the `/cms` redirects in `next.config.js`; add `'gone'` to `RESERVED_TOP_LEVEL_SEGMENTS` and `LANGUAGE_NEUTRAL_SEGMENTS` in `app/reserved-segments.ts`, and to the deployment's `cms.reserved_slug_segments` setting if you maintain one. A CMS page whose slug is `gone` is no longer reachable at `/gone`: search each channel's CMS page list for the slug `gone` before upgrading and give such a page another slug.
