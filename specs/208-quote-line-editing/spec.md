# Feature Specification: Quote line editing for the sales representative's offer

**Feature Branch**: `feat/208-quote-line-editing`
**Created**: 2026-12-10
**Status**: In delivery. Merged: blocks A, B, E, F, R and D1 (#2477). In review: C1, C2, D2 and G (accessory links, admin attribute filter, line catalogue, suggestions, picker kit). To do: the quote screens (H1–H3) and I
**Input**: A B2B sales representative builds an offer (a quote request) for a customer in the Admin
UI. The offer already exists as an unshared draft with product search and bulk add
(`specs/192-quote-request-draft-share/`). The representative needs each offer line to carry more
product identification, a way to reach the product from the line, a description of the line that
the customer reads on the offer and on the PDF, value-less separator rows, a product picker that
filters by product attributes and takes quantities, a view of what has already been picked,
suggested accessories when a product is added, and a summary of value and quantity split by
product kind.

## Context

Measured at `origin/master` `6f182daa57`. Module paths are relative to
`packages/modules/quote_requests/src/`; admin-kit paths to `packages/admin-kit/src/components/`.

- **Lines.** A quote line (`backend/entities/quote-request-item.entity.ts`) holds the product,
  a product name/slug snapshot, the variant, quantity, packaging unit, a line note, the customer's
  desired and the agreed unit price, a discount percentage, currency, a reference price, its
  group and its position. Every line names a product and has a quantity of at least 1; there is
  no value-less line.
- **Groups and order.** Lines sit in named groups with a subtotal per group, and can be reordered
  by drag, keyboard and *move to group* (`specs/159-quote-request-item-groups/`;
  `line-groups/LineGroupsEditor.tsx`). Reordering is shipped and is not re-specified here.
- **Admin line columns are fixed.** The quote's read view and its *Modify* editor
  (`admin/pages/RfqDetail.tsx`) show a fixed set of columns; there is no thumbnail, product code,
  or product-attribute column, and no link from a line to the product's admin page. The create
  screen (`admin/pages/RfqCreatePage.tsx`) shows the product code (SKU). The catalogue has no
  dedicated barcode or classification-code fields; such values exist only as product attributes.
- **Line note.** The line note is written by the customer when they submit a request
  (`createQuoteRequestLineSchema`, `packages/contracts/src/quote-requests.ts`) and is accepted by
  the admin line patch (`adminPatchQuoteRequestLineSchema`, same file). It is shown on the
  storefront offer, on the admin read view (`admin/pages/RfqDetail.tsx:1112`) and under its line
  on the PDF, and is listed in the quote's history. The Admin UI offers **no field** to write or
  edit it.
- **PDF.** The quote PDF (`specs/153-quote-request-pdf-template/`; `backend/document/`) has
  configurable line-table columns, including the product code, discount, line note (as a detail
  row under the line), product page URL and any product attribute flagged visible on the product
  page; it can group lines with subtotals. The PDF value kinds cannot render an image
  (`packages/contracts/src/document-values.ts`).
- **Picker.** The product browser dialog (`product-browser/ProductBrowserDialog.tsx`) offers
  search, status tabs, a type chip, multi-page multi-select and a *Show selected only* toggle. It
  has no attribute filter and no quantity: bulk-added lines start at quantity 1 and are changed
  afterwards on the *Modify* tab.
- **Product relations.** The catalogue's product links (`packages/modules/catalog/src/backend/entities/product-link.entity.ts`)
  have three kinds: related, up-sell and cross-sell (cross-sell surfaces as "You may also need"
  in the cart). Quotes do not use product links.
- **Product attributes.** Attribute definitions already carry an *is filterable* flag and an *is
  visible on product page* flag (`packages/modules/catalog/src/backend/entities/product-attribute.entity.ts`).
  The quote requests module depends on the catalog module.
- **Totals.** The Admin UI totals the quote per group and for the whole quote
  (`admin/quote-totals.ts`); there is no split by product kind.
- **Stock.** Neither quote lines nor the picker show stock or lead time.

### Request coverage

| # | Requested capability | Where it lands |
| --- | --- | --- |
| 1 | Line shows name, product code, image, attribute values (e.g. barcode, statistical or customs classification codes), quantity, value, discount | US2 (image: Admin UI only) |
| 2 | Marker for lines from a specific supplier price list | Out of scope |
| 3 | Stock level or lead time on the line, with a different figure for the customer | Out of scope |
| 4 | Go from a line to the product | US2 |
| 5 | Picker filtered by product attributes (and by stock) | US3 (stock filter out of scope) |
| 6 | Add many products in different quantities at once; change quantity at any time | US3 (quantity change at any time: shipped) |
| 7 | Reorder lines | Shipped (`specs/159-quote-request-item-groups/`) |
| 8 | Line description visible on the offer and PDF | US1 |
| 9 | Separator rows beside groups with subtotals | US5 |
| 10 | See what has already been picked while picking | US3 |
| 11 | Suggest accessories when a product is added | US4 |
| 12 | Value and quantity summary per product kind | US6 (admin only) |

## Clarifications

### Session 2026-12-10

- Q-1: Is the representative's line description the same text as the customer's existing line
  note, or a separate field? → A: A separate representative description field, distinct from the
  customer's existing line note; the customer's note stays untouched; both are shown on the
  storefront offer and the PDF.
- Q-2: Which product data classifies a line's kind for the summary, and where is the summary
  shown? → A: One select-type product attribute chosen by the operator; its options are the kinds.
  The summary is admin-only (not on the storefront offer, not in the PDF).
- Q-3: Where do a product's accessories come from? → A: A new "accessory" product-link kind in the
  catalogue, maintained per product, separate from cross-sell.
- Q-4: Should lines show the product image, and where? → A: Admin UI only; the storefront offer and
  the PDF are unchanged.
- Q-5: Is a separator a titled heading row, and does the customer see it? → A: A titled heading row
  (1–120 characters), visible to the customer on the storefront offer and in the PDF at the same
  positions; it adds nothing to totals and is not carried to the order.
- Q-6: Is the product editor the only way to maintain accessory links, or do catalogue
  import/export and the PIM connector carry them too? → A: The admin product editor only;
  import/export and PIM-connector sync of product links are a later catalogue feature.
- Q-7: Does the accessory link kind surface anywhere on the storefront? → A: No storefront surface;
  accessory links drive admin quote suggestions only.
- Q-8: Do quote PDF templates an operator has already customised show the description and
  separators without the operator editing them? → A: The representative description is added
  automatically to every template's line detail row (the operator can remove it); separators always
  render at their positions; a template that groups lines by attribute drops them.
- Q-9: Are the extra line-column setting and the kind-attribute setting store-wide or per sales
  channel? → A: Both are store-wide.
- Q-10: Some filterable product attributes (for example size or colour) are defined per product
  variant, not on the product itself, and the picker lists products. Which attributes should the
  picker's filter offer? → A: Also the variant-level ones. A product matches a variant-level filter
  when any of its variants has the value; it combines with product-level filters by AND, as every
  other filter does.
- Q-11: In Settings, may the operator type attribute keys? → A: No. The operator picks attributes
  from a list: an ordered multi-choice for the line columns and a single choice for the kind
  attribute. This is a dedicated attribute picker control; typed keys are not enough (realisation:
  see Q-17).
- Q-17: How is the Settings attribute picker realised? → A: Without a new setting value type. The two
  settings stay `string` (kind attribute) and `string_list` (line columns), and the manifest entry
  declares an optional reference source that makes the Settings screen render the attribute picker.
  The operator experience is unchanged from Q-11: pick from a searchable list, never type keys.
- Q-12: With two variant-level filters (for example size = L and colour = red), must one variant
  have both values, or may different variants match each? → A: One and the same variant must
  satisfy all variant-level filters. A product with an L-blue variant and an M-red variant does
  not match size = L and colour = red. Product-level filters still match the product's Global
  values, and all filters combine with AND.
- Q-13: A representative's role may hide a product (admin product visibility, spec 202) while an
  existing quote line still references it (the line is kept). What does the Admin UI show? → A: For
  that line, a neutral placeholder, exactly as for a deleted product: no thumbnail, no attribute
  cells, no product link; the stored name snapshot stays. Hidden products never appear in picker
  results or accessory suggestions, and a hidden source product yields no suggestions.
- Q-14: Which attributes may the line-column picker offer? → A: All catalogue attributes. The
  setting's description warns that every admin who handles quotes sees the chosen attributes' values
  on quote lines, including admins without catalogue access.
- Q-15: Are chosen attributes stored by key or by identity? → A: By key. If an attribute is
  re-created under the same key, the setting re-binds to it. Accepted as a decision.
- Q-16: How many attribute columns may be chosen? → A: No product cap; only the settings value
  schema's technical limit of 50 entries applies. The admin line table keeps the product identity
  column and the line total visible while scrolling horizontally, and the setting shows a soft hint
  when more than 4 columns are chosen ("the table will scroll horizontally").

## User Scenarios & Testing *(mandatory)*

### User Story 1 — The representative writes a description on a line, and the customer reads it (Priority: P1)

A representative explains a line to the customer (what it is for, a substitute, a delivery remark)
directly on the line, and the customer reads that text on the offer and under the line on the PDF.

**Why this priority**: It is the one capability the customer sees in every offer; today the
representative has no way to write anything on a line.

**Independent Test**: On a quote whose line carries a customer's line note, write a description on
that line in the Admin UI, save, download the PDF and open the offer as the customer; both texts
appear, the note unchanged.

**Acceptance Scenarios**:

1. **Given** a quote line, **When** the representative writes a description on it on the create
   screen or the *Modify* tab and saves, **Then** the description is stored on the line and shown
   under it on the admin read view, beside the customer's line note, which is unchanged.
2. **Given** a line with a description, **When** the representative downloads the quote PDF,
   **Then** the description appears under that line, separately from the customer's line note.
3. **Given** a shared quote whose line has a description, **When** the customer opens the offer on
   the storefront, **Then** the description is shown with that line, separately from the
   customer's own line note.
4. **Given** a shared quote, **When** the representative changes or clears a line's description
   and saves, **Then** the change is a revision like any other line change: recorded in the
   history as a description change, old → new, distinct from a note change, and the customer is
   told as for any revision.
5. **Given** a description longer than the allowed length, **When** the representative saves,
   **Then** the save is refused with a message on that line and nothing is stored.
6. **Given** a line with a customer's note, **When** the representative works on the line on any
   admin screen, **Then** the Admin UI offers no way to change that note.
7. **Given** a quote template an operator customised before this feature, **When** the PDF of a quote
   with a description is produced, **Then** the description appears in that line's detail row; once
   the operator removes it from the template, it no longer appears there. Two templates are
   exempt and are not changed: one whose line detail row is switched off or absent (the operator's
   choice stands), and one whose line detail row already holds the maximum of 8 entries (the
   operator adds the description by hand; the release notes say so).

---

### User Story 2 — The representative identifies each line and reaches its product (Priority: P1)

The representative sees, on each line, enough product data to check the offer against the
customer's specification without leaving the quote — a product thumbnail, the product code and the
values of the product attributes the operator chose (for example a barcode or a classification
code) — and can open the product from the line.

**Why this priority**: Without it the representative cross-checks every line in another tab.

**Independent Test**: Choose two product attributes as quote line columns, open a quote with
products that have, and lack, those values, and follow a line's link to the product.

**Acceptance Scenarios**:

1. **Given** a quote, **When** the representative opens its read view, the *Modify* tab or the
   create screen, **Then** each line shows a product thumbnail, the product name, product code,
   quantity, unit and line value, and discount, as today plus the thumbnail and the product code
   where they are missing.
2. **Given** the operator has chosen product attributes as quote line columns, **When** a quote is
   shown in the Admin UI, **Then** each chosen attribute is a column holding the line product's
   (or variant's) current value, labelled in the admin's language.
3. **Given** a chosen attribute column and a line whose product has no value for it, **When** the
   quote is shown, **Then** that cell is empty, and nothing else on the line changes.
4. **Given** a quote line, **When** the representative uses its product link, **Then** the
   product's admin page opens in a new tab, and the quote screen keeps its unsaved edits.
5. **Given** a line whose product has since been deleted from the catalogue, **When** the quote is
   shown, **Then** the line keeps its snapshot name, has no product link, shows the
   no-image placeholder and its attribute cells are empty.
   5a. **Given** a line whose product the representative's role may not see (admin product
   visibility, `feat/202-product-visibility-rules`), **When** the quote is shown, **Then** the line
   is shown exactly as for a deleted product (snapshot name, placeholder, empty attribute cells, no
   product link), and the line itself is kept.
6. **Given** an admin without permission to view products, **When** they open a quote, **Then** the
   line shows no product link.
7. **Given** a line whose product has no image, **When** the quote is shown in the Admin UI,
   **Then** the line shows a neutral placeholder in the thumbnail's place.
8. **Given** a shared quote, **When** the customer opens the offer or the PDF, **Then** neither
   shows a thumbnail, as today.
9. **Given** more attribute columns are chosen than fit the screen, **When** the representative
   scrolls the admin line table horizontally, **Then** the product identity column and the line
   total stay visible.

---

### User Story 3 — The representative picks many products, with quantities, from a filtered list (Priority: P1)

The representative narrows the product picker by product attributes, sets a quantity on each
product as they pick it, sees everything picked so far in one place, and adds the whole selection
to the quote in one action.

**Why this priority**: Offers run to dozens of lines; today every line arrives at quantity 1 and
is corrected afterwards, and the picker cannot narrow by product features.

**Independent Test**: Open the picker from a quote, filter by two attributes, pick five products
with different quantities across two result pages, review the selection, add it, and check the
lines.

**Acceptance Scenarios**:

1. **Given** the picker opened from a quote, **When** the representative chooses values of one or
   more filterable product attributes, **Then** the list shows only products matching all chosen
   filters, combined with search, status and type as today.
   1a. **Given** a filterable attribute that is defined per variant, **When** the representative
   chooses a value of it, **Then** the list shows the products having at least one variant with
   that value. **Given** several variant-level filters, **Then** a product matches only when one
   and the same variant has all the chosen values (a product with an L-blue and an M-red variant
   does not match size L and colour red); variant-level filters combine by AND with the
   product-level filters.
2. **Given** picked products, **When** the representative sets a quantity on a picked product,
   **Then** the selection keeps that quantity; a product picked without a quantity defaults to 1.
3. **Given** products picked across several result pages and filter changes, **When** the
   representative opens the selection view, **Then** they see every picked product with its
   quantity on one view, and can change a quantity or remove a product there.
4. **Given** a selection, **When** the representative confirms it, **Then** each picked product
   becomes one line with its quantity, in the order picked, in the group the picker was opened for
   (or ungrouped), and nothing is added before confirmation.
5. **Given** a quantity below 1 or not a whole number, **When** the representative confirms,
   **Then** the selection is refused with the offending products named, and the selection is kept.
6. **Given** a quote line, **When** the representative changes its quantity on the *Modify* tab at
   any later time, **Then** it behaves as today.

---

### User Story 4 — The representative is offered a product's accessories when adding it (Priority: P2)

When a product with accessories is added to a quote, the representative sees the suggested
accessories and adds any of them in one action. Nothing is added without the representative's
choice.

**Why this priority**: Forgotten accessories are a frequent correction after the offer is sent; a
suggestion is enough, mandatory add-ons are a separate feature.

**Independent Test**: Link two accessories to a product in the catalogue's product editor, add the
product to a quote, add one suggested accessory, dismiss the other.

**Acceptance Scenarios**:

1. **Given** a product that has accessories, **When** the representative adds it to a quote,
   **Then** they see a suggestion listing its accessories, and can add one of them in one click.
2. **Given** an accessory suggestion, **When** the representative adds an accessory, **Then** it
   becomes a line in the same group as the product that suggested it, with a quantity the
   representative can set (default 1), placed after that product's line.
3. **Given** an accessory suggestion, **When** the representative ignores or dismisses it, **Then**
   nothing is added and the quote saves as usual.
4. **Given** a product whose accessories are all already on the quote, **When** it is added,
   **Then** those accessories are marked as already on the quote and can still be added again.
5. **Given** a product with no accessories, **When** it is added, **Then** no suggestion is shown.
6. **Given** several products added at once from the picker, **When** the selection is confirmed,
   **Then** the suggestions for all of them are offered together, each accessory listed once with
   the products that suggest it.

---

### User Story 5 — The representative splits the list with separator rows (Priority: P2)

The representative inserts a separator row with a title between lines, to structure a long offer
without the subtotal a group carries; the customer sees the same separators on the offer and the
PDF.

**Why this priority**: Groups (with subtotals) cover most structuring; separators are a lighter
complement.

**Independent Test**: Insert two separators into a quote, move one, share the quote, and compare
the admin view, the storefront offer and the PDF.

**Acceptance Scenarios**:

1. **Given** a quote, **When** the representative inserts a separator with a title at a position
   (ungrouped or inside a group), **Then** a row with that title and no product, quantity or value
   appears there.
2. **Given** a separator, **When** the representative moves, renames or removes it, **Then** it
   behaves as a line does for ordering and moving between groups, and the change is recorded in the
   history.
3. **Given** a quote with separators, **When** totals, group subtotals or the line count are shown,
   **Then** separators add nothing to them.
4. **Given** a draft with separators and every product line priced, **When** the representative
   shares it, **Then** the share is not refused because of the separators.
5. **Given** a shared quote with separators, **When** the customer opens the offer or the PDF,
   **Then** the separators appear at the same positions as in the Admin UI, except separators in a
   group that holds no product line, which are hidden together with that group (the Admin UI
   still shows them).
6. **Given** a quote with separators, **When** it is converted to a basket or an order, **Then**
   no separator becomes a basket or order line, and the conversion otherwise behaves as today.
7. **Given** a quote PDF template that groups lines by a product attribute, **When** the PDF of a
   quote with separators is produced, **Then** the PDF shows no separators and is otherwise
   unchanged; the storefront offer still shows them.

---

### User Story 6 — The representative sees value and quantity per product kind (Priority: P3)

The representative sees in the Admin UI, beside the quote's total, the value and the quantity of
the quote split by product kind, where the kinds are the options of one select-type product
attribute the operator chose. The customer never sees the summary.

**Why this priority**: Useful for checking the offer's mix; the quote's own totals already exist.

**Independent Test**: Choose a select-type attribute with two options as the kind attribute,
build a quote with products of both kinds and one without a value, compare the summary with the
quote total, then open the offer and the PDF and see no summary.

**Acceptance Scenarios**:

1. **Given** a quote with products of two kinds, **When** the representative opens it, **Then** the
   summary shows, per kind, the sum of line values and the sum of quantities.
2. **Given** a line whose product has no value for the kind attribute, **When** the summary is
   shown, **Then** that line is counted under *Unclassified*.
3. **Given** any quote, **When** the summary is shown, **Then** the per-kind values add up to the
   net total of the priced lines and the per-kind quantities to the total quantity; unpriced lines
   count in quantity and add nothing to value; separators add nothing. When every line is priced
   this is the quote's net total.
4. **Given** no kind attribute is chosen, **When** a quote is shown, **Then** no summary is
   shown.
5. **Given** the representative edits lines on the *Modify* tab, **When** quantities or prices
   change, **Then** the summary follows the unsaved edits, as the totals do today.
6. **Given** a shared quote with a kind attribute chosen, **When** the customer opens the offer or
   the PDF, **Then** no per-kind summary is shown.

---

### Edge Cases

- **Customer-submitted quote with notes** — the customer's line note is never changed by the
  representative's description; the two are stored, shown and logged separately.
- **Revision carry-over** — a revision keeps each surviving line's description, as it keeps the
  line note today; a separator survives a revision unless the representative removed it.
- **Split line** (`specs/159-quote-request-item-groups/`) — the new line takes the description of
  the line it was split from, as it takes the line note today. A separator cannot be split.
- **Line consolidation on conversion** (`specs/205-quote-conversion-line-consolidation/`) — the
  description is not part of the merge key, as the note is not; separators never take part in
  merging.
- **Order groups** — an order created from a quote keeps its groups as today; separators are not
  carried to the order.
- **Customer's own edit of a pending request** — the customer's draft edit never creates, changes
  or removes a separator or a representative description; a line the customer removes takes its
  description with it.
- **Customer resubmits from an old quote** — the new request copies product lines only, as it
  drops groups today: no separators and no representative descriptions are copied; customer notes
  are copied as today.
- **Kind attribute deleted, or no longer single-select** — the summary is not shown, as with no
  attribute chosen; the setting keeps its value until the operator changes it, and the Settings
  screen shows the stored choice as unavailable (not silently blank) until the operator replaces or
  clears it.
- **Kind option deleted** — lines whose product had that option count under *Unclassified*.
- **Product image removed after the line was added** — the thumbnail shows the product's current
  image, or the placeholder; no image is snapshotted on the line. The catalogue has no
  variant-level images, so the thumbnail is always the product's.
- **Accessory link to a product that is later deleted** — the link goes with the product, as other
  product links do today; no suggestion names a deleted product.
- **Empty group with only separators** — counts as empty for every rule that looks at a group's
  lines (subtotal 0, no product lines).
- **Separator only quote** — a quote cannot be created or shared with separators and no product
  line; the existing "at least one line" rule counts product lines only.
- **Attribute column chosen, attribute later deleted** — the column disappears from the quotes;
  nothing else changes. The Settings screen keeps the stored entry in the list, marked as
  unavailable, until the operator removes it; the remaining entries keep their order.
- **Attribute with a per-locale or select value** — the cell shows the value's label in the admin's
  language, with the default-locale fallback attributes already use.
- **Variant lines** — attribute cells and the kind come from the variant where it has its own
  value, otherwise from its product; the thumbnail is the product's.
- **Picker filter with no matches** — the list says so; the selection is kept.
- **Picker filter on a variant-level attribute** — a product with no variants, or none with the
  value, does not match; with several variant-level filters no single variant of it has all the
  values, it does not match either; the list shows the product once however many of its variants
  match.
- **Accessory that is inactive or not visible in the admin catalogue** — it is not suggested.
- **Product hidden from the representative's role** — see Q-13: its existing lines stay and show as
  a deleted product's do (placeholder, empty attribute cells, no link; the kind counts as for a
  deleted product); it never appears in the picker or as an accessory, and it yields no
  suggestions when it is the source product.
- **Accessory of an accessory** — suggestions are one level deep; adding a suggested accessory does
  not open a further suggestion.
- **Product in the picker selection already on the quote** — it is marked as already on the quote
  and is added as a further line if confirmed, as today.
- **Module off** — with the quote requests module deactivated, none of this feature's quote
  surfaces, settings or API exist; the settings keep their values and apply again when it is
  switched on. The catalogue's accessory link kind belongs to the catalogue and stays editable;
  links keep their values.
- **PDF parity** — the PDF's columns stay governed by the PDF template; an attribute chosen as an
  admin line column does not by itself appear on the PDF.

## Requirements *(mandatory)*

### Functional Requirements

#### Line description

- **FR-001**: The Admin UI MUST let a representative write, change and clear a description on each
  product line on the create screen and the *Modify* tab, up to 2000 characters. The description
  MUST be a field of its own, separate from the customer's line note; the Admin UI MUST offer no way
  to change the customer's note (the published admin API input is unchanged).
- **FR-002**: A line description MUST be shown under its line on the admin read view, on the
  customer's storefront offer once the quote is shared, and on the quote PDF; the description MUST
  carry a label that tells it apart from the customer's line note, which stays shown as today. On
  the PDF the description MUST be available to the quote template as a line value of its own and
  MUST be in the line detail row of the built-in layout and of every existing quote template whose
  line detail row is switched on and has room, added automatically when this feature arrives; a
  template whose detail row is switched off, absent or already full (8 entries) MUST be left
  unchanged and the release notes MUST say so; an operator MAY remove the entry from a template, and
  that removal MUST be kept.
- **FR-003**: Changing a description on a shared quote MUST be a revision recorded in the history as
  a description change, old → new, and notified as any revision is; on an unshared draft it MUST be
  recorded and nobody told, as for any draft edit.
- **FR-004**: A description MUST carry over through revisions and *Split line* as the line note
  does today; it MUST NOT be part of the conversion merge key; it MUST NOT reach a basket or order
  line, as the line note does not today.

#### Line identification and product link

- **FR-005**: Every admin surface that lists quote lines (create screen, read view, *Modify* tab)
  MUST show the product code of the line's product or variant.
- **FR-006**: An operator MUST be able to choose, in the quote requests settings, an ordered list of
  product attributes to show as extra columns on admin quote lines; the default is none.
  The setting is store-wide: one value for every sales channel. The operator picks the attributes
  from a list of the catalogue's attributes (every attribute type; labelled in the admin's
  language, searchable), never by typing keys; the chosen entries show in the chosen order and the
  operator can reorder and remove them; an attribute cannot be chosen twice. An entry whose
  attribute was deleted stays listed, marked as unavailable, until removed. The list offers every
  attribute of the catalogue, and the setting's description warns that every admin who handles quotes
  sees the chosen attributes' values on quote lines, including admins without catalogue access.
  There is no product limit on the number of chosen columns, only the settings value schema's limit
  of 50 entries; the setting shows a soft hint when more than 4 are chosen ("the table will scroll
  horizontally"), and the admin line table keeps the product identity column and the line total
  visible while scrolling horizontally. An admin who may change
  settings but may not view the catalogue's attributes sees the current choice as a read-only count
  with the reason, cannot change it, and the stored values are kept.
- **FR-007**: A chosen attribute column MUST show the line product's (or variant's) current value
  from the catalogue, formatted and labelled in the admin's language; a missing value MUST show as
  an empty cell; for a line whose product was deleted or is hidden from the admin's role the cell
  MUST be empty.
- **FR-008**: The extra attribute columns MUST NOT change the storefront offer; the PDF columns MUST
  stay governed by the PDF template (`specs/153-quote-request-pdf-template/`).
- **FR-009**: Each line whose product still exists and is visible to the admin's role MUST offer a
  link that opens the product's admin page in a new tab; the link MUST NOT be offered to an admin
  without permission to view products, nor for a deleted or hidden product.
- **FR-010**: Every admin surface that lists quote lines (create screen, read view, *Modify* tab)
  MUST show a thumbnail of the line's product's main image (the catalogue has no variant-level
  images), read from the catalogue at display time; a line without an image, or whose product was
  deleted or is hidden from the admin's role, MUST show a neutral placeholder. The storefront offer and the PDF MUST NOT change.

#### Product picker

- **FR-011**: The product picker opened from a quote MUST offer filters on the attributes flagged as
  filterable in the catalogue, by their values, whether the attribute is defined on the product or
  per variant. Product-level filters match the product's default (Global) values as the product
  editor shows them; a variant-level filter matches a product when any of its variants has the
  value; with several variant-level filters one and the same variant MUST have all the chosen
  values. A variant-level filter looks only at the variants' own values: a product's own value for
  such an attribute is not consulted, and a product with no variants never matches it. All filters combine with AND and combine with search, status and type.
- **FR-012**: The picker MUST let the representative set a whole quantity of at least 1 on each
  picked product, defaulting to 1, and keep it across result pages and filter changes.
- **FR-013**: The picker MUST show the current selection with quantities on one view, where a
  quantity can be changed and a product removed, before anything is added.
- **FR-014**: Confirming the selection MUST add one line per picked product with its quantity, in
  pick order, to the group the picker was opened for, or ungrouped; an invalid quantity MUST refuse
  the confirmation naming the products, keeping the selection.
- **FR-015**: The picker MUST NOT show products that the admin catalogue would not show the
  representative (including the admin visibility rules of the in-flight
  `feat/202-product-visibility-rules` once merged); a hidden product never appears in picker
  results.
- **FR-016**: Picked products already on the quote MUST be marked as such; confirming them adds
  further lines.

#### Accessory suggestions

- **FR-017**: When one or more products are added to a quote, the Admin UI MUST suggest the
  accessories of those products, listing each accessory once with the products that suggest it.
  A product's accessories are its links of the catalogue's accessory kind (FR-033).
- **FR-018**: The representative MUST be able to add a suggested accessory in one action, with a
  quantity defaulting to 1, as a line placed after the line of the first product that suggested it
  in the same group; nothing MUST be added without that action.
- **FR-019**: Accessories already on the quote MUST be marked as such; inactive accessories or ones
  the admin catalogue would not show (including products hidden from the admin's role) MUST NOT be
  suggested; a product hidden from the admin's role MUST yield no suggestions; suggestions MUST be
  one level deep.

#### Separators

- **FR-020**: A representative MUST be able to insert, rename, move and remove a separator row with
  a title (1–120 characters) anywhere in the ordered lines, ungrouped or inside a group, on the
  create screen and the *Modify* tab.
- **FR-021**: A separator MUST have no product, quantity, price or value, MUST add nothing to any
  total, subtotal, line count or per-kind summary, and MUST NOT count as an unpriced line for the
  share refusal of `specs/192-quote-request-draft-share/`, nor as a product line for the "at least
  one line" rule.
- **FR-022**: Separators MUST take part in the existing ordering — drag, keyboard and *move to
  group* — and their insertion, renaming, move and removal MUST be recorded in the history.
- **FR-023**: Once shared, separators MUST be shown to the customer on the storefront offer and on
  the PDF at the same positions as in the Admin UI, whatever the PDF template, except that a
  template which groups lines by a product attribute MUST omit separators from the PDF, and
  separators in a group that holds no product line MUST be hidden with that group on the storefront
  offer and the PDF.
- **FR-024**: Converting a quote to a basket or order MUST skip separators; no other conversion
  behaviour changes. Separators MUST NOT be carried to the order.
- **FR-025**: Every reader of quote lines outside this module (published ports, webhooks, events)
  MUST either receive separators marked as such or not receive them; no existing consumer MUST
  receive a separator as if it were a product line.

#### Per-kind summary

- **FR-026**: An operator MUST be able to choose, in the quote requests settings, one product
  attribute of single-select type as the kind attribute; its options are the kinds, labelled in the
  admin's language. With none chosen, or with the chosen attribute deleted or no longer
  single-select, no summary is shown. The setting is store-wide: one value for every sales channel.
  The operator picks the attribute from a list of the catalogue's single-select attributes
  (labelled in the admin's language, searchable; attributes of any other type are not offered),
  never by typing a key, and can clear the choice. A stored attribute that was deleted or is no
  longer single-select stays shown, marked as unavailable, until replaced or cleared. An admin who
  may change settings but may not view the catalogue's attributes sees the current choice read-only,
  with the reason, and cannot change it.
- **FR-027**: The admin quote screens MUST show, when a kind attribute is chosen, the line value
  and quantity totals per kind, plus *Unclassified* for lines whose product (or variant) has no
  value for it; per-kind values MUST add up to the net total of the priced lines (the quote's net
  total when every line is priced) and per-kind quantities to its total quantity. The summary MUST NOT appear on the storefront offer or the PDF.
- **FR-028**: Unpriced lines MUST count in quantity and add nothing to value; the summary MUST
  follow unsaved edits on the *Modify* tab as the totals do.

#### Cross-cutting

- **FR-029**: Every new write (description, separator, settings, accessory links) MUST run through
  the Command Bus and be audited; settings changes MUST require the permission that already guards
  the quote requests settings on the generic Settings screen, line changes the existing
  quote-handling permission, and accessory link changes the permission that already guards product
  links in the catalogue.
- **FR-030**: Every new user-facing string MUST exist in English and Polish.
- **FR-031**: With the quote requests module deactivated, this feature's settings, API, Admin UI
  and storefront surfaces MUST be absent (Principle XVII); settings MUST keep their values.
- **FR-032**: The bare core MUST carry no deployment-specific attribute, classification or product
  kind; every such choice is operator data (Principles XIV, XV).

#### Accessory links in the catalogue

- **FR-033**: The catalogue MUST offer an *accessory* product-link kind beside related, up-sell and
  cross-sell, maintained per product in the admin product editor with the same add, remove and
  order operations as the existing kinds; it MUST be independent of cross-sell (an accessory link
  never makes a cross-sell, nor the reverse). The product editor is the only way to maintain it;
  catalogue import/export and the PIM connector do not carry it.
- **FR-034**: Existing link kinds and their storefront surfaces MUST behave as today.
- **FR-035**: Accessory links MUST NOT surface on the storefront: no product page, cart or other
  storefront section shows them, and no storefront-facing product read returns them.

### Key Entities

- **Quote line** — gains a representative's description (text, up to 2000 characters, separate
  from the customer's line note) and a line kind: a product line (as today) or a separator (title of
  1–120 characters, position, group; no product, quantity or price).
- **Quote line column setting** — the operator's ordered choice of product attributes shown as
  admin line columns.
- **Kind attribute setting** — the operator's choice of one single-select product attribute whose
  options are the kinds of the admin-only summary.
- **Accessory link** — a catalogue product link of the new *accessory* kind (source product →
  accessory product, ordered per source), which drives suggestions.
- **Picker selection** — a transient list of picked products with quantities, not stored.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A representative adds 20 products with distinct quantities to a quote in one picker
  session and one confirmation, with no quantity correction afterwards.
- **SC-002**: For every line with a description, the admin read view, the storefront offer and the
  PDF (built-in layout) show the same text under the same line, and every customer's line note is
  shown unchanged beside it (100 % parity on a test quote with 10 lines, 5 of them with both).
- **SC-003**: For every quote, the per-kind values sum to the net total of its priced lines (its net
  total when all are priced) and the per-kind quantities to its total quantity, to the cent.
- **SC-004**: Separators appear at identical positions on the admin view, the storefront offer and
  the PDF (any template that does not group lines by attribute; separators of a group with no
  product line are hidden with it outside the Admin UI), and no separator ever reaches a
  basket, an order or a total.
- **SC-005**: Adding a suggested accessory takes one action from the suggestion.
- **SC-006**: A representative reaches the product page of a line whose product they may see in one
  action from any admin quote screen.
- **SC-007**: With any number of attribute columns chosen, the product identity column and the line
  total of the admin line table stay visible while scrolling horizontally.

## Assumptions

- Quantities for item 6 are set in the picker selection; changing quantity later is today's
  *Modify* tab. A picked product's quantity is a whole number of base pieces, at least 1, with no
  packaging unit, as a line added on the *Modify* tab is today; minimum-order rules give the same
  warnings they give on the *Modify* tab and refuse nothing.
- A description change after sharing is an ordinary revision (customer notified), consistent with
  `specs/192-quote-request-draft-share/` (no un-share; later changes are revisions).
- The description is added once to the existing templates' line detail row, after the line note
  entry; a template whose line detail row is switched off stays switched off (the operator's
  choice), and templates created later start from the built-in layout, which carries it.
- Extra attribute columns are an admin-only setting, the same for every admin (not per user); the
  PDF already has its own attribute columns, limited to attributes flagged visible on the product
  page. Any product attribute may be chosen as a column.
- On the storefront offer and the PDF the customer's line note is shown as today (the built-in PDF
  layout prints it unlabelled); the representative's description carries its own label; where both
  exist, the customer's note comes first.
- The description, like the line note today, is not copied to the basket seeded from an accepted
  quote nor to the order (FR-004).
- Thumbnail and attribute cells are shown to every admin who may open the quote, except for a line
  whose product is hidden from the admin's role (Q-13); the product link also depends on the
  permission to view products (FR-009).
- The separator title is plain text in one language, as typed; it is not translated.
- "Select-type" in the Q-2 answer is read as the catalogue's single-select attribute type; a
  multi-select attribute is not offered as the kind attribute, since a product with two options
  would count twice and break the per-kind sum (FR-027).
- The thumbnail is the catalogue's current main image, not a snapshot.
- Accessory suggestions appear for every way a product is added on the create screen and the
  *Modify* tab (picker, search, bulk add), not for lines that arrive through a customer's
  submission or a revision carry-over.
- The product code shown is the variant's where the line has a variant, otherwise the product's.
- The picker's attribute filters reuse the catalogue's filterable flag; no new per-quote filter
  configuration.
- An attribute is variant-level when the catalogue marks it as a variant axis; every other filterable
  attribute is product-level.
- **Decision (Q-15):** a chosen attribute (column or kind) is stored by its key. If an attribute is
  deleted and a new attribute is later created with the same key, the stored choice applies to the
  new attribute; for the kind attribute, if the new one is not single-select it is shown as
  unavailable.
- Every admin who handles quotes sees the values of the chosen attribute columns on quote lines,
  including admins without catalogue access (Q-14); the setting's description says so.
- The settings attribute pickers read the catalogue's attributes; the chosen values are stored as
  attribute references the operator never sees as keys.
- Accessory suggestions apply to admin-built quotes only; the storefront's own quote flow is
  unchanged.
- A quote line whose variant is hidden from the administrator is treated as a hidden line, the
  same as a line whose product is hidden (Q-13): no thumbnail, no attribute values, no product link.
- When an attribute option has been deleted, a line whose stored value is that option shows the
  stored code instead of a label in its **attribute cells** (the configured attribute columns). For the
  line's **kind** the same deleted option counts as no kind: the line catalogue answers
  `kindValue: null` (`contracts/quote-line-api.md`, only a current option of the kind attribute is a
  kind), so the line counts under *Unclassified* in the per-kind summary, as in the *Kind option
  deleted* edge case.
- A number filter matches the number and its plain decimal spelling: filtering by 1 finds a
  product holding the number 1 or the text 1, but not one holding the text 1.0.

## Dependencies

- `specs/159-quote-request-item-groups/` — groups, ordering, *Split line*; separators extend that
  ordering.
- `specs/192-quote-request-draft-share/` — draft and share; the share refusal must ignore
  separators.
- `specs/153-quote-request-pdf-template/` — PDF line table; separators and descriptions must render
  there.
- `specs/205-quote-conversion-line-consolidation/` — conversion; separators are skipped.
- In-flight `feat/202-product-visibility-rules` — admin product visibility the picker must respect.
- In-flight `feat/207-quote-entry-points` and `feat/203-quote-led-crm` — create quotes through the
  same screens; no overlap expected beyond sharing the create screen.
- Catalog module — attributes, images, admin product page (already a dependency); gains the
  *accessory* product-link kind and its editing in the product editor (FR-033), a change to the
  catalogue module itself.

## Out of Scope

- Reordering lines — shipped by `specs/159-quote-request-item-groups/`.
- A marker for lines whose product comes from a specific supplier price list — waits on how that
  price-list data reaches the platform.
- Stock level, lead time, a stock filter in the picker and a customer-facing adjusted stock figure
  — wait on a stock data source.
- Copying offers and swapping variants on a line.
- Last purchase price on a line.
- Discounts and a quote-wide discount (a separate discount-policy feature).
- Mandatory automatic add-ons (products added automatically with another product).
- Images on the PDF and on the storefront offer.
- Separators on orders, baskets or order documents.
- A per-kind summary for the customer (storefront offer or PDF).
- Classifying kinds by catalogue categories or by more than one attribute.
- Import/export and PIM-connector sync of accessory links (and of product links generally) — a
  later catalogue feature.
- Any storefront surface for accessory links.
- Per-sales-channel values for the line-column and kind-attribute settings.
- Separators inside PDF templates that group lines by a product attribute.
