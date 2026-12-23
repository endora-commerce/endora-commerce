# Contract: admin API for category URL keys

Schemas in `packages/contracts/src/category-url-keys.ts` (new file, re-exported from the package
index like `product-url-keys.ts`). Routes in `packages/modules/catalog/src/backend/routes.admin.ts`.

## 1. Shared shapes

```ts
const categoryUrlKeySchema = z.string().min(1).max(160).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
// normalised (NFC, lower case) by the writer before the regex, as normaliseUrlKey does for products

/** One own key at a scope; `languageCode` absent or null = the Channel key. */
const categoryChannelUrlKeyWriteSchema = z.object({
  channelId: uuidSchema,
  languageCode: z.string().min(1).max(16).nullable().optional(),
  key: z.union([categoryUrlKeySchema, z.object({ inherit: z.literal(true) })]),
});
```

`null` as `key` is refused `422 VALIDATION_FAILED` (a key is never null; `{ inherit: true }` removes
it). At most 2 000 entries per request (channels × (languages + 1) bound, refused above).

## 2. `GET /api/v1/admin/catalog/categories/:id/url-keys` — `catalog:read`

```ts
categoryUrlKeysResponseSchema = z.object({ data: z.object({
  globalKey: z.string(),
  channelKeys: z.array(z.object({
    channelId: uuidSchema, languageCode: z.string().nullable(), key: z.string(),
    applies: z.boolean(),            // false: the channel no longer offers that language ("No longer applies")
  })),
  effective: z.array(z.object({
    channelId: uuidSchema, channelCode: z.string(), languageCode: z.string(),
    key: z.string(),
    source: z.enum(['channel_language', 'channel', 'global']),
    path: z.string(),                // categoryPath(): with the language prefix, e.g. "/en/c/drills"
  })),
  /** Ruling OQ-1 — renames made by the upgrade's de-duplication; usually empty. */
  upgradeRenames: z.array(z.object({
    id: uuidSchema,                  // the rename row; addresses the removal route below
    oldSlug: z.string(), newSlug: z.string(), renamedAt: isoDateTimeSchema,
    reason: z.enum(['grammar', 'duplicate', 'grammar_and_duplicate']),
    tie: z.boolean(),                // review S1: the storefront's order was undefined — check it
    /** Ruling Q1 (2026-12-21; US3 scenario 4) — the other category of a tie, `null` when not a tie or
     *  not recorded; `category` is `null` once it was deleted. Additive: optional in the schema. */
    tieWith: z.object({ categoryId: uuidSchema,
      category: z.object({ name: z.record(z.string(), z.string()), slug: z.string() }).nullable(),
    }).nullable().optional(),
    legacyRedirect: z.boolean(),     // the old spelling answers a 308 to this category (research R-21)
    /** Where the old spelling leads now: one entry per sales channel, at that channel's default
     *  language (delta review F4); empty when `legacyRedirect` is false. */
    legacyRedirectPaths: z.array(z.object({ channelId: uuidSchema, languageCode: z.string(), path: z.string() })),
  })),
}) });
```

`effective` lists every sales channel (ordered by code) × each of its languages (channel order) —
every channel, not only bound ones (research R-3, ruling OQ-2). Unknown, malformed or deleted id ⇒
`404 NOT_FOUND` (the category routes' existing code).

## 3. `POST /api/v1/admin/catalog/categories` and `PATCH /api/v1/admin/catalog/categories/:id` — `catalog:write`

Both request schemas gain an optional field:

```ts
channelUrlKeys: z.array(categoryChannelUrlKeyWriteSchema).max(2000).optional(),
/** Ruling OQ-4a — keys whose redirect-rule shadowing the operator confirmed (normalised keys). */
confirmRedirectShadows: z.array(categoryUrlKeySchema).max(200).optional(),
```

- Absent ⇒ no key row changes. Listed entries are applied; entries not listed are unchanged.
- `slug` (existing) is the Global key; on `PATCH` it may change, and it goes through the same writer.
- One Command (`category.create` / `category.update`) covers the whole request; a refusal writes
  nothing.
- Response: unchanged shape (the category record). The panel re-reads §2 after a save.

### Refusals

| Status | Code | When | `details` |
| --- | --- | --- | --- |
| 409 | `CATEGORY_SLUG_TAKEN` (existing) | the Global key is another live category's Global key or one of its key rows | `{ slug, conflicts: [{ channelId: null \| uuid, languageCode: null \| string, key, heldByCategoryId, heldByCategoryName }] }` — `slug` kept for existing clients |
| 409 | `CATEGORY_URL_KEY_TAKEN` (new) | a Channel or Channel × language key is another live category's key on that channel or its Global key | `{ conflicts: [ …same entry shape… ] }` |
| 409 | `CATEGORY_URL_KEY_SHADOWS_REDIRECT` (new, ruling OQ-4a) | only while `url_redirects` is present: an address the write makes live is the exact source of an enabled rule on that channel (or all channels), in that language (or none), not targeting this category, and its key is not in `confirmRedirectShadows` | `{ shadows: [{ channelId, channelCode, languageCode, key, path, ruleId, applies: 'always' \| 'if_not_found' }] }` — no rule target or name; `channelCode` added by the review of PR #2834, `applies` the rule's own value (an `always` rule in 213's lazy tier — a closed channel, a target that is not public — gives way to the category) |
| 422 | `SCOPE_INVALID` (existing) | the channel does not exist, or does not offer `languageCode` | `{ channelId, languageCode?, reason: 'unknown_channel' \| 'language_not_offered' }` |
| 422 | `VALIDATION_FAILED` | grammar, length, `null` key, duplicate scope in one request | field path |

`heldByCategoryName` is the holder's name in the request language (`pickCategoryDisplayName` rule),
falling back to its Global key. Categories have no admin visibility restriction, so the holder is
always named. Every message is translated (catalog bundle, `en` + `pl`); the codes are declared in
the catalog manifest's error list.

### The shadow check (ruling OQ-4a, research R-19)

Run **before** the Command, after the request validates and the writer's plan is known: catalog
resolves `urlRedirectRuleReadPort` only when `effectiveState.isPresent('url_redirects')` holds and
calls `rulesAtSources(channelId, newlyLiveItems, { entityType: 'category', entityId })` once per
channel touched. Absent module ⇒ no call, no warning. There is **no `catch` around the call**
(composition checklist item 7, `check:port-catches`): presence was decided first, so a
`ModuleDisabledError` cannot be the expected case, and any other failure of the read fails the save
with its own error rather than silently skipping a warning the operator was promised. The admin panel turns the 409 into a confirmation dialog listing each address
and its effect, then re-sends with `confirmRedirectShadows`.

## 3a. `POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable` — `catalog:write`

An addition beyond ruling OQ-5, which granted a read-only list; kept pending the migration session's
confirmation (research R-21 point 3). Runs `category.former_spelling.disable`: sets the row's
`legacy_redirect = false` and `legacy_redirect_disabled_at = now()`, and keeps the Command's revert
record in the row's `legacy_redirect_revert` (audit-state §4; the undo reads it from there, by row
id, and spends it); the row is never deleted. `204`. Refusals: `404
CATEGORY_NOT_FOUND` (unknown category), `404 NOT_FOUND` (no such row for this category, or its
`legacy_redirect` already false — idempotent from the client's view is not needed: the panel only
offers active rows). Emits `category.url_keys.updated.v1` (the storefront drops its cached resolve
answers under `catalog:categories`); its undo emits it too. No create or edit route exists.

## 3b. `POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable/undo` — `catalog:write`

FR-030, quickstart 1.3 — the operator's undo of §3a. Runs `category.former_spelling.disable.undo` from
the revert record the row keeps. `200 { data: { undoStatus, reverted, conflicts } }`
(`categoryFormerSpellingUndoResponseSchema`, the shape of `POST …/bulk-operations/:id/undo`).
Refusals: `404 NOT_FOUND` (no kept revert record for this category's row: never disabled, already
undone, another category's row, an unknown id); `409 VERSION_CONFLICT` (the row changed since the
disable; nothing is written and no entry is recorded). The read of §2 marks a disabled row that can
be undone with `legacyRedirectUndoable` and carries `legacyRedirectDisabledAt`; the panel lists it
as off with an *Undo*.

## 4. Audit

`category.create` / `category.update` before/after per data-model.md §6. A `PATCH` whose
`channelUrlKeys` change nothing and which changes nothing else records no entry.
