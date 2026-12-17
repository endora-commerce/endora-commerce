# Contract: admin API and the SEO screen's sitemap card

All routes keep `requireAdmin('catalog:write')` (no new permission code; the admin permission
manifest is unchanged). Schemas in `packages/contracts/src/seo.ts` (extended, additive). Revised after
the architecture review of PR #2696 (2026-12-17): durable rebuild requests (B1), `withheld` rows that
exist (B2, N10), `origin_unconfigured` (S2), D-302 markers (S13).

## 1. `GET /api/v1/admin/seo/sitemap` (existing, extended)

`sitemapChannelStatusSchema` keeps `salesChannelCode`, `salesChannelName`, `storefrontUrl`,
`storefrontUrlSource`, `generatedAt` (= `last_built_at`), `urlCount` (total), `byteSize` (total), and
gains:

```ts
/** @extensible unknown values: show the value as text, with no state badge colour. */
state: sitemapAdminStateSchema,          // z.enum(['not_built', 'queued', 'building', 'built', 'failed'])
/**
 * Why the channel advertises no sitemap (`research.md` R-6 step 2).
 * @extensible unknown values: treat as not advertised and show the value as text.
 */
advertised: sitemapAdvertisedSchema,     // z.enum(['yes', 'closed', 'noindex', 'origin_unconfigured'])
lastFailedAt: z.string().datetime().nullable(),
lastError: z.string().nullable(),
fileCount: z.number().int(),
indexUrl: z.string().url(),
/** Other active channel codes resolving to the same storefront host (FR-062). */
sharedHostWith: z.array(z.string()),
```

## 2. `GET /api/v1/admin/seo/sitemap/:channelCode/files` (new)

```ts
{ data: Array<{
  name: string; type: string; part: number;
  contributorModuleId: string;
  urlCount: number; byteSize: number; lastModified: string; renderedAt: string;
  /** The contributor is installed but not effectively present: kept by every build, not served (R-11). */
  withheld: boolean;
}> }
```

For the served generation, every type. A withheld row is a row that exists: builds copy it forward
while its contributor is off (review B2), and the card shows it greyed with "withheld — <module> is
off". Unknown channel ⇒ `404`.

## 3. `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` (existing, now asynchronous)

`202 { data: { salesChannelCode, state: 'queued' | 'building' } }`; sets the channel's durable
`generation_requested_at` request if it is not set and wakes the worker (`research.md` R-3) — no job
with a fixed id. A second call while one is queued changes nothing and returns the same state; a call
while a build is **running** leaves a request that the next pass honours after it (FR-047). With no
queue in the composition the build runs inline and answers `200` with `state: 'built'` (tests).
Unknown channel ⇒ `404`.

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
  `yes` explaining why no sitemap is advertised — for `origin_unconfigured`, naming the fix (set the
  channel's storefront URL setting, or `STOREFRONT_BASE_URL`); `failed` shows `lastError`
  (`interrupted` for a killed build; the type and module for a missing source).
- Polls `GET …/status` every 5 s while a row is `queued` or `building`; stops on unmount.
- States: loading skeleton, empty (no active channel), error with retry, per-row busy.
- Every string under `seo.sitemap.*` in `packages/modules/seo/i18n/{en,pl}.json`; type labels through
  `defineEnumLabels` (`products`, `categories`, `cms`, `blog`). This map is copy, not a list of types
  (FR-082): an unlabelled type — spec 218's `landing` before `seo` adds its label — is shown by its
  code, and nothing else on the card depends on the map. The `type` is typed `string`, not a union.
- Palette: `open-seo` keywords gain `sitemap index`, its `keywordsKey` bundle gains the Polish
  keywords.
