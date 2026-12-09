# Feature Specification: Quote conversion line consolidation

**Feature Branch**: `feat/205-quote-conversion-line-consolidation`
**Created**: 2026-12-08
**Status**: Accepted with conditions (product owner, 2026-12-08; *Acceptance* below) — was: Draft — owner decisions of 2026-12-08 carried below (*Clarifications*); owner
clarify answers Q-1 – Q-4 recorded (session 2026-12-08); clarification exhausted, ready for
plan
**Input**: When an accepted quote becomes a basket, every quote line becomes its own basket line,
so a product the seller quoted on two lines at one price reaches the order — and the ERP the
order is handed to — as two lines. An ERP that takes one line per product cannot accept that
order. This feature adds an opt-in setting of the quote requests module: when it is on, quote
lines of the same product, variant, agreed unit price and currency become **one** basket line
carrying the summed quantity in base pieces. Off by default; the quote itself never consolidates.
It narrows `specs/159-quote-request-item-groups/` D6 at the conversion step when the setting is
on (*Amendment of 159* below).

## Context

Measured on `origin/master` `6b6ca49826` (2026-12-08). Module paths are relative to
`packages/modules/` unless they name another location.

- **Both conversions share one seeding step.** The customer's conversion
  (`POST /api/v1/quote-requests/:id/convert-to-order`) and the administrator's *Prepare customer
  basket* (`RfqAdminService.prepareCustomerBasket`, issue #170) both call
  `RfqService.seedBasketFromApproved` (`quote_requests/src/backend/services/rfq-service.ts`). It
  reads the quote's lines in display order (feature 159), refuses an unpriced line and an
  unavailable product, and hands one seed line per quote line to
  `carts.replaceItemsForCustomer` (`carts/src/backend/services/cart-read-port.ts`), which clears
  the customer's active basket on that channel and writes **"one line per seed line, never
  merged"**. Reorder (`orders`) and admin order creation use the same port and rely on that rule.
- **A quote may carry one product on several lines.** Feature 159 D6 (owner, 2026-10-21) allows
  the same product and variant on several lines, in different groups (sections) or twice in one,
  "through the whole chain … the conversion to an order …". The quote never consolidates
  (research N-31; `backend/test/integration/quote_requests/same-product-lines.test.ts`).
- **Agreed price and minimums are bound to the agreed quantity.** A quote-seeded basket line
  stores `agreedQuantity` = its seeded quantity; the agreed price holds only at that quantity
  (`carts/src/backend/services/cart-line-pricing.ts`) and the catalogue minimums exemption
  (feature 155, FR-028; `carts/src/backend/services/cart-minimums.ts`) reads it.
- **Order provenance and commitment.** `judgeQuoteRequestSource`
  (`orders/src/backend/domain/quote-request-source.ts`) vouches an order as the quote's by
  product, variant and price — not quantity — so a basket with fewer, larger lines still vouches
  and the quote still reaches *Completed*. The placement-time commitment check
  (`orders/src/backend/domain/quote-commitment.ts`, issue #167) compares each line's quantity to
  its seeded quantity, per line.
- **Sections are carried onto the order by matching.** `carryQuoteGrouping`
  (`orders/src/backend/domain/quote-line-groups.ts`) lets each order line claim a quote line in
  passes: product + variant + quantity + price, then product + variant + price, then looser ones.
  A merged line of two or more quote lines fails the first pass (its sum exceeds each part, and
  every other quote line of its product, variant and price merged into it) and claims, in the
  second, the **first** unclaimed quote line of its product, variant and price in display order —
  which is the section rule D4 wants. With the merge key of Q-2 (no packaging unit), no unmerged
  quote line shares a merged line's product, variant and price, so the coincidence the first draft
  of this spec described cannot arise; FR-014 and US2 scenario 3 hold the rule by test.
- **Packaging unit on quote lines.** A quote line snapshots `packagingUnitName` /
  `packagingUnitBaseQuantity` (feature 043) and `packagingUnitId` (feature 155, FR-026). Its
  `quantity` counts base pieces ("Always per base piece (the line's quantity unit)",
  `quote_requests/src/backend/entities/quote-request-item.entity.ts`), and the agreed unit price
  is per piece (the basket line's value is agreed unit price × pieces). A basket line stores
  pieces too (`carts/src/backend/services/cart-service.ts`, `baseQuantity × quantity`, issue
  #351). The seed lines passed to the basket carry no packaging unit today.
- **Line value rounding.** A unit price is stored at four decimal places; the line value, unit
  price × quantity, is rounded to two (`quote_requests/src/backend/services/agreed-price.ts`). A
  merged line is rounded once where its parts were rounded separately; the order subtotal is the
  sum of the line nets, each `unitPrice × quantity` at two places
  (`orders/src/backend/services/order-money.ts`) (Q-4).
- **Line notes** are not carried from quote lines to basket lines today, so merging loses none.
- **Audit and count.** The customer conversion audits `quote_request.convert_to_order` and the
  admin action audits `quote_request.prepare_customer_basket`, both with `itemCount` =
  `seeded.items.length` — the number of **basket** lines. The admin action returns the same
  number, and the admin quote screen shows it in `rfq.detail.convert.success` ("The customer's
  basket is ready: {count} line(s) at the agreed prices."). Today basket lines and quote lines
  are equal in number, so the distinction never mattered.
- **Settings resolve per sales channel.** Every setting resolves per-channel value →
  platform-wide value → default (`packages/contracts/src/settings.ts`).

## Clarifications

### Owner decisions, 2026-12-08

- **D1 — Opt-in setting, default off.** A setting of the quote requests module switches
  consolidation on. Off, conversion behaves exactly as today. An instance switches it on.
- **D2 — Merge key** (as amended by Q-2, session 2026-12-08). Lines merge only when product,
  variant, agreed unit price (compared as a decimal value, not as text) and currency are all the
  same; packaging unit is not part of the key. A line that differs in any part goes to the basket
  as its own line. Nothing is blocked; no weighted average price is ever computed.
- **D3 — Quantity.** The merged line's quantity is the sum of the merged lines' quantities in
  base pieces, and its agreed quantity is that same sum.
- **D4 — Sections (option A).** One product in different sections of the quote (e.g. "floor 1",
  "floor 2") merges; the merged line belongs to the section of the **first** merged line in the
  quote's display order. A section left with no line does not appear on the order.
- **D5 — The quote never consolidates.** An invariant, unchanged by this feature, whatever the
  setting.
- **D6 — Where the merge happens.** The merge belongs to the quote conversion only. The basket
  seeding used by reorder and admin order creation keeps its "never merged" rule. Placement:
  `seedBasketFromApproved` in `quote_requests`, not `replaceItemsForCustomer` in `carts`.

### Session 2026-12-08

- Q: Q-1 — Which setting value governs a conversion, given settings resolve per sales channel?
  → A: The value resolved for the sales channel the basket is filled on: the channel the customer
  converts on, or the quote's own channel for the administrator's *Prepare customer basket*
  (FR-003). *Analyze 2026-12-08:* the operative part of the answer is "the channel the basket is
  filled on". Since `specs/199-quote-request-parties/` T037 the customer's conversion fills the
  basket of the quote's own channel (`rfq.salesChannelId ?? salesChannelId`), not the channel
  converted on, so the gloss is corrected in FR-003; the answer itself is unchanged.
- Q: Q-2 — When are two packaging units "the same" for the merge key? → A: Packaging unit is
  dropped from the merge key, amending D2. The owner's condition — only if single pieces are
  readable — holds: a quote line's quantity is in base pieces, a basket line stores pieces, and
  the seeded basket lines carry no packaging unit. Key: product + variant + agreed unit price
  (numeric) + currency; quantity = sum of base pieces (FR-010, FR-011).
- Q: Q-3 — What do the conversion audits record? → A: `itemCount` keeps meaning basket lines; both
  audit entries add the number of quote lines converted and a flag saying whether consolidation
  was on (FR-030).
- Q: Q-4 — A merged line's net is rounded once where its parts were rounded one by one; accept
  the sub-cent difference from the quote, refuse such merges, or add a rounding adjustment line?
  → A: Accept it (option a). The platform has one rounding rule — quote and order totals both
  round each line once, half-up, and sum the rounded lines; a merged line is rounded once for
  the quantity ordered, which is the amount an ERP computes for its single line, so the platform
  order and the ERP order agree. The difference from the quote stays at most about half a cent
  per merged-away line and arises only with unit prices of three or four decimal places. No
  rounding adjustment line, no refusal. Changing rounding platform-wide is out of scope
  (FR-002, FR-019, SC-003).

### Checkpoint B and acceptance, 2026-12-08

- **Setting copy** — the designer replaced the proposed copy at checkpoint B; FR-001 and FR-002
  carry the shipped en/pl text.
- **Accepted addition beyond Q-3: the merged message.** The admin's *Prepare customer basket*
  says that matching quote lines were merged when the basket has fewer lines than the quote
  (`rfq.detail.convert.successMerged`, FR-030). Q-3 kept the existing message only; the product
  owner accepts the addition: `itemCount` keeps its meaning, and the operator is told why the
  count is lower than the quote's lines.
- **Security W1 (owner, accepted 2026-12-08).** After consolidation the agreed price holds only at
  the summed quantity: the buyer cannot take part of a merged line at the agreed price, and two
  quote lines at one price count as one commitment. This is FR-016 as written; the module
  documentation states it.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — A quote with one product on several lines converts to one basket line (Priority: P1) — MVP

An instance hands its orders to an ERP that takes one line per product. A seller quoted product X
on two lines — 5 pieces for "floor 1" and 3 pieces for "floor 2" — at the same agreed price. With
consolidation switched on, the customer converts the accepted quote and finds **one** basket line
of 8 pieces at the agreed price; the order they place carries one line, and the ERP accepts it.

**Why this priority**: it is the whole purpose of the feature — without it the instance's ERP
refuses such orders.

**Independent Test**: switch the setting on, accept a quote with two same-product, same-price
lines, convert it, and inspect the basket and the placed order.

**Acceptance Scenarios**:

1. **Given** the setting is on and an accepted quote has X × 5 and X × 3 at 10.00 PLN, same
   variant, **When** the customer converts it, **Then** the basket holds one
   line X × 8 at 10.00 PLN whose agreed quantity is 8.
2. **Given** the same quote and the setting on, **When** an administrator uses *Prepare customer
   basket*, **Then** the customer's basket holds the same single line X × 8.
3. **Given** the basket of scenario 1, **When** the customer places the order without changing
   the quantity, **Then** the order has one line X × 8 at 10.00 PLN, is recognised as the quote's
   order, and the quote moves to *Completed*.
4. **Given** the basket of scenario 1, **When** the customer changes the line's quantity to 7,
   **Then** the agreed price no longer holds for that line, exactly as for any quote-seeded line
   whose quantity departs from its agreed quantity today.
5. **Given** product X has a catalogue minimum or step that 8 meets only through the quote's
   exemption, **When** the basket of scenario 1 is checked, **Then** the line is exempt from the
   minimums as long as its quantity is 8.
6. **Given** the setting is on and the quote is X × 5 at 10.00 and X × 3 at 9.50, **When** it is
   converted, **Then** the basket holds two lines, X × 5 at 10.00 and X × 3 at 9.50, and nothing
   is refused.
7. **Given** the setting is on and the two agreed prices are equal in value but written with a
   different number of decimal places (e.g. `10.5` and `10.5000`), **When** the quote is
   converted, **Then** the two lines merge.
8. **Given** the setting is on and three lines X × 2, X × 3, X × 4 share one key, **When** the
   quote is converted, **Then** the basket holds one line X × 9.
9. **Given** the setting is on and the quote has X × 5 pieces and X × 8 pieces added as 2 boxes
   of 4, both at 10.00 PLN per piece, **When** it is converted, **Then** the basket holds one line
   X × 13 pieces at 10.00 PLN, with no packaging unit (as every seeded line today).

---

### User Story 2 — Sections of the quote on an order with merged lines (Priority: P1)

The quote is organised in sections. When lines of one product in two sections merge, the order
shows the merged line in the section of the first of them, and shows no empty section.

**Why this priority**: an order with a misplaced line or an empty heading misleads the buyer and
the operator; the owner ruled on it explicitly (D4).

**Independent Test**: convert a sectioned quote with the setting on, place the order, and inspect
the order's sections.

**Acceptance Scenarios**:

1. **Given** the setting is on and the quote has section "floor 1" with X × 5 and Y × 2, and
   section "floor 2" with X × 3, all X at one price, **When** the order is placed from the
   converted basket, **Then** the order shows X × 8 and Y × 2 under "floor 1", and no "floor 2"
   section.
2. **Given** the setting is on and section "floor 2" also holds Z × 1, **When** the order is
   placed, **Then** "floor 2" appears with Z × 1 only.
3. **Given** the setting is on and the quote has, in this display order, X × 5 at 10.00
   (section A), X × 3 at 10.00 in boxes (section B) and X × 8 at 9.50 (section C), **When** the
   converted basket (X × 8 at 10.00, X × 8 at 9.50) is ordered, **Then** the order shows X × 8 at
   10.00 under section A and X × 8 at 9.50 under section C, and no section B — the merged line's
   quantity equals the 9.50 line's, and the price still tells them apart.
4. **Given** the setting is on, **When** the basket is seeded, **Then** its lines are in the
   quote's display order, each merged line at the place of the first line it merged.

---

### User Story 3 — An instance that does not switch it on sees no change (Priority: P1)

Every instance that leaves the setting off keeps today's behaviour exactly: one basket line per
quote line.

**Why this priority**: default-off is an owner decision; a regression would change every
existing instance's orders.

**Independent Test**: with the setting at its default, run the existing conversion and
section-carry tests unchanged.

**Acceptance Scenarios**:

1. **Given** the setting is off (default), **When** a quote with X × 5 and X × 3 at one price is
   converted by the customer or prepared by an administrator, **Then** the basket holds two lines
   X × 5 and X × 3, as today.
2. **Given** the setting is off, **When** the order is placed from a quote whose one product is
   split over two sections at one price, **Then** each line lands in its own section — the
   existing test `backend/test/integration/orders/place-order-quote-groups.test.ts` ("one product
   split over two groups at one price lands in the right groups") passes unchanged.
3. **Given** either setting value, **When** the quote with X × 5 and X × 3 is viewed, revised or
   printed, **Then** it still shows two lines —
   `backend/test/integration/quote_requests/same-product-lines.test.ts` passes unchanged.

---

### User Story 4 — The operator switches consolidation on (Priority: P2)

An administrator finds the setting among the quote requests settings, reads what it does in their
language (English or Polish), and switches it on.

**Why this priority**: needed to use story 1, but a small, standard surface.

**Independent Test**: open the settings screen, find the setting in the quote requests group, flip
it, convert a quote.

**Acceptance Scenarios**:

1. **Given** an administrator who may edit settings, **When** they open the quote requests
   settings group, **Then** they see the setting with a name and description in English and in
   Polish, off by default.
2. **Given** the setting was just switched on, **When** a basket seeded before the change is
   checked out, **Then** it is unchanged — the setting applies to conversions made after the
   change.

### Edge Cases

- **Same product, different variant** — not merged; a line without a variant never merges with
  one that has a variant.
- **Same product, different packaging unit** (or one with a unit and one without) — merged at one
  price; the quantities are base pieces and add up (US1 scenario 9). The basket line shows
  pieces, as every quote-seeded line does today.
- **Section carry with equal quantities** — a merged line whose summed quantity equals the
  quantity of another line of the same product at another price still lands in the section of
  the first line it merged (US2 scenario 3, FR-014).
- **Line value rounding** — a merged line's net is rounded once, for the quantity ordered; with
  unit prices of three or four decimal places the order subtotal may differ from the quote's by
  at most about half a cent per merged-away line (two quote lines 1 × 0.0050 = 0.01 + 0.01; one
  order line 2 × 0.0050 = 0.01). Accepted, not adjusted, not refused (Q-4, FR-019, SC-003).
- **Mixed outcome** — a quote may yield merged and unmerged lines of one product side by side
  (two lines at 10.00 merge, a third at 9.50 stays separate).
- **Conversion refusals unchanged** — an unpriced line, an unavailable or archived product, a
  lapsed validity, an empty quote, a head-office contact on the admin action: refused exactly as
  today, before anything is merged and before the basket is cleared.
- **Placement-time commitment** (issue #167) — a merged line still at its agreed quantity is
  priced at the agreement; after the validity lapses, placement refuses it as it would any
  quote-priced line.
- **Re-conversion** — converting the same accepted quote again replaces the basket as today; the
  setting value at the moment of that conversion decides.
- **Setting cannot be read** — a setting that is not registered or out of scope for the channel
  reads as off. Any other failure to read it fails the conversion with a server error before the
  basket is cleared, so the customer's basket is untouched and the full error is logged; the
  conversion is not silently seeded unmerged.
- **Module off** — with the quote requests module deactivated there is no conversion and the
  setting has no effect (Principle XVII); the setting keeps its value and applies again when the
  module is switched back on.
- **Customer edits after conversion** — if the customer later adds product X to the basket again,
  what happens is today's basket behaviour, unchanged by this feature.

## Requirements *(mandatory)*

### Functional Requirements

**Setting**

- **FR-001**: The quote requests module MUST offer a boolean setting in its own settings group,
  named "Consolidate matching lines when a quote converts to a basket", default **off**.
- **FR-002**: The setting MUST have a name and a description in English and Polish, the English
  description within the settings-description budget of `specs/conventions/module-i18n.md` (120
  characters), with the full explanation in the module documentation (FR-040). The documentation
  MUST say that merged lines carry the summed quantity in base pieces, that lines in different
  packaging units merge, that lines differing in price, variant or currency stay separate, that
  the quote itself is never changed, and that the setting applies to conversions made after it is
  switched. It MUST also say how a merged line is rounded: once, half-up, for the quantity
  ordered, as every line is — so the order's total equals the quote's exactly when no lines merge
  or when the merged lines' unit prices have at most two decimal places, and otherwise differs
  from it only by that per-line rounding (Q-4). Copy as shipped (designer, checkpoint B,
  2026-12-08; module terminology "oferta" for the quote, "pozycja" for a line):
  - en name: "Consolidate matching lines when a quote converts to a basket";
    en description: "Quote lines with the same product, variant, unit price and currency become
    one basket line with summed quantity."
  - pl name: "Łączenie takich samych pozycji przy przenoszeniu oferty do koszyka";
    pl description: "Pozycje oferty z tym samym produktem, wariantem, ceną jednostkową i walutą
    trafiają do koszyka jako jedna pozycja o sumie ilości."
- **FR-003**: The setting value that governs a conversion MUST be the one resolved for the sales
  channel the basket is seeded on (Q-1). For both conversions that is the quote's own channel;
  for a quote that records no channel (raised before quotes did), it is the channel of the
  request that converts it — the channel converted on for the customer, the system default for
  the administrator's *Prepare customer basket*.

**Consolidation (setting on)**

- **FR-010**: When the setting is on, the customer's conversion and the administrator's *Prepare
  customer basket* MUST seed the basket with one line per distinct merge key among the quote's
  lines. The merge key is: product; variant (or its absence); agreed unit price compared as a
  decimal value; currency. Packaging unit is not part of the key (Q-2).
- **FR-011**: A merged basket line's quantity MUST be the sum of the merged quote lines'
  quantities in base pieces, its agreed quantity MUST equal that sum, and its unit price and agreed unit price
  MUST be the common agreed unit price. No averaged or recomputed price is ever produced.
- **FR-012**: Lines whose merge keys differ MUST be seeded as separate basket lines; a difference
  MUST NOT refuse or block the conversion.
- **FR-013**: The seeded basket MUST list lines in the quote's display order, each merged line at
  the position of the first quote line it merged.
- **FR-014**: When an order is placed from a consolidated basket, each merged line MUST belong to
  the section of the first quote line it merged (quote display order), and a section none of
  whose lines remain MUST NOT appear on the order. This MUST hold even when the merged quantity
  equals the quantity of another quote line of the same product at another price (US2
  scenario 3).
- **FR-015**: An order placed from a consolidated basket without changing quantities MUST be
  recognised as the order of its quote, and the quote MUST reach *Completed* as it does today.
- **FR-016**: A merged line MUST keep the agreed price while, and only while, its quantity equals
  its agreed quantity, and MUST be exempt from catalogue minimums on the same condition, as any
  quote-seeded line is today.
- **FR-017**: The placement-time check of the quote's commitment (issue #167) MUST treat a merged
  line exactly as it treats any quote-seeded line.
- **FR-018**: Every existing conversion refusal (unpriced line, unavailable or archived product,
  lapsed validity, empty quote, status and party checks) MUST be decided before consolidation and
  behave unchanged; a refused conversion leaves the basket untouched as today.
- **FR-019**: A merged line's net MUST be rounded like any other line — once, half-up, from its
  unit price and summed quantity. No rounding adjustment line is added and no merge is refused
  because the rounded values of its parts would sum differently (Q-4).

**Unchanged behaviour**

- **FR-020**: When the setting is off, conversion MUST behave exactly as today: one basket line per
  quote line, never merged (US3).
- **FR-021**: The quote — its lines, revisions, customer and admin views and its PDF — MUST NOT
  be consolidated, whatever the setting (D5).
- **FR-022**: Reorder and admin order creation MUST NOT merge lines, whatever the setting.
- **FR-023**: Changing the setting MUST NOT alter any basket already seeded or order already
  placed.

**Audit and feedback**

- **FR-030**: `itemCount` in the `quote_request.convert_to_order` and
  `quote_request.prepare_customer_basket` audit entries, in the admin action's response and in
  the admin success message MUST mean the number of **basket** lines seeded (today's meaning).
  When the administrator's *Prepare customer basket* seeds fewer basket lines than the quote has
  lines, the admin screen MUST show `rfq.detail.convert.successMerged` instead of
  `rfq.detail.convert.success` — en "The customer's basket is ready; matching quote lines were
  merged. Basket lines: {count}. The customer places the order at checkout.", pl "Koszyk klienta
  jest gotowy, a takie same pozycje oferty zostały połączone. Liczba pozycji w koszyku: {count}.
  Klient składa zamówienie w checkoucie." (checkpoint B addition, accepted 2026-12-08).
  Both audit entries MUST also record the number of quote lines converted and whether
  consolidation was on (Q-3), under the audit keys `quoteLineCount` (a count) and
  `consolidateLines` (a boolean).

**Documentation and tests**

- **FR-040**: The quote requests module documentation
  (`packages/modules/quote_requests/docs/quote_requests.md`) MUST describe the setting, the merge
  key, the section rule, the default, and that the quote never changes; its Polish twin under
  `docs/i18n/pl/` MUST be updated in the same change (`specs/conventions/module-documentation.md`).
- **FR-041**: Tests MUST cover: the merge for the customer conversion and for the admin action;
  no merge across each differing key part (price, variant, currency); merge across packaging
  units in base pieces; decimal price equality; three-way merge; agreed price and minimums exemption at the summed quantity;
  order provenance and *Completed*; placement-time commitment; section carry including the
  coincidence case; the off-state regression (the two existing tests named in US3, unchanged);
  reorder and admin order creation still never merging; the audit content; and the rounding
  example of Q-4 — two quote lines X × 1 at 0.0050 convert, with the setting on, to one line
  X × 2 whose net is 0.01 (the quote's lines sum to 0.02), with no adjustment line and no
  refusal, while the same quote with the setting off yields two lines netting 0.02.

### Key Entities

- **Consolidation setting** — a boolean setting of the quote requests module, default off,
  resolved per FR-003.
- **Merge key** — product, variant, agreed unit price (decimal value) and currency of a quote
  line.
- **Merged basket line** — a quote-seeded basket line standing for one or more quote lines of one
  merge key; its quantity and agreed quantity are their sum; it carries the quote's agreement like
  any quote-seeded line.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: With the setting on, an order placed unchanged from a quote carries exactly one
  line per merge key, in every tested scenario.
- **SC-002**: With the setting off, every existing conversion and section-carry test passes
  without modification.
- **SC-003**: An order placed unchanged from a quote has exactly the quote's total when no lines
  merged or when every merged line's unit price has at most two decimal places; otherwise it
  differs from the quote's total only by per-line rounding — at most about half a cent per
  merged-away line (Q-4).
- **SC-004**: An administrator finds and switches the setting from the settings screen using only
  its own name and description, in either supported language.

## Assumptions

- Quote line quantities count base pieces and agreed unit prices are per piece, so summing lines
  of any packaging units is meaningful (Q-2).
- Lines of one quote share one currency in practice; currency stays in the merge key as a
  safeguard.
- The customer is not told that lines were combined: the basket simply shows the merged line,
  and the quote remains available to compare against.
- No new permission: the setting is edited with the existing settings permission.
- A merged quantity above the platform's per-line maximum (`LINE_QUANTITY_MAX`, 1,000,000
  pieces, `packages/contracts/src/line-bounds.ts`) is not expected in practice. Default, in
  keeping with D2's "nothing is blocked": the lines of that key are seeded unmerged rather than
  the conversion being refused. Judged not worth an owner question at clarify; the owner may
  override it at analyze.
- The basket line does not gain a packaging unit or a line note from this feature; seeding is
  unchanged apart from the merge.

## Amendment of 159

`specs/159-quote-request-item-groups/` decision D6 (159 D6, not this spec's D6) promises one product on several lines "through the
whole chain", the conversion to an order included. With this feature's setting **on**, that
promise ends at the quote: the conversion merges same-key lines (FR-010) and the order carries
the merged line in the first merged line's section (FR-014). With the setting **off** 159 D6 holds
unchanged (FR-020). The quote itself keeps 159 D6 in both cases (FR-021). 159 carries a pointer
back to this amendment.

## Out of Scope

- Consolidating the quote or its revisions, or a "merge lines" action on the quote.
- Consolidating baskets from reorder, admin order creation, quick order or ordinary add-to-basket.
- Weighted-average or otherwise recomputed prices; merging lines that differ in price.
- Carrying line notes or packaging units from quote lines to basket lines; showing a merged line
  in packaging units.
- Any ERP-specific export format.
- Changing how line values or totals are rounded, platform-wide or for merged lines (Q-4).

## Open Questions

None. Q-1 – Q-4 were answered by the owner on 2026-12-08 (*Clarifications*, session 2026-12-08).

## Acceptance

**Product-owner acceptance, 2026-12-08: accepted with conditions**, on `a7f3a8f022`
(`origin/master...HEAD`, merge base `6b6ca49826`).

- Every FR from FR-001 to FR-041 traces to a passing test or a check; SC-001 – SC-003 are proven
  by tests; SC-004 is a usability outcome left to the manual walk.
- The two regression files (`place-order-quote-groups.test.ts`, `same-product-lines.test.ts`)
  and the `carts` / `orders` sources have no diff.
- **C-1 (owner):** T027 — walk `quickstart.md` § *Manual walk* 1–7 on a local stack by a person:
  the Settings row in en and pl, the basket, order and quote screens, the quote PDF still showing
  every quote line (FR-021 has no automated PDF assertion), and the admin merged message. Record
  the result in the pull request and tick T027.

