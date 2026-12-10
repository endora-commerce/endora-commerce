# Feature Specification: Quote line editing for the sales representative's offer

**Feature Branch**: `feat/208-quote-line-editing`
**Created**: 2026-12-10
**Status**: Draft — five product questions open (`[NEEDS CLARIFICATION]` markers); next step is `speckit.clarify`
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
| 1 | Line shows name, product code, image, attribute values (e.g. barcode, statistical or customs classification codes), quantity, value, discount | US2 (image: Q-4) |
| 2 | Marker for lines from a specific supplier price list | Out of scope |
| 3 | Stock level or lead time on the line, with a different figure for the customer | Out of scope |
| 4 | Go from a line to the product | US2 |
| 5 | Picker filtered by product attributes (and by stock) | US3 (stock filter out of scope) |
| 6 | Add many products in different quantities at once; change quantity at any time | US3 (quantity change at any time: shipped) |
| 7 | Reorder lines | Shipped (`specs/159-quote-request-item-groups/`) |
| 8 | Line description visible on the offer and PDF | US1 (Q-1) |
| 9 | Separator rows beside groups with subtotals | US5 (Q-5) |
| 10 | See what has already been picked while picking | US3 |
| 11 | Suggest accessories when a product is added | US4 (Q-3) |
| 12 | Value and quantity summary per product kind | US6 (Q-2) |

## Clarifications

None yet. Open questions are the `[NEEDS CLARIFICATION]` markers in the requirements, numbered
Q-1 … Q-5 in order of impact.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — The representative writes a description on a line, and the customer reads it (Priority: P1)

A representative explains a line to the customer (what it is for, a substitute, a delivery remark)
directly on the line, and the customer reads that text on the offer and under the line on the PDF.

**Why this priority**: It is the one capability the customer sees in every offer and the PDF
already prints the text; only the admin input is missing.

**Independent Test**: In the Admin UI write a description on a line of a quote, save, download the
PDF and open the offer as the customer.

**Acceptance Scenarios**:

1. **Given** a quote line, **When** the representative writes a description on it on the create
   screen or the *Modify* tab and saves, **Then** the description is stored on the line and shown
   under it on the admin read view.
2. **Given** a line with a description, **When** the representative downloads the quote PDF,
   **Then** the description appears under that line.
3. **Given** a shared quote whose line has a description, **When** the customer opens the offer on
   the storefront, **Then** the description is shown with that line.
4. **Given** a shared quote, **When** the representative changes or clears a line's description
   and saves, **Then** the change is a revision like any other line change: recorded in the
   history as old → new, and the customer is told as for any revision.
5. **Given** a description longer than the allowed length, **When** the representative saves,
   **Then** the save is refused with a message on that line and nothing is stored.

---

### User Story 2 — The representative identifies each line and reaches its product (Priority: P1)

The representative sees, on each line, enough product data to check the offer against the
customer's specification without leaving the quote — the product code and the values of the
product attributes the operator chose (for example a barcode or a classification code) — and can
open the product from the line.

**Why this priority**: Without it the representative cross-checks every line in another tab.

**Independent Test**: Choose two product attributes as quote line columns, open a quote with
products that have, and lack, those values, and follow a line's link to the product.

**Acceptance Scenarios**:

1. **Given** a quote, **When** the representative opens its read view, the *Modify* tab or the
   create screen, **Then** each line shows the product name, product code, quantity, unit and line
   value, and discount, as today plus the product code where it is missing.
2. **Given** the operator has chosen product attributes as quote line columns, **When** a quote is
   shown in the Admin UI, **Then** each chosen attribute is a column holding the line product's
   (or variant's) current value, labelled in the admin's language.
3. **Given** a chosen attribute column and a line whose product has no value for it, **When** the
   quote is shown, **Then** that cell is empty, and nothing else on the line changes.
4. **Given** a quote line, **When** the representative uses its product link, **Then** the
   product's admin page opens in a new tab, and the quote screen keeps its unsaved edits.
5. **Given** a line whose product has since been deleted from the catalogue, **When** the quote is
   shown, **Then** the line keeps its snapshot name, has no product link and its attribute cells
   are empty.
6. **Given** an admin without permission to view products, **When** they open a quote, **Then** the
   line shows no product link.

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
2. **Given** picked products, **When** the representative sets a quantity on a picked product,
   **Then** the selection keeps that quantity; a product picked without a quantity defaults to 1.
3. **Given** products picked across several result pages and filter changes, **When** the
   representative opens the selection view, **Then** they see every picked product with its
   quantity on one view, and can change a quantity or remove a product there.
4. **Given** a selection, **When** the representative confirms it, **Then** each picked product
   becomes one line with its quantity, in the order picked, in the group the picker was opened for
   (or ungrouped), and nothing is added before confirmation.
5. **Given** a quantity below 1 or not a whole number of the product's unit, **When** the
   representative confirms, **Then** the selection is refused with the offending products named,
   and the selection is kept.
6. **Given** a quote line, **When** the representative changes its quantity on the *Modify* tab at
   any later time, **Then** it behaves as today.

---

### User Story 4 — The representative is offered a product's accessories when adding it (Priority: P2)

When a product with accessories is added to a quote, the representative sees the suggested
accessories and adds any of them in one action. Nothing is added without the representative's
choice.

**Why this priority**: Forgotten accessories are a frequent correction after the offer is sent; a
suggestion is enough, mandatory add-ons are a separate feature.

**Independent Test**: Relate two accessories to a product in the catalogue, add the product to a
quote, add one suggested accessory, dismiss the other.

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
   **Then** the separators appear at the same positions as in the Admin UI.
6. **Given** a quote with separators, **When** it is converted to a basket or an order, **Then**
   no separator becomes a basket or order line, and the conversion otherwise behaves as today.

---

### User Story 6 — The representative sees value and quantity per product kind (Priority: P3)

The representative sees, beside the quote's total, the value and the quantity of the quote split
by product kind as the operator defines kinds (for example by product family).

**Why this priority**: Useful for checking the offer's mix; the quote's own totals already exist.

**Independent Test**: Set up a classification with two kinds, build a quote with products of both
kinds and one unclassified product, and compare the summary with the quote total.

**Acceptance Scenarios**:

1. **Given** a quote with products of two kinds, **When** the representative opens it, **Then** the
   summary shows, per kind, the sum of line values and the sum of quantities.
2. **Given** a line whose product has no kind, **When** the summary is shown, **Then** that line is
   counted under *Unclassified*.
3. **Given** any quote, **When** the summary is shown, **Then** the per-kind values add up to the
   quote's net total and the per-kind quantities to the total quantity; unpriced lines count in
   quantity and add nothing to value; separators add nothing.
4. **Given** no classification is configured, **When** a quote is shown, **Then** no summary is
   shown.
5. **Given** the representative edits lines on the *Modify* tab, **When** quantities or prices
   change, **Then** the summary follows the unsaved edits, as the totals do today.

---

### Edge Cases

- **Customer-submitted quote with notes** — a customer's line note stays visible to the
  representative whatever Q-1 decides; the representative's text never silently overwrites it
  without the history showing old → new.
- **Revision carry-over** — a revision keeps each surviving line's description, as it keeps the
  line note today; a separator survives a revision unless the representative removed it.
- **Split line** (`specs/159-quote-request-item-groups/`) — the new line takes the description of
  the line it was split from, as it takes the line note today. A separator cannot be split.
- **Line consolidation on conversion** (`specs/205-quote-conversion-line-consolidation/`) — lines
  merged on conversion keep today's rule for notes; separators never take part in merging.
- **Order groups** — an order created from a quote keeps its groups as today; separators are not
  carried to the order in this feature.
- **Empty group with only separators** — counts as empty for every rule that looks at a group's
  lines (subtotal 0, no product lines).
- **Separator only quote** — a quote cannot be created or shared with separators and no product
  line; the existing "at least one line" rule counts product lines only.
- **Attribute column chosen, attribute later deleted** — the column disappears; nothing else
  changes.
- **Attribute with a per-locale or select value** — the cell shows the value's label in the admin's
  language, with the default-locale fallback attributes already use.
- **Variant lines** — attribute cells and the kind come from the variant where it has its own
  value, otherwise from its product.
- **Picker filter with no matches** — the list says so; the selection is kept.
- **Accessory that is inactive or not visible in the admin catalogue** — it is not suggested.
- **Accessory of an accessory** — suggestions are one level deep; adding a suggested accessory does
  not open a further suggestion.
- **Product in the picker selection already on the quote** — it is marked as already on the quote
  and is added as a further line if confirmed, as today.
- **Module off** — with the quote requests module deactivated, none of this feature's surfaces,
  settings or API exist; the settings keep their values and apply again when it is switched on.
- **PDF parity** — the PDF's columns stay governed by the PDF template; an attribute chosen as an
  admin line column does not by itself appear on the PDF.

## Requirements *(mandatory)*

### Functional Requirements

#### Line description

- **FR-001**: The Admin UI MUST let a representative write, change and clear a description on each
  product line on the create screen and the *Modify* tab, up to 2000 characters.
  [NEEDS CLARIFICATION: Q-1 — Is the representative's line description the same text as the
  customer's existing line note (one field both may write, the representative editing the
  customer's text), or a separate representative-only description shown beside the customer's
  note?]
- **FR-002**: A line description MUST be shown under its line on the admin read view, on the
  customer's storefront offer once the quote is shared, and on the quote PDF wherever the PDF
  template shows the line note today.
- **FR-003**: Changing a description on a shared quote MUST be a revision recorded in the history as
  old → new and notified as any revision is; on an unshared draft it MUST be recorded and nobody
  told, as for any draft edit.
- **FR-004**: A description MUST carry over through revisions and *Split line* as the line note
  does today.

#### Line identification and product link

- **FR-005**: Every admin surface that lists quote lines (create screen, read view, *Modify* tab)
  MUST show the product code of the line's product or variant.
- **FR-006**: An operator MUST be able to choose, in the quote requests settings, an ordered list of
  product attributes to show as extra columns on admin quote lines; the default is none.
- **FR-007**: A chosen attribute column MUST show the line product's (or variant's) current value
  from the catalogue, formatted and labelled in the admin's language; a missing value MUST show as
  an empty cell.
- **FR-008**: The extra attribute columns MUST NOT change the storefront offer; the PDF columns MUST
  stay governed by the PDF template (`specs/153-quote-request-pdf-template/`).
- **FR-009**: Each line whose product still exists MUST offer a link that opens the product's admin
  page in a new tab; the link MUST NOT be offered to an admin without permission to view products.
- **FR-010**: A line MAY show a product thumbnail. [NEEDS CLARIFICATION: Q-4 — Should lines show
  the product image, and where: (a) Admin UI only, (b) Admin UI and storefront offer, or (c) not at
  all? The PDF cannot render images today, so (b) or any PDF image breaks Admin/customer/PDF
  parity unless image rendering is added to the PDF.]

#### Product picker

- **FR-011**: The product picker opened from a quote MUST offer filters on the product attributes
  flagged as filterable in the catalogue, by their values; several filters combine with AND and
  combine with search, status and type.
- **FR-012**: The picker MUST let the representative set a whole quantity of at least 1 on each
  picked product, defaulting to 1, and keep it across result pages and filter changes.
- **FR-013**: The picker MUST show the current selection with quantities on one view, where a
  quantity can be changed and a product removed, before anything is added.
- **FR-014**: Confirming the selection MUST add one line per picked product with its quantity, in
  pick order, to the group the picker was opened for, or ungrouped; an invalid quantity MUST refuse
  the confirmation naming the products, keeping the selection.
- **FR-015**: The picker MUST NOT show products that the admin catalogue would not show the
  representative (including the admin visibility rules of the in-flight
  `feat/202-product-visibility-rules` once merged).
- **FR-016**: Picked products already on the quote MUST be marked as such; confirming them adds
  further lines.

#### Accessory suggestions

- **FR-017**: When one or more products are added to a quote, the Admin UI MUST suggest the
  accessories of those products, listing each accessory once with the products that suggest it.
  [NEEDS CLARIFICATION: Q-3 — Where do a product's accessories come from: (a) a new "accessory"
  relation the catalogue manager maintains per product, separate from cross-sell, or (b) the
  existing cross-sell relation, which also drives the cart's "You may also need"?]
- **FR-018**: The representative MUST be able to add a suggested accessory in one action, with a
  quantity defaulting to 1, as a line placed after the line of the first product that suggested it
  in the same group; nothing MUST be added without that action.
- **FR-019**: Accessories already on the quote MUST be marked as such; inactive accessories or ones
  the admin catalogue would not show MUST NOT be suggested; suggestions MUST be one level deep.

#### Separators

- **FR-020**: A representative MUST be able to insert, rename, move and remove a separator row with
  a title (1–120 characters) anywhere in the ordered lines, ungrouped or inside a group, on the
  create screen and the *Modify* tab. [NEEDS CLARIFICATION: Q-5 — Is a separator a titled heading
  row inside the list (as specified here), or an untitled visual break; and must the customer see it
  on the storefront offer and PDF (specified here as yes)?]
- **FR-021**: A separator MUST have no product, quantity, price or value, MUST add nothing to any
  total, subtotal, line count or per-kind summary, and MUST NOT count as an unpriced line for the
  share refusal of `specs/192-quote-request-draft-share/`, nor as a product line for the "at least
  one line" rule.
- **FR-022**: Separators MUST take part in the existing ordering — drag, keyboard and *move to
  group* — and their insertion, renaming, move and removal MUST be recorded in the history.
- **FR-023**: Once shared, separators MUST be shown to the customer on the storefront offer and on
  the PDF at the same positions as in the Admin UI.
- **FR-024**: Converting a quote to a basket or order MUST skip separators; no other conversion
  behaviour changes. Separators MUST NOT be carried to the order.
- **FR-025**: Every reader of quote lines outside this module (published ports, webhooks, events)
  MUST either receive separators marked as such or not receive them; no existing consumer MUST
  receive a separator as if it were a product line.

#### Per-kind summary

- **FR-026**: An operator MUST be able to choose, in the quote requests settings, the
  classification of products into kinds used by the summary; with none chosen, no summary is shown.
  [NEEDS CLARIFICATION: Q-2 — Which product data classifies a line's kind: (a) one product
  attribute of select type the operator picks (its options are the kinds), (b) a set of catalogue
  categories the operator maps to kinds, or (c) something else? And is the summary admin-only, or
  also on the storefront offer and PDF?]
- **FR-027**: The admin quote screens MUST show, when a classification is chosen, the line value
  and quantity totals per kind, plus *Unclassified* for lines whose product has no kind; per-kind
  values MUST add up to the quote's net total and per-kind quantities to its total quantity.
- **FR-028**: Unpriced lines MUST count in quantity and add nothing to value; the summary MUST
  follow unsaved edits on the *Modify* tab as the totals do.

#### Cross-cutting

- **FR-029**: Every new write (description, separator, settings) MUST run through the Command Bus
  and be audited; settings changes MUST require the existing quote requests settings permission and
  line changes the existing quote-handling permission.
- **FR-030**: Every new user-facing string MUST exist in English and Polish.
- **FR-031**: With the quote requests module deactivated, this feature's settings, API, Admin UI
  and storefront surfaces MUST be absent (Principle XVII); settings MUST keep their values.
- **FR-032**: The bare core MUST carry no deployment-specific attribute, classification or product
  kind; every such choice is operator data (Principles XIV, XV).

### Key Entities

- **Quote line** — gains a representative's description (Q-1) and a line kind: a product line (as
  today) or a separator (title, position, group; no product, quantity or price).
- **Quote line column setting** — the operator's ordered choice of product attributes shown as
  admin line columns.
- **Product kind classification setting** — the operator's choice of product data that classifies
  lines into kinds for the summary (Q-2).
- **Accessory relation** — a product-to-product relation in the catalogue that drives suggestions
  (Q-3).
- **Picker selection** — a transient list of picked products with quantities, not stored.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A representative adds 20 products with distinct quantities to a quote in one picker
  session and one confirmation, with no quantity correction afterwards.
- **SC-002**: For every line with a description, the admin read view, the storefront offer and the
  PDF show the same text under the same line (100 % parity on a test quote with 10 lines).
- **SC-003**: For every quote, the per-kind values sum to the quote's net total and the per-kind
  quantities to its total quantity, to the cent.
- **SC-004**: Separators appear at identical positions on the admin view, the storefront offer and
  the PDF, and no separator ever reaches a basket, an order or a total.
- **SC-005**: Adding a suggested accessory takes one action from the suggestion.
- **SC-006**: A representative reaches a line's product page in one action from any admin quote
  screen.

## Assumptions

- Quantities for item 6 are set in the picker selection; changing quantity later is today's
  *Modify* tab.
- A description change after sharing is an ordinary revision (customer notified), consistent with
  every other line change since `specs/192-quote-request-draft-share/`.
- Extra attribute columns are an admin-only, store-wide setting (not per user); the PDF already has
  its own attribute columns, limited to attributes flagged visible on the product page.
- The product code shown is the variant's where the line has a variant, otherwise the product's.
- The picker's attribute filters reuse the catalogue's filterable flag; no new per-quote filter
  configuration.
- Accessory suggestions apply to admin-built quotes only; the storefront's own quote flow is
  unchanged.
- Separators are not carried into orders; showing them on orders can follow later.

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
- Catalog module — attributes, product links, admin product page (already a dependency).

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
- Images on the PDF (unless Q-4 decides otherwise).
