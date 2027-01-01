---
title: Attributes
---

# Attributes

An **Attribute** is a single named property that can be attached to a
Product — `color`, `gear_ratio`, `material`, `weight`. Attributes
are the lower-level primitive consumed by everything that decorates a
product: the storefront filter sidebar, the PDP "Parametry produktu"
tab, the Compare page, the Promotion Rule editor, the search index,
and the configurable-product variant picker.

Attributes are grouped into [Attribute Sets](./attribute-sets.md) which
are then pinned to a Product so the admin editor renders just the
fields that family actually needs. This page covers the attribute
itself; the set ↔ product wiring lives on the Attribute sets page.

The **Attributes** screen opens on the list. Search it by key or label, or
narrow it by type; each row shows the label in the admin language, the type,
the options and, as badges, what the attribute is used for (search, filters,
variant axis, comparison, bulk edit, quick order, promotion and price-list
rules). **New attribute** in the header, or the attribute's name in its row,
opens the attribute editor in a dialog. Its **Save** is the only save on the
screen: the capabilities are switched on and off there, not in the list.
Options of a select-style attribute are edited in the same dialog and apply
immediately. The editor has one label field per language the active sales
channels offer. A label stored in a language no channel offers is shown
read-only, and **Save** keeps it.

## Anatomy

Every attribute carries:

| Field | Purpose |
| --- | --- |
| `key` | Stable, URL-safe identifier — `^[a-z][a-z0-9_]*$`, unique platform-wide (case-insensitive). Used in filter URLs, search payloads, and the product JSONB key. |
| `label` | `Record<bcp47-tag, string>` per-locale label map. |
| `labelDefault` | Fallback label used when the active storefront / admin locale is missing from `label`. |
| `valueType` | One of `string`, `number`, `boolean`, `price`, `date`, `select`, `multiselect`, `enum`, `page_builder`. |
| `options[]` | Ordered list of selectable options — only for `select` / `multiselect` / `enum`. See [Option lists](#option-lists) below. |
| `adminAccess` | **Admin access**: `edit` (*Editable*, the default), `read` (*Read-only*) or `hidden` (*Hidden*), stored on the attribute's custom-field definition and answered on every attribute response. It only changes the admin panel — see [Admin access](#admin-access) below. A required attribute must stay `edit` — anything else is refused with `400 VALIDATION_FAILED`, and the attribute editor keeps *Read-only* and *Hidden* unavailable while the attribute is required. |

Plus the behavioural flags and a numeric position:

| Flag | Default | Consumed by |
| --- | --- | --- |
| `isFilterable` | `false` | Storefront filter sidebar |
| `isSearchable` | `false` | Search indexer (Meilisearch) |
| `isComparable` | `false` | Storefront Compare page |
| `isVariantAxis` | `false` | Configurable-product variant picker |
| `isRequired` | `false` | Product-save validator (only when the attribute is in the assigned Attribute Set) |
| `isPromoRule` | `false` | Promotion Rule criterion picker |
| `isPriceRule` | `false` | Price books (the `price_lists` module) — shown as **Price list rules**: whether a price book may price products by this attribute's value, on an *attribute value* line or a *category and attribute value* line. Only a single-choice, multiple-choice or yes/no attribute that is neither per-language nor per-channel qualifies. A variant matches on its own axis values, overlaid on its product's values. Clearing the flag deactivates the lines that use the attribute — they stop affecting prices, the price grid shows them as *Inactive*, and they resume when the flag is set again; it never causes a pricing error. |
| `isVisibleOnProductPage` | `false` | PDP "Parametry produktu" tab |
| `displayAsSlider` | `false` | Storefront sidebar — renders a range slider; only valid for `valueType ∈ ('number','price')` |
| `filterPosition` | `0` | Storefront sidebar sort key (ascending; ties broken alphabetically by the resolved label) |

### Admin access

The level decides how the attribute appears in two admin screens, the product editor and the
products bulk edit:

- **Editable** — an input, as for any field.
- **Read-only** — the product editor shows the value with no input and says *This attribute can
  only be read in the admin panel.* beside it; a Page Builder content card keeps its summary
  without *Edit content*, and its content screen, opened from a link or a bookmark, shows that
  summary with the same sentence and no editor or *Save content*. Bulk edit does not offer the
  attribute.
- **Hidden** — the product editor leaves the attribute out of the Attributes tab, the content
  cards and the scope map; under *No longer applies* the scope map says only that such values
  exist at hidden attributes. Its content screen shows no content, editor or *Save content*.
  Bulk edit does not offer it.

A value the editor does not show is never part of a save, so a product's read-only and hidden
values stay as they are. Choosing a variant axis and its options is unaffected. The level is a
convenience of the panel, not a restriction: the API, the product import, filters, exports and
the audit log treat a read-only or hidden attribute exactly like an editable one.

## Value types

| Type | Storage | Notes |
| --- | --- | --- |
| `string` | string | Free-text. |
| `number` | number | Numeric; supports `displayAsSlider` for range filters. |
| `boolean` | boolean | Two-state. |
| `price` | number | Money amount — formatted in the active currency / locale. Supports `displayAsSlider`. |
| `date` | ISO 8601 date string | |
| `select` | option `value` | Single choice from `options[]`. At most one option may carry `isDefault = true`. |
| `multiselect` | array of option `value`s | Multiple choices from `options[]`. Any number of options may carry `isDefault = true`. |
| `enum` | option `value` | Same storage shape as `select`; renders as a compact pill / segmented control on storefront filters and the PDP rather than a dropdown. |
| `page_builder` | one Page Builder document per language, stored apart from `attribute_values` | **Page Builder content** — see [Product content](./product-content.md). |

Changing `valueType` while any product holds a value for the attribute is
refused with `409 ATTRIBUTE_VALUE_TYPE_LOCKED`; clear the values first.

### Page Builder content

A `page_builder` attribute holds a Page Builder document per language for each
product, authored on its own screen and shown in the product page's description
tab ([Product content](./product-content.md)). Its settings are fixed:

- its languages are those of its documents, so it is never `scopable`: it has
  no value per sales channel or per channel language;
- `isSearchable`, `isFilterable`, `isVariantAxis`, `displayAsSlider`,
  `isComparable`, `quickSearchable`, `isPromoRule`, `isPriceRule`,
  `massEditable`, `isRequired`, `isVisibleOnProductPage` and `scopable`
  stay `false`. Setting any of them is refused and nothing is stored: on
  create with `400 VALIDATION_FAILED`, one detail per setting; on update, where
  the stored type refuses it, with `400 CONTENT_ATTRIBUTE_CAPABILITY_LOCKED`;
- it has no options;
- its type cannot be changed, and no attribute can be changed into it
  (`409 ATTRIBUTE_VALUE_TYPE_LOCKED`, token `page_builder`).

The attribute editor hides those settings for this type, and the list says in
the row that they are not available. The type is admissible for products only.

## Option lists

For `select` / `multiselect` / `enum` attributes the option list is
authored inline on the attribute editor. Each option carries:

| Field | Purpose |
| --- | --- |
| `value` | Stable identifier — `^[a-z0-9_-]{1,200}$`, unique within the attribute. Encoded into filter URLs and stored on every product that carries that value. |
| `label` | `Record<bcp47-tag, string>` per-locale label map. |
| `labelDefault` | Fallback label when the active locale is missing from `label`. |
| `isDefault` | Optional pre-selection on new products. `select` / `enum` allow at most one; `multiselect` allows any number. |
| `sortOrder` | Render order; ties broken by `value` ASC. |

Option **values** are immutable while any product still carries them —
the operator must migrate dependent values first. Option **labels** can
always be renamed. Deleting an option is refused with
`409 ATTRIBUTE_OPTION_IN_USE` while any product still carries that value.

## Public surface

Admin routes are gated by `catalog:read` (list / get) /
`catalog:write` (mutations).

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/admin/catalog/attributes` | admin | List attributes |
| `GET /api/v1/admin/catalog/attributes/by-flag?flag=isPromoRule\|isComparable\|...` | admin | Picker payload — every attribute carrying the requested flag |
| `GET /api/v1/admin/catalog/attributes/:idOrKey` | admin | Single attribute read |
| `POST /api/v1/admin/catalog/attributes` | admin | Create attribute (accepts the flags, `adminAccess` + inline `options[]` for select-style types) |
| `PATCH /api/v1/admin/catalog/attributes/:key` | admin | Update labels and hot-toggle `isFilterable` / `isSearchable` / `isVariantAxis` / `isPromoRule` / `isPriceRule` / `isComparable` / `isVisibleOnProductPage` / `isRequired` / `filterPosition`. Re-emits `attribute.updated.v1`. |
| `GET /api/v1/admin/catalog/attributes/:idOrKey/usage` | admin (`catalog:read`) | What deleting the attribute would meet: `{ attributeSetCount, productValueCount, productContentCount }` — see [Deleting an attribute](#deleting-an-attribute) |
| `DELETE /api/v1/admin/catalog/attributes/:idOrKey` | admin (`catalog:write`) | Delete an attribute of any type; refused with `409` while an Attribute Set contains it or a product holds a value for it — see [Deleting an attribute](#deleting-an-attribute) |
| `GET /api/v1/admin/catalog/attributes/:idOrKey/options` | admin | List option rows for select / enum / multiselect attributes |
| `POST /api/v1/admin/catalog/attributes/:idOrKey/options` | admin | Append an option |
| `PATCH /api/v1/admin/catalog/attributes/:attributeId/options/:optionId` | admin | Patch `label` / `labelDefault` / `isDefault` / `sortOrder` (option `value` is immutable) |
| `DELETE /api/v1/admin/catalog/attributes/:attributeId/options/:optionId` | admin | Remove; refused with `409 ATTRIBUTE_OPTION_IN_USE` while any product still carries the value |

Filter sidebar reads consume `GET /api/v1/catalog/filters` (defined on
the [Catalog](../catalog.md) page) — that endpoint resolves the
currently visible filterable attributes per Sales Channel, orders
them by `filterPosition` and counts their options over the listing
the sidebar sits beside ([Facet counts](../catalog.md#facet-counts)).

## Deleting an attribute

**Delete** is offered in every attribute row's menu, whatever its type. The
confirmation first reads `GET …/attributes/:idOrKey/usage` and says what stands
in the way and what goes with the attribute:

| Count | Meaning | Effect |
| --- | --- | --- |
| `attributeSetCount` | Attribute Sets that contain the attribute | Refuses: remove it from them first |
| `productValueCount` | Products that hold a value for the key — on the product, as a per-sales-channel override, or on a variant | Refuses: clear the values first |
| `productContentCount` | Products that carry content for a `page_builder` attribute | The content is deleted with the attribute |

A deleted product does not count, and does not block the delete. The dialog and
the delete use the same query, so a refusal can only come from a change made
after the dialog opened; the dialog then shows the API's message.

The delete removes the attribute's definition, its options, its content and its
catalogue settings in one transaction, with one audit entry
(`catalog.attribute.delete`, whose before-state counts the content removed). It
then emits `attribute.updated.v1` with the key and both `isSearchable` and
`isFilterable` set to `false`, so the search index and price lists stop using
the key.

Promotion conditions, price-list rows and feed rules that use the attribute are
neither refused nor deleted — the catalogue cannot see them. They stop matching
products: a promotion condition on the key no longer matches a cart line, a
price-list row on it shows as inactive, and a feed whose selection rule names it
records a configuration error on its next run. The confirmation says so in one
sentence. Fix or remove them in their own screens.

**Behaviour change (feature 172).** A per-sales-channel override or a variant
value now refuses the delete, as a value on the product always did; a value on a
deleted product no longer does; and the delete now emits
`attribute.updated.v1`.

## Errors

Each refusal the stored attribute or its options make has its own code and a
sentence in English and Polish that names the values in `details`. Until issue
#624 (and issue #1218 for Page Builder content attributes) they were
`VALIDATION_FAILED` with an English message or a machine token
(`option_in_use: …`). A malformed request — a key that does not match
`^[a-z][a-z0-9_]*$`, an option value that does not match its pattern, options,
a slider or a content attribute's locked setting on a type the same request
names — stays `400 VALIDATION_FAILED`.

| Code | Status | When | `details` |
| --- | --- | --- | --- |
| `ATTRIBUTE_KEY_TAKEN` | 409 | Another attribute already has the key | `attributeKey` |
| `ATTRIBUTE_VALUE_TYPE_LOCKED` | 409 | The value type is changed while products hold values for the attribute; token `page_builder`: changed to or from Page Builder content | `attributeKey` |
| `ATTRIBUTE_IN_USE` | 409 | Delete blocked: an attribute set contains the attribute (token `attribute_sets`), or products hold its values (token `products`) | `attributeKey`, `attributeSetCount` or `productCount` |
| `ATTRIBUTE_OPTION_VALUE_TAKEN` | 409 | The attribute already has an option with the value | `attributeKey`, `value` |
| `ATTRIBUTE_DEFAULT_OPTION_TAKEN` | 409 | A second default option on a single-choice attribute, on create or when an option is made the default | `attributeKey`, `value` |
| `ATTRIBUTE_OPTIONS_NOT_SUPPORTED` | 400 | An option is written to an attribute whose type takes none | `attributeKey`, `valueType` |
| `ATTRIBUTE_OPTION_IN_USE` | 409 | Delete blocked: products carry the option (token `products` with the count) | `attributeKey`, `value`, `productCount` |
| `ATTRIBUTE_SLIDER_NOT_SUPPORTED` | 400 | `displayAsSlider` is turned on for an attribute whose stored type is not a number or a price | `attributeKey`, `valueType` |
| `CONTENT_ATTRIBUTE_CAPABILITY_LOCKED` | 400 | An update switches on a setting a Page Builder content attribute holds off | `attributeKey`, `capabilities` (joined) |
| `NOT_FOUND` | 404 | `:idOrKey` or `:optionId` missing | — |

## Storefront integration

### Filter sidebar

Category and search pages render a chip per `isFilterable` attribute
that has at least one value across the products the listing shows —
the category (with its subcategories where PostgreSQL answers; see
[Facet counts](../catalog.md#facet-counts) for the search index), the
search text and the filters the shopper has selected on the other
attributes. Chips appear ordered
by `filterPosition` ascending, ties broken alphabetically by the
resolved per-locale label. Attributes with no values across the listing
are omitted (no empty filter), unless one of their values is selected:
a selected value the attribute can take stays checked, with a count of
0 when no product carries it any more, so the shopper can clear it.
Options are listed by value, numbers in numeric order.

Each option shows how many products carry it among those matching the
page's category, its search text and every selected filter except the
ones on the option's own attribute. Values of
one attribute are alternatives, so selecting one leaves the other
values' counts unchanged; selecting a value of one attribute narrows
the counts of every other attribute. The price range narrows them
too. The rules are on the Catalog page, under
[Facet counts](../catalog.md#facet-counts).

### PDP "Parametry produktu" tab

The PDP's `Parametry produktu` tab lists every attribute meeting both:

- the product has a value for the attribute, **and**
- the attribute is flagged `isVisibleOnProductPage = true`.

Each row shows the attribute's label and its rendered value — never a technical
key or a raw stored value. An attribute not flagged visible is never shown, and
the tab itself is shown only when at least one attribute qualifies. Page Builder
content never appears in it.

For `select` / `multiselect` / `enum` values the tab renders the
option's per-locale label, not the raw `value`. The detail payload
field is assembled by `CatalogQueryService.buildVisibleAttributesProjection()`.

### Search index

Toggling `isSearchable` propagates into the Meilisearch indexer's
payload on the next refresh cycle. Textual types (`string`, plus the
option labels of `select` / `multiselect` / `enum`) feed the lexical
and (when enabled) semantic index; numeric / boolean / price / date
types feed range / exact-match filters.

### Compare page

Comparison rows on the storefront Compare page list every attribute
flagged `isComparable = true` for which at least one product in the
comparison carries a value. The list is sourced via
`CatalogQueryService.comparableAttributeKeys()`.

### Variant picker

Configurable products expose a variant picker whose axes come from the
attributes flagged `isVariantAxis = true` on the product's currently
assigned Attribute Set.

The product page shows one group of options per axis, in the order of the attribute
set. Nothing is chosen in advance, except a value or a variant that is the only one.
Until the choice is complete the page shows the lowest price it leaves. An option that
no variant has together with the other choices is crossed out; choosing it takes the
older choice back, and the page says which. A complete choice has its own address,
`?variant=<sku>`, with that variant's price and stock. The address of a choice in
progress, `?opt.<attribute>=<value>`, is not indexed by search engines. The product reply
(`GET /api/v1/catalog/products/:slug`) carries the axes in `variantAxes`, and each variant
its `values` and the `price` this buyer pays. When no variant of the product is complete
and different from the others, the page lists the variants instead.

The product editor's **Variants** tab uses the same axes. Creating or editing a
variant offers one field per axis — a list of the attribute's options for a
single-choice attribute, *Yes* / *No* for a yes/no attribute, and a plain field
for a number, date or text attribute — and the variants table shows one column
per axis, with the option labels in the admin language. Every axis needs a value,
and two variants of a product cannot have the same values. A value is stored in
the attribute's own type, as the product's own values are. When the set has no
variant axis the tab says so and offers no create row. Stock is not set here: the
**Inventory** tab holds it, per warehouse. A stored key that is no axis — written
before the tab used the axes — shows under *Other attributes* and is kept when the
variant is edited.

## Storage

Since migration `20260723T230401_catalog_attributes_on_custom_fields.ts` an attribute is split between the
generic Custom Fields layer that the `custom_fields` module owns and
a catalog-owned extension row. The API shape above is unchanged — the
admin surface composes the two back into the legacy form.

`custom_field_definitions` (owned by `custom_fields`, rows with
`entity_type = 'product'`):

- `id uuid PK`, `key` (unique per entity type), `label jsonb`,
  `label_default`, `value_type` (generic six-type set: `text` |
  `number` | `boolean` | `date` | `select` | `multiselect`),
  `required`, `sort_order`. The legacy eight-value `valueType` form is
  derived bijectively from the generic type plus the extension
  refinements below (`enum` = `select` + `select_display='pill'`,
  `price` = `number` + `numeric_kind='price'`, ...).

`custom_field_options` (owned by `custom_fields`):

- Option rows keyed UNIQUE `(definition_id, value)` with per-locale
  `label`, `label_default`, `is_default`, `sort_order`. The
  catalog-owned `attribute_options` table (migration
  `20260505T060113_catalog_attribute_options_and_flags.ts`) was dropped by
  migration `20260723T230401_catalog_attributes_on_custom_fields.ts` after its rows moved here.

`product_attributes` (owned by `catalog`) — the 1:1 **extension**:

- `id uuid PK` (stable — admin API attribute ids survived the
  migration), `custom_field_definition_id uuid NOT NULL UNIQUE` FK →
  `custom_field_definitions.id` ON DELETE RESTRICT.
- Boolean flags: `is_searchable`, `is_filterable`, `is_variant_axis`,
  `is_comparable`, `quick_searchable`, `is_promo_rule`,
  `is_price_rule`, `is_visible_on_product_page`, `display_as_slider`,
  `scopable`, `mass_editable`.
- `filter_position int NOT NULL DEFAULT 0`.
- Presentation refinements: `select_display varchar(16) NULL`
  (`pill` = legacy `enum`, `dropdown` = legacy `select`) and
  `numeric_kind varchar(8) NULL` (`number` | `price`).
- The duplicated definition columns (`key`, `label`, `label_default`,
  `value_type`, `is_required`) were dropped by migration
  `20260723T230401_catalog_attributes_on_custom_fields.ts` — the
  definition row is the single source of truth for them.

`products.attribute_values jsonb` carries the per-product map keyed by
attribute `key`; the values themselves have never moved out of it.
Values are retained server-side even when the attribute leaves the
product's currently assigned Attribute Set — switching back surfaces
them again.

All attribute and option mutations flow through the catalog Commands
behind `/catalog/attributes` — the generic Custom Fields admin surface
lists product definitions read-only and refuses mutations with
`409 CUSTOM_FIELD_HOST_MANAGED`.

## Events emitted

- `attribute.updated.v1` — on create, update and delete; picked up by the
  search indexer and bridged to webhook subscribers.

## Audit log

Attribute and option CRUD writes one `AuditLogEntry` per mutation
with `stateBefore` and `stateAfter` so the audit page surfaces who
flipped which flag.

## Cross-module consumers

Three methods on `CatalogQueryService` are the documented service
ports other modules call — a module never reaches into catalog
internals:

- `comparableAttributeKeys(): string[]` — the storefront Compare page.
- `promoRuleAttributeKeys(): string[]` + `getAttributeWithOptions(key)`
  — the Promotion Rule criterion picker and resolver.
- `buildVisibleAttributesProjection()` — internal, used by the PDP
  detail response to assemble the `visibleAttributes[]` payload.

`isPriceRule` has no method of its own. `price_lists` reads it through
the `catalogAttributeReadPort` — `listByFlag('isPriceRule')` for the
attributes a price-book line may name, and `isPriceRule` on every
attribute view to refuse one that may not — once per pricing batch, so a
flag change takes effect on the next resolution; an `attribute.updated.v1`
event also clears the pricing caches and marks on the price surface the
products that price-book rows naming the attribute select. The
price-book editor's picker is
`GET /api/v1/admin/price-books/targets/attributes`, which lists only the
eligible attributes with their option values.

## See also

- [Attribute Sets](./attribute-sets.md) — bundling attributes into
  per-family schemas pinned to a Product.
- [Catalog](../catalog.md) — the parent module, including the
  storefront `GET /api/v1/catalog/filters` endpoint that consumes
  `filterPosition`.
- The `search` module's Meilisearch indexer, which consumes the
  `isSearchable` flag.
- The `promotions` module's Promotion Rule editor, which consumes the
  `isPromoRule` flag.
