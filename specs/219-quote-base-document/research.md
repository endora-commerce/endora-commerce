# Research: New quote based on an existing one, and the base-document chain

Measured on branch `feat/219-quote-base-document`, base `origin/master` `eecfc594df` (2026-12-16).
A = the base quote, B = the derived quote. `QR` = `packages/modules/quote_requests`.

## R-01 — *Superseded* widens a published closed set

**Finding.** `QuoteRequestStatus` (`packages/contracts/src/quote-requests.ts` L1471) is an exported
union of string literals, so it is a *closed set* (owner ruling D-302,
`specs/conventions/contract-surface.md`). `QuoteRequestRecord.status` carries it and
`quoteRequestReadPort` returns that record from `findById`, `findByBusinessId`, `findByIds` and
`listOpenForOrganizations`. That is a read position of a **stable** entry. A new member is compatible
there only when the release measured against already shipped the type marked
`@extensible unknown values: …`. `v0.115.0`, the nearest tag, did not. Marker and member in one
release are refused by construction. So the change is a contract break as things stand, whatever the
TypeScript in this repository says.

**Decision (Q-A, decided by the owner 2026-12-16).** Ship the marker alone in `0.116.0`, which is still
open on `master`, as a small pull request; merge this feature after the `v0.116.0` tag. The marker
text: `@extensible unknown values: treat it as closed, neither open nor orderable.` The handling is frozen
once a release carries it.
It goes on `QuoteRequestStatus`, and on `RfqStatus` for symmetry. Phase 1 of `tasks.md` holds this
gate; building on the branch may start before the tag, merging may not.

**Alternatives.**
- *A sanctioned break* (D-293.7): needs an owner `D-nnn`, an upgrade-note section in both languages and an entry per
  broken port method in `backend/scripts/ledgers/contract-surface-breaks.ts`. Rejected: the ruling asks why it
  cannot wait, and there is no such reason.
- *A new alias beside a legacy projection*, as 209 did for the CRM stage kind: `status` would keep six
  values and show a superseded quote as `Canceled` or `Expired`. Rejected: FR-050 says it is never
  counted as either, and FR-041 says published reads expose the new status.

`RfqStatus` (`z.infer` of `rfqStatusSchema`) reaches HTTP shapes only, which the surface check does
not compare; it is still consumer-facing and goes in the changeset.

## R-02 — Every reader of the status

Each was found by searching the six literals and the two type names outside tests.

| Reader | What *Superseded* does there | Action |
| --- | --- | --- |
| `packages/contracts/src/quote-requests.ts`: `rfqStatusSchema`, `QuoteRequestStatus`, `OPEN_QUOTE_REQUEST_STATUSES` | unknown value | add to the first two; **not** to the open list |
| `packages/contracts/src/crm.ts`: `QUOTE_REQUEST_STATUS_VALUES` ("six values") | not selectable | add (FR-034, FR-050); not counted unless selected |
| `QR/src/backend/entities/quote-request.entity.ts`, DB check `quote_requests_status_check` | write refused | add, migration |
| `QR/src/backend/services/rfq-service.ts`: respond, patch draft, `assertApprovedForBasket` | refused, wrong reason | R-07 |
| `QR/src/backend/commands/{share,quote-request-admin,quote-request-buyer,party,document-template}-command*.ts` | refused, wrong reason; **PDF send is not refused at all** (`assertSharedForSend` checks no status) | R-07 |
| `QR/src/backend/services/rfq-expiry-worker.ts` (`EXPIRABLE_STATUSES`), `party-rules.ts`, `routes.sales-reps.ts` (`OPEN_STATUSES`) | allow-lists, so left alone | pin with a test |
| `QR/src/backend/services/order-completion-reactor.ts` | would overwrite it with `Completed`, with no row lock | R-06 |
| `QR/src/backend/admin-search-provider.ts`, `quote-request-status-name.ts`, `document/texts.ts` | raw code shown | EN + PL names |
| `QR/src/admin`: `RfqList.tsx`, `RfqDetail.tsx` (`TERMINAL`, variants, own unions), `lib/labels.ts`, `parties.ts`, `components/PartiesCard.tsx` | type error or no badge | add |
| `packages/modules/customers/src/admin/lib/labels.ts`, `panels/HistoryPanels.tsx` | type error | add label, EN + PL |
| `packages/modules/crm`: `domain/quote-triggers.ts`, `LinkedQuoteRequests.tsx`, `ValueCountingStatuses.tsx`, bundles | no trigger, raw key | R-09 |
| `packages/modules/orders`: `domain/quote-commitment.ts` (`IN_FORCE`), `domain/quote-request-source.ts` | refused as `withdrawn` | R-07 |
| `packages/modules/{carts,tasks,projects}` | read the record or `statusName`; no status switch | none |
| `storefront`: `lib/api/rfq.ts`, `lib/account/labels.tsx`, `app/(account)/quote-requests/{page,[id]/page}.tsx`, `components/rfq/RfqDetailActions.tsx`, `lib/quote-requests/validity.ts`, `lib/i18n/messages/account.ts` | raw code, no class | add |
| `backend/test/fixtures/openapi-baseline.json` | snapshot | refresh if its test asks |
| `QR/src/migrations/status-mapping.ts` | historic migration input | leave |

No e-mail template, export writer or webhook payload switches on the quote status. `rfq.created.v1` and
`rfq.expired.v1` are the only quote events offered to webhooks and neither carries a status of this kind.

## R-03 — Where the link and the choice live

**Decision.** Three nullable columns on `quote_requests`: `base_quote_request_id`,
`base_quote_on_share` and `superseded_at` (data-model.md §1). Derived quotes are the reverse lookup over
a partial index.
**Rationale.** One base at most, immutable, same module, same Organization: an attribute of the row, and
FR-003 wants link, choice and creation in one write.
**Rejected.** A link table (allows many bases, needs its own uniqueness, adds a join to every read); a
custom field (XIV is for operator fields, not for a rule the server enforces); reading history
payloads (unindexed, free-form).

## R-04 — History: one stored entry, one derived entry

**Decision.** A's entry "quote B created based on this quote" is **derived at read time** from the derived
quotes' rows; nothing is written on A when B is created. Only the closure is stored, as a new event type
`superseded` on A. B's existing `created` event gains the base quote in its payload.

**Rationale.**
- Visibility is decided from B's live state on each read, so an unshared B cannot leave an entry, an id,
  or a gap in A's history (FR-020, SC-003).
- Requests resubmitted before this feature get A's entry with no event backfill (FR-024).
- A's expiry clock is not restarted. The sweep counts inactivity from the quote's **latest history row**
  (`LAST_ACTIVITY` in `rfq-expiry-worker.ts`), not from `updated_at`, so a stored entry would postpone A's
  expiry, which FR-007 forbids.
- A's row stays untouched: a new `version` would refuse a colleague's save, and the customer's reply carries
  `version` and `updatedAt`, so a change would betray an unshared B.
- Actor and moment are on B: `created_by_admin_user_id` or the submitting account, `created_at`,
  `shared_at`.

**Rejected.** A stored `derived-quote-created` event on A: customer history filters by a **deny-list**
(`ADMIN_ONLY_EVENT_TYPES`), so a new type is visible unless someone remembers it; it needs a live join
to B to decide visibility anyway; and it needs an event backfill.

FR-013 allows the entry to be computed on read. The derivation is audited as B's create Command.

**Existing leak, closed here.** `CUSTOMER_PAYLOAD_KEYS` (`services/customer-projection.ts`) passes
`sourceRfqId` and `newRfqId` to every customer reader, readable or not. That breaks FR-023. The two
keys are sent only when that customer may read the quote they name, and the entry carries a resolved
`relatedQuote` beside them. Dropping the keys altogether would break a published reply (Principle II). No
storefront file reads them.

**The administrator's side has the same leak.** `serializeFull` sends an administrator each event's stored payload as
it is. `sourceRfqId`, `newRfqId`, `baseRfqId` and `supersededByRfqId` are dropped there too when the administrator may
not read the quote they name (FR-014).

**The audit log is not filtered.** Its states hold the other quote's id, as FR-040 and
`specs/conventions/audit-state.md` allow: an id is an opaque reference. The log is one global table behind
`audit_log:read`, without Organization reach, so a holder already sees the other quote's own rows. Without that
permission nobody reads it, and no quote screen shows it. The states never hold the other quote's number or status.

## R-05 — Who may see a related quote

**Decision.** One service, `QR/src/backend/services/base-quote-chain.ts`, is the only place that turns a link into
something shown. It takes a reader (administrator or customer context) and answers through the **existing** rules:
`findVisibleForAdmin` and `findVisibleForCustomer`, in batch form. The customer form is the detail page's variant
(`contactAcrossSubtree: true`, as `getForCustomer` calls it) and includes `sharedWithCustomer`. The default variant
would hide a link from a head-office contact who can open the quote. Unreadable for a customer: silence. Unreadable
for an administrator: a boolean, never a count, id or number. `serializeFull`'s `includeFullActorIdentity: boolean`
becomes that reader, so a projection cannot be built without saying for whom.

**An administrator can be out of reach of one side only in broken data.** Reach is per Organization, both quotes
start in one, and neither may leave it (FR-009, Q-B), while a merge moves both. The marker of FR-014 and the share
rule of R-06 stay as a second line, for a row written by an import or by hand.

**Rejected.** Comparing Organization ids in the serializer: it misses the own-quotes-only account, the
head-office contact and the unshared rule, and would be a second copy of them.

## R-06 — Share and closure in one transaction

**Decision.** The closure is a child Command, `quote_request.supersede`, run with `ctx.run` inside
`quote_request.share`. One transaction, two audit entries, events dispatched after the outer commit.

**Lock order**, the same for every share:
1. Read B plainly for its base id and choice. The base id is immutable; the choice is read again in step 3.
2. With a base and choice *close*: take the orders advisory lock
   `orders.source_quote_request_id:<A>` through a new method of `orderQuoteSourcePort`, on this
   transaction, and learn whether an order names A.
3. Lock both quote rows `for update` in ascending id order, in one statement.
   If the choice is now *close* but step 1 read *keep open*, the orders lock of step 2 is not held. Taking it
   now would invert the order, so the share is refused `409 VERSION_CONFLICT`; the caller reads again and repeats.
   The opposite flip needs nothing: the fresh choice applies and A is left open.
4. Run the existing share checks on B in today's order.
5. **May this administrator close A?** Only when A and B are of the same Organization, read from the locked rows, and
   the administrator can see A. Otherwise B is shared with its link only, A is not touched, and a warning names both
   ids. This is decided before A's status is looked at, so no refusal can depend on it.
6. Judge A's status, then write B, then A.

**What that administrator is told.** Before the share: the out-of-reach sentence, no choice and no outcome
(`baseQuoteOnShare` is `null`). After it: the same sentence, and B is shared. The reply never says that A was left
open, since that would say it had been open.

**Undo.** Neither the share nor the closure is reversible: they declare no revert records, so nothing offers an undo. A
share sends e-mail, and superseding is final (FR-057, DR-6). No Command of this module is reversible today, so no undo of
an earlier change can reopen A either.

| Race with | What serialises it | Result |
| --- | --- | --- |
| customer accept, reject | A's row lock; both sides compare `version` after locking | share first: accept refused. Accept first: share refused `RFQ_BASE_QUOTE_ACCEPTED` unless the confirmation had already shown *Approved*. Reject first: link only |
| modify, approve, cancel, contact change | same | the later one sees the earlier |
| order placement at A | the advisory lock, which placement already takes for the cart's mark | placement first: the order names A, A is treated as completed. Share first: placement reads *Superseded* and refuses |
| `order.created.v1` reactor, late | step 2 sees the order although the status still says `Approved` (FR-056) | not superseded; the reactor then completes it |
| expiry sweep (`for update skip locked`) | A's row lock | sweep skips a locked A; a share after it finds *Expired* and only links |
| another draft's share on the same A | the advisory lock, then the row lock | the second finds A closed and only links |
| a chain, B→A and A→Z shared together | all advisory locks before all row locks, rows in id order | no cycle |
| organization merge | it locks rows `order by id … for update` | same order |
| create of B from A, *Submit again* included, against a branch change of A | `for share` on A's row while B is inserted | same-Organization check holds at commit |

Placement takes no quote row lock, so it cannot wait on a share while the share waits on it.

**Placement must lock every quote it relies on.** Today only the cart's mark is locked
(`#vouchedQuoteRequestSource`), while `#quoteCommitmentRefusal` judges every line's quote unlocked. A share could
commit between that read and the order. Placement will take **one** sorted, distinct set of locks: the mark and
every relied-on quote, before reading any. The mark's own lock is removed from `#vouchedQuoteRequestSource`: taken
first and alone, it would break the order, and two baskets with crossed marks and lines could deadlock. Required by
SC-008; it changes a hot path in `orders`, so it is its own phase.

**The completion reactor** writes `Completed` from any status without a row lock. It gains
`lockUnchangedRow` and refuses to move a *Superseded* quote, logging the order and the quote in full. The
locks above make that unreachable; the guard keeps FR-057 if they are ever wrong.

**Port shape.** `lockForSupersession({ quoteRequestId, tx })` with `tx: unknown`. Precedent for work on the
caller's transaction: `RelatedPayerPolicyPort.assertUsable(…, { tx?: unknown })`. `orders` is
`nonDeactivatable`, so there is no off branch. The manifest gains an `acknowledgedDependencies` entry
beside the `orderReadPort` one, for the same cycle reason.

**Rejected.** The quotes module taking the advisory lock itself: it would copy a key and a count that
`orders` owns. An event after commit that closes A: leaves a window with both open, against FR-051. A
serializable transaction: retries around a hookable Command whose hooks may have side effects.

## R-07 — What a *Superseded* quote refuses, and how it says so

**Decision.** One guard, `assertNotSuperseded(quote, audience)`, in each refused path of FR-054, answers `409
RFQ_SUPERSEDED`: "This quote was replaced by a newer one". It names no quote. It runs **after** the visibility
check, so a caller who may not see the quote still gets `404`, and before the status and version checks, so the
reason given is the right one. Order placement and preview add `superseded` to `quoteCommitmentRefusalSchema`.

**Why widen that set too.** `IN_FORCE` already refuses such a basket as `withdrawn`, but FR-054 wants the customer
told it was replaced, and the status is known at that point. The type is reached only by
`orderPreviewTotalResponseSchema` and the error's `details.code`, both HTTP shapes. Checked: no interface in
contracts or in a module's ports names either type, so it needs no marker. **Rejected:** rewording `withdrawn`,
which also covers re-opened and cancelled quotes and would then be untrue for them.

## R-08 — Creating B: copying on the server, not trusting the screen

**Decision.** A read endpoint builds the prefill; the existing create route stores what the screen sends.
Each line may carry `baseLineId`. For such a line the server takes variant, variant label and packaging from
A's stored line; the screen sends product, quantity, price, note, description, grouping.

**Checks in the create Command**, all before anything is written: the caller reads A through
`findVisibleForAdmin`, else `404 NOT_FOUND` as for an unknown id; A's Organization equals the request's,
else `422 RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH`; every `baseLineId` belongs to **that** A, else
`400 VALIDATION_FAILED`, the same for a foreign, unknown or repeated id. A `baseLineId` whose product
differs from A's line is refused the same way. `quoteRequestCommandPort.create` takes the same body and
checks no reader, by its own contract ("the caller is the gate"); the Organization and line checks apply
there too.

***Submit again* stays within one Organization.** `resubmit` reads its source without the subtree option, so a
head-office contact gets `404` on a branch's quote, and `head-office-contact.test.ts` asserts it. An earlier version
of this section said otherwise and was wrong. FR-024 keeps that answer. What remains of DR-12 is a race: A moves to
another Organization between that read and the insert. The Command therefore judges the Organization again under the
lock on A, and creates the request without a link when it differs.

**Packaging** follows `services/line-carry-over.ts`, which Modify already uses when a quantity changes.
**Proposed prices** are never in the prefill reply, so the screen cannot send them back.

**Currency and channel** (not settled by the spec). B takes A's currency while its channel is A's; on
another channel it takes that channel's currency, as any new quote. When the currency changes, the
prefilled agreed prices are cleared and the screen says so: an amount never changes currency silently.
A's channel is offered only while it is an active channel of the Organization.

**Unavailable products.** A product that is deleted, or hidden from the administrator by
`admin-product-visibility`, is left out and named by A's stored name. An archived product stays in the
prefill and is refused at save as today (`409 PRODUCT_ARCHIVED`), so the representative sees which line.

**Discount and reference price (Q-C, decided 2026-12-16).** The agreed price is copied exactly; the discount is not
copied. The create-on-behalf path captures no reference price today; only customer writes do
(`resolveReferencePrices`). B's lines resolve one at creation (FR-006), and the shown discount follows from it, so
it may differ from A's (FR-004). The legacy `discount_percent` column is left empty, as on any new line. Other
operator quotes stay as they are.

**Rejected.** A "clone" endpoint that writes B at once: FR-002 stores nothing before the save. The screen
sending variant and packaging itself: widens a published body with data the server already holds.

## R-09 — The CRM trigger

**Finding.** The product owner's report is right. A trigger registered through `quoteTriggerRegistry` gets
no seed row (`QUOTE_LED_SEED_MAPPINGS` is a `Record` over the built-ins) and no catch-up
(`triggersOwedBy` switches on status and returns built-ins only). Registering alone fails FR-031 and
FR-033.

**Decision.** Make `superseded` the eighth **built-in** CRM trigger: the contracts tuple, the seed mapping
to the stage already seeded under that code, `triggersOwedBy`, a `superseded` event kind fed by
`rfq.superseded.v1`, both sentences and labels. `quote_requests` announces the closure and knows nothing
of CRM; with CRM off the event has no subscriber.

FR-030 cites 209 FR-047, the registration seam. That seam is for triggers CRM cannot derive. This one is
read from the quote's own event and status, as the other seven are, and a registered one would make
`quote_requests` depend on CRM.

**Order of owed triggers** for a *Superseded* quote: `shared` when it was shared or answered, `accepted`
when `approvedAt` is set, then `superseded`. An accepted quote therefore lands in *Won* first and stays
there (Q10).

**Existing installations.** The seed mark makes seeding once-only, so the trigger appears unmapped
(FR-033). No code is needed; documentation is.

**Rejected.** Extending the registry with a seed target and a catch-up predicate: two new seam features for
one caller in the platform itself.

## R-10 — The base quote's Project

**Decision.** `rfq.created_by_admin.v1` gains optional `baseQuoteRequestId` (FR-042).
`quote-request-origin-link-service.ts` in `projects` uses it when the event names no Project origin: it
resolves A's holder with `holderOf` and runs the **same** checks as the creating administrator. An
explicit Project origin wins.

**Telling the representative.** 207 FR-007 keeps the reply silent and logs the refusal. The Project panel
on B says it instead. The zone `quote_request.detail.sidebar` gains an optional prop
`baseQuoteRequestId`, passed only when the reader may read A. When B has no Project, the panel asks for
A's; if the reader may see one, it says that B is not in it. If they may not see it, the panel stays
silent, since naming it would disclose a Project. No stored outcome, nothing to poll beyond the pauses
207 already uses. The sentence stays after a deliberate unlink, since it states a fact, not an error; the UI
review judges whether that is noise.

**Rejected.** `quote_requests` sending a `projects_project` origin: it would have to ask `projects` for
the holder. Failing the create: FR-004 forbids it.

`rfq.resubmitted.v1` already names its source. `rfq.created.v1` is offered to webhooks and is not changed.
*Submit again* makes no Project link, since FR-024 says what it copies must not change.

## R-11 — Changing the choice, and the confirmation

**Decision.** `quote_request.set_base_quote_choice`, its own Command and route, allowed while B is an open
unshared draft and A is open. It bumps `version`, writes no revision and no history entry.
The share body gains optional `confirmedBaseQuoteStatus`. A that is `Approved` at the lock, with any other
confirmed value or none, refuses the share. A caller that sends nothing is refused rather than allowed to
close an accepted quote unknowingly.
**Rejected.** The choice inside Modify: it would create a revision and need lines. `If-Match` on A: refuses
on every change to A, while FR-055 names acceptance only.

**Default.** `defaultBaseQuoteOnShare(baseStatus)` in `services/base-quote-choice.ts` is the one place.
The prefill reply carries its answer, so the screen has no constant of its own, and the create Command uses
it when the body omits the choice.

## R-12 — Backfill for earlier *Submit again*

**Decision.** In the schema migration, with the search done first: the pairs go to a temporary table **before** any
`alter`, under ordinary read locks, and are applied by primary key after the `alter`s. Source id from `created` and
`re-submitted` payloads, cast only inside a `case` that has matched the uuid pattern; joined to an existing quote of
the same Organization, not itself; one row per quote by `distinct on`; only where the link is still null. It touches
neither `version` nor `updated_at`. Cost: one scan of `quote_request_events` filtered by type, then primary-key
joins; the casts are on the payload, never on an indexed column.

**Trade-off.** The migrator runs all pending migrations in one transaction, so the exclusive locks on both tables last
until it commits. So nothing under them may scan the events table: the widened checks are re-added `not valid`,
the pairs come from the temporary table, and the second pass, for quotes written since the search, reads events by
index. The reasons, and why no validation is owed, are in data-model.md §4.

**Alternative.** An operator command in batches, like `parties-fill` (199): shorter locks, but the links are
missing until someone runs it, and FR-024 does not make them optional. It is the fallback if the reviewer
rejects the migration. Precedent for reading the same payload:
`renumber-resubmitted-placeholders-migration.test.ts`'s migration.

## R-13 — Overlap with 208

`specs/208-quote-line-editing/` still has open tasks on the same admin files: H1, H2 (`RfqDetail.tsx`) and
H3 (`RfqCreatePage.tsx`), plus spanning rows in `LineGroupsEditor`. The create screen on `master` shows
no variant, packaging, note, description or separator. The spec assumes "the existing create screen";
it cannot yet show what FR-004 copies.
**Decision.** This feature adds to the create screen only what carried lines need: variant and packaging
read-only, note and description, separators as rows that can be removed. If 208 H3 lands first, its
components are used instead. The admin block starts with that check (T037).

**Checked 2026-12-17 (T037).** Upstream `master` at `a8c1cfd94` (fetched from the canonical repository, not
merged or rebased): 208's H1 (T064–T068), H2 (T069–T071) and H3 (T072–T073) are all still open, and
`QR/src/admin/lines/` does not exist. So this feature's own minimal additions stand (block C notes, phase 9).

## Questions for the owner — decided 2026-12-16

- **Q-A — Release path for the new status: A.** The marker ships in `0.116.0`, the feature in the next release. The merge
  gate stays: the tag with the marker comes first (R-01, T002).
- **Q-B — May a quote that has derived quotes move to another Organization? A: no**, like the derived quote (R-05,
  T020). This includes every quote with a *Submit again* link, earlier ones too.
- **Q-C — Reference prices on B: A, captured** (R-08, T018).

No question is open.

## T001 — drift since `eecfc594df` (re-checked 2026-12-16, block A)

Read with `git log eecfc594df..HEAD` on the paths of plan.md *Source Code* (the branch carries a newer master,
PR #2388 included). Spec id 219 is still free.

- **Product visibility rules (`specs/202-product-visibility-rules/`).** `QuoteRequestOperator` is now a union
  tagged `kind: 'admin' | 'system'`; `quoteRequestCommandPort` resolves the operator first
  (`command-port-operator.ts`) and a missing administrator id throws. Create and Modify call
  `productVisibility.assertLinesInCategory` before the catalogue read, and `admin-product-visibility.ts` offers
  `noFixedPriceLines`. R-08 already counted a product hidden by that check as *unavailable*, so the derivation
  draft leaves such a line out through the same port. No design decision changes.
- **R-02 re-run.** The files changed since `eecfc594df` that name a status literal are the ones already in the
  table (`contracts/quote-requests.ts`, `RfqDetail.tsx`, `quote-request-admin-commands.ts`, `rfq-service.ts`,
  `rfq-admin-service.ts`); none adds a reader that switches on the status. No new row.

## Block A — build notes

- **Error codes are declared with their first raise site**, not all in T004. `check:error-translations` refuses a
  declared code that nothing raises, and the build must not ledger it (`UNRAISED_ERROR_CODES`). So
  `RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH` lands with T018, `RFQ_BASE_QUOTE_ORGANIZATION_FIXED` with T020, and
  `RFQ_SUPERSEDED`, `RFQ_BASE_QUOTE_ACCEPTED`, `RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE` with T022, T029 and T030 in block B,
  each with its ERROR_CODES member, manifest declaration, `MINTED_ERROR_CODES` entry and the EN/PL sentence of
  contracts/ui.md §6.
- **`agreedUnitPrice` in the derivation draft is a number**, as in every quote reply and in the create body the
  screen sends it back in. contracts/admin-api.md §1 first wrote `string`; it is corrected there.
- **T007's event type joins the entity with T012.** The migration widens `qre_event_type_check`; the
  `QuoteRequestEventType` member `superseded` is added where its readers (the history kinds, the customer
  projection) are, so that every exhaustive switch over it compiles in the same commit.
- **T014 covers**, for a customer: list, detail, notification feed and count, the refused accept, reject, convert and
  draft-edit bodies, the basket and checkout preview holding an accepted base, and the detail of an order placed from
  one. For an administrator out of reach of one side: detail, history, list, derivation draft, PDF download and global
  search; and the audit log around a real derivation (refused without `audit_log:read`; the derivation's state names
  its base by id, never by number). Each reply that can name a related quote has a positive control; the basket and
  the preview name no quote at all, so their control is the base's agreed price and total. The PDF draws its text in
  glyphs, so it is compared with the base's PDF without the link, its creation date and file id normalised, and a
  renamed base is the control. Left to T032: the share refusals and the audit states of a choice change and a closure,
  which need block B.
- **The derived-quote ids are read past the tenant filter**, by one statement on `quote_requests_base_idx`: an
  administrator's entity manager is reach-filtered, so a derived quote out of reach was otherwise invisible to the
  "a related quote exists" flag. No row of that read is shown; each still goes through the reader's rule.
- **T015 covers** the copied fields, no proposed price or validity in the body, a deleted product left out and
  named, a separator re-anchored, every status shared or not with its default choice, one `404` for unknown,
  malformed and out-of-reach ids, `403` without `rfqs:handle`, and nothing written; a blocked contact, a payer that is
  no longer a candidate and a deactivated channel each offered as `null`, and each kept while usable; an archived
  product kept; a product hidden from a restricted administrator by `product_visibility_rules` left out and named for
  them, and kept for the platform administrator.
- **The draft's custom-field values** are A's stored bag as an administrator's detail of A answers it, every value,
  not only those the caller may write (contracts/admin-api.md §1 said so until the block A review corrected it); the
  create Command validates the bag with the administrator's rules (`validateAndMerge`) as for any operator quote.
- **T017 covers** the link, the choice and the creation in one write, the default and the closed-base choice, the
  copied variant, label and packaging with no discount, the reference price captured and the agreed price kept, the
  three refused base lines alike, `404` and `422`, the assignee, a new quote's default validity rather than A's, the
  event naming the base, two derivations at once, the currency rule of R-08 (A's currency on A's channel, named or not; the other
  channel's on another one) and `quoteRequestCommandPort.create` with a base (linked and copied as the route does,
  the same `400` and `422`, nothing written on a refusal). A's whole footprint is compared around the real create
  route by `backend/test/helpers/base-quote-footprint.ts`, which T032 reuses: the row with `version` and `updated_at`,
  lines, groups, separators, revisions, events, notification and delivery records, outbox rows naming it, and its
  customer's replies (list, detail, notification feed and count, the refused accept, reject, draft edit and convert).
  The base line's variant, label and packaging are copied from A's row directly; `line-carry-over.ts` pairs lines of
  one quote and has no entry point for a line of another.
- **T019 and T020's forced races** are in `IT/quote_requests/base-quote-branch-races.test.ts`, both orders each. The
  first operation is held inside its own transaction (`backend/test/helpers/hold-command.ts` wraps the composed bus's
  `run` for one action) until `pg_locks` shows the other waiting on A's row, then commits. Creation first: the branch
  change waits in `lockUnchangedRow`, then sees the link and is refused `RFQ_BASE_QUOTE_ORGANIZATION_FIXED`. Branch
  change first: the creation waits in its `for share` read and finds A's new Organization; a derivation is refused
  `RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH`, *Submit again* creates the request without a link.
  - *Submit again* and a branch change cannot overlap through the routes alone: a customer resubmits only a quote
    shared with them, a branch changes only while unshared, and nothing unshares a quote. The test forces it with one
    step of broken data, marking the source unshared after the customer's read and before the Command runs. The lock is
    the second line behind the share rule.
  - **Proof.** With `for share` removed from both Commands, both *branch change first* cases fail (the wait is never
    seen). Both *creation first* cases still pass: the insert's foreign key `quote_requests_base_quote_request_fk` takes
    `for key share` on A, which `lockUnchangedRow`'s `for update` also waits for. With that key dropped as well, all four
    fail; with the key dropped and `for share` back, all four pass. So `for share` alone orders both directions, and the
    key is a second guard on one of them.
  - *Notifications unchanged* (T019): the source gets no notification row, and the new request tells exactly whom the
    source's own submission told, on the same channels (`resubmit-event.test.ts`).

## Block B — build notes

### Step 0: the rebased tip (2026-12-17)

Rebuilt and re-run on the rebased branch before any block B change: the module's unit suite, every `[PG]` file of block
A's Verification lines (17 files, 495 tests) and `pnpm -r run typecheck` all passed; the rebase broke nothing.

- **`transition-lock.ts`** now holds `lockUnchangedRow` only (`underRowLock` and `inTransaction` are gone). Block A
  never called either; block B uses `lockUnchangedRow` (the completion reactor, T024) or locks rows itself (T029).
- **Audit state records names, never values** (`specs/conventions/audit-state.md`). Block A's states hold ids, codes,
  counts and field names only (`baseQuoteRequestId`, `baseQuoteOnShare`); the sentinel test passes unchanged. The new
  Commands of block B record the same kinds.
- **Cart line writes, cart approval and administrators' decisions run as Commands** upstream. Placement still reads the
  basket and its approval **without a row lock** before it takes the quote's advisory lock
  (`readActiveForPlacement`, `awaitsApproval`), so placement's lock order is unchanged: advisory lock(s), then
  `stock_levels`, then its own rows. R-06's order and T025–T027 still describe the code; no drift touches the lock
  design.
- **R-07** still matches: `assertSharedForSend` checks no status, `quote-commitment.ts` refuses a non-`IN_FORCE`
  status as `withdrawn`.

### Block A review findings, closed

- `readDerivationBase`: for the system operator a base of another Organization now answers the `404` of an unknown id,
  body for body (T017's port case compares both refusals); an administrator who may open the base still gets `422`.
- `withReadableRelatedIds` has its own unit cases; a version that keeps every id fails five of them.
- contracts/admin-api.md §1: the draft's `customFieldValues` are A's stored values as the admin detail answers them.
- **Defect found while proving the forwarding case**: `rfq.created_by_admin.v1` never carried `baseQuoteRequestId`
  (FR-042; T017 listed "event carries the base" but only the stored history payload was asserted). The Command now
  adds it, and `derive-quote.test.ts` asserts it with and without a base.
- `base-quote-event-forwarding.test.ts`: with a platform-wide subscription to every offered event, no webhook job, no
  notification record, e-mail, centre entry or storefront feed names an unshared A, by id or by number, after B is
  created from it and shared. Controls: the stored `created` payload and the in-process event carry A's id, a
  customer's own submission reaches the subscription, and B's customer notifications exist.

### Phase 5 (T021–T024)

- **The guard is asked twice where a path locks.** `assertNotSuperseded` runs on the row as read, after visibility and
  before status and version; `lockUnchangedRow(…, { refuseSuperseded: true })` asks the locked row's status again, so
  a closure between the read and the lock is refused as `RFQ_SUPERSEDED`, not `VERSION_CONFLICT`. The PDF send and the
  basket seed take no transition lock; each reads the status `for share` on its Command's transaction instead, so a
  closure (which holds the row `for update`) and a send or a seed take turns. *(The PDF send no longer does: see the
  block B review findings below.)*
- **T023's PDF name is tested in `document/quote-request-document-type.test.ts`**, not `data-builder.test.ts`: the
  builder hands the stored code on, and the document type's `resolveVariables` is what prints the name. The three
  name maps (`QUOTE_REQUEST_ADMIN_SEARCH_STATUS_KEYS`, the PDF texts) are now typed over every `RfqStatus`, so a
  further status cannot print as its code.
- **The completion reactor** reads, locks (`lockUnchangedRow`) and judges; a row changed between the read and the
  lock is read again, at most three times. A *Superseded* quote is left as it is and a warning names the quote, the
  order and the Organization.

### Phase 6 (T025–T027)

- `OrderQuoteSourcePort` has **no typed stub** anywhere (`carts`' tests build `CartApprovalService` with `never`
  casts), so T026's "every typed stub" changed nothing.
- `quoteIdsToLock` + `lockQuoteSources` (`order-service.ts`) are the one helper placement and `lockForSupersession`
  share; `#vouchedQuoteRequestSource` no longer locks. The locks are taken one statement per id, in sorted order: a
  single `select … from unnest(…) order by` would not guarantee the order of evaluation.
- `superseded` beats `lapsed` and loses to `withdrawn` when a basket relies on several quotes; another
  Organization's *Superseded* quote stays `withdrawn`, so its status is not told. `QUOTE_VALIDITY_ENDED` gains the
  `superseded` token with its EN and PL sentence.

### Race cases, and how each failed without the lock or order it names

Each overlap is forced: a transaction of the test holds the contended advisory lock, the placements start, `pg_locks`
must show them waiting (the case fails when it never does), then the lock is released. Each case cleans up its held
transactions and placements after itself, so one failure cannot mask the next.

| Case (`IT/orders/quote-supersession-lock.test.ts`) | Mutation | Failure seen |
| --- | --- | --- |
| `lockForSupersession` holds placement until the caller's transaction ends | the port takes no lock | the placement is never seen waiting (`waitUntilBlocked` throws after 15 s) |
| a basket relying on two quotes locks both, in id order (higher held) | mark first, then the lines | the lower quote is not held while placement waits |
| — the same | lines not locked (mark only) | the lower quote is not held while placement waits |
| the lower one held: the higher is not yet taken | mark first | the higher quote is held while placement waits on the lower |
| — the same | lines not locked | placement never waits (the wait is not seen) |
| two baskets with crossed mark and line quotes, both locks held, then released together | mark first | `40P01 deadlock detected`, a `500` (2 of 2 runs) |

The case "a basket whose line relies on a superseded quote is refused although its mark names another" names no lock:
it proves T027's refusal on a line's quote.

### Phase 7 (T028–T032)

- **T028 and T029 were written in that order but first run together.** Each check the share adds was then seen to
  fail without it: with the same-Organization test removed, the merge half-way case closes A; with the Order ignored,
  the "an Order naming an Approved A" case closes A. The reach test (`adminCanSeeOrganization` on A) cannot be seen
  to fail on its own: a quote's reach is its Organization's, and a share has already proved the caller reaches B's,
  so once both are one Organization the reach of A is the reach of B. It stays, as R-05's second line.
- **Merge half-way (prompt for T028)**: A moved to another Organization while B has not, and a platform
  administrator who reaches both: B is shared with its link only and A is untouched.
- **The rows of step 3 are read with plain SQL past the tenant filter**, so A out of reach is still locked and judged;
  B is then read again through the entity, under the same lock, for the share's own checks.
- **`set_base_quote_choice`** judges A's reach before A's status, so an out-of-reach base answers the unknown id's
  `404` whatever its status; a base of another Organization (only a merge half-way can make one) answers
  `RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE`, since the share would not close it. contracts/admin-api.md §3 says so now.
- **`backend/test/fixtures/openapi-baseline.json`** lacked block A's `derivation-draft` route; refreshed with
  T030's route.
- **T031's holds.** A bus Command is held by `holdCommand` after its `run` (its locks taken, nothing committed). The
  expiry sweep and the completion reactor are not Commands: each is held at the history entry it writes inside its
  transaction (`expired`, `completed`), by wrapping `RfqEventService.append` for that one call. The customer's
  revision is read **before** any hold: the customer detail records the revision as seen, a write on A's row that
  would itself wait on a held share.
- **T032.** The footprint helper's refused-action replies convert an `Approved` quote into a basket, so the
  `RFQ_BASE_QUOTE_ACCEPTED` case compares A's rows and its customer's read-only replies instead.

#### T031 race cases, and how each failed without the lock it names (`IT/quote_requests/supersede-races.test.ts`)

Mutations, each applied alone, rebuilt, the file run, then reverted:
**MA** the share locks B's row only (A read without a lock); **MB** `lockForSupersession` takes no lock; **MC** the
choice-flip refusal removed; **MD** `lockUnchangedRow` takes no row lock; **ME** the sweep's `skip locked` removed;
**MF** the share takes no lock on its own rows (step 3 and the entity read).

| Case | Order | Fails under | How |
| --- | --- | --- | --- |
| accept | share first | MD | the accept never waits on A's row (wait not seen) |
| accept | accept first | MA | the share never waits on A's row |
| reject | share first / reject first | MD / MA | as accept |
| modify | share first / modify first | MD / MA | as accept |
| cancel | share first / cancel first | MD / MA | as accept |
| expiry sweep | share first | ME | the sweep blocks on A and is never seen to finish (60 s test timeout) |
| expiry sweep | sweep first | MA | the share never waits on A's row |
| order placement | placement first / share first | MB | the share, then placement, never waits on the orders lock |
| late completion reactor | share first | MA, MD | the reactor never waits on A's row lock |
| late completion reactor | reactor first | MA | the share never waits on A's row |
| another draft's share | B first / C first | MB | the second share never waits on the orders lock |
| chain B→A, A→Z | A's share first | MA, MF | B's share never waits on A's row |
| chain B→A, A→Z | B's share first | MF | A's share never waits on its own row |
| choice flipped to close | — | MC | the share closes A without the orders lock instead of `VERSION_CONFLICT` |

No case reported a deadlock in its correct form. Every case of the table failed under at least one mutation; the
chain's "B's share first" failed under none of MA–ME and was proven with MF, the mutation that names its lock.

### Phase 8 (T033–T036)

- **The CRM PG file ran after T034 was in place**; with T034's subscription and catch-up branch reverted, six of its ten
  cases fail (the ones that need the event or the catch-up). The unit cases of `quote-triggers.test.ts` were seen red
  first.
- `triggersOwedBy` takes `approvedAt`, read for a *Superseded* record only; the sweep's catch-up already passes the
  whole `QuoteRequestRecord`.
- `rfq.superseded.v1` joined `QUOTE_REQUEST_VALUE_EVENTS`, so it runs the value recalculation, the follow and the
  trigger in that order, as the other quote events do.
- **Projects**: the subscriber now asks about a create that names a Project origin **or** a base quote
  (`namesProjectOrBaseOrigin`); a base in no Project answers `not-ours` silently. The base's Project is read with
  `holderOf` only once `quote_requests` is present; the checks and the link are 207's, unchanged, acting for the
  creating administrator, and a refusal's warning also names `baseQuoteRequestId`. Its PG file was run after T036;
  with the subscriber's widening reverted, four of its six cases fail.

### Block B — final verification (2026-12-17)

`pnpm -r run typecheck` 0 errors; lint of `contracts`, `quote_requests`, `orders`, `crm`, `projects` and `backend` exit 0;
`check:error-translations` and `check:port-dependencies` 0 violations; `manifests:generate` and `composer:generate`
leave no diff; `scripts/check-naming.sh` and `scripts/check-language.sh` pass. Every phase's Verification line was run.
**Not measured:** the contract-surface comparison of `check:release-intent --since`. This clone holds no `v*` tag, so it
refuses with "no `v*` release tag is reachable"; the new `QuoteRequestStatus` member is expected to be refused there
until a release carries the `@extensible` marker (T002, R-01). The same run reports the missing changesets, which are
T050's (block C).

## Block B review findings, closed (2026-12-17)

- **The PDF send holds no row lock while mail is sent.** It held the quote's row `for share` from before the first
  recipient's SMTP call to its commit, so accept, reject, modify, cancel and a share closing the quote waited on the mail
  server, and a share waiting there also held `orders`' lock and stalled placement. The send now asks
  `assertNotSuperseded` on the row as read and once more, **without a lock**, right before the first e-mail leaves. A
  mail that leaves in the same moment as the closure is accepted: the customer may receive the PDF of a quote superseded
  a moment later, which the quote's own page then states. `CTT/quote_requests/pdf-send.test.ts` holds the send at
  the mail server and takes the row `for update nowait` meanwhile; with the old `for share` it fails with
  `could not obtain lock on row`.
- **`orders` had no index on `source_quote_request_id`.** Confirmed on a migrated database: with sequential scans
  disabled, the count `lockForSupersession` and placement take under the advisory lock still planned a `Seq Scan on
  orders`. A migration of `orders` adds the partial index `orders_source_quote_request_id_index` (`where … is not
  null`), with a `lock_timeout` of three seconds; data-model.md now names two migrations.
  `IT/orders/quote-supersession-lock.test.ts` asserts the plan reads by that index.
- **One read of the status under a row lock.** After the PDF send's lock was dropped, two copies were left:
  `lockUnchangedRow` (`for update`, status and version) and the basket seed (`for share`, status). Both now call
  `readRowUnderLock(em, id, 'update' | 'share')` in `transition-lock.ts`; its doc comment says not to hold it across a
  call outside the database.
- **Unit cases that repeated what Postgres proves, removed.** From `share-command.test.ts`: the lock call order and
  SQL shape (`supersede-races.test.ts`, mutations MB and MF), *keep open* / a closed base / an Order naming A
  (`supersede-on-share.test.ts`), the accepted A's confirmation (`supersede-on-share.test.ts`), and the choice flipped
  to *close* (`supersede-races.test.ts`, mutation MC). Kept: the warning when A is of another Organization and the
  choice flipped to *keep open*, which no `[PG]` case proves, and the new 404-before-any-lock case. From
  `quote-request-status-name.test.ts` the *Superseded* name case (the first case walks every status in both languages;
  `document/quote-request-document-type.test.ts` prints *Zastąpione*). From `superseded-guard.test.ts` the `it.each`
  of passing statuses (every other status passes through the guard in the transition tests of `superseded-refusals`'
  controls and the share and accept suites).
- **Known limit: an Order that relied on A through its lines only.** `lockForSupersession` counts the Orders whose
  source mark (`orders.source_quote_request_id`) names A. A basket line carries the quote it was agreed on
  (`cart_items.quote_request_id`), but placement does not copy it onto the order line: `order_items` stores no quote
  id. So an Order placed under another quote's mark, with a line agreed on A, does not stop A from closing. Counting
  it would need a new column on `order_items` and a backfill, which this feature does not add. Placement itself is
  still safe: it locks every quote a line relies on (R-06), so a share closing A and such a placement exclude each
  other; only the *after the fact* rule of FR-056 ("an Order relying on A counts as completed") sees the mark alone.
- **Why the base row stays `for share` for the whole create transaction.** The same-Organization check on A is only
  true at commit if A's Organization cannot change before then, and a branch change of A takes its row `for update`,
  so holding `for share` until B is committed is what keeps the check valid; releasing it earlier would let A move
  between the check and the commit (T019, T020).

## Block C — build notes

### Phase 9 (T037–T040)

- **T037.** 208 H1–H3 have not landed (R-13); the create screen carries what derived lines need itself.
- **What a carried line shows.** Variant label, packaging, the customer's note and the representative's description
  are shown read-only under the product name and sent back unchanged (`lineNote`, `lineDescription`, `baseLineId`);
  the variant and packaging are not sent, since the server copies them from the base line. Editing note and
  description is 208 H3's, not this feature's.
- **Separators** are carried as heading rows inside the product cell of the line they stand before (the editor has
  no spanning row until 208), each with a remove button; a heading at the end of a section, or whose line was
  removed, is drawn at the end of its section. A heading of a group removed from the form is dropped.
- **"Replacing a line's product drops its `baseLineId`" (T038)** has no control to test: the create screen has no
  product replace (208 H3 brings it). A line is removed and another added instead, and a new line never carries a
  `baseLineId`. Not tested, recorded here.
- **Copied prices** are a fourth `priceSource`, `copied`: never prefilled over, kept while the chosen channel's
  currency is the base's, cleared (with a `role="status"` line) by a channel of another currency, after which the
  normal prefill asks for prices.
- **Custom fields**: the base's stored values are sent with the operator's edits on top, only when the caller may
  see custom fields (as before for any create); the server judges what the caller may write.
- **Three keys beyond ui.md §6**, needed by the screen and absent there: `base.create.packaging`,
  `base.create.separator`, `base.create.separatorRemove` (EN and PL).
- **Confirmation sentence**: `baseQuoteShareSentence` in `share-confirm.ts` (closes / stays open / already closed /
  nothing), shared with phase 10. A base that is open but will not be closed (choice `null`, a merge half-way) gets
  no sentence rather than "already closed".

### Phase 11 (T045–T047)

- **Checkout sentence of `superseded`** follows the existing `checkout.quoteEnded` heading + body pattern; it asks the
  customer to ask their representative about the newer quote rather than "see the newer quote", which DR-9 may not
  let them open.
- **Module absent**: the quote pages are gated at `app/(account)/quote-requests/layout.tsx`, already covered by
  `test/account/module-presence-nav.test.tsx`; nothing new renders with the module off, so no case was added.
- **Contrast — a known limit, left to a separate change** (see *Known limits and follow-ups*): ui.md §3 assumed `industria-status--draft`
  (`bg-surface-alt text-muted`) passes AA. It does in industria light and dark and nordic dark, but in **nordic light**
  it measures **4.41:1** (`#71717a` on `#f1f5f9`) for 11 px text, below 4.5:1. Canceled and Expired already use the
  class, so it predates this feature. Options: a different tone class for the badge (for example the `fg-soft` tone
  Completed uses) or a darker nordic ink / lighter `--surface-alt`. A check through the existing helpers in
  `storefront/test/components/status-notices.css.test.tsx` reproduces it; it is not committed red.
- A refused action redirected with `?error=RFQ_SUPERSEDED` onto a now Superseded quote shows the existing alert and the
  new note with the same sentence; both kept (the alert says the action failed, the note states the quote).

### Phase 10 (T041–T044)

- **One more key beyond ui.md §6**: `base.panel.title` (*Related quotes* / *Powiązane oferty*), the heading that
  names the panel as a region.
- **`base.create.projectNotLinked` moved** to the `projects` bundle as `panel.baseNotLinked` (same EN/PL text): the
  sentence is drawn by `projects`' panel, which reads its own bundle; reading `quote_requests`' bundle from there would
  tie one module's UI to another's catalogue.
- **The share confirmation's sentence and its tests** live in `RfqDetail.base-quote.test.tsx` (one table: closes,
  stays open, already closed) rather than being repeated in `RfqDetail.share.test.tsx`, which runs unchanged.
- **History**: `relatedQuote` present renders its sentence with the number as a link (`LinkedSentence`), `null` the
  sentence without number; a reply without the key keeps the old `relatedRequest` id prefix. Entry titles of
  `derived_quote_created` and `superseded` were block A's.
- **Sidebar zone**: `baseQuoteRequestId` is passed only from `baseQuote` (readable); a base out of reach is never named
  to a contributor (`RfqDetail.sidebar-zone.test.tsx`). The exact-string assertion on the zone's JSX there became a
  pattern, since the props grew.
- **Header menu**: the existing order tests in `RfqDetail.header-actions.test.tsx` were updated to ui.md §1's order
  (new-quote action, separator, PDFs, separator, Cancel); "a closed request with the PDFs off has no header actions"
  no longer holds by design — More always holds the new-quote action.

### Phase 12 (T050)

- **Upgrade notes** are on a new page `docs/docs/upgrading-an-instance/0.117.0.md` (EN and PL, pinned): Q-A ships the
  marker in `0.116.0` and this feature in the next release. The page follows `0.116.0`'s "written while prepared"
  form; a page ahead of the platform's version is the precedent `0.116.0` already sets.
- **Changesets**, one per meaning, for every package the range touches since the merge base with upstream
  `master` (`6ae02e42e`): contracts (minor), quote_requests ×2 (minor: the base chain; the closure on share),
  orders (minor), crm (minor), projects (minor), `mod-i18n` and `mod-customers` (patch, the labels).
- **`check:release-intent`, measured** against upstream `master` fetched with its tags (contract base `v0.115.0`):
  the intent part passes (7 changesets added, 0 violations). The contract-surface comparison reports 10
  `contract-changed-without-deprecation` findings, every one a `quoteRequestCommandPort` / `quoteRequestReadPort`
  method whose return type is wider because `QuoteRequestStatus` gained `Superseded`. That is the expected refusal
  of R-01 until a release carries the `@extensible` marker (T002); it is not worked around here.

### Phase 12 (T048, T049)

- **Orders off** cannot be tested: `orders` is `nonDeactivatable` and the platform refuses to compose without it.
- **CRM off** with a superseding share was already proven twice (`IT/crm/quote-superseded-trigger.test.ts`,
  `IT/quote_requests/supersede-on-share.test.ts`); `IT/crm/quote-led-off-state.test.ts` adds the state nobody tested,
  quote-led mode never switched on (classic mode).
- **Projects off** is now `IT/projects/off-state.test.ts`'s, on both axes with an on-state control; the deactivated-axis
  case with a fixed 200 ms sleep in `IT/projects/quote-request-base-project.test.ts` was removed as its near-copy.
- **Admin and storefront with the module absent**: the storefront's quote pages are gated in their layout
  (`test/account/module-presence-nav.test.tsx`); the admin quote screens are route-gated by the shell, and the
  sidebar's Projects panel is filtered by the zone renderer (`ProjectPanel.test.tsx`). No new case was owed.
- **Docs**: the four module pages (quote_requests, crm, projects, orders) and their Polish pages, pinned.

### Seen in the browser (T051, the parts that ran)

- **Defect, fixed:** the admin history gave every creation entry `relatedQuote: null` when the quote had no base, which
  the contract reserves for "a base out of reach", so a plain quote's history said *A related quote exists outside
  your access*. The projection now takes `hasBase` (a readable or an out-of-reach base) and leaves the key out
  otherwise (`history-projection.test.ts`, seen failing first).
- **Fixed:** on the create screen a carried separator heading sat beside the line's quantity and price inputs; the
  heading has a fixed height and the line's other cells start below it.
- **Browser check, ran on a local instance with the demo data** (backend, admin and storefront dev servers,
  Chromium, EN and PL, 1280 px, 320 px and 640 px for 200 % zoom): the create screen with a base, the quote screens
  of A and B, A's history, the list, the More menu, the share confirmation and its share, and the customer's pages
  of the Superseded A, of B and the list. No horizontal scroll on the admin screens. Two defects fixed (above).
  Seen and **not** changed, both predating this feature: the create screen's line table is very narrow at 320 px,
  and the storefront quote page is 380 px wide at 320 px because of the existing reject-reason row.
- **T051, walked (2026-12-17).** Each language on its own fresh instance (`db` dropped, `pnpm run setup`, `cli demo
  seed`), the real admin and storefront dev servers driven in Chromium; the outcome of each step read back through the
  API. 34 checks per language, all passing in English and in Polish:
  - **US1**: A with three lines, a group and a separator; *New quote based on this one* from More; one quantity
    changed; *Save without sharing*. B is unshared with its own number, A's lines with the one change, the group and
    the separator, and A as its base; A's version, `updatedAt` and lines are unchanged.
  - **US2**: B's panel shows *Based on* A, its link opens A; A lists B with its status; A's history has the derived
    entry with actor and moment; B's history names A as a link.
  - **US3**: before B is shared, A's customer page has no trace of B; after the share, B shows *Based on* A and A
    shows *Newer quote* B, each a link, and both histories show their entries.
  - **US4**: quote-led mode switched on for the first time on that instance; A shared, B derived and shared with the
    preselected choice: B has its own opportunity, A's is in the *Superseded* stage, closed and not lost.
  - **US5, CRM off**: default choice *close*; the customer is still offered *Accept* on A before the share; after it
    A is *Superseded* for both sides, *Accept* is gone, and accept and convert answer `409 RFQ_SUPERSEDED`. With
    *Keep open*: the confirmation says A stays open, and the customer accepts A and B and may order both.
  No defect was found in this walk, so no test was added for it.

### Block C — final verification (2026-12-17)

`pnpm -r run typecheck` exit 0; lint of admin, storefront, backend, contracts, quote_requests, projects and orders
0 errors; `check:error-translations`, `check:port-dependencies` 0 violations; `check:docs-translations`,
`check:module-docs` 0 findings; `scripts/check-naming.sh`, `scripts/check-language.sh` pass; `manifests:generate` and
`composer:generate` leave no diff. Every phase's Verification line was run (phase 9: 7 files 99 tests; phase 10:
9 files 190 tests; phase 11: 7 files 88 tests; phase 12: 4 PG files 53 tests).

## Final review, fix round 1 (2026-12-17)

- **Choice focus (block)**: the radios are no longer disabled while the choice saves; a change made meanwhile is
  queued and sent after the first answer, on the version it returned.
- **Orders index migration**: `up()` puts `lock_timeout` back to the default, since the migrator runs every pending
  migration in one transaction; `down()` never sets it.
- **Copied prices on the base's own channel** hold, and the screen states the base's currency there (R-08), whatever
  that channel's default currency. The channel hint still calls it "this channel's currency" in that rare case.
- **Texts**: the base is named *Quote {id}* / *Oferta {id}*; the share question says the base's outcome in its own
  paragraph; the create banner says what sharing will do to the base, following the choice; the Polish close hint
  matches the English meaning.
- **After a share** the focus moves to the page title (made focusable for it); the header's status line announces the
  result once.
- **A Superseded quote's Overview** names the quote that replaced it (*Replaced by*), from the closure event's
  `supersededByRfqId`, which the reply carries only when the reader may open that quote. No contract change.
- **Checkout notice contrast**: inside `.b2b-auth` the paragraph rule made the body muted on amber, measured in the
  browser at 4.34:1; the paragraph now names `text-warn`, 4.51:1 (industria light; the shared-class test covers every
  theme). The commit message rounded these as 4.33 and 4.6.
- **History**: the derived and superseded entries' body is the other quote's number alone, as a link; the projected
  derived entry carries the creator's role from the derived quote's creation event.
- **Storefront, `?error=RFQ_SUPERSEDED`**: said once, in the alert.
- **Not done — the newer quote's status label in the customer's Related block.** The list and the quote's own page
  say *Awaiting your acceptance* from `awaitingCustomerRevisionAcceptance`, which the customer `RelatedQuote`
  (`{ id, businessId, status }`) does not carry. Matching them needs that field in the reply, a contract change,
  so it is left for a decision.
- **`Order.sourceQuoteRequestId` index metadata**: not declared on the entity. No entity in the repository declares a
  partial index (the `orders_payer_organization_id_index` of the same table is migration-only), so the migration is
  the one place, as for that one.

### Known limits and follow-ups (not done here)

- The cart gives no warning for a basket of a Superseded quote before checkout; checkout refuses it.
- The muted ink on tinted backgrounds (the status badge, `industria-status--draft`) is a token issue shared with
  older statuses; recorded as a separate change.
- The base row's `for share` lock could start later in the create transaction; the reason it starts early stands
  (reviewer accepted).

## Moved onto upstream master (2026-12-22)

- **Branch** `feat/219-quote-base-document`, rebased onto upstream `master` (889 commits ahead of the old merge base);
  the branch it was built on is kept unchanged as a backup. The spec is renumbered 213 → 219: 213 is the url-redirects spec on
  master.
- **The orders index migration is re-stamped** `20261217T111325` → `20261222T064211`: master added
  `20261217T180424_orders_child_foreign_keys` to the same module, which sorted after ours. The quote_requests migration
  `20261216T084045` still sorts after every quote_requests migration on master (`20261210T155458`) and keeps its stamp.
  Re-stamped again on 2026-12-23, `20261222T064211` → `20261223T082202`, when master added
  `20261222T202120_orders_order_items_product_order_idx` (an index on order lines, independent of ours).
- **Audit caller source**: master records a port caller's `source` in the entry's own `callerSource` column instead of
  in the after state (`withSource` is gone). The create Command's base fields were kept in master's shape; none of our
  Commands put `source` in their state.
  The base-quote Project link test reads the origin source from `callerSource`, as master's origin-link test does.
- **Quote document texts** moved to the neutral `src/document/texts.ts` and are read from this module's bundle in any
  enabled language (`src/backend/document/texts-in.ts`). The *Superseded* status joins `STATUS_KEYS` and the EN/PL
  bundles as `documentTexts.status.superseded`, so the PDF prints it in an overridden or third language too; a test
  holds every key the reader asks for to the EN and PL bundles.
- **CRM trigger reasons** are read from the bundle (`quoteLed.trigger.<code>.reason`); the *Superseded* trigger's
  label and reason were already there in EN and PL, and the table-equals-bundle test covers it.
- **No follow needed**: number formatting in the reader's locale (#2604; our screens format no numbers), records named
  in the request language (the derivation draft answers each base line's stored product name, and the create keeps that
  stored name on a carried line, as a snapshot; only a line added on the screen is named through the existing
  `lineNames`, which already takes the request language), line attribute values (the derivation draft copies line snapshots, it does not render
  attributes), and PDF product links narrowed to what the organisation can open (our PDF goes through the same
  builder).
- **Upgrade notes**: our section joins master's `0.117.0` page in EN and PL, with its steps renumbered.

## Fix round 3 (owner walk, 2026-12-22)

- **A draft whose base closed meanwhile** (B1 and B2 from one open A; B1's share closes A): B2's screen
  offered the choice and its share question said A would become Superseded, and the choice route
  refused *keep open*. The admin reply already carries the base's status (`baseQuote.status`), so the
  screen reads it: a closed base offers no choice, says *already closed*, and the share question (and
  *Create and share*, through the same sentence) checks a closed base before the stored choice. No
  contract change.
- **After the share, what happened.** The stored choice of a shared quote is now its share's outcome:
  `close` only when that share closed A, `keep_open` when it left open an A it could have closed (open,
  of B's Organization, in the administrator's reach — the close branch's own conditions, so B's audit
  entry says nothing of an A its reader may not see), `null` otherwise (A already closed, an Order naming
  A, or A not this share's to act on). The share's audit state records
  the choice before and after. *Related quotes* then states the outcome in the past tense; before this,
  B2 shared over a closed A would have kept `close` and read as the quote that closed A. The feature is
  unreleased, so no stored row needs rewriting.
- **A Superseded quote listed its replacement twice** (*Replaced by* and *Derived quotes*): it is now
  named once, under *Replaced by*; the *Derived quotes* heading goes when nothing is left under it.
- **Validity of a Superseded quote**: shown as on a Canceled or Completed quote — the admin header's
  *expires <date>* and the storefront's *Valid until <date>* show on every status by design (the
  storefront page says why). Left unchanged, as the owner asked when the closed statuses show it.
