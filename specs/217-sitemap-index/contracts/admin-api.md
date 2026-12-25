# Contract: admin API and the SEO screen's sitemap card

All routes keep `requireAdmin('catalog:write')` (no new permission code; the admin permission
manifest is unchanged). Schemas in `packages/contracts/src/seo.ts` (extended, additive). Revised after
the architecture review of PR #2696 (2026-12-17): durable rebuild requests (B1), `withheld` rows that
exist (B2, N10), `origin_unconfigured` (S2), D-302 markers (S13).

## 1. `GET /api/v1/admin/seo/sitemap` (existing, extended)

`sitemapChannelStatusSchema` keeps `salesChannelCode`, `salesChannelName`, `storefrontUrl`,
`storefrontUrlSource`, `generatedAt` (= `last_built_at`), `urlCount` (total), `byteSize` (total), and
gains:

Every `@extensible` comment below belongs, in the code, on the exported `type … = z.infer<…>` alias of
that enum's own exported schema — which is where D-302 reads it (re-review nit; `research.md` R-20).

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
/**
 * Why the last build or refresh failed (owner ruling OQ-12); `null` when the last one succeeded.
 * @extensible unknown values: show as a failure with the code as text.
 */
failureCode: sitemapFailureCodeSchema.nullable(),  // z.enum(['source_missing', 'interrupted', 'redirects_unreadable', 'render_error', 'error'])
/** With `source_missing`: the content type that has no source and the module that should contribute it. */
missingSource: z.object({ type: z.string(), contributorModuleId: z.string() }).nullable(),
/** Completion time of the served sitemap, and its age in seconds at the time of the answer. */
servedGeneratedAt: z.string().datetime().nullable(),
servedAgeSeconds: z.number().int().nonnegative().nullable(),
/** Host seen on storefront sitemap requests vs the configured one (owner ruling OQ-11, R-21). */
hostCheck: z.object({
  /**
   * `ok`: a request reporting the configured host seen in the last 24 h, and none reporting another
   * in the last hour or since it; `mismatch`: a request reporting another host in the last hour, or
   * in the last 24 h with no request reporting the configured host after it; `unchecked`: no request
   * reported its host in the last 24 h (a storefront that does not send `x-sitemap-request-host`, or
   * no traffic) — the check says nothing, so the screen must not show `ok` (final review D4). A
   * mismatch recorded while another storefront host was configured is not counted (FR-065 as ruled
   * on 2026-12-25).
   * @extensible unknown values: show as a warning with the code as text.
   */
  state: sitemapHostCheckStateSchema,     // z.enum(['ok', 'mismatch', 'unchecked'])
  configuredHost: z.string().nullable(),
  seenHost: z.string().nullable(),
  lastMismatchAt: z.string().datetime().nullable(),
  lastMatchAt: z.string().datetime().nullable(),
}),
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
queue in the composition the build runs inline and answers `200` with the state it ended in — `built`,
or `failed` with the row's failure (tests). A channel that lists no sitemap (`advertised` is not `yes`)
is refused with `409 SITEMAP_NOT_ADVERTISED`, `details: { advertised }`, and nothing is asked for: its
pass would build nothing and leave the served generation, so the call would report the old one as new
(declared in the manifest `errorCodes`, sentences in `i18n/{en,pl}.json`). Unknown channel ⇒ `404`.

## 4. `GET /api/v1/admin/seo/sitemap/:channelCode/status` (existing, extended as §1's row)

## 5. `GET /api/v1/admin/seo/sitemap/:channelCode/xml?file=<name>&download=1` (existing, extended)

No `file` ⇒ the index (as before, one document). `file` ⇒ that file. `download` keeps its meaning;
the filename is `sitemap-<channelCode>.xml` or `<channelCode>-<name>`. `Cache-Control: no-store`.
`pending` ⇒ `409 SITEMAP_NOT_BUILT` (new error code, declared in the manifest `errorCodes`, sentences in
`i18n/{en,pl}.json`).

## 6. The card (`packages/modules/seo/src/admin/pages/SeoPage.tsx`)

- Table columns: channel, sitemap address (with address source; "—" when the storefront URL is not
  configured), state badge, last built, files, URLs, size, actions (rebuild, named for its channel; preview
  index and download index in the row's action menu, named for its channel). Rebuild is unavailable
  while the row is `queued`; while `building` it stays available, and the rebuild it asks for runs after.
  It is unavailable too while `advertised` is not `yes` (§3 refuses it): `aria-disabled`, so it keeps
  focus, and described by the row's own notice of why no sitemap is listed.
- Narrower than the card's `@3xl` container width, files and size leave the table for the opened row;
  the actions cell sticks to the table's right edge, so it stays in view while the table scrolls
  sideways; the address wraps after its origin, else anywhere (`overflow-wrap: anywhere`), in a column
  with a minimum width.
- Row expands (`Collapsible`) into a file table: file name, type label, URLs, size, last modified,
  preview, download.
- `Alert` (warning) on a row with `sharedHostWith` non-empty, naming the other channels by name; `Alert`
  (info) titled "Sitemap not listed" when `advertised` is `closed` or `noindex`, explaining why no
  sitemap is advertised.
- **Problem states, each with a title and its fix** (owner rulings OQ-11, OQ-12; `research.md` R-21) —
  shown as an `Alert` (error) on the row and as the row's badge, never only in a tooltip:

  | State (when) | Title | Fix / body |
  | --- | --- | --- |
  | `advertised: 'origin_unconfigured'` | "Storefront URL not set" | "Enter this channel's Storefront URL in Settings → Sales channels, or ask your hosting team to set the deployment's default storefront address (`STOREFRONT_BASE_URL`). Until then this channel has no sitemap and robots.txt lists none." |
  | `hostCheck.state: 'mismatch'` | "Host header does not match" | "A sitemap request reported host {seenHost}, but this channel's storefront URL is {configuredHost}; that request was told to retry later. If {seenHost} is your storefront's address, the proxy in front of it must pass on the address the visitor asked for, in the X-Forwarded-Host or the Host header. The host is reported by the requester and is not verified. Last reported {lastMismatchAt}." |
  | `failureCode: 'source_missing'` | "Sitemap rebuild failed" | "The {missingSource.type} content of module {missingSource.contributorModuleId} did not register a sitemap source. The sitemap built {servedAge} ago is still served. Check the module's boot log, then rebuild." |
  | `failureCode: 'interrupted'` | "Sitemap rebuild was interrupted" | "The worker stopped during the rebuild; it is retried automatically. The sitemap built {servedAge} ago is still served." |
  | `failureCode: 'redirects_unreadable'` | "Redirect rules could not be read" | "The sitemap was not rebuilt, because it could have listed addresses that redirect. The rebuild is retried automatically within minutes; if this message stays, check the server log for `seo.sitemap.build_failed`. The sitemap built {servedAge} ago is still served." |
  | `failureCode: 'render_error'` / `'error'` | "Sitemap rebuild failed" | "Server message: “{lastError}.” Rebuild, or check the server log for `seo.sitemap.build_failed`. The sitemap built {servedAge} ago is still served." — `lastError` is the server's untranslated sentence, so it is framed as quoted |
  | unknown code (D-302) | the code as text | "See the server log." |

  `hostCheck.state: 'unchecked'` is not a problem state, and a healthy shop nobody asked for a sitemap
  in 24 h is in it too: no alert and no badge on the row (final review D4), but a muted line in the
  opened row of a channel that lists a sitemap — "Host not checked. No sitemap request in the last 24
  hours said which address it came in on, so this screen cannot confirm the storefront address. That is
  normal when nobody has asked for the sitemap; if this stays after you open the sitemap address, see
  Sitemap in the SEO documentation." The header a storefront sends (`x-sitemap-request-host`) is named
  in the documentation, not on the screen.

  `servedAge` is formatted from `servedAgeSeconds` with the screen's relative-time formatter; with no
  served sitemap the sentence reads "No sitemap is served yet."
- **i18n keys** (each in `SEO/i18n/en.json` **and** `pl.json`, the Polish written by the implementer and
  asserted present by T063): `seo.sitemap.problem.originUnconfigured.title`, `….body`;
  `seo.sitemap.problem.hostMismatch.title`, `….body`; `seo.sitemap.hostUnchecked.title`, `….body`; `seo.sitemap.problem.sourceMissing.title`,
  `….body`; `seo.sitemap.problem.interrupted.title`, `….body`; `seo.sitemap.problem.redirectsUnreadable.title`, `….body`; `seo.sitemap.problem.buildFailed.title`,
  `….body`; `seo.sitemap.problem.unknown.body`; `seo.sitemap.servedAge`, `seo.sitemap.notServedYet`;
  `seo.sitemap.state.{notBuilt,queued,building,built,failed}`;
  `seo.sitemap.advertised.{yes,closed,noindex,originUnconfigured}`.
- Polls `GET …/status` every 5 s while a row is `queued` or `building`; stops on unmount, and for a row
  whose status read failed three times in a row, which then says so in its own live region
  (`seo.sitemap.error.poll`). When a polled row leaves those states, the card header's live region says
  so: the rebuilt figures only when it is `built` and still listed; "The sitemap of {channel} could not
  be rebuilt. The reason is shown under its row." as an error when `failed`; otherwise "The sitemap of
  {channel} was not rebuilt. Its row says why." as a warning (`seo.sitemap.rebuildEnded`). A `200`
  answer of §3 is said the same way, so a `failed` one is never announced as rebuilt.
- A preview, download or rebuild that fails is said in the channel's own live region under its row; a
  refused XML read or rebuild shows the module's sentence for the envelope's code
  (`errors.SITEMAP_NOT_BUILT`, `errors.SITEMAP_NOT_ADVERTISED`); after the latter the rows are read
  again, so the row's notice says why.
- States: loading skeleton, empty (no active channel), error with retry, per-row busy.
- Every string under `seo.sitemap.*` in `packages/modules/seo/i18n/{en,pl}.json`; type labels through
  `defineEnumLabels` (`products`, `categories`, `cms`, `blog`). This map is copy, not a list of types
  (FR-082): an unlabelled type — spec 218's `landing` before `seo` adds its label — is shown by its
  code, and nothing else on the card depends on the map. The `type` is typed `string`, not a union.
- Palette: `open-seo` keywords gain `sitemap index`, its `keywordsKey` bundle gains the Polish
  keywords.
