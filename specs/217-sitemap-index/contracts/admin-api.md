# Contract: admin API and the SEO screen's sitemap card

All routes keep `requireAdmin('catalog:write')` (no new permission code; the admin permission
manifest is unchanged). Schemas in `packages/contracts/src/seo.ts` (extended, additive).

## 1. `GET /api/v1/admin/seo/sitemap` (existing, extended)

`sitemapChannelStatusSchema` keeps `salesChannelCode`, `salesChannelName`, `storefrontUrl`,
`storefrontUrlSource`, `generatedAt` (= `last_built_at`), `urlCount` (total), `byteSize` (total), and
gains:

```ts
state: z.enum(['not_built', 'queued', 'building', 'built', 'failed']),
advertised: z.enum(['yes', 'closed', 'noindex']),
lastFailedAt: z.string().datetime().nullable(),
lastError: z.string().nullable(),
fileCount: z.number().int(),
indexUrl: z.string().url(),
/** Other active channel codes resolving to the same storefront host (FR-062). */
sharedHostWith: z.array(z.string()),
```

## 2. `GET /api/v1/admin/seo/sitemap/:channelCode/files` (new)

`{ data: Array<{ name, type, part, urlCount, byteSize, lastModified, renderedAt }> }` for the served
generation, every type (an absent contributor's files are shown with `withheld: true`). Unknown
channel ⇒ `404`.

## 3. `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` (existing, now asynchronous)

`202 { data: { salesChannelCode, state: 'queued' | 'building' } }`; enqueues `build:<channelId>`
(BullMQ de-duplicates: a second call while one is queued returns the same state). With no queue in the
composition the build runs inline and answers `200` with `state: 'built'` (tests). Unknown channel ⇒
`404`.

## 4. `GET /api/v1/admin/seo/sitemap/:channelCode/status` (existing, extended as §1's row)

## 5. `GET /api/v1/admin/seo/sitemap/:channelCode/xml?file=<name>&download=1` (existing, extended)

No `file` ⇒ the index (as before, one document). `file` ⇒ that file. `download` keeps its meaning;
the filename is `sitemap-<channelCode>.xml` or `<channelCode>-<name>`. `Cache-Control: no-store`.
`pending` ⇒ `409 SITEMAP_NOT_BUILT` (new error code, declared in the manifest `errorCodes`, sentences in
`i18n/{en,pl}.json`).

## 6. The card (`packages/modules/seo/src/admin/pages/SeoPage.tsx`)

- Table columns: channel, sitemap address (with address source), state badge, last built, files,
  URLs, size, actions (rebuild, preview index, download index).
- Row expands (`Collapsible`) into a file table: file name, type label, URLs, size, last modified,
  preview, download.
- `Alert` (warning) on a row with `sharedHostWith` non-empty; `Alert` (info) when `advertised` is not
  `yes` explaining why no file is listed.
- Polls `GET …/status` every 5 s while a row is `queued` or `building`; stops on unmount.
- States: loading skeleton, empty (no active channel), error with retry, per-row busy.
- Every string under `seo.sitemap.*` in `packages/modules/seo/i18n/{en,pl}.json`; type labels through
  `defineEnumLabels` (`products`, `categories`, `cms`, `blog`). This map is copy, not a list of types
  (FR-082): an unlabelled type — spec 218's `landing` before `seo` adds its label — is shown by its
  code, and nothing else on the card depends on the map. The `type` is typed `string`, not a union.
- Palette: `open-seo` keywords gain `sitemap index`, its `keywordsKey` bundle gains the Polish
  keywords.
