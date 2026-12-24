---
'@endora-commerce/mod-seo': minor
'@endora-commerce/mod-i18n': patch
'@endora-commerce/contracts': minor
---

The SEO screen's sitemap card shows each channel's sitemap files, the state of its build and every problem with its fix.

- **`@endora-commerce/mod-seo`** — a row per active channel with its index address, whether `robots.txt` names it and why not, its state (not built, queued, building, built, failed) and its files, addresses and size. Expanding a row lists the files with their type, addresses, size and last change, each with a preview and a download; a file of a module that is off is shown as withheld. *Rebuild* answers at once, the row follows the build and the screen says how it ended — rebuilt, failed, or ended without a new sitemap; a queued rebuild is not asked for twice, a channel that lists no sitemap offers none, and a row whose state cannot be read three times is no longer followed. The index's preview and download are in the row's action menu, and a failed preview or download is said on its row. A storefront URL that is not set, a host that does not match, a failed or interrupted rebuild and two channels on one host are each shown on the row with what to do; a host nobody reported is a quiet line in the opened row. On a narrow screen the files and size move into the opened row and the actions stay in view. New admin routes: `GET /api/v1/admin/seo/sitemap/:channelCode/files`, and `?file=` on `GET /api/v1/admin/seo/sitemap/:channelCode/xml`. `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` now answers `409 SITEMAP_NOT_ADVERTISED` (`details.advertised` says why) for a channel that lists no sitemap and asks for nothing, where it used to answer as if a rebuild had run. The *Open SEO* palette action is also found by "sitemap index". While Redis is slow, the changes waiting to be marked are held as at most 10,000 ids per type; above that the whole type is marked.
- **`@endora-commerce/mod-i18n`** — the card's strings moved into the `seo` bundle: the `seo.sitemap.*` keys of the shared `core` bundle are removed.
- **`@endora-commerce/contracts`** — `ERROR_CODES.SITEMAP_NOT_ADVERTISED`, declared by `seo`.
