# Research: Quote request parties — payer, branch, contact and the document currency

Feature `specs/199-quote-request-parties/`. Measured against `origin/master` `033367d36a`
(2026-12-02). Module paths are relative to `packages/modules/quote_requests/` (written `QR/`)
unless they start with `packages/` or `backend/`. `specs/192-quote-request-draft-share/` is cited
by slug because 192 is also `specs/192-organization-merge/`.

Every item is *decision → rationale → alternatives rejected*. Owner decisions in `spec.md`
§ *Clarifications* (Q1 – Q7, R2-*, R3-*, P1, P2, P5, P6, holes 1 – 5, PQ-1 – PQ-3) are not
re-opened.

---

## R-01 Where it is built

**Decision**:
- The feature lives in `quote_requests`.
- `related_payers` publishes one read port (R-02).
- `organizations` publishes one additive read method (R-12).
- `orders` gets one placement guard (R-09).
- The platform storefront shows parties and currency.
- No new module and no setting.

**Rationale**: payer, branch and contact are quote state read by quote rules (candidates, freeze,
recipient, filters). The module that owns the quote owns them (Principle I).

**Alternatives rejected**:
- *Custom fields for payer and contact (Principle XIV).* Business rules refuse writes and
  change recipients on these values, and a custom field cannot do that.
- *A deployment overlay.* An overlay owns no tables, and an interceptor's post phase must not
  write.

## R-02 Where payer candidates come from (P1, FR-001, FR-014, hole 1)

**Decision**:
1. **Pure rule**: `QR/src/backend/services/payer-candidates.ts`,
   `payerCandidates({ branchId, rootId, linked }) → { candidates, preset }`.
   - **Candidates**, in this order:
     1. linked payers;
     2. the root, when the branch is not the root;
     3. the branch itself.
   - **Duplicates** are listed once, with their first kind.
   - **Preset**:
     - exactly one linked payer → that payer;
     - several linked payers → `null`;
     - none → the root, else the branch.
   - **Root**: the first segment of the branch's `OrganizationRecord.path`, read through
     `organizationDetailsPort.findById`.
   - **PQ-1 = A**: Organizations between the branch and the root are never candidates.
2. **New port**: `relatedPayerLinkReadPort.linkedPayers(buyerOrganizationId, { salesChannelId,
   at })`, owned by `related_payers` (contracts/payer-candidates.md §1).
   - A link is a candidate when `evaluateLinkUsability`
     (`packages/modules/related_payers/src/backend/services/link-usability.ts`) answers `usable`
     for the quote's channel at `at`, without the person's `related_payers.order_with_payer`
     permission (hole 1).
   - A quote with no recorded channel is judged on the default channel (spec edge case).
3. **Manifest edge**: `quote_requests` declares the port as a `nonBindingDependencies` edge,
   `degrades-without`.
   - When `related_payers` is absent or off, there are no linked payers: candidates are root,
     then branch (FR-014).

**Rationale**:
- `related_payers` is switchable and depends on `orders` → `carts` → `quote_requests`. An
  ordinary `dependencies` edge would close a cycle (`backend/test/unit/db/module-graph.test.ts`)
  and make `related_payers` a dead switch (`specs/conventions/module-composition.md` item 4a).
  `carts` already reaches `relatedPayerPolicyPort` the same way.
- Reusing `evaluateLinkUsability` keeps "candidate on the quote" and "usable on the order" from
  ever drifting apart.

**Alternatives rejected**:
- *`RelatedPayerPolicyPort.usablePayers(subject)`.* Its answer is gated on the acting person's
  permission, and an operator-created quote has no acting buyer.
- *Reading `related_payers` tables from `quote_requests`.* Principle I forbids it, and so does
  `module-migrations.md` 4a (R1 against a switchable owner).
- *A policy point `quote_requests.payerCandidates` (`specs/188-policy-points/`).* P1 says no
  extension point now. The port can later become the default participant of such a point
  without changing stored data.

## R-03 Stored state and the payer regimes (FR-008, FR-009, FR-011 – FR-013, FR-016)

**Decision**:
- **Existing columns**: the branch is `organization_id` and the contact is
  `customer_account_id`.
- **New columns**:
  - `payer_organization_id`, nullable;
  - `payer_fixed_at`, nullable;
  - `currency` (R-04).
- **Regimes**, derived from the row (data-model §1):

| Regime | Row | Who may set the payer |
|---|---|---|
| Open | `payer_fixed_at is null` | Unshared draft: only when the stored payer is no longer a candidate (FR-009 a). Shared customer request before its first response: any current candidate (FR-011). |
| Fixed | `payer_fixed_at is not null`, payer set | Nobody (R3-R4). Only an Organization merge rewrites it (FR-015). |
| To be picked | payer `null` | One fill from the current candidates. On an open row it is required before the share or the first response (FR-011, FR-012, FR-016); on a fixed pre-existing row it is a one-time fill (FR-013). |

- **Freeze points.** The first of these sets `payer_fixed_at = now` inside its own Command, after
  checking the payer against the current candidates:
  - `quote_request.share`;
  - the first operator `quote_request.modify` or `quote_request.approve` on a shared, open row.
- **Customer visibility of the payer**: only when it is frozen and set (FR-007).
- **PDF**: leaves the payer out only for a shared, open row, i.e. a customer request before its
  first response (hole 2). An operator draft's preview prints it (FR-006).
- **`send_document` does not freeze.**

**Rationale**: two nullable columns express the three regimes and the customer-visibility rule.
An enum would duplicate them.

**Alternatives rejected**:
- *A `payer_state` enum.* It is redundant with the two columns.
- *Freezing on `send_document`.* It "never touches the offer" (`quote-request-command-port.ts`).
- *Storing payer name, tax ID or address on the quote.* R3-R6 says these are read live.

## R-04 The document currency is stored (FR-020 – FR-022, FR-025)

**Decision**:
- **Column**: `quote_requests.currency char(3) not null`.
- **Written once at creation**, from the raised-on channel's default currency, by the resolution
  `QR/src/backend/services/line-currency.ts` uses. Nothing changes it later.
- **Migration backfill**, in this order:
  1. the first line's currency;
  2. else the row's channel default currency;
  3. else the default channel's currency. `sales_channels` is already declared, so the read is
     allowed.
- **Line guard**: a line write in another currency is refused. It never fires, because lines
  take the channel currency.
- **List**: gains a `currency` filter.

**Rationale**: today the currency is the first line's, or the channel's when there is no line
(`channelCurrencies` in `rfq-service.ts`). A list filter cannot use a derived value.

**Alternatives rejected**:
- *Deriving the currency at read time.* A list filter cannot use it.
- *A currency picker on the quote.* Q4 says the channel decides.

## R-05 A head-office contact (FR-004, FR-004b, FR-009a, FR-009b; the 192 amendment)

**Finding**: four places assume the recipient is a member of the quote's Organization.
1. `customerUnavailability()` (`QR/src/backend/services/operator-quote-sharing.ts:104`), which
   implements 192 FR-027.
2. `QR/src/backend/services/notifications/recipients.ts`, which drops a requester who is not a
   member.
3. `RfqService.findVisibleForCustomer` (`rfq-service.ts:1371`).
   - It answers 404 when `rfq.organizationId !== ctx.organizationId`.
   - The check runs **before** `#seesOrganization`.
   - `#seesOrganization` only asks for the caller's role in `ctx.organizationId`.
   - So a roll-up login appears to list a branch quote it then cannot open. Either this is an
     existing defect, or the storefront switches `ctx.organizationId` to the branch. Spike T003
     answers which.
4. `convertToOrder` seeds the basket for `ctx.organizationId`, and `orders`
   (`#vouchedQuoteRequestSource`, `order-service.ts:1798`) vouches the quote with
   `ctx.organizationId`.

**Decision**:
- **One rule**: `QR/src/backend/services/recipient-eligibility.ts`,
  `recipientEligibility(account, quoteOrganizationId, rootId)`.
  - It answers `eligible`, or `not_member`, `inactive`, `blocked` or `no_rollup`.
  - **Eligible accounts**:
    - a live member of the branch (192 FR-027 unchanged);
    - a live member of the **root** holding `subtreeRollupEnabled` (FR-004b, R3-R2).
  - **PQ-1 = A**: an account of an intermediate Organization is `not_member`.
- **Callers**: the share, the first response, `change_parties`, the contacts list and
  `recipients.ts`.
- **Error code**: `RFQ_SHARE_CUSTOMER_UNAVAILABLE` gains the token `no_rollup` (additive).
- **Customer detail**: `findVisibleForCustomer` lets the **requester** read when the
  Organizations differ. The tenant filter still bounds the read to the caller's subtree.
- **FR-009b**:
  - P2 = A: the conversion owner is `{ customerAccountId: ctx.customerAccountId, organizationId:
    rfq.organizationId }`, and placement vouches the quote against the basket's Organization.
  - Spike T003 proves whether `carts` and `orders` serve a roll-up login for a subtree
    Organization.
  - Fallback B: a head-office contact who is not a branch member is refused conversion with
    `409 RFQ_PARTY_CHANGE_NOT_ALLOWED`, token `head_office_contact`.
  - The plan records which one is built.
- **192 amendment**: one dated line under FR-027 in `specs/192-quote-request-draft-share/spec.md`
  (spec § *Amendment of 192*).

**Alternatives rejected**:
- *A second recipient field.* The owner decided against it in R2-4.
- *Widening the detail for every roll-up login.* That is not this feature's call. The spike
  reports it, and FR-009a's roll-up exception is held only as far as it reaches.

**Spike T003, 2026-12-02 — answers; FR-009b branch built: fallback B.**

Q2 was run, Q1 was read from the code (the code settles it; a placement run adds nothing). The
throwaway code was deleted before the commit.

1. **Q2: can a roll-up root login open a branch quote's detail today? No (observed).**
   - Run: the roll-up case of `BT/integration/quote_requests/unshared-visibility.test.ts`, with
     one extra `GET /api/v1/quote-requests/:id` for the **shared** branch quote whose
     `customer_account_id` is the roll-up root login itself.
   - Result: `404 NOT_FOUND`, while the same login's list contains that quote.
   - Cause: `findVisibleForCustomer` compares `rfq.organizationId` with `ctx.organizationId`,
     and a roll-up login keeps `ctx.organizationId` = its root. Roll-up only widens the tenant
     filter (`customer_accounts/.../customer-rollup-scope.ts`, `resolveSubtreeIds`).
   - So FR-009a's roll-up exception holds only once T030 lets the requester read across their
     subtree. T030 asserts it for the requester, not for every roll-up login.
2. **Q1: can the basket and the order belong to the branch for a root contact? Not without
   changing `orders` placement.**
   - **Basket.** `replaceItemsForCustomer` (`carts/.../cart-read-port.ts:115`) calls
     `getOrCreateForCustomer` (`cart-service.ts:294`). It finds the active basket by
     `(customerAccountId, salesChannelId)` and writes `organizationId` only when it creates one.
     With owner `{ root account, branch }`, a basket is created for the branch only if the
     account has no active basket on that channel. Otherwise the existing basket keeps its
     Organization (usually the root).
     - `Cart` is `@CustomerScoped()`. Under `single-org` the filter is
       `customer_account_id = ctx.customerAccountId` (`platform/src/tenancy/filters.ts:153`), so
       the basket is the account's whatever its Organization.
   - **Placement.** `orders` reads `ctx.organizationId` (the root), never the basket's
     Organization:
     - the price commitment: `judgeQuoteCommitments` answers `withdrawn` when
       `quote.organizationId !== organizationId` (`orders/.../domain/quote-commitment.ts:117`).
       A basket at the agreed prices from a branch quote is refused;
     - the source vouch: `judgeQuoteRequestSource` answers `other-organization`
       (`domain/quote-request-source.ts`), and the source is dropped;
     - the order row: `organizationId: ctx.organizationId` (`order-service.ts:2567`). Even a
       placement that passed would make a root order;
     - the method allow-lists, addresses, approval and catalogue availability are also read for
       `ctx.organizationId`.
   - **P2 = A needs a platform change to `orders`**: placement keyed on the basket's
     Organization throughout, plus a rule for which basket a multi-Organization account uses per
     channel. That is outside this plan.
3. **Fallback B is built (T031).** Converting is refused for a head-office contact who is not a
   member of the branch: `409 RFQ_PARTY_CHANGE_NOT_ALLOWED`, token `head_office_contact`. That
   contact may still open (after T030), accept and reject the quote.
4. **Open for T031: B's operator path.** The admin's `prepareCustomerBasket`
   (`rfq-admin-service.ts:720`) seeds the basket for `rfq.customerAccountId`, the contact. With
   a head-office contact, that account's placement hits the same `withdrawn` refusal, so "the
   operator converts it" has no owner today. T031 must either refuse `prepareCustomerBasket` for
   a head-office contact with the same token, or seed for a branch member the operator names.
   The second option widens the route and needs an owner decision.

## R-06 Changing parties: a new Command (FR-009, FR-009a, holes 3 and 5)

**Decision**:
- **Command**: `quote_request.change_parties`, through the Command Bus.
- **Route**: `PATCH /api/v1/admin/quote-requests/:id/parties` (`If-Match`).
- **Body**: any of `customerAccountId`, `organizationId` (branch), `payerOrganizationId`.
- It creates no revision.

Rules, in order:
1. **Status**: only `Pending` and `Created from admin` may change. `Approved` (hole 3),
   `Canceled`, `Expired` and `Completed` are refused. The one exception is a fill of an empty
   payer, which is allowed in any status (FR-013).
2. **Branch**: only while unshared. The new branch's candidates must include the stored payer
   (`different_customer`), and it must be assigned to the quote's channel (`channel`). The
   contact must stay valid for it (R3-R3).
3. **Payer**: only within the regimes of R-03.
4. **Contact**:
   - on a draft, any FR-004 account is accepted (a `no_rollup` head-office account too; the
     share refuses it later);
   - on a shared quote, which includes a customer request before its first response,
     `recipientEligibility` must answer `eligible`.
5. **Notification**: on a shared quote, a contact change records the existing `prepared`
   notification for the new contact. The previous contact gets nothing.
6. **History event**:
   - `parties-changed`;
   - `parties-filled` when the write only fills an empty payer.
   - The customer projection shows a contact change as "contact person changed", without names,
     and never shows a fill (hole 5).

**Readers of `customer_account_id`** (task T027 audits each):
- the negotiation policy per account;
- `prepareCustomerBasket`;
- customer list and detail;
- recipients;
- `summary.originalRequester`, which is derived from history and stays the submitter;
- `customer-projection.ts`.

A basket seeded from the quote cannot exist while a change is allowed. Conversion needs
`Approved`, and the one change allowed on an `Approved` quote (P7 = A, 2026-12-02) hands a
head-office contact over to a branch member: that contact's own conversion is refused
(`head_office_contact`, T030) and the operator's basket for them too
(`head_office_contact_basket`, T031), so no agreed-price basket exists for the previous contact.
The re-price copy (`POST /api/v1/cart/from-quote-request/:id`) is not a conversion: it prices at
the caller's current list and `orders` drops its source for another Organization.

**T027 audit, 2026-12-02.** Every reader of `customer_account_id` on a quote request (QR =
`packages/modules/quote_requests/src/backend`):

| # | Reader | What it does with the contact | After a contact change / head-office contact | Change |
|---|---|---|---|---|
| 1 | QR `services/rfq-service.ts` `#listSummaries` (`listForCustomer`, `listVisibleForCustomer`) | requester filter `customer_account_id = caller` under the tenant filter | lists the quote for the new contact; a roll-up root contact already lists a branch quote (T003) | none |
| 2 | QR `rfq-service.ts` `findVisibleForCustomer` via `getForCustomer` | 404 unless same Organization, then requester or Organization-wide viewer | a head-office contact gets 404 (T003) | **T030**: the requester may read across the Organizations of the caller's subtree (tenant filter bounds it); a colleague still needs the same Organization |
| 3 | QR `rfq-service.ts` `respondToRevision` (accept, reject) | same lookup | same 404 | **T030**: same widening (FR-009a: open, accept, reject) |
| 4 | QR `rfq-service.ts` `convertToOrder` | same lookup; seeds for `ctx.organizationId` | 404 today; after T030 would seed a root basket placement refuses (R-05) | **T030**: widened lookup, then `409 RFQ_PARTY_CHANGE_NOT_ALLOWED` `head_office_contact` when the quote's Organization is not the caller's (fallback B) |
| 5 | QR `rfq-service.ts` `patchDraft` | same lookup; edits the customer's own `Pending` request | stays 404 for a head-office contact | none: kept strict; editing is beyond FR-009a's open / accept / reject |
| 6 | QR `rfq-service.ts` `resubmit` | same lookup; raises the new request under `ctx.organizationId` | stays 404 for a head-office contact | none: kept strict, a resubmit would move the request to the root |
| 7 | QR `rfq-service.ts` negotiation policy (`precheckProposalsAllowed` / `assertProposalsAllowed` on `rfq.customerAccountId`) | the contact's negotiation lock on buyer edits | follows the new contact | none |
| 8 | QR `rfq-service.ts` reference owner (`resolveReferencePrices`, owner `{ rfq.customerAccountId, rfq.organizationId }`) | buyer-edit reference prices | the new contact in the branch | none |
| 9 | QR `rfq-service.ts` `serializeFull`, `summarize.ts`, `rfq-admin-service.ts` list and detail (contact name) | the contact's id and name in the DTOs | show the new contact | **T032**: the contact's `status` in the DTOs |
| 10 | QR `rfq-admin-service.ts` `prepareCustomerBasket` | seeds the contact's basket | a head-office contact's placement is refused | **T031** (done): `409 head_office_contact_basket` |
| 11 | QR `services/notifications/recipients.ts` `customerSide` | requester only while a member of the branch | drops a head-office contact | **T030**: `recipientEligibility` for the requester |
| 12 | QR `services/notifications/channel-adapters.ts` `viewer` | delivery-time check, requester only while a member of the branch | would skip a head-office contact at delivery | **T030**: the same `recipientEligibility` |
| 13 | QR `commands/share-command.ts`, first response | `customerUnavailability` | head-office contact with roll-up accepted | none (Phase 6) |
| 14 | QR `document/data-builder.ts`, `document/document-service.ts` | the PDF's and send dialog's contact | the new contact | none |
| 15 | QR `services/customer-projection.ts` | the customer's history | must not show names or ids of a change, nor a fill | **T028** (review item 6) |
| 16 | QR `services/quote-request-read-port.ts` (`QuoteRequestRecord.customerAccountId`) | the row for other modules | the new contact | none |
| 17 | QR buyer commands (create, resubmit) | the caller becomes the contact | — | none |
| 18 | `carts` `cart-conversion-service.ts` `createCartFromQuoteRequest` | 404 unless the caller is the contact; re-prices at the caller's list | the new contact may copy; a head-office contact's basket is the root's and `orders` drops the source (`other-organization`) | none |
| 19 | `carts` seeded basket (`replaceItemsForCustomer`) | owner given by the caller (rows 4, 10) | — | none |
| 20 | `customers` `routes.admin.ts` `GET /api/v1/admin/customers/:id/quote-requests`, `routes.self.ts` `GET /api/v1/me/customer/quote-requests` | `rfqService.listForCustomer` (row 1) | the list follows the contact | none |
| 21 | `crm` (`crm-quote-requests.ts`, `opportunity-auto-create-service.ts`, `document-opportunity-service.ts`) | reads quote requests by id and Organization; no reader of the contact | — | none |

The previous contact after a change: rows 1 – 4 answer 404 or leave the quote out unless they
are an Organization-wide viewer of the branch; rows 11 – 12 stop telling them.

**Rationale**: `quote_request.modify` and `adminPatchQuoteRequestSchema` create a revision the
customer must accept, and they are declared in `customFieldWrites`. A party change is not quote
content.

**Alternatives rejected**:
- *Extending `adminPatchQuoteRequestSchema`.* It would create revisions.
- *Three separate Commands.* A branch change and a contact change must be one atomic write
  (R3-R3).

## R-07 Creation paths (FR-001, FR-004, FR-011, FR-016, hole 4)

**Decision**:
- **Admin create**: `adminCreateQuoteRequestSchema` gains an optional `payerOrganizationId`.
  - Membership check: the account must be an active account of the branch or of the root
    (FR-004). Roll-up is checked at the share.
  - Without a payer: the preset applies. With several links → `422 RFQ_PAYER_REQUIRED` (R3-R1).
  - A named non-candidate → `422 RFQ_PAYER_NOT_CANDIDATE`.
- **Cross-module command port** (`quoteRequestCommandPort.create`, FR-016, PQ-2 = B):
  - same input with the optional payer, and the same validation of a named payer;
  - with several links and no payer, the draft is created with an empty payer instead of being
    refused.
  - The Command reads its caller kind from `AggregateCommandOptions` (the port passes it; the
    route does not), so one Command serves both.
- **Customer submit, resubmit and both *Clone to quote* routes**, all through
  `RfqService.createForCustomer`. Task T022 verifies each route reaches it.
  - contact = the submitter, or the order's owner;
  - payer = the preset, or `null` with several links;
  - not frozen.
  - A resubmit applies the preset anew (hole 4).

## R-08 The one-time fill: migration plus module CLI command (FR-013)

**Decision**:
1. **Migration** `<stamp>_quote_requests_quote_request_parties.ts`, own table only. It:
   - adds the columns;
   - backfills `currency`;
   - sets `payer_fixed_at = now()` where `shared_with_customer = true` **and** one of:
     - `created_by_admin_user_id is not null`;
     - `status <> 'Pending'`;
     - a `modified` event with `actor_admin_user_id is not null` exists. A customer's own edit
       also writes `modified`, and it does not count.
   - widens `qre_event_type_check` with `parties-changed` and `parties-filled`.
2. **CLI**: `pnpm run cli quote_requests parties-fill [--apply]`
   (`QR/src/backend/cli/parties-fill.ts`), registered in `QR/src/manifest.ts` `cliCommands`.
   This follows the `orders transition-effects-repair` precedent
   (`packages/modules/orders/src/manifest.ts:998`).
   - It covers rows with `payer_organization_id is null`.
   - It writes through `quote_request.fill_parties` with a system actor: a `parties-filled`
     event and no notification.
   - Without `--apply` it is a dry run.
   - It is idempotent.
   - The upgrade note names it.

**Rationale**:
- A migration may not read `related_payers` (switchable, undeclarable: 4a R1). It has no
  container, so it has no ports and no Command Bus, and R3-R5 needs a history entry per quote.
- An install hook does not run on an upgrade (`module-composition.md` item 9).
- A boot job runs in two processes without the install lock.

**Alternatives rejected**:
- *A payer fill from the tree only, inside the migration.* It ignores linked payers.
- *An automatic boot-time fill.* It has the locking problem above.

## R-09 FR-024: conversion across channels, and the order currency

**Finding**:
- `convertToOrder` (`rfq-service.ts:1205`) seeds the basket on the caller's current channel.
  Lines keep their own currency and the agreed price.
- `orders` takes the order currency from `deliveryMethod.currency` (`order-service.ts:1690`),
  which is a column per method.
- `computeMonetaryTotals` sums lines in any currency.
- No test covers conversion across channels.

**Decision**:
1. **Conversion channel**: `convertToOrder` seeds on `rfq.salesChannelId`, as
   `prepareCustomerBasket` already does. A legacy row with no channel keeps today's channel.
   - When that channel differs from the current one, `checkoutUrl` is the absolute checkout
     address of its storefront (`resolveCustomerStorefrontUrl`,
     `QR/src/backend/services/notifications/storefront-url.ts`).
   - With no storefront address: `409 RFQ_CHANNEL_MISMATCH`, naming the channel, and nothing
     is written.
2. **`orders` placement guard, scoped to baskets made from a quote**: when
   `cart.sourceQuoteRequestId` is set and a line currency differs from the order currency,
   refuse `409 ORDER_CURRENCY_MISMATCH` before totals are computed and before anything is
   written. Other baskets are unchanged (FR-024).
3. **Public issue** for the broader defect, filed in task T039: an ordinary order can be
   labelled with a delivery method's currency that differs from its lines.
   Filed as [endora-commerce#2151](https://github.com/endora-commerce/endora-commerce/issues/2151)
   (T039, after a duplicate search found none).

**Alternatives rejected**:
- *A basket on the caller's channel carrying the quote's currency.* Pricing, minimums, coupons
  and the order currency are channel- or method-based, so this would be a redesign.
- *Refusing every cross-channel conversion.* US2-5 requires the conversion to succeed when the
  quote's channel has a storefront.
- *A blanket guard on every order.* It would refuse orders that pass today.

**Not here (P6)**: an operator placing an order from a quote in the Admin UI is a follow-up
specification.

## R-10 Lists, PDF, customer view (FR-002, FR-005 – FR-007, FR-010, FR-022, FR-023)

**Decision**:
- **List filters**: `payerOrganizationId`, `customerAccountId` and `currency`. `organizationId`
  stays the branch filter.
  - The list's visibility does not change: the branch decides it (PQ-3).
  - The payer filter is an equality on the column, so an empty payer is not listed.
  - New index on `payer_organization_id`.
  - Summary gains `payerOrganizationId`, `payerName` and `contactDisplayName`.
  - No cross-currency sum.
- **PDF**: `QR/src/backend/document/blocks/parties.ts` and `data-builder.ts`, plus the admin
  canvas.
  - It prints payer, branch and contact, and once when payer equals branch.
  - **Payer address**:
    - the one address a link allows;
    - else the payer's default billing address through `addressReadPort` (`addresses` is
      `nonDeactivatable`, so it is declared in `dependencies`);
    - else none.
- **Customer DTO**: gains `parties` (payer per R-03) and `currency`. The platform storefront's
  quote pages show them.
- **FR-010**: the contact DTO carries `status` (`active`, `inactive`, `blocked`, `left`); nothing
  is written.

## R-11 Organization merge and deletion (FR-015)

**Decision**:
- `QR/src/backend/merge/organization-merge-participant.ts` also reassigns
  `payer_organization_id`.
- A deleted payer stays stored and is shown as deleted, from `deletedAt` on the read, as the
  branch is.

## R-12 Scoped sales representatives (PQ-3 = A; FR-003, FR-005)

**Decision**:
1. **Quote visibility** stays `adminCanSeeOrganization(branch)`
   (`QR/src/backend/services/admin-org-visibility.ts:22`).
   - It gates the quote, the candidates route, `change_parties` and the list (FR-005: the branch
     decides).
2. **Out-of-scope Organizations**: the candidates and contacts of a quote the representative sees
   are read under system scope by the candidates service.
   - That covers the root and the linked payers, even when another representative governs them.
   - Only name, tax ID, address, and the contacts' name, e-mail and eligibility are returned.
   - No route of `organizations` or `customer_accounts` is widened, so the representative still
     cannot open those cards.
3. **Branch search** (FR-003): new `GET /api/v1/admin/quote-requests/branch-search?q=`.
   - It matches Organizations by name (`organizationDetailsPort.searchByName`) or tax ID
     (`findByTaxId`).
   - It expands each match's tree from its root through a new additive read method
     `OrganizationDetailsPort.listTree(rootId)`, which answers the subtree's id, parentId, name,
     taxId and depth.
   - It keeps only Organizations `adminCanSeeOrganization` allows. A match on the head office's
     name or tax ID therefore finds the branches the representative sees, even when the head
     office itself is out of scope.
   - It answers each hit with its root's name, so the screen can show "branch — head office".

**Rationale**:
- The admin route `GET /admin/organizations/:id/subtree` checks reach on `:id`, which a scoped
  representative may lack for the root.
- `organizations` owns the tree, so the traversal is its read (Principle I). The
  `customerRollupScopePort` comment gives the same reason for passing `subtreeIds` in.

**Alternatives rejected**:
- *The admin UI calling `organizations`' subtree route.* It is refused for an out-of-scope root.
- *A LIKE on `path` from `quote_requests`.* That is a foreign-table read.
- *Hiding out-of-scope candidates.* PQ-3 decided against it.

**Security note**: the candidates and branch-search routes disclose names, tax IDs, addresses and
contact e-mails beyond the representative's scope, by owner decision. They are gated on
`rfqs:handle` plus reach on the branch. Checkpoint A reviews them.

## R-13 Process obligations

- Contracts come first (Principle II).
- Changesets per touched package (`specs/conventions/release-intent.md`):
  - contracts (minor);
  - `mod-quote-requests`, `mod-related-payers`, `mod-organizations`, `mod-orders` (minor);
  - storefront.
- Regenerate `composer:generate` and `manifests:generate`, with `pnpm install --lockfile-only`.
- Checks:
  - `check:module-boundary`;
  - `check:custom-field-writes` (the create body changes);
  - the error-code ledgers (`MINTED_ERROR_CODES`);
  - `check:naming`, `check:language`;
  - pl + en strings.
- Off-state tests for every new route (`module-activation.md`).
- Contract-surface rules for the new port and port method (`contract-surface.md`): additive, no
  deprecation.
- Disclosure gate (`commercial-data.md`) on every text.

## R-14 Upstream drift

Range `ba325b30f8..033367d36a` (the originating plan was measured at `ba325b30f8`):
- **`quote_requests`, `carts`, `contracts/quote-requests.ts`, `contracts/related-payers.ts`**:
  nothing.
- **`organizations`**: the moderation policy point (`ec2616414a`, `364116c4e9`, `ba4531390e`),
  member-dialog refusals (`b98364f972`) and lookup re-evaluation fixes. None touches the path,
  tree or details port this feature reads.
- **`5dce90d8e2`**: feature 186 removed the ports deprecated in 0.113.0. The new port and
  method are additive and use none of them.

**Re-run before building** (T001):

```bash
git fetch origin && git log 033367d36a..origin/master --oneline -- packages/modules/quote_requests packages/modules/related_payers packages/modules/carts packages/modules/organizations/src packages/modules/orders/src/backend/services/order-service.ts packages/contracts/src/quote-requests.ts packages/contracts/src/related-payers.ts packages/contracts/src/organizations.ts
```

**T001 re-run, 2026-12-02**: after `git fetch origin`, `origin/master` is still `033367d36a`.
The command prints nothing: no drift, no rebase.
