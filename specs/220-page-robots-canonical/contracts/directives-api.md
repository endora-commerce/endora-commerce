# Contract: directive overrides — values, admin API, product save, storefront read, change event

Owner: `seo`. Types in `packages/contracts/src/seo-page-directives.ts` (new) unless stated. The file is
added on its own first (`plan.md` § Delivery, PR-0) and is reachable at once through the package's
`./*` subpath export (`@endora-commerce/contracts/seo-page-directives`, as
`@endora-commerce/contracts/url-redirect-matcher` is today); the barrel line in
`packages/contracts/src/index.ts` follows in PR-1 with the members that edit existing files.
Contract-surface rules: `specs/conventions/contract-surface.md`; the instrument
is `pnpm --filter backend run check:release-intent --since <base>` (its contract-surface comparison,
`backend/scripts/lib/contract-surface.ts`). Every change is an **addition**: new exports, optional
request members, new response members, a new route, a new event.

**Closed sets (D-302), decided here.** The instrument recognises a closed set syntactically: an exported
type alias written as a union of string literals, or a `z.infer` of an exported `z.enum`
(`closedSets` in `contract-surface.ts`). By that definition:

- `FieldPath` is **not** a closed set (its union holds template literals — `` `attribute:${string}` ``
  and others), but two published port methods return it (`catalogBulkImportPort.exportScopedValues`,
  `catalogProductCommandPort.applyScopedValues`), and `check:release-intent` refuses a wider return.
  Neither carries a directive, so it is **not** widened (T031).
- `ProductFieldFamily` (`keyof typeof PRODUCT_FIELD_SCOPE_SETS`) is **not** a closed set (an indexed
  `keyof` type, not a union alias); adding two keys to the frozen object is compatible.
- `SeoProductDirectiveField` (`(typeof SEO_PRODUCT_DIRECTIVE_FIELDS)[number]`) is not one either.
- **Not widened, because they are closed sets in read positions without the marker**:
  `storefrontSeoMetaEntityTypeSchema` (hence `SeoMetaChangedTarget`), `scopeWarningSchema`'s `kind`,
  `scopedValueInvalidDetailsSchema`'s `reason`. That is why the storefront read and the change event
  below are new, why product refusals use the existing reason `invalid`, and why the `noindex` warning
  is computed by the editor (§3).
- **New closed sets marked extensible**: `SeoCanonicalInactiveReason` (§2) carries
  `@extensible unknown values: show the override as not active, without a reason.` and
  `SeoCanonicalProblem` (§1) carries `@extensible unknown values: show the cell as refused, without a
  reason.` from their first release, so a later reason or problem is compatible. So does the refusal
  reason of `SEO_CANONICAL_INVALID` (§2), which is a problem or `target_self` / `target_missing`.

## 1. Values

```ts
/** The stored spellings; interpreted only in `packages/modules/seo/src/backend/services/robots-policy.ts`. */
export const SEO_PAGE_ROBOTS_TOKENS = ['INDEX, FOLLOW', 'NOINDEX, FOLLOW', 'INDEX, NOFOLLOW', 'NOINDEX, NOFOLLOW'] as const;
export const seoPageRobotsTokenSchema = z.enum(SEO_PAGE_ROBOTS_TOKENS);

/**
 * A canonical override as written and exported: one string, the same in the API, the editors and a
 * file.  'self' | '<entityType>:<uuid>' (product, category, cms_page) | '/<storefront path>'
 * A path is kept as written, language prefix included (`/en/c/drills`); no absolute address.
 */
export type SeoCanonicalOverride =
  | { kind: 'self' }
  | { kind: 'entity'; entityType: SeoEntityType; entityId: string }
  | { kind: 'path'; path: string };

/**
 * Why a canonical override cell is refused.
 * @extensible unknown values: show the cell as refused, without a reason.
 */
export type SeoCanonicalProblem = 'malformed' | 'unsafe_path' | 'has_query' | 'protected_path' | 'too_long';

/**
 * Pure. The path checks are the path half of spec 213's guard in `url-redirect-matcher.ts`:
 * `httpsTargetHost(path, []) === null` (a single leading `/`, no `//`, `/\`, backslash, control
 * character or dot segment, plain or percent-encoded), `isProtectedPath` over
 * `normalizeRequestPath(...).segments`; plus no `?`, no `#`, ≤ 2 048 characters. An absolute address
 * is `malformed`: accepting one would need the allowed-host list and a host-stripping step for no
 * capability a path lacks.
 */
export function parseSeoCanonicalOverride(cell: string):
  | { ok: true; value: SeoCanonicalOverride }
  | { ok: false; problem: SeoCanonicalProblem };

export function formatSeoCanonicalOverride(value: SeoCanonicalOverride): string;
```

`SeoEntityType` is the existing `seoEntityTypeSchema` (`product` | `category` | `cms_page`).

## 2. Admin API — categories and CMS pages (existing routes; writes `catalog:write` as today)

Products are already refused as a whole by both write routes (`refuseProductWrite`,
`packages/modules/seo/src/backend/routes.ts`: `422 VALIDATION_FAILED`, `reason:
'product_seo_saved_with_product'`); nothing changes there.

- `PUT /api/v1/admin/seo/meta/:entityType/:entityId` — `upsertSeoMetaOverrideRequestSchema` gains two
  optional members (write direction: compatible):
  - `robots?: SeoPageRobotsToken | null` — `null` = inherit;
  - `canonical?: string | null` — §1 cell; `null` = inherit.
  Refusal: `422 SEO_CANONICAL_INVALID`, `details: { reason: SeoCanonicalProblem | 'target_self' |
  'target_missing' }` (an identity target must exist when written; reachability is reported, not
  refused). `SEO_CANONICAL_INVALID` is added to `ERROR_CODES` (`packages/contracts/src/errors.ts`,
  beside `SEO_CRAWLER_TEXT_TOO_LARGE`) and to the manifest's `errorCodes`. The upsert's row rule is
  **unchanged**: a row whose fields are all `null` stays, as it does today; only `DELETE` removes a row.
- `GET /api/v1/admin/seo/meta/:entityType/:entityId` (today `{ data: { resolved, sources, override } }`,
  an inline shape) gains, additively:
  - `override.robots` and `override.canonical` (§1 cell or `null`);
  - `directives: { robots: SeoPageRobotsToken | null; canonical: string | null; status:
    SeoDirectiveStatus[] }` — the values in force at the request's language and the per-channel status
    below. No separate status route: the editor already makes this read.
  It is gated on `catalog:read` or `catalog:write` (issue #2926); for `cms_page`, `cms.read` or
  `catalog:write` is required as well, because `resolved` carries the page's own texts, a draft's
  included.
- `DELETE` — unchanged; removing the row removes its directives with it.

```ts
/**
 * Why a canonical override is not active.
 * @extensible unknown values: show the override as not active, without a reason.
 */
export const seoCanonicalInactiveReasonSchema = z.enum([
  'target_missing', 'target_unavailable', 'target_self', 'target_noindex',
  'target_canonicalised', 'target_redirected', 'target_language',
]);
export type SeoCanonicalInactiveReason = z.infer<typeof seoCanonicalInactiveReasonSchema>;

export const seoDirectiveStatusSchema = z.object({
  channelId: uuidSchema,
  /** For an administrator who cannot list the channels (issue #2926). */
  channelCode: z.string().optional(),
  languageCode: z.string(),
  canonical: z.discriminatedUnion('state', [
    z.object({ state: z.literal('none') }),
    z.object({
      state: z.literal('active'),
      path: z.string(),
      /** `false` only for a path that is no product, category or CMS page address there (ruling OQ-1). */
      verified: z.boolean(),
      /** The page the override names there: its identity target, or the page a path is the address of; `null` for an unverified path. */
      target: z.object({ entityType: seoEntityTypeSchema, entityId: uuidSchema }).nullable(),
    }),
    z.object({
      state: z.literal('inactive'),
      reason: seoCanonicalInactiveReasonSchema,
      target: z.object({ entityType: seoEntityTypeSchema, entityId: uuidSchema }).nullable(),
    }),
  ]),
  /** The version is excluded (not listed, not an alternate) — P `noindex` or C active. */
  excluded: z.boolean(),
  /** The page's own directive there is `noindex`, so an active canonical has no effect (FR-004). */
  pageNoindex: z.boolean().optional(),
  /** The page is the CMS page chosen as home: its directives have no effect (spec FR-018). */
  isHome: z.boolean(),
});
export type SeoDirectiveStatus = z.infer<typeof seoDirectiveStatusSchema>;
```

For a category or CMS page language row: one element per channel that serves the page in that
language. Computed by `PageDirectiveResolver` (§4).

## 3. Products — the product save (spec constraint C-3)

- `packages/contracts/src/product-scope-model.ts`: a separate field set, so the five metadata fields and
  every `Record<SeoProductMetaField, …>` stay as they are:

```ts
export const SEO_PRODUCT_DIRECTIVE_FIELDS = ['robots', 'canonical'] as const;
export type SeoProductDirectiveField = (typeof SEO_PRODUCT_DIRECTIVE_FIELDS)[number];
// PRODUCT_FIELD_SCOPE_SETS gains 'seo:robots': spec(ALL, false, false), 'seo:canonical': spec(ALL, false, false)
// FieldPath is not widened (header)
```

- `SaveScopedValuesRequest.changes.seo` (`packages/contracts/src/product-scoped-values.ts`) accepts
  `robots` (`ScopedWriteOp<SeoPageRobotsToken>`) and `canonical` (`ScopedWriteOp<string>`, §1 cell);
  `empty` is refused (`not_emptyable`); `inherit` at Global is refused as for every product field
  (`inherit_at_global`, spec 174) — at Global the neutral values *Index, follow* and `self` reset a
  directive and behave exactly as no value.
- `SeoProductMetaWritePort.readWithin` / `applyWithin` accept the two fields (write direction: widening is
  compatible). **Refusals in the product save** — the carriers for FR-004 — are the existing
  `422 SCOPED_VALUE_INVALID` with `fields[].field = 'seo:canonical'` and the existing reason `invalid`
  (a §1 problem; `target_self` — the target is the product being saved; or `target_missing`, checked
  through the owners' read ports); the message names the specific reason. The SEO tab runs the same
  pure checks before staging (§1 codec, self), so the operator sees the specific reason inline. A row is
  deleted by `applyWithin` only when **every** column, directives included, is `NULL` (its existing
  rule, widened to the new columns).
- **The `noindex` warning** (FR-004) is computed by the editors from the values they show — the SEO tab
  from its staged and resolved directives, the SEO screen from the `GET` above — not returned by a save:
  the product save's `warnings` is a closed set (`scopeWarningSchema`), and a save-time warning would add
  nothing the editor does not already know.
- `SeoProductMetaPort` gains `readDirectivesScoped(productId, scope)` →
  `Record<SeoProductDirectiveField, ScopedFieldView<string>>` plus the `SeoDirectiveStatus[]` for the
  scope's channel(s) (an additive method), and `GET /api/v1/admin/seo/meta/product/:entityId` carries it.
- The audit entry stays `catalog`'s one entry for the save; its SEO section carries `seo:robots` /
  `seo:canonical` with the other SEO cells (`addSeoAudit`).

## 4. Storefront read (new)

`GET /api/v1/storefront/seo/directives/:entityType/:entityId?language=<code>` — the request's resolved
channel, under that channel's access rule as `/storefront/seo/meta` is: a closed store's pages, and the
addresses their overrides name, are not public. Language resolution exactly as
`/storefront/seo/meta` (`channelLanguageNamed`, else `requestScopeLanguage`); `404` for a language the
channel does not serve, a page the channel does not serve (product: member and available to the
anonymous audience; category: reachable and member; CMS page: `findStorefrontLinks`), or an owner
module that is not present. `seo` off ⇒ `503 MODULE_DISABLED` at the registration seam; a closed store
⇒ `403 SALES_CHANNEL_SIGN_IN_REQUIRED` for an anonymous visitor. The storefront takes each of them for
*no directives*.

**`cms` presence.** This feature is built on spec 217's PR-1, whose T025a/T025b make `cms` a
`degrades-without` edge of `seo`. Every `cms_page` path of this route, of the admin `GET`/`PUT` above
and of `PageDirectiveResolver` (a CMS identity target, a path answered by the `cms` source) is gated on
`effectiveState.isPresent('cms')` exactly as 217 T025b gates the meta-tag resolver (never in a
`catch`): with `cms` off a `cms_page` request answers as for an unknown page and a CMS target is
`target_missing`.

```ts
export const storefrontPageDirectivesSchema = z.object({
  entityType: seoEntityTypeSchema,
  entityId: uuidSchema,
  language: z.string(),
  defaultLanguage: z.string(),
  robots: z.object({ index: z.boolean(), follow: z.boolean() }).nullable(),
  /** The active override target's address in `language`, prefixed; `null` = none or inactive. */
  canonicalPath: z.string().nullable(),
  excludedLanguages: z.array(z.string()),
});
export const storefrontPageDirectivesResponseSchema = z.object({ data: storefrontPageDirectivesSchema });
```

The members map one to one onto `PageHeadDirectives` (`page-head-resolution.md` §6). The home page is
never asked (spec FR-018). Cache tag (`packages/contracts/src/storefront-cache-tags.ts`):
`SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity(entityType: SeoEntityType, entityId) =>
'seo:directives:<type>:<id>'`; the storefront keeps the answer 300 s under that tag.

## 5. Change event (new, internal)

```ts
export const SEO_PAGE_DIRECTIVES_CHANGED_EVENT = 'seo.page_directives.changed';
// payload: { eventId, occurredAt, targets: { entityType: SeoEntityType; entityId }[] (1..1000),
//            salesChannelIds: uuid[] | null }   // null = every channel
```

- Emitted after commit by `seo_meta_override.upsert` / `.delete` when `robots` or `canonical` changed
  (category / CMS page), and by `seo`'s existing `product.updated.v1` subscriber
  (`packages/modules/seo/src/backend/services/directive-target-changes.ts`) when the event's `changedFields` contains `seo` — it
  cannot tell which SEO field moved, so it treats every such save as a directive change of that product
  (one cache drop and one sitemap mark; cheap). Never emitted by `catalog`.
- `targets` = the written page **plus every page whose stored canonical names it by identity** (reverse
  lookup on the index of `data-model.md`), chunked as `chunkSeoMetaChangedTargets` does. A page naming
  it by a path is not found this way (the path is resolved per channel at evaluation, ruling OQ-1); its
  answer follows within the storefront's 300 s and the sitemap's bounds (`sitemap-indexability.md` §3).
- `seo` answers it itself: drops `SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity` of each target through the
  existing storefront revalidation, and marks the sitemap (`sitemap-indexability.md` §3).
- **A target's own change (PR-1p, review of PR-1).** When an owner reports that a page changed —
  `product.updated.v1`, `.archived.v1`, `.deleted.v1`; `category.updated.v1`, `.url_keys.updated.v1`,
  `.deleted.v1`; `cms.content_changed.v1` with its `pageIds` (every CMS page without them, none for a
  block, template, hook or assets change) — `seo` drops `SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity` of
  every page whose stored canonical names it by identity (the same reverse lookup), so a target's new
  address, its loss of availability or its deletion reaches those pages at once rather than within 300 s
  (`packages/modules/seo/src/backend/services/directive-target-changes.ts`). It does not emit this
  event: the pages' own directives did not change. Pages naming the target by a **path** are not found
  and still follow within the 300 s.
- Internal (in-process EventBus), not offered to webhooks: added to the internal list of
  `webhook-offered-events.test.ts`.

## 6. Manifest (`packages/modules/seo/src/manifest.ts`)

- `errorCodes` gains `SEO_CANONICAL_INVALID` (sentence in `i18n/{en,pl}.json`, naming the reason).
- `description` (and `module.description` in both bundles) gains: switching it off also withdraws every
  page's own robots directive and canonical override; nothing is deleted. Spec 217's T057a/T057b clause
  is kept as found on the base (merged in from `integration/217-sitemap-index`); spec 218 PR-9 edits the
  same sentence on its own branch, and whichever of 218 and this feature reaches `master` second keeps
  every clause.
- The `open-seo` action's `keywords` / `keywordsKey` gain "noindex" and "canonical". No new action,
  permission, setting or nav entry.
- `nonBindingDependencies`: no new edge. `url_redirects` (`urlRedirectMapPort`) is already
  `degrades-without`; its `reason` gains "and a canonical override whose target redirects is not
  active". `cms`: see §4.
