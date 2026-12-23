# Tasks: New quote based on an existing one, and the base-document chain

**Input**: `specs/219-quote-base-document/`: [spec.md](./spec.md), [plan.md](./plan.md),
[research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/)

A = the base quote, B = the quote derived from it.

**Rules for every task.** Write the failing test first and see it fail for the right reason. Tests sit
beside their subject inside a module; contract and integration tests are in `backend/test/`. After
editing a package, build it (`pnpm --filter <package> run build`) before a test in another workspace
reads it. Each phase ends with `pnpm -r run typecheck` and lint of the touched packages. Run the named
files only, never the whole backend suite. Never cast an indexed column in a join or a predicate. No
client names, ticket ids or vendor names in code, tests, docs or commits.

## Format: `[ID] [Stream] Description (requirements)`

- Streams: **Q** backend and contracts, **A** admin, **S** storefront.
- `[PG]`: needs the test services (`pnpm run dev:infra:test`, `TEST_DATABASE_URL`).

## Path shorthands

| Short | Path |
| --- | --- |
| `CT` | `packages/contracts/src` |
| `QR` | `packages/modules/quote_requests` |
| `CTT`, `IT` | `backend/test/contract`, `backend/test/integration` |
| `AT`, `ST` | `admin/test/modules`, `storefront/test` |
| `VB`, `VA`, `VS` | `pnpm --filter backend exec vitest run --maxWorkers=2`, the same for `admin`, the same for `storefront` |
| `VQ` | `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run --maxWorkers=2` |

## Blocks, streams and file ownership

| Block | Phases | Builder | Files |
| --- | --- | --- | --- |
| A | 1–4 | one, stream Q | `CT`, `QR/src/{migrations,backend}`, label maps |
| B | 5–8 | the same one, stream Q | `QR/src/backend`, `packages/modules/{orders,crm,projects}/src/backend` |
| C | 9–12 | one by default; two are possible | A: `QR/src/admin`, `packages/modules/projects/src/admin`, `AT`. S: `storefront/**` |

**One builder is recommended.** A and B share `rfq-service.ts`, `rfq-admin-service.ts` and the command
files. In C, phase 11 (S) is disjoint from 9 and 10 (A) and could run beside them; it saves about one
phase. Phase 12 starts after both.

---

# Block A — contracts, schema, reading, deriving

## Phase 1 — Gates and contracts

- [x] T001 [Q] Re-check drift: `git fetch`, then look for changes on `origin/master` since `eecfc594df` in
  the files of plan.md *Source Code*; check that spec id 219 is still free. Note differences in
  research.md. Re-run the status search of R-02 and add any new reader to its table.
- [x] T002 [Q] **Merge gate (Q-A, decided).** A separate pull request marks `QuoteRequestStatus` and `RfqStatus` in
  `CT/quote-requests.ts` with the `@extensible` text of research R-01 (frozen once released), plus a changeset. This
  feature may be built now and **must not merge** before the tag that carries the marker. (FR-041)
  *Done:* the marker shipped in `v0.116.0` (2026-12-20); `check:release-intent -- --since v0.116.0` counts the new
  member as an extension of the `@extensible` status (`extended=10`, `changed=0`, 0 violations).
- [x] T003 [Q] Failing tests in `CT/quote-requests.test.ts`, `CT/orders.test.ts`, `CT/crm.test.ts`:
  `Superseded` parses and is not in `OPEN_QUOTE_REQUEST_STATUSES`; the create, share, choice and derivation
  draft shapes of contracts/admin-api.md and `RelatedQuote`, with a choice but no base refused and unknown keys
  refused where strict; `superseded` in `BUILT_IN_QUOTE_TRIGGERS`, `QUOTE_REQUEST_STATUS_VALUES` and
  `quoteCommitmentRefusalSchema`; `rfq.created_by_admin.v1` with and without a base. Change the sidebar zone's
  expected props in `CT/admin-contributions.placement.test.ts`. (FR-030, FR-041, FR-042, FR-050)
- [x] T004 [Q] Implement them: `CT/quote-requests.ts`, `CT/crm.ts`, `CT/orders.ts` (`quoteCommitmentRefusalSchema`);
  in `CT/admin-contributions.ts` a props type for the sidebar zone alone that extends `QuoteRequestDetailZoneProps`
  with `baseQuoteRequestId?`, since the other two zones share that type; and the error codes `RFQ_SUPERSEDED`,
  `RFQ_BASE_QUOTE_ACCEPTED`, `RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH`, `RFQ_BASE_QUOTE_ORGANIZATION_FIXED`,
  `RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE` in `CT/errors.ts` with the EN and PL messages of contracts/ui.md §6, where the
  existing `RFQ_*` messages live. **Not here**, because each needs its implementation to compile or to pass: the
  fields added to quote replies (T011), the history kinds and `relatedQuote` (T012, T013),
  `OrderQuoteSourcePort.lockForSupersession` (T026). (FR-030, FR-041, FR-045)
- [x] T005 [Q] Make everything that must list each status or trigger compile and pass, EN and PL.
  *Status*: `QR/src/backend/entities/quote-request.entity.ts`; `QR/src/admin/lib/labels.ts` with
  `packages/modules/_i18n/i18n/{en,pl}.json` (`rfq.status.superseded`); the local `RfqStatus` unions and badge
  variants in `QR/src/admin/pages/{RfqList,RfqDetail}.tsx` (the list assigns the published values to its own
  union); `packages/modules/customers/src/admin/lib/labels.ts` with its bundles; `links.quote.status.superseded`
  in `packages/modules/crm/i18n/{en,pl}.json`. *Trigger*, both `Record`s over the built-ins in
  `packages/modules/crm/src/backend/domain/`: `quote-trigger-sentences.ts` and `quote-led-seed.ts` (mapped to the
  `superseded` stage), with `quoteLed.trigger.superseded.{label,reason}` in the CRM bundles. Change first the tests
  that count seven: `quote-led-seed.test.ts` and [PG] `IT/crm/quote-led-seed.test.ts`. The trigger is listed and
  seeded here; nothing fires it before T034. (FR-030, FR-033, FR-041, FR-045, FR-050)

**Verification**: `pnpm --filter @endora-commerce/contracts exec vitest run --maxWorkers=2 src/quote-requests.test.ts src/orders.test.ts src/crm.test.ts src/admin-contributions.test.ts src/admin-contributions.placement.test.ts`;
`VQ src/admin/lib/labels.test.ts`;
`pnpm --filter @endora-commerce/mod-crm exec vitest run --maxWorkers=2 src/backend/domain src/backend/services/quote-trigger-registry.test.ts src/admin/index.test.ts`;
`VB test/integration/crm/quote-led-seed.test.ts test/contract/crm/quote-trigger-mappings.contract.test.ts`; `pnpm -r run typecheck`.

## Phase 2 — Schema and backfill

- [x] T006 [Q] [PG] Failing test `IT/quote_requests/base-quote-chain-migration.test.ts`: the three columns,
  the index and every check of data-model §1–3; the backfill on: a valid resubmit, a deleted source, a source
  in another Organization, a source equal to the quote, a missing payload, a payload that is not an object,
  a malformed uuid, two events for one quote. It also asserts `version` and `updated_at` are unchanged, a
  second run of the backfill changes nothing, and `down()` refuses while a *Superseded* row or event exists.
  **Widened checks**: both are `convalidated = false` after `up()`, accept the new value and still refuse an unknown one.
  **Rows written meanwhile**: run the statements of `up()` one by one on one connection; after the search, a second
  connection commits a resubmit, and another resubmit is open, and commits while the `alter` waits for it
  (`pg_locks`). Both end up linked. **Busy table**: a held lock fails `up()` after the timeout, nothing is
  changed, and a retry passes. (FR-024, FR-050)
- [x] T007 [Q] Scaffold with `migration:new` (data-model §4), write `up()` in its six steps and `down()`, list it in
  `QR/src/migrations/index.ts`, map the columns in the entity and the event type in its entity, run
  `composer:generate` and commit what it writes. The two widened checks are re-added `not valid`; the update reads the
  temporary table, never `quote_request_events`; the second pass follows the last `alter`. The doc comment says what a
  lock timeout means and that the checks stay `not valid`. (FR-003, FR-024, FR-050)
- [x] T008 [Q] [PG] Extend `IT/quote_requests/organization-merge-participant.test.ts`: the link and the
  choice survive a merge and both quotes move together. (Edge case: merged Organizations)

**Verification**: `VB test/integration/quote_requests/base-quote-chain-migration.test.ts test/integration/quote_requests/organization-merge-participant.test.ts test/unit/db/migrations-registry.test.ts`.

## Phase 3 — Reading the chain

- [x] T009 [Q] Failing unit tests `QR/src/backend/services/base-quote-chain.test.ts`: for each row of
  contracts/customer-api.md §4 and each reader, what the service returns; newest first; batch reads, so
  ten derived quotes cost the same number of queries as one. Readers include a head-office contact of a branch's quote
  with roll-up, who sees the links of every quote they can open, the same contact after losing roll-up, and an account
  limited to its own quotes. An unshared quote is absent for all of them. (FR-011, FR-012, FR-014, FR-020 – FR-023)
- [x] T010 [Q] Implement `base-quote-chain.ts` over batch forms of `findVisibleForAdmin` and
  `findVisibleForCustomer`, the latter in the detail page's variant (`contactAcrossSubtree: true`) with
  `sharedWithCustomer`. Single and batch share one predicate. It holds no visibility rule of its own. (FR-014,
  FR-020, FR-023)
- [x] T011 [Q] In `rfq-service.ts`, replace `serializeFull`'s `includeFullActorIdentity` with the reader; fill the
  fields of admin-api §5 and customer-api §1, declared in `CT/quote-requests.ts` in this task. Cover
  `answeredInWrite`, which runs inside a Command. For an administrator who may not read the other quote,
  `baseQuoteOnShare` is `null` and the four id keys of admin-api §5 are dropped from `events[].payload`. Extend
  `CTT/quote_requests/quote-request-response-schema.contract.test.ts` [PG]. (FR-011, FR-012, FR-014, FR-021, FR-022,
  FR-041)
- [x] T012 [Q] Admin history, tests first in `history-projection.test.ts`, and in `CT/quote-requests.test.ts`, which
  counts the kinds: kinds `derived_quote_created` (projected) and `superseded`, `relatedQuote` on the creation and
  re-submission entries, projected entries merged in time order inside the existing window, no entry for an
  unreadable quote. An administrator out of reach gets the other quote's id, number and status from no history entry
  and no event payload. Sentences EN and PL in `QR/i18n/`; `history-bundle-coverage.test.ts` and
  `AT/quote_requests/RfqDetail.history.test.tsx`, which walk every kind, pass. (FR-013, FR-014, FR-045, FR-058)
- [x] T013 [Q] Customer history, tests first in `customer-projection.test.ts`: `sourceRfqId` and `newRfqId` are
  dropped from the payload unless the reader may open the quote they name, `baseRfqId` and `supersededByRfqId` never
  enter it; the projected entry and its date; the first visible entry of B names A; the projected entry is left out
  when A's closure names the same B. Include A shared **after** B. "May open" is T010's rule: cover a head-office
  contact, who keeps the ids and links, and an own-quotes-only contact, who gets none. (FR-021 – FR-023, FR-058)
- [x] T014 [Q] [PG] Leak tests, two files, rows inserted directly:
  `IT/quote_requests/base-quote-customer-visibility.test.ts` and
  `IT/quote_requests/base-quote-admin-visibility.test.ts`, over every reply listed in
  contracts/customer-api.md §5. Compare raw bodies. **Positive control**: the same search, on the same fixture with
  B shared and readable, must find B's id and number in A's detail and history; for the replies that never name a
  related quote, it must find A's own number. A search that finds nothing there fails the test.
  The administrator file also covers the audit log (research R-04): without `audit_log:read` it is refused, and the states
  of both quotes hold ids and codes, never the other quote's number. These rows prove the readers; T017 and T032 prove
  the writes. The quote PDF has no customer route, so its download is in the administrator file; it draws text in
  glyphs, so it is compared with the base's PDF without the link (creation date and file id normalised), and renaming
  the base is its control. **Left to T032**, since each needs a share or a choice change, which block A does not
  have: the share refusals of the administrator's surface, and the audit states of the choice change and the
  closure. (SC-003, SC-004, FR-014, FR-020, FR-023)

**Verification**: `VQ src/backend/services/base-quote-chain.test.ts src/backend/services/customer-projection.test.ts src/backend/services/history/history-projection.test.ts src/backend/history-bundle-coverage.test.ts`;
`VB test/integration/quote_requests/base-quote-customer-visibility.test.ts test/integration/quote_requests/base-quote-admin-visibility.test.ts test/integration/quote_requests/history.test.ts test/contract/quote_requests/quote-request-response-schema.contract.test.ts`;
`VA test/modules/quote_requests/RfqDetail.history.test.tsx`; the contracts command of phase 1.

## Phase 4 — Deriving

- [x] T015 [Q] [PG] Failing contract test `CTT/quote_requests/derivation-draft.test.ts`: every copied field; no
  proposed price anywhere in the body; ineligible contact, payer and channel become `null`; deleted and
  hidden products in `leftOutLines`, archived ones kept; a separator whose lines were left out; each
  status of A, shared or not; unknown and out-of-reach ids give identical 404 bodies; 403 without
  `rfqs:handle`; nothing written. (FR-001, FR-002, FR-004, FR-008, FR-010, FR-043)
- [x] T016 [Q] Implement `services/derivation-draft.ts`, `services/base-quote-choice.ts` (with a unit test for
  `defaultBaseQuoteOnShare`) and the route in `routes.admin.ts`. (FR-001, FR-004, FR-010, FR-052)
- [x] T017 [Q] [PG] Failing test `IT/quote_requests/derive-quote.test.ts`: link, choice and creation in one
  write; default choice when absent, `null` for a closed base; `baseLineId` copies variant, label and packaging, and
  no discount; a `baseLineId` of another quote, of another product, or used twice is refused
  alike; another Organization refused; out-of-reach base is 404; currency rule of R-08; assignee is the
  caller; default validity; reference price captured, agreed price equal to A's;
  **A's whole footprint** (contracts/customer-api.md §5) identical before and after the real create route, through
  one helper that T032 reuses; event carries the base; two derivations at once both succeed; also through
  `quoteRequestCommandPort.create`. (FR-003 – FR-009, FR-020, FR-042, SC-001, SC-003)
- [x] T018 [Q] Implement in `quote-request-admin-commands.ts`: `for share` on A, the checks, the copy through
  `line-carry-over.ts`, `resolveReferencePrices`, the event field, the audit ids, also added to
  `QUOTE_REQUEST_AUDIT_KEYS`. Extend `quote-request-audit-sentinels.test.ts`. (FR-003 – FR-006, FR-009, FR-040,
  FR-042)
- [x] T019 [Q] [PG] *Submit again* writes the link and nothing else new. In the Command, not in the service that
  reads the source before it: take the same `for share` lock on A as T018 and read its Organization under it. The
  link is written only when that is the new request's Organization (research R-08). Extend
  `IT/quote_requests/resubmit-event.test.ts`: link set, choice `null`, links visible to both sides at once, source
  unchanged, notifications unchanged; a resubmit overlapping a branch change of A, forced as in T031, in both orders:
  either the branch change is refused, or the request is created without a link. A head-office contact on a
  branch's quote still gets `404`: `IT/quote_requests/head-office-contact.test.ts` passes unchanged. The forced race
  is in `IT/quote_requests/base-quote-branch-races.test.ts`, beside T020's. (FR-009, FR-024)
- [x] T020 [Q] Branch guard in `party-commands.ts`, tests first in `party-commands.test.ts` and
  `IT/quote_requests/change-parties.test.ts` [PG]: refused on a quote with a base and on a quote with derived quotes,
  whatever their status, both sides of a *Submit again* pair included; contact and payer changes pass; a quote the
  caller cannot see gives the `404` of an unknown id, never the refusal. Base and derived quotes are read **after**
  `lockUnchangedRow`, in a new statement: creating B holds `for share` on A, so the guard then sees B. A derivation
  racing a branch change, forced as in T031, in both orders, leaves both quotes in one Organization
  (`IT/quote_requests/base-quote-branch-races.test.ts`). (FR-009)

**Verification**: `VB test/contract/quote_requests/derivation-draft.test.ts test/integration/quote_requests/derive-quote.test.ts test/integration/quote_requests/resubmit-event.test.ts test/integration/quote_requests/base-quote-branch-races.test.ts test/integration/quote_requests/head-office-contact.test.ts test/integration/quote_requests/change-parties.test.ts test/contract/quote_requests/quote-request-command-port.test.ts`;
`VQ src/backend/commands/party-commands.test.ts src/backend/services/quote-request-audit-sentinels.test.ts src/backend/services/base-quote-choice.test.ts`.

## Checkpoint A — review

Code, security (visibility, `baseLineId`) and database (migration) review the block. Phase verifications are
re-run. Findings are closed before phase 5.

---

# Block B — refusals, orders, closing, CRM and Projects

## Phase 5 — A *Superseded* quote refuses

- [x] T021 [Q] [PG] Failing test `IT/quote_requests/superseded-refusals.test.ts`, one case per verb of FR-054:
  accept, reject, customer edit, modify, share, approve, cancel, change parties, send PDF, customer and
  representative basket give `409 RFQ_SUPERSEDED` and change nothing. For **every** one of them, a caller who may
  not see the quote gets the `404` of an unknown id, byte for byte. Reading, PDF download, assignment, derivation
  and *Submit again* work. The expiry sweep leaves it. (FR-014, FR-023, FR-054, FR-057, SC-008)
- [x] T022 [Q] Implement `assertNotSuperseded` and call it in each path **after** the visibility check and before any
  status or version check, on the row as locked; `assertApprovedForBasket` and the PDF send included.
  (FR-014, FR-023, FR-054)
- [x] T023 [Q] Status name everywhere a server writes it, tests first beside each: `admin-search-provider.ts`,
  `quote-request-status-name.ts`, `document/texts.ts` (`document/data-builder.test.ts`: *Superseded* / *Zastąpione*
  on the PDF). The list filter and saved views accept it: extend `CTT/quote_requests/admin-list-paging.test.ts` and
  `list-views.test.ts` [PG]. Open counts exclude it: extend `quote-request-read-port.test.ts` and
  `CTT/organizations/sales-reps.test.ts` [PG]. (FR-050)
- [x] T024 [Q] `order-completion-reactor.ts`, test first: takes the row lock; leaves a *Superseded* quote alone and
  logs the quote and the order. (FR-056, FR-057)

**Verification**: `VB test/integration/quote_requests/superseded-refusals.test.ts test/contract/quote_requests/pdf-send.test.ts test/integration/quote_requests/admin-prepare-customer-basket.test.ts test/integration/quote_requests/expiry-sweep.test.ts test/contract/quote_requests/admin-list-paging.test.ts test/contract/quote_requests/list-views.test.ts test/contract/organizations/sales-reps.test.ts`;
`VQ src/backend/services/order-completion-reactor.test.ts src/backend/admin-search-provider.test.ts src/backend/services/quote-request-status-name.test.ts src/backend/document src/backend/services/quote-request-read-port.test.ts`.

## Phase 6 — Orders: one lock for placing and closing

- [x] T025 [Q] [PG] Failing test `IT/orders/quote-supersession-lock.test.ts`: `lockForSupersession` holds placement
  until the caller's transaction ends; reports an order that names the quote; throws outside a transaction; a basket
  relying on two quotes locks both in id order; two baskets with **crossed** mark and line quotes (mark X with a
  line of Y, mark Y with a line of X) placed together, forced as in T031, do not deadlock; a basket whose **line**
  relies on a superseded quote is refused although its cart mark names another. (FR-056, SC-007, SC-008)
- [x] T026 [Q] Declare `OrderQuoteSourcePort.lockForSupersession` in `CT/orders.ts` and implement it in
  `orders/src/backend/index.ts` and `order-service.ts` in the same task, with every typed stub of the port in
  `packages/modules/carts` and `backend/test`; one lock helper shared with placement. Placement
  calls it **once**, before `#vouchedQuoteRequestSource`, with the distinct, sorted set of the cart's mark and
  `quotesReliedOn`; the lock inside `#vouchedQuoteRequestSource` is removed and its comment on lock order rewritten.
  An ordinary basket still takes none. (FR-054, FR-056)
- [x] T027 [Q] `domain/quote-commitment.ts`, test first: *Superseded* answers `superseded`, in placement and
  preview. (FR-054)

**Verification**: `VB test/integration/orders/quote-supersession-lock.test.ts`; the existing quote placement
tests, found with `egrep -rl "QUOTE_VALIDITY_ENDED|sourceQuoteRequestId" backend/test/{contract,integration}/orders`;
`pnpm --filter @endora-commerce/mod-orders exec vitest run --maxWorkers=2 src/backend/domain`; `pnpm -r run typecheck`.

## Phase 7 — Sharing B closes A

- [x] T028 [Q] [PG] Failing test `IT/quote_requests/supersede-on-share.test.ts`: each open status of A closes,
  a revision awaiting the customer and a passed validity date included; each closed status only links; *keep
  open* leaves A alone; an unshared A closes unseen; discarding B leaves A; B then C both set to close; a
  refused share and a share vetoed by a hook change nothing; accepted A refused, then accepted when
  confirmed; an order naming an `Approved` A counts as completed; no extra notification; event emitted once,
  after commit, and not offered to webhooks; works with CRM off.
  **Out of reach**: with A moved by SQL to another Organization, for a B created through
  `quoteRequestCommandPort.create` and for a backfilled link, the share succeeds with the link, A is unchanged
  although it is `Approved`, and reply, error and history never hold A's status, number or id. In one Organization,
  both kinds of B close A. **Final**: neither audit entry offers an undo, and cancelling, rejecting or expiring B
  leaves A *Superseded*. (FR-014, FR-051, FR-055 – FR-059, SC-006)
- [x] T029 [Q] Implement `commands/supersede-command.ts` and extend `share-command.ts` in the lock order of
  research R-06. When the choice read under the row lock is *close* and the orders lock was not taken in step 2,
  refuse `409 VERSION_CONFLICT` and change nothing. Before A's status is read, require under the row locks that
  A and B share an Organization and that the administrator can see A; otherwise share B with the link only and log a
  warning. Neither Command declares revert records. Add the `acknowledgedDependencies` entry for
  `orderQuoteSourcePort` to `QR/src/manifest.ts`; run `manifests:generate` and `composer:generate`. Audit entry for
  A, and its case in `quote-request-audit-sentinels.test.ts`. (FR-051, FR-053, FR-055 – FR-059, FR-040)
- [x] T030 [Q] [PG] `quote_request.set_base_quote_choice` and its route, tests first in
  `CTT/quote_requests/base-quote-choice.contract.test.ts`: every refusal of admin-api §3, the base out of reach
  included; no revision, no history
  entry, audited, with its case in `quote-request-audit-sentinels.test.ts`. (FR-053, FR-040)
- [x] T031 [Q] [PG] Race tests `IT/quote_requests/supersede-races.test.ts`.
  **Forcing the overlap.** Starting two calls together proves nothing. Either a third transaction holds the
  contended lock, both calls are started, the test waits until `pg_locks` shows both waiting, then releases it; or
  a `beforeCommit` hook on `quote_request.share` holds the share open while the other call runs, until `pg_locks`
  shows it waiting. The test fails if the wait is never seen. The expiry sweep skips locked rows, so it is run to
  its end while the share is held, and must leave A alone.
  **Cases**, each in both orders: share against accept, reject, modify, cancel, expiry sweep, order placement, a
  late completion reactor, another draft's share, and a chain B→A with A→Z.
  **Setup for placement and the reactor**: A is `Approved` with a basket converted from it, and the share confirms
  `Approved`; otherwise the share is refused for FR-055 and the test passes without a race. Assert first that this
  share alone supersedes A. For the accept case A awaits the customer and the share confirms that earlier status.
  **Choice flip**: B starts at *keep open*; a test transaction holds B's row and writes *close* in it; the share
  starts, reads *keep open* and waits on that row; the test commits. Expect `VERSION_CONFLICT`, B unshared, A
  unchanged; a second share then closes A.
  **Proof.** For each case remove the lock or the ordering it names, see the test fail, put it back, and list the
  case and the failure in the pull request. A case that still passes is rewritten.
  Assert the end state and no deadlock error. (FR-053, FR-056, SC-007)
- [x] T032 [Q] [PG] Leak tests through the real writes, in the two files of T014. With the footprint helper of T017,
  compare A before and after each of: create through the route, a choice change, a share refused by a check, one
  refused with `RFQ_BASE_QUOTE_ACCEPTED`, and one vetoed by a hook. Nothing of A differs, and no row or outbox entry
  about A exists that did not before. Then real shares and closures: a closed A whose B is unreadable, and the share
  refusal's body. (SC-003, SC-004, FR-007, FR-020, FR-058)

**Verification**: `VB test/integration/quote_requests/supersede-on-share.test.ts test/integration/quote_requests/supersede-races.test.ts test/contract/quote_requests/base-quote-choice.contract.test.ts test/integration/quote_requests/base-quote-customer-visibility.test.ts test/integration/quote_requests/base-quote-admin-visibility.test.ts test/integration/quote_requests/share.test.ts test/integration/quote_requests/share-hook-veto.test.ts`;
`VQ src/backend/commands/share-command.test.ts src/backend/services/quote-request-audit-sentinels.test.ts`;
`VB test/unit/db/module-graph.test.ts`; `pnpm --filter backend run check:port-dependencies`.

## Phase 8 — CRM and Projects

- [x] T033 [Q] Failing tests: `quote-triggers.test.ts` (event kind; what a *Superseded* record owes, with and
  without `approvedAt`) and [PG]
  `IT/crm/quote-superseded-trigger.test.ts`: A moves to the mapped stage and is not lost; B has its own
  opportunity; nothing moves when unmapped, kept open, already closed or won; a dropped event is caught up
  by the sweep, once; first switch-on maps it, an older installation keeps it unmapped; value not counted
  unless selected; CRM off and mode off. (FR-030 – FR-034, SC-005)
- [x] T034 [Q] Implement in `packages/modules/crm/src/backend/{index.ts,domain/quote-triggers.ts}`: the event kind,
  the subscription with the value recalculation, and the catch-up. Sentences, labels and the seed are T005's.
  Correct the comments that count seven triggers or six statuses. (FR-030 – FR-034)
- [x] T035 [Q] Failing tests: `quote-request-origin-link-service.test.ts` and [PG]
  `IT/projects/quote-request-base-project.test.ts`: B joins A's Project as the creating administrator; an
  explicit Project origin wins; each 207 refusal leaves B created and logs one warning; A without a
  Project, Projects off and a redelivery do nothing more. (FR-004)
- [x] T036 [Q] Implement in `quote-request-origin-link-service.ts` and its subscription, which today drops
  events without a Project origin. (FR-004, FR-042)

**Verification**: `pnpm --filter @endora-commerce/mod-crm exec vitest run --maxWorkers=2 src/backend/domain`;
`pnpm --filter @endora-commerce/mod-projects exec vitest run --maxWorkers=2 src/backend/services/quote-request-origin-link-service.test.ts`;
`VB test/integration/crm/quote-superseded-trigger.test.ts test/integration/crm/quote-led-seed.test.ts test/integration/crm/quote-led-triggers.test.ts test/contract/crm/quote-trigger-mappings.contract.test.ts test/integration/projects/quote-request-base-project.test.ts test/integration/projects/quote-request-origin.test.ts`.

## Checkpoint B — review

Code, QA, security and database (lock order, placement) review the block; the race tests are run by the
reviewer, not read. Findings are closed before phase 9.

---

# Block C — admin, storefront, release

**[contracts/ui.md](./contracts/ui.md) is the source for layout, states, keys and text (EN, PL)** in phases 9 to 11.
The tasks say what to build and prove, not how it reads.

## Phase 9 — The create screen

- [x] T037 [A] Check whether 208 phases H1–H3 have landed on `origin/master`. If so, use their line components and
  drop what they cover from T039. Record it in research R-13.
- [x] T038 [A] Failing tests `AT/quote_requests/RfqCreatePage.base-quote.test.tsx`: opened with `?baseQuoteId=`, the
  screen shows every prefilled field and names A as a link; left-out lines are named; dropped contact, payer and
  channel ask for a choice; the branch is locked with the reason; changing the channel to another currency clears
  the copied prices and says so; replacing a line's product drops its `baseLineId` (no control for it yet: the create
  screen gains product replacement with 208 H3, so this case is not testable before then); leaving writes nothing; an
  unknown base shows "not found". States of ui.md §2: while the base loads and after a failed load Save is disabled,
  and Retry loads it. An axe check of the screen with the base, and the whole form reachable by keyboard. (FR-002,
  FR-004, FR-009, FR-010)
- [x] T039 [A] Implement in `RfqCreatePage.tsx`, by ui.md §1: the prefill; variant and packaging read-only; note and
  description; separators as removable heading rows; copied prices protected from the price
  prefill. EN and PL in `QR/i18n/`. (FR-002, FR-004, FR-009, FR-010, FR-045)
- [x] T040 [A] `BaseQuoteChoice.tsx`, the save body, and the confirmation of *Create and share*, tests first in the
  same file: choice shown only when the reply offers one, its default preselected. The confirmation names A and its
  outcome, one test each: closes, stays open, already closed. A refused share opens B's screen with the reason, as today,
  acceptance in the meantime included. The radio group is walked with the arrow keys, its hints are tied to their
  options, and an axe check covers it and the confirmation. (FR-052, FR-053, FR-055)

**Verification**: `VA test/modules/quote_requests/RfqCreatePage.base-quote.test.tsx test/modules/quote_requests/RfqCreatePage.share.test.tsx test/modules/quote_requests/RfqCreatePage.groups.test.tsx test/modules/quote_requests/RfqCreatePage.parties.test.tsx test/modules/quote_requests/RfqCreatePage.sales-channel.test.tsx`.

## Phase 10 — The quote screen and the list

- [x] T041 [A] Failing tests `AT/quote_requests/RfqDetail.base-quote.test.tsx`: the action is the **first item of
  More** in every status, an unshared draft and *Superseded* included, with `document_templates` present and absent;
  base and derived links with numbers and statuses; the out-of-reach sentence without a number, a count or a choice,
  and the share confirmation then naming no outcome; the choice editable on a draft only. The share confirmation
  sends the status it showed and states the outcome for A, one test each: closes, stays open, already closed. After
  `RFQ_BASE_QUOTE_ACCEPTED` the screen reads again and asks again. After `VERSION_CONFLICT`, on the choice and on
  the share, it reads again, shows the stored choice and moves focus to the message. *Superseded* offers no
  transition. An axe check of the panel, the choice and the open menu; menu, choice and confirmation work by
  keyboard, and focus returns to the trigger. (FR-001, FR-011, FR-012, FR-014, FR-053 – FR-055)
- [x] T042 [A] Implement `BaseQuotePanel.tsx` and the menu action in `RfqDetail.tsx`, by ui.md §1: first in More, in
  every status, outside the `pdfPresent` and `isTerminal` conditions, with separators that never lead or double.
  *Superseded* joins `TERMINAL`, `STATUS_VARIANT` and the label map, and not `VALIDITY_MATTERS_ON`. (FR-001, FR-011,
  FR-012, FR-014, FR-050)
- [x] T043 [A] Share confirmation in `share-confirm.ts`, used by *Share* and by *Create and share*: one function
  gives the sentence for closes, stays open, already closed, or none when A is out of reach. Choice editor with its
  conflict handling, and history entries with full numbers as links in `RfqHistory.tsx`. Text from ui.md §6. Extend
  `RfqDetail.history.test.tsx` and `RfqDetail.share.test.tsx`. (FR-013, FR-045, FR-053, FR-058)
- [x] T044 [A] `RfqList.tsx`: the status in the badge, the filter and saved views.
  `QuoteRequestProjectPanel.tsx`: with the new zone prop, B's missing Project is said when the reader may see
  A's, and nothing is said otherwise. Tests in `rfq-status-labels.test.tsx` and
  `AT/projects/QuoteRequestProjectPanel.base-quote.test.tsx`. (FR-004, FR-050)

**Verification**: `VA test/modules/quote_requests/RfqDetail.base-quote.test.tsx test/modules/quote_requests/RfqDetail.history.test.tsx test/modules/quote_requests/RfqDetail.share.test.tsx test/modules/quote_requests/RfqDetail.header-actions.test.tsx test/modules/quote_requests/rfq-status-labels.test.tsx test/modules/projects/QuoteRequestProjectPanel.base-quote.test.tsx`;
200 % zoom and 320 px by hand on both screens.

## Phase 11 — The customer's account

- [x] T045 [S] Failing tests `ST/rfq/rfq-base-quote.test.tsx`, and extend `ST/rfq/rfq-detail-actions.test.tsx`,
  `ST/checkout/checkout-quote-validity.test.tsx`, `ST/account/i18n/quote-requests.test.tsx`: *Based on* and *Newer
  quote* links; nothing rendered when the API sends nothing; history entries with links; *Superseded* badge with its
  tone in list and detail. The "replaced by a newer quote" notice shows on **every** *Superseded* quote, with a link
  and without one. Only *Submit again* is offered; for a viewer of another Organization it is disabled, and the
  existing note says why. Accessibility of the new section and the notice as ui.md §3 says: roles, link names,
  reading order. (FR-021 – FR-023, FR-025, FR-050, FR-054)
- [x] T046 [S] Implement in `lib/api/rfq.ts`, `lib/account/labels.tsx`, both pages under
  `app/(account)/quote-requests/`, a new `components/rfq/RfqRelatedQuotes.tsx`, and `lib/i18n/messages/account.ts`
  (EN, PL), by ui.md §1 and §6: the links, the notice for every *Superseded* quote, and the status in the `tone` map
  of both pages. Server-rendered; colours through semantic tokens only. (FR-021, FR-022, FR-045, FR-050)
- [x] T047 [S] The refusal, and *Superseded* in `outsideOrgActionStatus`, in `components/rfq/RfqDetailActions.tsx`;
  the refusal in `lib/quote-requests/{validity,quote-request-errors}.ts`, `lib/api/orders.ts` and
  `components/checkout/QuoteValidityNotice.tsx`. (FR-054, SC-008)

**Verification**: `VS test/rfq/rfq-base-quote.test.tsx test/rfq/rfq-detail-actions.test.tsx test/rfq/rfq-detail-page.test.tsx test/checkout/checkout-quote-validity.test.tsx test/account/i18n/quote-requests.test.tsx test/theme`.

## Phase 12 — Off state, documents, release

- [x] T048 [Q] [PG] Off states: extend `IT/quote_requests/off-state.test.ts` (both new routes, the event, the
  fields; links and statuses kept and back after switching on), `IT/crm/quote-led-off-state.test.ts`,
  `IT/projects/off-state.test.ts`, and the admin and storefront tests above with the module absent. (FR-034, FR-046,
  SC-006)
- [x] T049 [Q] Documentation: `QR/docs/quote_requests.md` and `packages/modules/{crm,projects,orders}/docs/`, with the
  Polish pages under `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/` and their pins
  (`docs:translations:pin`). Say that an installation that already switched quote-led mode on must map
  the trigger by hand (FR-033), and that a share refused by an API client needs `confirmedBaseQuoteStatus`.
  (FR-033, FR-041)
- [x] T050 [Q] One changeset per meaning for contracts, quote requests, orders, CRM, projects and customers;
  a section in the upgrade notes of the release this ships in, EN and PL: the new status and what a reader does
  with it; the migration: stop every API and worker process of the previous release first, and after a lock
  timeout run it again; the ids now withheld from a reader who may not open that quote; the trigger to map. Then
  `pnpm --filter backend run check:release-intent -- --since origin/master`. (FR-041)
- [x] T051 [Q] Final pass: typecheck, lint, `check:naming`, `check:language`, `composer:generate` and
  `manifests:generate` leave no diff; each user story's *Independent Test* is run by hand in English and Polish
  on a fresh instance, User Story 5 with CRM off. (SC-001, SC-002, SC-005, SC-006)

**Verification**: `VB test/integration/quote_requests/off-state.test.ts test/integration/crm/quote-led-off-state.test.ts test/integration/projects/off-state.test.ts`;
the commands of T050 and T051 exit 0.

## Checkpoint C — review

Code, QA, security and UI review; then the product owner accepts against the table below. Merge only when
T002's gate is open.

---

## Dependencies

1 → 2 → 3 → 4 → A → 5 → 6 → 7 → 8 → B → 9 → 10 → 12 → C; 11 needs B only.
Phase 7 needs 5 (the guard) and 6 (the lock). No owner question is open; the tag of T002 is needed before merge.

**Smallest useful increment**: phases 1–7, 9 and 10 are User Stories 1, 2 and 5 for the representative.
Do not ship it without phase 11: a customer would meet a status the storefront cannot name.

## Coverage

| Requirement | Tasks | | Requirement | Tasks |
| --- | --- | --- | --- | --- |
| FR-001 | T015, T016, T041, T042 | | FR-040 | T018, T029, T030 |
| FR-002 | T015, T038, T039 | | FR-041 | T002–T005, T011, T049, T050 |
| FR-003 | T007, T017, T018 | | FR-042 | T003, T017, T018, T036 |
| FR-004 | T015–T018, T035, T036, T038, T039, T044 | | FR-043 | T015 |
| FR-005 | T017, T018 | | FR-044 | no code; plan, Principle XVI |
| FR-006 | T017, T018 | | FR-045 | T004, T005, T012, T039, T043, T046 |
| FR-007 | T017, T032 | | FR-046 | T048 |
| FR-008 | T015, T017 | | FR-047 | review at each checkpoint |
| FR-009 | T017–T020, T038, T039 | | FR-050 | T003, T005–T007, T023, T042, T044–T046 |
| FR-010 | T015, T016, T038, T039 | | FR-051 | T028, T029 |
| FR-011 | T009, T011, T041, T042 | | FR-052 | T016, T040 |
| FR-012 | T009, T011, T041, T042 | | FR-053 | T029–T031, T040, T041, T043 |
| FR-013 | T012, T043 | | FR-054 | T021, T022, T026, T027, T041, T045, T047 |
| FR-014 | T009–T012, T014, T021, T022, T028, T041, T042 | | FR-055 | T028, T029, T040, T041 |
| FR-020 | T009, T010, T014, T017, T032 | | FR-056 | T024–T026, T028, T029, T031 |
| FR-021 | T009, T011, T013, T045, T046 | | FR-057 | T021, T024, T028, T029 |
| FR-022 | T009, T011, T013, T045, T046 | | FR-058 | T012, T013, T028, T029, T032, T043 |
| FR-023 | T009, T010, T013, T014, T021, T022, T045 | | FR-059 | T028, T029 |
| FR-024 | T006, T007, T019 | | SC-001 | T017, T051 |
| FR-025 | T045 | | SC-002 | T051 |
| FR-030 | T003–T005, T033, T034 | | SC-003 | T014, T017, T032 |
| FR-031 | T033, T034 | | SC-004 | T014, T032 |
| FR-032 | T033, T034 | | SC-005 | T033, T051 |
| FR-033 | T005, T033, T034, T049 | | SC-006 | T028, T048, T051 |
| FR-034 | T033, T034, T048 | | SC-007 | T025, T031 |
| | | | SC-008 | T021, T025, T047 |
