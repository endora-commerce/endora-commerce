# Research: Quote line editing for the sales representative's offer

Every decision is written as decision → rationale → alternatives rejected. Paths were measured on
`origin/master` `6f182daa57`; R-7 *Visibility* and R-9 were re-measured on `d2cf3f0860`. Shorthands: `QR/` = `packages/modules/quote_requests/src/`,
`CAT/` = `packages/modules/catalog/src/`, `DT/` = `packages/modules/document_templates/src/`,
`AK/` = `packages/admin-kit/src/components/`, `CT/` = `packages/contracts/src/`.

## R-1 — The representative's description is a first-class column `line_description` on `quote_request_items`

**Decision.** `quote_request_items` gains `line_description text null` with
`check (line_description is null or char_length(line_description) <= 2000)`. Entity property
`lineDescription?: string | null`. The wire name is `lineDescription` everywhere: admin create and
patch line schemas (`CT/quote-requests.ts` `adminCreateQuoteRequestLineSchema` ~L986,
`adminPatchQuoteRequestLineSchema` ~L1222), `quoteRequestItemSchema`, the revision snapshot line, the
PDF field path and the storefront type. A trimmed empty string is stored as `null`.

**Rationale.**
- Q-1 makes it a field of its own, separate from `lineNote`. Pairing it with `lineNote` in name makes
  the two hard to confuse in code, and `description` alone collides in meaning with the product's
  description (`CatalogProductRecord.description`).
- The PDF path regex (`CT/document-values.ts:25`) accepts `lineDescription`.
- The carry rules are those of `lineNote` (FR-004): in `modify` a body key present wins, absent keeps
  the paired row's value (`QR/backend/commands/quote-request-admin-commands.ts` ~L564); split copies it
  (~L539); customer `patchDraft` (`QR/backend/services/rfq-service.ts` ~L877) keeps the paired row's
  value because the customer schema never carries it; resubmit (~L1048) does not copy it.
- The customer line schema (`createQuoteRequestLineSchema`) is deliberately **not strict**, so a
  customer body carrying `lineDescription` is stripped by Zod. A test pins that.

**Alternatives rejected.**
- *Reuse `lineNote`* — refused by Q-1.
- *A runtime custom field on the line* (Principle XIV) — the line is not a custom-field host, and the
  field has fixed product semantics (storefront, PDF, history, carry rules). XIV's own last bullets say
  not to make a field runtime-configurable to avoid a migration that should simply be written.
- *`description`* as the name — ambiguous beside product description in the PDF field catalogue and
  in reviewers' heads.

## R-2 — Separators live in their own table, never in `quote_request_items`

**Decision.** New table `quote_request_separators` (owner `quote_requests`), entity
`QuoteRequestSeparator`, `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')` as the groups are.
Columns: `id`, `quote_request_id` (FK cascade), `group_id` (FK → `quote_request_item_groups`
on delete set null), `line_index` int ≥ 0, `ordinal` int ≥ 0, `title` varchar(120) with
`check (char_length(btrim(title)) between 1 and 120)`, `created_at`, `updated_at`.

**Rationale.** FR-021, FR-024 and FR-025 say a separator must never be read as a product line. The
measured readers of `quote_request_items` are many and most are not visible to the type checker:
- conversion `seedBasketFromApproved` (`rfq-service.ts` L1341–1477) and `carts`'
  `cart-conversion-service.ts` L230–260 through `quoteRequestReadPort.listItems`;
- `orders`' `quote-line-groups.ts` (matches by `productId`);
- `unpricedLinesRefusal` (`operator-quote-sharing.ts` L68), `hasUnpricedLine` (`agreed-price.ts`);
- `quoteRequestAmount`, `summarize`, raw SQL `quoteAmountSql` (`rfq-admin-service.ts` L167);
- `em.count(QuoteRequestItem)` for the operator e-mail line count (`channel-adapters.ts` L408);
- minimums, revision snapshots, `pairLines`, `pairSnapshotLines`, `draft-guard.ts`.

With a separate table every one of them is correct **by construction** and needs no change; only
the code that renders an order (admin, storefront, PDF, revision snapshot and history) reads
separators. `QuoteRequestLineRecord.productId: string` (`CT/quote-requests.ts` L1471) is on a
published port and cannot widen (`specs/conventions/contract-surface.md`, `call` direction), and no
hook data, webhook or event carries lines (measured: hook data has `itemCount` only; webhooks are
`{envelope, rfqId, organizationId}`), so FR-025 needs no new field anywhere.

**Alternatives rejected.**
- *A `kind` column on `quote_request_items` with a nullable product.* Every reader above would need a
  filter, several are raw SQL or counts nobody types, `productId` on the read port would widen, and the
  "at least one line" schemas (`.min(1)` at `CT/quote-requests.ts` L952/959/1046/1253) would count a
  separator. FR-021/024/025 would hold by discipline instead of by construction.
- *Separators as a property of groups* (e.g. a group flag "no subtotal"). FR-020 places a separator
  inside a group too, and Q-5 makes it a row at a position, not a section.

## R-3 — A separator's place is "before the n-th product line of its section"; line positions stay dense

**Decision.**
- A separator is placed by `(group_id, line_index, ordinal)`: it sits before the `line_index`-th
  product line of its section (0 = first, `k` = after the last of `k` lines); several separators at the
  same slot are ordered by `ordinal`.
- Product-line positions are untouched: still `0…k-1` per section (invariant I-Q2 of
  `specs/159-quote-request-item-groups/data-model.md` §1.4).
- Writers that **send** separators (admin `modify`, `create_on_behalf`) give each one
  `{ id?, title, groupKey, lineIndex }` in a sibling array `separators`; body order breaks ties. The
  set is replaced: an `id` keeps identity, an absent stored id is deleted.
- Writers that **do not** send them (customer `patchDraft`, a command-port or API caller whose body
  has no `separators` key) keep every stored separator and **re-anchor** it. The anchor is the stored
  line that followed it, mapped through the line pairing the writer already computes (`pairLines`). If
  that line is gone, the next surviving line of the old order in the same section is used. If none
  survives, the separator goes to the end of its section. A separator whose group the body deletes
  becomes ungrouped at the end, as lines do.
- One pure function, `planSeparators` in new `QR/backend/services/separator-placement.ts`, computes
  both cases. It is unit-tested without a database and called inside the existing row lock beside
  `planLineGrouping` (`QR/backend/services/line-grouping.ts` L70).
- One pure function, `interleaveSeparators` in `CT/line-groups.ts` beside `arrangeLineGroups`, turns
  `(sections, separators)` into display rows for the admin, the storefront and the PDF data builder.

**Rationale.**
- Both admin writers and the customer writer delete every line and recreate it (`line-carry-over.ts`
  header), so a separator cannot reference a line id; it must survive line re-creation.
- Dense line positions are documented on the published read port ("0-based order within the line's
  section", `QuoteRequestLineRecord.position`) and consumed by `orders`' group carry. Sharing one
  sparse position space with separators would put gaps into them.
- The anchor rule is what Q-5 and the edge case "customer's draft edit never … changes or removes a
  separator" ask for: a separator stays before the same line.

**Alternatives rejected.**
- *One shared position space for lines and separators.* Leaves gaps in published line positions (above).
- *Keep the separator's absolute slot on an unaware rewrite.* Removing the first line of a section would
  move every separator in it one line down, so the offer reads differently after a customer edit.
- *Interleave separators into the `items[]` body as a union member.* Every `items[]` validator
  (`.min(1)`, `REQUEST_LINE_ITEMS_MAX`, `refineLineGrouping`, `pairLines`) would have to learn a second
  shape, and API clients sending `items[]` would see a changed schema.

## R-4 — Revisions record separators in a new snapshot column; history gets separator change kinds

**Decision.**
- `quote_request_revisions` gains `separators_snapshot jsonb null`. An array of
  `{ id, title, groupId, lineIndex, ordinal }` is written by `RfqRevisionService.record`
  (`QR/backend/services/rfq-revision-service.ts` L70). `null` means "recorded before 208" and reads as
  no separators (`[]`) — the history diff included, so the first separator added on a quote revised
  before 208 is listed as `separator_added`.
- `QuoteRequestRevisionLine` (`QR/backend/entities/quote-request-revision.entity.ts` L15) gains optional
  `lineDescription?: string | null`.
- `historyDiff` (`QR/backend/services/history/history-diff.ts` L31) emits:
  - `line_description` `{ line, before, after }`, the twin of `line_note` (L95–102);
  - `separator_added` / `separator_removed` `{ separator: { id, title } }`;
  - `separator_renamed` `{ separatorId, before, after }`;
  - `separator_group` `{ separator: { id, title }, before: groupName | null, after: groupName | null }`.

  A separator moved inside its section is covered by the existing `line_order` kind.
- `quoteRequestHistoryChangeSchema` (`CT/quote-requests.ts` L195) gains these five arms;
  `RfqHistory.tsx` `changeSentence` (L156) renders them.

**Rationale.**
- Audit state may not hold free text for a tenant-scoped record (`specs/conventions/audit-state.md`
  list 2, ruling O-1 "a title is a value"). The module's history already reads values from its own
  value store, the revision snapshots, and the description and the title join it there.
- The snapshot line array is keyed by product (`pairSnapshotLines`, `snapshot-pairing.ts` L60), and
  `quoteRequestHistoryLineRefSchema` requires `productId`, so separators cannot ride in it.
- Every admin save is a revision (I-Q4), so a description-only change creates one and notifies as any
  revision does (FR-003). On an unshared draft no customer notification is recorded (192 rule, unchanged).

**Alternatives rejected.**
- *Separators inside `items_snapshot`.* Breaks product-keyed pairing and diff readers.
- *Audit `before/after` titles.* Forbidden by audit-state list 2.
- *Add the description to the customer-facing `diffRevisions`.* It has no note kind today (measured).
  The customer is told of the revision, not given a field diff, and FR-003 asks for nothing more.

## R-5 — `accessory` is a stored link kind of `catalog`, outside the published `ProductLinkKind`

**Decision.**
- The `product_links.kind` CHECK (`CAT/migrations/20260429T123726_catalog_product_links.ts` L34) is
  widened to include `'accessory'` by a new `catalog` migration.
- The entity type becomes `StoredProductLinkKind = ProductLinkKind | 'accessory'`.
- **`ProductLinkKind` / `productLinkKindSchema` (`CT/catalog.ts` L2110) keep their three members.**
- New `adminProductLinkKindSchema = z.enum(['related','up_sell','cross_sell','accessory'])` is used only
  by the admin HTTP schemas: `bulkCreateLinksRequestSchema` and the admin link reply. It is a new export.
- Every existing reader excludes accessories when no kind is named. The exclusion is a positive
  allow-list of the three public kinds in one shared helper, never `kind <> 'accessory'` (S3):
  - `ProductLinkService.listForStorefront` (`product-link.service.ts` L362);
  - `listForAdmin` as the port answers it;
  - `CatalogProductReadService.listLinksBySourceIds` (`catalog-product-read.service.ts` L241).
- The admin HTTP `GET /api/v1/admin/catalog/products/:id/links` uses an internal service method that
  includes them.
- New port method `CatalogProductReadPort.listAccessoryLinksBySourceIds(ids)` returns
  `CatalogAccessoryLinkRow[]` (`{ id, sourceProductId, targetProductId, position }`) for
  `quote_requests`.
- **Writes.** `ProductLinkService` (internal) takes and returns `StoredProductLinkKind` in `bulkCreate`,
  `reorderForKind` and its list methods. The `productLinkService` port binding
  (`CAT/backend/index.ts` ~L1284, today `new ProductLinkService(…)` bound directly) becomes a narrowing
  adapter implementing the **unchanged** `CatalogProductLinkPort`:
  - `listForAdmin` excludes accessories;
  - `bulkCreate` keeps the three-member input type and so returns three-member rows;
  - `removeLink` is unchanged.

  The admin HTTP routes (`routes.admin.ts` L1821–1897) use the module's internal service instance, not
  the port, so they read and write `accessory`.

**Rationale.**
- `ProductLinkKind` is an exported closed set in read positions of published ports
  (`CatalogProductLinkRow.kind`, returned by `listLinksBySourceIds` and `CatalogProductLinkPort.listForAdmin`).
  Owner ruling D-302 (`contract-surface.md` § *Closed sets*) makes a new member a break unless the base
  release carried `@extensible`, which it did not. Adding the marker and the member in one release is
  refused by construction.
- FR-035 becomes structural. The public `GET /api/v1/catalog/products/:idOrSlug/links`
  (`routes.public.ts` L395–413) parses `?kind` with the unchanged three-member schema, so
  `?kind=accessory` answers 400. With no kind it reads `listForStorefront`, which no longer returns
  accessories. The PDP detail (`catalog-query.service.ts` L2474–2499) and the API-key external detail
  read the same method.
- The cart strip reads `up_sell` only (`cart-upsell-service.ts`), so it is unaffected. Product
  duplication copies all link rows (`catalog-admin.service.ts` L1505), accessories included; that is
  admin data and matches the "same operations as the existing kinds" of FR-033.

**Alternatives rejected.**
- *Add `accessory` to `ProductLinkKind`.* D-302 break, and every storefront reader would need a guard
  to keep FR-035.
- *Mark `ProductLinkKind` `@extensible` now and add the member next release.* Two releases for one
  feature, and the storefront readers would still need guards.
- *A separate `product_accessories` table.* Duplicates the link service's add, remove, order, audit and
  cascade behaviour that FR-033 asks to be "the same".

## R-6 — Two store-wide settings (`string`, `string_list`) that declare a reference source and are edited with a catalogue attribute picker (Q-11, Q-17)

**Decision.**
- **No new value type (Q-17).** The two settings keep the existing types: `string` for the kind attribute
  (`''` = none) and `string_list` for the ordered columns.
  - `SettingManifestEntrySchema` gains two **optional** fields:
    - `referenceSource`, a `<module>.<kind>` string such as `catalog.attribute`, allowed only with
      `string` and `string_list` (a refine beside `configurationType`'s, L170);
    - `referenceFilter`, an opaque string the source's control interprets (`single_select` here),
      allowed only together with `referenceSource`.

    `settings` never reads meaning into either.
  - Storage: a `core` migration only adds `settings.reference_source varchar(64) null` and
    `settings.reference_filter varchar(64) null`. There is no enum recreate.
  - `manifest-reconciler.ts` carries both columns on all three of its paths: the existing-row sync
    (beside `configurationType`, L422–426), `em.create`, and the raw INSERT (L596–620).
    `SettingDtoSchema` serves both as nullish fields.
  - Platform write check (`settings-admin.service.ts`, beside its existing `SETTING_VALUE_SHAPE_MISMATCH`
    refusals at L380/L409): a `string_list` that declares `referenceSource` must hold at most 50
    distinct entries, each already trimmed, non-empty and at most 200 characters. Otherwise (a whitespace-only
    or padded key included) the write is refused with 400 `SETTING_VALUE_SHAPE_MISMATCH`, naming the
    entry. The 50 is Q-16's technical limit.
- **Admin control through a new zone.** `settings`' `SettingRowEditor.tsx` (L270–300, the branch
  where `credential_ref` renders `ConfigurationReferenceInput`) renders the new zone
  `settings.setting.input` for every row whose `referenceSource` is set. The contribution is selected by
  `referenceSource === 'catalog.attribute'`; single or multiple follows `string` or `string_list`. Props:
  `{ settingCode, ownerModule, referenceSource, referenceFilter, multiple, value, onChange, readOnly, describedById }`. There is no `invalid` prop: a server refusal
  surfaces at the page's Save, as for every other setting row.
  - `multiple` is `valueType === 'string_list'`.
  - `value` and `onChange` take a `string` (`''` = none) when `multiple` is false, and a
    `readonly string[]` when it is true.
  - The host keeps its draft as text, as for every row. In the reference branch a `string_list` draft
    is the JSON array text, parsed with `JSON.parse`, so keys are never split on commas. `parseValue`'s
    comma split stays for plain `string_list` rows.
  - Store-wide only (N-03): the generic screen allows a per-channel value, which `quote_requests` would
    silently ignore. The host therefore edits rows that declare `referenceSource` at the all-channels level only. In a
    channel context it passes `readOnly: true` with a one-line reason, and the `quote_requests`
    validator refuses channel-targeted writes. A future channel-scoped reference setting would add a
    manifest flag then (YAGNI now).
  - `referenceSource` is a prop, so `match: { referenceSource: 'catalog.attribute' }` works with no
    schema change, because `AdminZoneContributionSchema.match` is an open string record
    (`CT/admin-contributions.ts` L1766).
  The contributor reports the value and the host saves, which is the contract of
  `product.content.editor` (`CT/admin-contributions.ts` L1278–1288). It is not a writing zone panel in
  the sense of *Zone-panel editors save once*, because it calls no API of its own.
  - `catalog` contributes `CAT/src/admin/zones/AttributeReferenceInput.tsx` with
    `match: { referenceSource: 'catalog.attribute' }` and `requiredPermission: 'catalog:read'`.
  - It reads `GET /api/v1/admin/catalog/attributes`: a searchable list labelled in the admin's language.
  - `multiple`: chosen entries are an ordered list (move up/down and drag through the kit's reorder
    primitive), removable, and an attribute already chosen is not offered again.
  - Single with `referenceFilter = 'single_select'`: only single-select attributes are offered, and a
    *Clear* action is available. Single-select means API type `select`, which covers stored `valueType`
    `enum` and `select` (`apiAttributeTypeOf`, `CT/catalog.ts` L126–138). The same rule is used by the
    validator, the line catalogue (`kind`) and the picker.
  - A stored key that no longer resolves, or (single, filtered) is no longer single-select, is shown as
    a chip *Unavailable attribute* and stays until the operator removes or replaces it. The operator
    never sees a key.
  - **No contributor rendered.** `settings` probes with `useAdminZone('settings.setting.input', props)`
    (exported from `@endora-commerce/admin-kit/zones`; precedents `ProjectDetail.tsx` L90 and
    `ProductAttributesTab.tsx` L124). When the probe is empty, it shows a read-only summary such as
    "2 chosen", with the reason, and no editable field (spec hole S-1). The kit needs no change.
    - For these two settings, the only trigger is an admin without `catalog:read`. `quote_requests`
      declares `catalog` in `dependencies`, so the rows never show while `catalog` is off.
    - The fallback still covers any future source module.
- **Server validation through the existing seam.** `quote_requests` registers a `SettingWriteValidator`
  (`CT/settings.ts` L688; precedent `shop-logo-validator`) for its two codes. It refuses only values the
  write **newly introduces**, compared with `currentValues`: an unknown attribute key, and for the kind
  setting an attribute that is not single-select (as above). Re-saving a stored entry that became unavailable is accepted, so the
  "stays listed until removed" rule holds.
- **The two settings** (`QR/manifest.ts`):
  - `quote_requests.line_attribute_columns`: `string_list`, `referenceSource: 'catalog.attribute'`,
    default `[]`;
  - `quote_requests.kind_attribute`: `string`, `referenceSource: 'catalog.attribute'`,
    `referenceFilter: 'single_select'`, default `''`.

  Both are read through the module's global `setting()` reader (Q-9). Write permission is the generic
  `settings:write` (FR-029), and writes are audited by the settings Command as every setting write is.
  Values are attribute **keys**, which are immutable (`CT/admin-contributions.ts` L1280 "its immutable
  key") and are already the PDF's `attributes.<key>` path.
- Read-side tolerance is unchanged: unknown keys are dropped from the columns, and a missing or
  non-`select` kind attribute hides the summary.

**Contract-surface judgement** (`specs/conventions/contract-surface.md`), corrected by Q-17.
- **The first plan's D-302 analysis was wrong.** It treated `SettingValueType` as reachable only
  through the manifest declaration, a write position. It missed the published port
  `settingsManifestCollectionPort.collect()` (`CT/modules.ts` L2741), whose **return** type reaches
  `SettingManifestEntry.valueType`.
  - A new member widens a port method's return. That is a `call`-direction break, and the set carries no
    `@extensible` marker.
  - Building PR 2 confirmed it: `check:release-intent` refused it as
    `contract-changed-without-deprecation`.
- **What ships instead is optional fields only.**
  - `referenceSource` and `referenceFilter` are optional on `SettingManifestEntrySchema` and nullish on
    `SettingDtoSchema`.
  - An optional field added to a returned record is assignable to the old type, so it is compatible.
  - Measured with only these fields, `check:release-intent` reports `changed=0 violations=0`.
- The new zone name is an additive `AdminZoneNameSchema` member (stable, identity), and its props are an
  additive `AdminZonePropsMap` entry.
- Changesets: contracts (minor), platform (minor), `mod-settings`, `mod-catalog`, `mod-quote-requests`.

**Rationale.**
- Q-11 rules out typed keys; Q-17 rules out a new value type.
- `configurationType` is the precedent for an optional manifest hint that changes the control, and
  `product.content.editor` for a control contributed by the module that owns the data.
- `settings` stays ignorant of catalogue attributes (Principles I, XIV): it knows only "a reference to
  source X".

**Alternatives rejected.**
- *`string_list` / `string` with typed keys and a preview panel* (the first plan). Refused by Q-11.
- *Two new value types `reference` / `reference_list`* (this plan before Q-17). A new
  `SettingValueType` member widens the return type of the published port
  `settingsManifestCollectionPort.collect()`, which `check:release-intent` refuses as
  `contract-changed-without-deprecation`. It also needed an enum recreate migration. Rejected by Q-17.
  What it would have guaranteed at the type level (no duplicates, no comma splitting) is kept by the
  `SETTING_VALUE_SHAPE_MISMATCH` write check and the JSON draft of the reference branch.
- *An `attribute_ref` value type with the attribute picker inside `settings`.* `settings` would import
  catalogue knowledge, a Principle I breach. Like any new value type, it would also hit the port
  widening.
- *`hidden: true` settings plus a quote-owned settings page.* A second place for settings, and FR-029
  ties the permission to the generic screen.
- *A cross-module resolver port that `settings` calls on write.* The owner-module
  `SettingWriteValidator` seam already exists for exactly this split ("settings answers what the value
  would be, the owning module answers whether it is legal").
- *Storing attribute ids.* Keys are immutable, so ids add a translation step to every reader (line
  catalogue, PDF) for no stability gain.

## R-7 — Line identification (thumbnail, product code, attribute cells, kind) is read at display time through two module routes

**Decision.**
- `GET /api/v1/admin/quote-requests/:id/line-catalog` (guard `rfqs:handle`, the quote's own lines, after
  the module's scoped quote load) and `POST /api/v1/admin/quote-requests/line-catalog` (guard
  `rfqs:handle` **and** `catalog:read`, body `{ salesChannelId?, lines: [{ productId, variantId }] }`,
  ≤ 200 entries, for unsaved lines) answer one shape:
  `{ columns, kind, entries }`, keyed by `productId:variantId|-`. The shape is in
  `contracts/quote-line-api.md` §3.
- A new service `QR/backend/services/line-catalog.ts` batches:
  - `catalogProductReadPort.findByIds`;
  - `listVariantsByProductIds`;
  - `catalogAttributeReadPort.listAll()`, **once** per request, looked up through a `Map` (as built, stage 3).
    This line used to name `getByIdOrKey` / `optionLabelIndex`: `getByIdOrKey` calls `listAll()` itself, so
    one `listAll()` serves every column and the kind attribute with one read, and the option labels come off
    the same views;
  - a new gallery port method `CatalogGalleryPort.primaryImageUrls(productIds, channelId, languageCode?)`,
    which wraps the existing `resolvePrimaryAssetUrls` chain thumbnail → base_image → first → legacy
    (`CAT/backend/services/primary-asset-url.ts` L62).
- It reuses the PDF builder's product+variant attribute merge and option-label resolution
  (`QR/backend/document/data-builder.ts` L234–245), extracted into
  `QR/backend/services/line-attribute-values.ts` so both share one rule.
- Labels follow the request's admin language with the default-locale fallback.
- Product code = `variant?.sku ?? product.sku`. A product that is gone answers `exists: false`.

**Visibility (2026-12-16, after product visibility merged).**
- **Primitive: `checkLines`**, through a new method `visibleLines(operator, lines)` on `QuoteLineVisibility`
  (`QR/backend/services/admin-product-visibility.ts`). It returns one boolean per line and lower-cases ids, as
  `assertLinesInCategory` does.
  - `assertLinesInCategory` is `checkLines` plus a throw
    (`packages/modules/product_visibility_rules/src/backend/services/admin-visibility-scope.ts` L254), so
    the read and the write-side refusal agree by construction, on live prices and on the line's own variant.
  - A hidden or unknown variant of a visible product answers `false`. That line's entry is the whole neutral
    entry: no product sku, thumbnail or product-level value. A sibling line on a visible variant is not affected.
- **Order.** Operator, then (GET) `findVisibleForAdmin`, then `visibleLines`, then the product, variant and
  gallery reads with only the ids visible lines name. None of those ports has a visibility policy of its own.
  `columns` and `kind` come from attribute definitions, name no product and are not narrowed.
- **One neutral entry** for hidden, unknown, deleted and archived; `no_category` makes every entry neutral.
- **Operator.** `RfqAdminService.operatorOf(await resolveAdminContext(request))` on both routes, as the
  detail's `noFixedPriceLines` call (`rfq-admin-service.ts` L808). The resolver answers 401 without an admin
  actor, and `lineCheckScope` throws on an empty id; nothing falls back to the system scope.
  - `commandPortOperator` is not used: it maps workers to the system scope, and these reads are on no port.
  - `operatorLineProducts` is not used: its 404/409 refusals name which products are missing or archived.
- **Failure and absence.** A failure of the port while the module is present is not caught: the route answers
  5xx. With `product_visibility_rules` off, the shell never resolves the port and the reply is the
  unrestricted one.
- **Cost at 200 lines**, read from the code, not timed. An unrestricted admin: one scope read. A restricted
  one: the scope read, one designation read, then one `catalogueReferencePricePort.resolve` per currency of the
  category. Each resolve reads the products, variants and books in batches (chunk 500, so one chunk). There is
  no per-line statement, but all variants of each distinct product are priced. `GET :id` already makes the same
  call for the no-fixed-price marker, so opening a quote makes it twice. Accepted: two requests cannot share it
  without a cross-request cache, which the port forbids.

**Rationale.**
- The spec says no snapshot (thumbnail and cells are "current"), and they are admin-only (FR-008, FR-010).
  Keeping them out of `GET /admin/quote-requests/:id` leaves the detail reply (which 202 and 203 also
  edit) untouched.
- Two routes because the port's own warning (`CT/catalog.ts` ~L2765) says ids straight from a request
  body make an enumeration oracle. The quote-scoped GET needs only quote reach (every admin who may open
  the quote sees thumbnails, per the spec's assumptions); arbitrary ids need `catalog:read`, which every
  picker user already has (`ProductBrowserTrigger.tsx:33`).
- One batched read per screen and one per added batch. No per-line query.

**Alternatives rejected.**
- *Embed the data in the admin detail reply.* It does not cover unsaved lines on *Modify* and the create
  screen, and it collides with 202/203 edits of `serializeFull`.
- *Call `GET /admin/catalog/products/batch-by-id` from the admin.* Needs `catalog:read` for every quote
  reader and has no images or option labels.
- *`CatalogGalleryPort.baseImageUrls`.* Base image only, no thumbnail fallback (measured).
- *`filterVisible` for the visibility check.* It is one flags-table read per id kind, so cheaper. But it reads
  the generation last built, not live prices, so right after a price change it can disagree with the refusal.
  It also answers two independent sets: a visible product with a hidden variant, or a variant of another
  product, would need a rule of our own on top.
- *Show product-level data for a hidden variant of a visible product.* The write side refuses that line, and the
  reply would tell a hidden variant from an unknown one.
- *Catch a visibility failure and answer neutral entries.* It would hide an outage as missing products.

## R-8 — Picker attribute filter: the SQL admin product list gains product- and variant-level `filter[attr.<key>]` (Q-10, Q-12)

**Decision.**
- `GET /api/v1/admin/catalog/products` (`CAT/backend/routes.admin.ts` L657–740) accepts
  `filter[attr.<key>]=<value>` (repeatable). Values for one key are OR-ed, keys are AND-ed, and the whole
  is AND-ed with `status`, `type`, `q`, `archived` and the rest as today. A product is listed once.
- Accepted keys are attributes with `isFilterable = true`. Any other key → 400 `FILTER_NOT_ALLOWED` with
  path `filter[attr.<key>]`, the storefront's error. This is the storefront rule of `catalog-query.service.ts` L1132–1150, which checks `isFilterable`
  only; the first plan's variant-axis exclusion is withdrawn (Q-10).
- **Level.** An attribute with `isVariantAxis = true` is **variant-level**: its values live in
  `product_variants.variant_attribute_values` (jsonb, `core_foundation_init` L161; only axis keys,
  `product-variant.entity.ts` L8). Every other filterable attribute is **product-level**.
- **Predicate.** Each key's values expand to containment disjuncts over every stored spelling, in scalar
  `{key: v}` and array `{key: [v]}` form:
  - string, select and multiselect: the string;
  - number: the JSON number and its decimal string;
  - boolean: `true` / `false` and `"true"` / `"false"`.

  The write path is not proven to normalise these types; the storefront compares through
  `jsStringOfJsonb` (`catalog-query.service.ts` L569) for that reason.
  - Product-level: `(p.attribute_values @> $a or …)` per key, AND-ed.
  - Variant-level, **all keys on one row** (Q-12):
    `exists (select 1 from product_variants v where v.parent_product_id = p.id and v.deleted_at is null and (v.variant_attribute_values @> $x or …) and (v.variant_attribute_values @> $y or …))`.
    A product with an L-blue and an M-red variant does not match L + red. A product with no live variant
    does not match. EXISTS keeps one row per product.
- **Indexes**, in two new `catalog` migrations (plain `create index if not exists`; migrations run in the
  migrate transaction, and no module migration uses `concurrently`):
  - `products_attribute_values_gin` on `products using gin (attribute_values jsonb_path_ops)`;
  - `product_variants_variant_attribute_values_gin` on
    `product_variants using gin (variant_attribute_values jsonb_path_ops)`.

  Each build locks writes on its table for its duration. The changeset carries the upgrade note.
- **Plan evidence (T034).** On a seeded dataset of 50k products with 150k variants, record
  `explain (analyze, buffers)` in the PR for four requests:
  - (a) two product-level keys;
  - (b) two variant-level keys;
  - (c) one product-level and two variant-level keys with `status` and `q`;
  - (d) the same page's `count`.

  The bar: no sequential scan of `product_variants` in (b) and (c), whether the planner drives from the
  variant GIN bitmap into the products, or probes `product_variants_parent_product_id_index` per
  candidate product. p95 of five runs is under 200 ms (constitution § Performance). If (b) misses the
  bar, stop and report before changing the query shape.
- **Filter bar.** The picker reads `GET /api/v1/admin/catalog/attributes/by-flag?flag=isFilterable` and
  shows two groups, *Product* and *Variant* (by `isVariantAxis`). Select and multiselect attributes get
  their options, booleans yes/no, and other types a typed exact value.
- With 202 merged, the route already applies the requesting admin's visibility rules. The filter
  composes with them; T033 proves it with a restricted admin (FR-015).

**Rationale.**
- The admin picker must list drafts, inactive and archived products and apply 202's admin visibility,
  which only the SQL admin list does. The Meilisearch index (`packages/modules/search`,
  `search-indexer.ts` L796) is the storefront's: channel-scoped, published products only, eventually
  consistent, without 202's admin rules.
- Q-12 is satisfiable only with all variant predicates on one row, so a single EXISTS is required.
  Per-key EXISTS would give the "any variant per filter" reading the owner rejected.
- At 10^5 products the storefront's `jsonb_array_elements` condition (L1336) scans. Containment with
  `jsonb_path_ops` is index-servable on both tables.

**Alternatives rejected.**
- *Search module / Meilisearch.* Reasons above.
- *One EXISTS per variant-level key.* It is the semantics Q-12 rejected.
- *A join to variants with `distinct`.* Duplicates rows before the distinct, costs a sort, and breaks
  the list's existing paging count.
- *Reuse the storefront `#attributeCondition`.* Sequential scan with per-row JSON expansion.
- *Channel-override values.* The admin list has no request channel; Global values are what the product
  editor shows (FR-011).

## R-9 — The product browser dialog grows three opt-in capabilities; other callers are unchanged

**Decision.** `ProductBrowserDialog` (`AK/product-browser/ProductBrowserDialog.tsx`) gains optional props:
- `quantities?: boolean` — each selected row and the selection view carry a whole-number quantity input
  (default 1, `parsePositiveInt` from `product-line.ts`). `onConfirm` then receives
  `ProductBrowserItem & { quantity: number }` in selection order, with `noFixedPrice` kept as the list
  answered it. The selection view renders the marker under the existing `showNoFixedPriceMarker`. Confirm
  is refused with the offending
  names listed, and the selection kept, when any quantity is invalid (FR-014).
- `attributeFilters?: boolean` — the filter bar above (R-8), state kept across pages.
- `alreadyAddedSelectable?: boolean` — rows in `alreadyAddedIds` show the "already on the quote" marker
  but stay selectable (FR-016). Today `productSelectability` (`selectability.ts` L56) blocks them.

The existing *Show selected only* view becomes the selection view (quantity edit, remove) when
`quantities` is on. The selection is already an insertion-ordered `Map` (L151), so pick order is free.

**Rationale.** Orders (`OrderCreatePage.tsx:1269`) and price lists (`PriceBookGrid.tsx:781`) use the
same dialog. Opt-in props keep their behaviour and tests byte-identical (Principle IX: extend the
primitive, do not fork it). The cap stays `ADMIN_PRODUCT_SELECTION_MAX = 200`.

**Alternatives rejected.**
- *A quote-specific picker in `quote_requests`.* Duplicates selection, paging, selectability and the
  202 visibility marker.
- *Quantity by default for every caller.* Changes orders and price lists.

## R-10 — Accessory suggestions: one quote route, one panel component, one level deep

**Decision.**
- `POST /api/v1/admin/quote-requests/accessory-suggestions` (guard `rfqs:handle` + `catalog:read`),
  body `{ productIds: uuid[] (1–200) }`. Reply
  `{ suggestions: [{ product: { id, sku, name, slug, status }, suggestedBy: productId[] }] }`, each
  accessory once, in the order of the first suggesting product then link position.
- The reply's `product` is `{ id, sku, name, slug }` as `contracts/quote-line-api.md` §4 states (built, stage
  4); the `status` in the shape above is not sent, since only `active` products are suggested.
- Read through `listAccessoryLinksBySourceIds` + `findByIds`. Kept only when:
  - the target is `active`, not archived, not deleted;
  - it is visible to the requesting admin, through `QR/backend/services/admin-product-visibility.ts` (T045):
    `visibleLines` with no variant, the live check the write side's refusal is built on, for the requested
    sources (before links are read) and for the targets.
- Nothing is written. The admin `AccessorySuggestions` panel (`QR/admin/lines/AccessorySuggestions.tsx`):
  - shows "already on the quote" markers computed client-side from the current lines;
  - adds a chosen accessory with a quantity (default 1) after the line of the first suggesting product,
    in its group (FR-018);
  - never requests suggestions for lines it added itself (one level).

**Rationale.** It is admin-only (Q-7) and transient. Placing it in the module that owns the screen
keeps `catalog` unaware of quotes.

**Alternatives rejected.**
- *Embed suggestions in the line-catalog reply.* They are needed only at add time and depend on the
  batch just added.
- *Server-side auto-add.* Forbidden: nothing is added without the representative's action (FR-018).

## R-11 — The PDF gets `lineDescription` as a line value and separators as collection **dividers**, not items

**Decision.**
- `QR/backend/document/quote-lines.ts` `LINE_FIELDS` gains `{ path: 'lineDescription', kind: 'text',
  group: 'line' }`, with labels in `texts.ts` (en "Description", pl "Opis", to be confirmed by the
  designer). The data contract line (`quoteRequestDocumentDataSchema` ~L1983) gains `lineDescription`.
  The document data gains `separators`.
- The built-in layout's detail row (`built-in-layout.ts` L75–81) gains
  `{ field: 'lineDescription', label: <tree language's label>, visibleWhen: { op: 'has_value' } }`
  after the `lineNote` entry. The label is a per-language-tree literal because an empty detail label
  prints nothing (the `lineNote` entry's `label: ''` is deliberately unlabelled).
- **Generic renderer:** `DocumentCollectionRegistration` gains optional
  `dividers(data) → DocumentItemDivider[]`, where `DocumentItemDivider = { key, label, sectionKey,
  beforeItemIndex }` (`beforeItemIndex` indexes `items`, `items.length` = after the last). It is new in
  `CT/document-templates.ts` beside `DocumentItemSection` (L335).
  - `renderItemsTable` (`DT/backend/rendering/items-table.ts` L202) emits each divider as a full-width
    row (`colSpan: n` + `spanned(n-1)`, the detail-row pattern at L336) in **sections** and **flat**
    mode, and **omits** dividers in **field** grouping mode (FR-023, Q-8).
  - The editor canvas (`DT/admin/blocks/items-table/canvas.tsx`) mirrors it with sample dividers.
- Dividers are not items, so row numbers, `showItemCount`, `sumDocumentValues` and
  `isValidSectionPartition` are unchanged.
- A divider belonging to a section the PDF does not print (a group holding no product line, D2) is dropped.

**Rationale.** `document_templates` stays entity-agnostic (Principle XIV): a divider is a generic
"heading row inside the item table" that any document type may supply, and the core never reads
quote meaning.

**Alternatives rejected.**
- *Separators as items with empty values.* They would be numbered, counted and summed.
- *A quote-specific renderer branch in `document_templates`.* Breaks XIV.

## R-12 — Existing quote templates get the description through a `document_templates` migration

**Decision.** New migration in `DT/migrations/` (`migration:new -- --module document_templates --name
quote_line_description_detail`), modelled on `20261107T110328_document_templates_invoice_seeded_labels.ts`.
For every row with `document_type = 'quote_requests.quote_request'`, it walks every language tree's
`content` and `zones`. In every node of type `document_templates.ItemsTable` with
`props.collection = 'lines'`:
- if `props.detailRow.entries` already holds `field = 'lineDescription'` → unchanged (idempotent);
- if `props.detailRow` is absent, or `detailRow.enabled !== true` → unchanged (FR-002 as amended: the
  operator's choice stands);
- else if it holds 8 entries (`ITEMS_TABLE_LIMITS.maxDetailEntries`) → unchanged (FR-002);
- else insert `{ field: 'lineDescription', label: <'Opis' for a `pl*` tree, else 'Description'>,
  visibleWhen: { op: 'has_value' } }` right after the `lineNote` entry, or at the end when there is none.

The migration logs how many nodes it changed and the ids of the rows it left unchanged because their
row was off, absent or full. The `document_templates` changeset and docs carry the release note
FR-002 requires.

`version` advances and `updated_at` moves only on changed rows. `down()` is a no-op, with the reason
written, as in the precedent. The literals are frozen in the migration.

**Rationale.**
- The rows belong to `document_templates` (R2 of `module-migrations.md` item 4a), and the precedent is
  the same shape. Stored templates are snapshots of the built-in layout
  (`document-template-service.ts` `create()` L236), so only a data rewrite reaches them.
- A one-time rewrite keeps the operator's later removal (FR-002): nothing re-adds it.

**Alternatives rejected.**
- *A `quote_requests` migration or install hook.* R2 forbids writing another module's table, and
  `document_templates` publishes no install surface for it.
- *A render-time default that injects the entry when missing.* An operator's removal could not be told
  apart from "never added", so FR-002's "removal MUST be kept" would fail.

## R-13 — Per-kind summary is computed in the admin from per-line kind values

**Decision.**
- The line-catalog reply carries `kind: { attributeKey, label, options: [{ value, label }] } | null` and
  each entry's `kindValue: string | null`.
- New pure `QR/admin/lines/kind-summary.ts` `kindSummary(lines, kindOf)` sums quantities, and values with
  `lineAmountHalfUp` / `moneySum` (the `quote-totals.ts` helpers), per option in option order, plus
  *Unclassified*. Separators never enter (they are not lines). Unpriced lines add quantity only, so the
  value column sums to the net of the **priced** lines. That equals the quote's net total only when
  every line is priced (FR-027, SC-003 as amended), and the summary's total row says "priced lines". An
  unknown option value counts as *Unclassified*.
- `kind` is `null`, and the summary is hidden, when the stored attribute is missing or is no longer
  single-select. That is the same condition under which the Settings picker shows it as unavailable
  (FR-026).
- The *Modify* tab passes its draft lines, so the summary follows unsaved edits (FR-028).

**Rationale.** Lines are capped at 200 (`REQUEST_LINE_ITEMS_MAX`). An O(n) client pass over exact
decimal helpers keeps SC-003 to the cent with no extra round trip on each keystroke. The batched
line-catalog read is the only server cost, and it is shared with the thumbnail and columns.

**Alternatives rejected.**
- *A server-side summary endpoint.* Cannot follow unsaved edits without a round trip per edit.
- *A SQL aggregate.* Kind values live in JSONB on another module's table (Principle I).

## R-14 — Sequencing against in-flight work

Measured with `git diff origin/master...<branch> --name-only` on 2026-12-10. **Update 2026-12-16:** #2388
merged (`578dcd47b4`), so the gates on it in the rows below are met and kept only as a record. The current
order is plan § *Sequencing*.

| Branch | Overlapping files | Decision |
| --- | --- | --- |
| `feat/202-product-visibility-rules` (PR #2388, `fork/`) | `AK/product-browser/{ProductBrowserDialog.tsx,product-browser-api.ts,types.ts}`, `AK/product-picker/ProductPicker.tsx`, `QR/admin/pages/RfqDetail.tsx` (13 hunks, mostly `ModifyCard`), `QR/admin/pages/RfqCreatePage.tsx` (14 hunks), `CAT/backend/routes.admin.ts`, `CAT/backend/services/product-link.service.ts`, `CT/catalog.ts`, `CT/quote-requests.ts`, `QR/backend/{index.ts,plugin.ts,routes.document.ts}`, `QR/backend/services/{rfq-admin-service.ts,rfq-service.ts,admin-product-visibility.ts (new)}`, `QR/backend/commands/quote-request-admin-commands.ts`, `QR/manifest.ts` | **Hard dependency for blocks C, G, H.** Blocks A, B, E and F do not touch the 202 files in ways that conflict (B edits `modify`, `create_on_behalf` and `patchDraft` bodies; 202 edits product-admission paths in the same files, so expect textual rebases, not semantic ones). Blocks C, G and H start only after #2388 merges and the branch is rebased. New admin UI goes into new files under `QR/admin/lines/`; the two pages get wiring only. |
| `feat/203-quote-led-crm` (local `wt-203-quote-led-crm`, being renumbered to 209 in its worktree) | `CT/quote-requests.ts` (port record ~L1447, webhook schemas ~L1915), `CT/settings.ts`, `QR/backend/commands/{quote-request-admin-commands.ts (cancel/assign), quote-request-buyer-commands.ts (create/resubmit), share-command.ts, party-commands.ts}`, `QR/backend/services/quote-request-read-port.ts`, `packages/modules/settings/src/admin/pages/SettingsPage.tsx` | No `RfqDetail.tsx` overlap (its tabs are record-tab zones). 208 edits other functions of the same command files and appends to different regions of `CT/quote-requests.ts`. Land in either order; whoever lands second rebases. 208 does not touch the read port. |
| `feat/202` and `feat/203` on settings/zones | 202: `CT/admin-contributions.ts`, `CAT/backend/services/catalog-admin.service.ts` (admin list, which T035 edits). 203: `CT/settings.ts` (adds `surfaceFlag` with a refine to the same manifest entry object Block R edits), `CT/admin-contributions.ts`, `packages/modules/settings/src/admin/pages/SettingsPage.tsx` | Block R is **not gated** on #2388 or 203. It edits the same schema objects textually (a new field and refine beside `surfaceFlag`; a new zone name and props entry), so whoever lands second rebases. Block R does not touch `SettingsPage.tsx` (only `SettingRowEditor.tsx`). T030 (list filter) edits `catalog-admin.service.ts` after #2388 (gated already). |
| `feat/206-*` (wp3–wp8 open; wp1, wp2 merged) | `packages/modules/_i18n/i18n/{en,pl}.json` (wp3, wp4, wp5, wp7, wp8), `QR/admin/line-groups.tsx`, `RfqCreatePage.tsx`, `RfqDetail.tsx` (wp5 plural: single-line hunks), `packages/admin-kit/src/i18n/*` (wp5), `storefront/lib/i18n/*` (wp8) | New quote strings go into the module bundle `packages/modules/quote_requests/i18n/{en,pl}.json`, not `core`. Kit strings (picker, `LineGroupsEditor`) must be in `core` (module-i18n) and are appended at the end of their key family to keep JSON conflicts mechanical. If wp5 lands first, use its plural API for counts ("{count} lines"). |
| `feat/207-quote-entry-points` (PR #2452, `fork/`) | `RfqCreatePage.tsx` (2 hunks, imports + L132–145 origin parsing), `QR/admin/index.ts`, `QR/i18n/{en,pl}.json` | Trivial; no sequencing constraint. |
