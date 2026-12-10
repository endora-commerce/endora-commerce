# Research: Quote line editing for the sales representative's offer

Every decision is written as decision → rationale → alternatives rejected. Paths were measured on
`origin/master` `6f182daa57`. Shorthands: `QR/` = `packages/modules/quote_requests/src/`,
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
  no separators.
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
- Every existing reader excludes accessories when no kind is named:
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

## R-6 — Two store-wide settings on the generic Settings screen, values are attribute keys

**Decision.** `quote_requests` declares in its settings manifest (`QR/manifest.ts` L36–128):
- `quote_requests.line_attribute_columns`: `valueType: 'string_list'`, default `[]`. An ordered list of
  catalogue attribute keys.
- `quote_requests.kind_attribute`: `valueType: 'string'`, default `''`. One attribute key; `''` = none.

Both are read through the module's global `setting()` reader (the `default_validity_days` precedent,
`QR/backend/index.ts` ~L626), never per channel (Q-9).
- Write permission is the generic `settings:write`. No quote_requests setting declares
  `writePermission` (measured), and FR-029 asks for "the permission that already guards" them.
- A read-only `settings.setting.after` zone contribution from `quote_requests`
  (`QR/admin/zones/AttributeSettingPreview.tsx`) resolves the draft keys against
  `GET /api/v1/admin/catalog/attributes` and lists each key's admin-language label and type. It flags
  unknown keys, and for the kind setting a type that is not single-select.
- At read time unknown keys are dropped, and a kind attribute that is missing or not `select` disables
  the summary (spec edge cases).

**Rationale.**
- Precedents: `string_list` settings in `orders`, `returns`, `cms`; `settings.setting.after` contributions
  in `seo` and `organizations`.
- Keys are stable identifiers; `CatalogAttributeReadPort.getByIdOrKey` resolves them.
- Tolerant reads give the spec's "keeps its value until the operator changes it" behaviour for free.

**Alternatives rejected.**
- *`hidden: true` settings plus a dedicated quote settings page with attribute pickers.* A second place
  to manage settings, a new admin page, and FR-029 ties the permission to the generic screen.
- *A typed attribute picker inside the generic `SettingRowEditor`.* `settings` would learn about
  catalogue attributes (Principle I/XIV), and its value-type registry has no such type.
- *Attribute ids.* Unreadable on the generic screen; ids survive renames, but keys do not change.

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
  - `catalogAttributeReadPort.getByIdOrKey` / `optionLabelIndex`;
  - a new gallery port method `CatalogGalleryPort.primaryImageUrls(productIds, channelId, lang?)`,
    which wraps the existing `resolvePrimaryAssetUrls` chain thumbnail → base_image → first → legacy
    (`CAT/backend/services/primary-asset-url.ts` L62).
- It reuses the PDF builder's product+variant attribute merge and option-label resolution
  (`QR/backend/document/data-builder.ts` L234–245), extracted into
  `QR/backend/services/line-attribute-values.ts` so both share one rule.
- Labels follow the request's admin language with the default-locale fallback.
- Product code = `variant?.sku ?? product.sku`. A product that is gone answers `exists: false`.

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

## R-8 — Picker attribute filter: the SQL admin product list gains `filter[attr.<key>]`, served by a GIN index

**Decision.**
- `GET /api/v1/admin/catalog/products` (`CAT/backend/routes.admin.ts` L657–740) accepts
  `filter[attr.<key>]=<value>` (repeatable). Values for one key are OR-ed, keys are AND-ed, and the whole
  is AND-ed with `status`, `type`, `q`, `archived`, … as today.
- Only attributes with `isFilterable` and not `isVariantAxis` are accepted. Anything else answers
  400 `VALIDATION_ERROR` naming the key, the storefront rule of `catalog-query.service.ts` L1132–1150.
- The predicate is JSON containment on Global values, OR-ed over every stored spelling of the value,
  each in scalar form `{key: v}` and array form `{key: [v]}`:
  - string, select and multiselect: the string;
  - number: the JSON number **and** its decimal string;
  - boolean: `true`/`false` **and** `"true"`/`"false"`.

  The product write path is not proven to normalise these types; the storefront predicate's
  `jsStringOfJsonb` (`catalog-query.service.ts` L569) compares through a string rendering for that
  reason. Every disjunct is a `@>` the GIN index serves.
- A new `catalog` migration adds a plain `create index if not exists "products_attribute_values_gin" on
  "products" using gin ("attribute_values" jsonb_path_ops)`. No `concurrently`: migrations run inside
  the migrate transaction, and no module migration uses it. The build takes a write lock on `products`
  for its duration, which is stated in the changeset as an upgrade note.
- The picker offers filterable attributes from `GET /api/v1/admin/catalog/attributes/by-flag?flag=isFilterable`.
  Select and multiselect attributes get their options, booleans get yes/no, other types get a typed
  exact value.

**Rationale.**
- The admin picker must list drafts, inactive and archived products (status tabs) and, once 202 lands,
  apply the requesting admin's visibility rules inside that same route. The Meilisearch index
  (`packages/modules/search`, `search-indexer.ts` L796) is the storefront's: channel-scoped, published
  products, eventual consistency, and no 202 admin rules.
- The catalogue target is hundreds of thousands of products (constitution § *Performance & Scale*). The
  storefront's `jsonb_array_elements` condition (`catalog-query.service.ts` L1336) cannot use an index.
  Containment with `jsonb_path_ops` can, so the filtered list stays index-driven and paging keeps its
  count.
- Excluding variant-axis attributes keeps the filter honest: their values live on
  `product_variants.variant_attribute_values`, not on the product row.

**Alternatives rejected.**
- *Search module / Meilisearch.* Reasons above.
- *Reuse the storefront `#attributeCondition`.* Sequential scan with per-row JSON expansion at 10^5 rows.
- *Channel-override values.* The admin list has no request channel; Global values are what the admin
  product editor shows.

## R-9 — The product browser dialog grows three opt-in capabilities; other callers are unchanged

**Decision.** `ProductBrowserDialog` (`AK/product-browser/ProductBrowserDialog.tsx`) gains optional props:
- `quantities?: boolean` — each selected row and the selection view carry a whole-number quantity input
  (default 1, `parsePositiveInt` from `product-line.ts`). `onConfirm` then receives
  `ProductBrowserItem & { quantity: number }` in selection order. Confirm is refused with the offending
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
- Read through `listAccessoryLinksBySourceIds` + `findByIds`. Kept only when:
  - the target is `active`, not archived, not deleted;
  - it is visible to the requesting admin once 202's `QR/backend/services/admin-product-visibility.ts`
    exists (T038 wires it; until 202 merges the rule is status + archived only).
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
- else if it holds 8 entries (`ITEMS_TABLE_LIMITS.maxDetailEntries`) → unchanged, and the row id is
  logged (spec hole H-2);
- else insert `{ field: 'lineDescription', label: <'Opis' for a `pl*` tree, else 'Description'>,
  visibleWhen: { op: 'has_value' } }` right after the `lineNote` entry, or at the end when there is none;
- if `props.detailRow` is absent → create `{ enabled: false, entries: [<that entry>] }`;
- `detailRow.enabled` is **never** changed (assumption: "a switched-off detail row stays switched off").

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
  *Unclassified*. Separators never enter (they are not lines). Unpriced lines add quantity only. An
  unknown option value counts as *Unclassified*.
- The *Modify* tab passes its draft lines, so the summary follows unsaved edits (FR-028).

**Rationale.** Lines are capped at 200 (`REQUEST_LINE_ITEMS_MAX`). An O(n) client pass over exact
decimal helpers keeps SC-003 to the cent with no extra round trip on each keystroke. The batched
line-catalog read is the only server cost, and it is shared with the thumbnail and columns.

**Alternatives rejected.**
- *A server-side summary endpoint.* Cannot follow unsaved edits without a round trip per edit.
- *A SQL aggregate.* Kind values live in JSONB on another module's table (Principle I).

## R-14 — Sequencing against in-flight work

Measured with `git diff origin/master...<branch> --name-only` on 2026-12-10.

| Branch | Overlapping files | Decision |
| --- | --- | --- |
| `feat/202-product-visibility-rules` (PR #2388, `fork/`) | `AK/product-browser/{ProductBrowserDialog.tsx,product-browser-api.ts,types.ts}`, `AK/product-picker/ProductPicker.tsx`, `QR/admin/pages/RfqDetail.tsx` (13 hunks, mostly `ModifyCard`), `QR/admin/pages/RfqCreatePage.tsx` (14 hunks), `CAT/backend/routes.admin.ts`, `CAT/backend/services/product-link.service.ts`, `CT/catalog.ts`, `CT/quote-requests.ts`, `QR/backend/{index.ts,plugin.ts,routes.document.ts}`, `QR/backend/services/{rfq-admin-service.ts,rfq-service.ts,admin-product-visibility.ts (new)}`, `QR/backend/commands/quote-request-admin-commands.ts`, `QR/manifest.ts` | **Hard dependency for blocks C, G, H.** Blocks A, B, E and F do not touch the 202 files in ways that conflict (B edits `modify`, `create_on_behalf` and `patchDraft` bodies; 202 edits product-admission paths in the same files, so expect textual rebases, not semantic ones). Blocks C, G and H start only after #2388 merges and the branch is rebased. New admin UI goes into new files under `QR/admin/lines/`; the two pages get wiring only. |
| `feat/203-quote-led-crm` (local `wt-203-quote-led-crm`, being renumbered to 209 in its worktree) | `CT/quote-requests.ts` (port record ~L1447, webhook schemas ~L1915), `CT/settings.ts`, `QR/backend/commands/{quote-request-admin-commands.ts (cancel/assign), quote-request-buyer-commands.ts (create/resubmit), share-command.ts, party-commands.ts}`, `QR/backend/services/quote-request-read-port.ts`, `packages/modules/settings/src/admin/pages/SettingsPage.tsx` | No `RfqDetail.tsx` overlap (its tabs are record-tab zones). 208 edits other functions of the same command files and appends to different regions of `CT/quote-requests.ts`. Land in either order; whoever lands second rebases. 208 does not touch the read port. |
| `feat/206-*` (wp3–wp8 open; wp1, wp2 merged) | `packages/modules/_i18n/i18n/{en,pl}.json` (wp3, wp4, wp5, wp7, wp8), `QR/admin/line-groups.tsx`, `RfqCreatePage.tsx`, `RfqDetail.tsx` (wp5 plural: single-line hunks), `packages/admin-kit/src/i18n/*` (wp5), `storefront/lib/i18n/*` (wp8) | New quote strings go into the module bundle `packages/modules/quote_requests/i18n/{en,pl}.json`, not `core`. Kit strings (picker, `LineGroupsEditor`) must be in `core` (module-i18n) and are appended at the end of their key family to keep JSON conflicts mechanical. If wp5 lands first, use its plural API for counts ("{count} lines"). |
| `feat/207-quote-entry-points` (PR #2452, `fork/`) | `RfqCreatePage.tsx` (2 hunks, imports + L132–145 origin parsing), `QR/admin/index.ts`, `QR/i18n/{en,pl}.json` | Trivial; no sequencing constraint. |
