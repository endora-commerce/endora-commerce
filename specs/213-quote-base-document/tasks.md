# Tasks: New quote based on an existing one, and the base-document chain

**Input**: `specs/213-quote-base-document/`: [spec.md](./spec.md), [plan.md](./plan.md),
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

- [ ] T001 [Q] Re-check drift: `git fetch`, then look for changes on `origin/master` since `eecfc594df` in
  the files of plan.md *Source Code*; check that spec id 213 is still free. Note differences in
  research.md. Re-run the status search of R-02 and add any new reader to its table.
- [ ] T002 [Q] **Gate, owner answer Q-A.** For option A: a separate pull request marks `QuoteRequestStatus`
  and `RfqStatus` in `CT/quote-requests.ts` with the `@extensible` text of research R-01 (wording approved
  by the owner, frozen once released), plus a changeset.
  This feature may be built now and **must not merge** before the tag that carries the marker. For option B:
  add the D-number, the upgrade-note section (EN, PL) and one ledger entry per reported port method to
  `backend/scripts/ledgers/contract-surface-breaks.ts`. (FR-041)
- [ ] T003 [Q] Failing tests in `CT/quote-requests.test.ts`, `CT/orders.test.ts`, `CT/crm.test.ts`:
  `Superseded` parses and is not in `OPEN_QUOTE_REQUEST_STATUSES`; the create, share, choice, derivation
  draft and related-quote shapes of contracts/admin-api.md, with a choice but no base refused and unknown
  keys refused where strict; `superseded` in `BUILT_IN_QUOTE_TRIGGERS` and
  `QUOTE_REQUEST_STATUS_VALUES`; `rfq.created_by_admin.v1` with and without a base. (FR-030, FR-041, FR-042, FR-050)
- [ ] T004 [Q] Implement them: `CT/quote-requests.ts`, `CT/crm.ts`, `CT/orders.ts`
  (`quoteCommitmentRefusalSchema`, `OrderQuoteSourcePort.lockForSupersession`),
  `CT/admin-contributions.ts` (`QuoteRequestDetailZoneProps.baseQuoteRequestId?`), and the error codes
  `RFQ_SUPERSEDED`, `RFQ_BASE_QUOTE_ACCEPTED`, `RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH`,
  `RFQ_BASE_QUOTE_ORGANIZATION_FIXED`, `RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE` in `CT/errors.ts` with EN and PL
  messages where the existing `RFQ_*` messages live. (FR-030, FR-041, FR-045)
- [ ] T005 [Q] Make every exhaustive status map compile, label included, EN and PL:
  `QR/src/backend/entities/quote-request.entity.ts`, `QR/src/admin/lib/labels.ts` with
  `packages/modules/_i18n/i18n/{en,pl}.json` (`rfq.status.superseded`),
  `packages/modules/customers/src/admin/lib/labels.ts` with its bundles, `links.quote.status.superseded`
  in `packages/modules/crm/i18n/{en,pl}.json`. Extend `QR/src/admin/lib/labels.test.ts`. (FR-041, FR-045, FR-050)

**Verification**: `pnpm --filter @endora-commerce/contracts exec vitest run --maxWorkers=2 src/quote-requests.test.ts src/orders.test.ts src/crm.test.ts`;
`VQ src/admin/lib/labels.test.ts`; `pnpm -r run typecheck`.

## Phase 2 — Schema and backfill

- [ ] T006 [Q] [PG] Failing test `IT/quote_requests/base-quote-chain-migration.test.ts`: the three columns,
  the index and every check of data-model §1–3; the backfill on: a valid resubmit, a deleted source, a source
  in another Organization, a source equal to the quote, a missing payload, a payload that is not an object,
  a malformed uuid, two events for one quote. It also asserts `version` and `updated_at` are unchanged, a
  second run changes nothing, and `down()` refuses while a *Superseded* row or event exists. (FR-024, FR-050)
- [ ] T007 [Q] Scaffold with `migration:new` (data-model §4), write `up()` and `down()`, list it in
  `QR/src/migrations/index.ts`, map the columns in the entity and the event type in its entity, run
  `composer:generate` and commit what it writes. (FR-003, FR-024, FR-050)
- [ ] T008 [Q] [PG] Extend `IT/quote_requests/organization-merge-participant.test.ts`: the link and the
  choice survive a merge and both quotes move together. (Edge case: merged Organizations)

**Verification**: `VB test/integration/quote_requests/base-quote-chain-migration.test.ts test/integration/quote_requests/organization-merge-participant.test.ts test/unit/db/migrations-registry.test.ts`.

## Phase 3 — Reading the chain

- [ ] T009 [Q] Failing unit tests `QR/src/backend/services/base-quote-chain.test.ts`: for each row of
  contracts/customer-api.md §4 and each reader, what the service returns; newest first; batch reads, so
  ten derived quotes cost the same number of queries as one. (FR-011, FR-012, FR-014, FR-020 – FR-023)
- [ ] T010 [Q] Implement `base-quote-chain.ts` over batch forms of `findVisibleForAdmin` and
  `findVisibleForCustomer`. It holds no visibility rule of its own. (FR-014, FR-020, FR-023)
- [ ] T011 [Q] In `rfq-service.ts`, replace `serializeFull`'s `includeFullActorIdentity` with the reader; fill
  the fields of admin-api §5 and customer-api §1. Cover `answeredInWrite`, which runs inside a Command.
  Extend `CTT/quote_requests/quote-request-response-schema.contract.test.ts` [PG]. (FR-011, FR-012, FR-021, FR-022, FR-041)
- [ ] T012 [Q] Admin history, tests first in `history-projection.test.ts`: kinds `derived_quote_created`
  (projected) and `superseded`, `relatedQuote` on the creation and re-submission entries, projected entries
  merged in time order inside the existing window, no entry for an unreadable quote. Sentences EN and PL in
  `QR/i18n/`; `history-bundle-coverage.test.ts` passes. (FR-013, FR-014, FR-045, FR-058)
- [ ] T013 [Q] Customer history, tests first in `customer-projection.test.ts`: `sourceRfqId` and `newRfqId`
  are dropped from the payload unless the reader may open the quote they name, `baseRfqId` and `supersededByRfqId` never enter it; the projected entry and
  its date; the first visible entry of B names A; the projected entry is left out when A's closure names
  the same B. Include A shared **after** B. (FR-021 – FR-023, FR-058)
- [ ] T014 [Q] [PG] Leak tests, two files, rows inserted directly:
  `IT/quote_requests/base-quote-customer-visibility.test.ts` and
  `IT/quote_requests/base-quote-admin-visibility.test.ts`, over every reply listed in
  contracts/customer-api.md §5. Compare raw bodies. (SC-003, SC-004, FR-014, FR-020, FR-023)

**Verification**: `VQ src/backend/services/base-quote-chain.test.ts src/backend/services/customer-projection.test.ts src/backend/services/history/history-projection.test.ts src/backend/history-bundle-coverage.test.ts`;
`VB test/integration/quote_requests/base-quote-customer-visibility.test.ts test/integration/quote_requests/base-quote-admin-visibility.test.ts test/integration/quote_requests/history.test.ts test/contract/quote_requests/quote-request-response-schema.contract.test.ts`.

## Phase 4 — Deriving

- [ ] T015 [Q] [PG] Failing contract test `CTT/quote_requests/derivation-draft.test.ts`: every copied field; no
  proposed price anywhere in the body; ineligible contact, payer and channel become `null`; deleted and
  hidden products in `leftOutLines`, archived ones kept; a separator whose lines were left out; each
  status of A, shared or not; unknown and out-of-reach ids give identical 404 bodies; 403 without
  `rfqs:handle`; nothing written. (FR-001, FR-002, FR-004, FR-008, FR-010, FR-043)
- [ ] T016 [Q] Implement `services/derivation-draft.ts`, `services/base-quote-choice.ts` (with a unit test for
  `defaultBaseQuoteOnShare`) and the route in `routes.admin.ts`. (FR-001, FR-004, FR-010, FR-052)
- [ ] T017 [Q] [PG] Failing test `IT/quote_requests/derive-quote.test.ts`: link, choice and creation in one
  write; default choice when absent, `null` for a closed base; `baseLineId` copies variant, label,
  packaging and discount; a `baseLineId` of another quote, of another product, or used twice is refused
  alike; another Organization refused; out-of-reach base is 404; currency rule of R-08; assignee is the
  caller; default validity; reference price captured (Q-C); A's row identical before and after, version and
  `updated_at` included; event carries the base; two derivations at once both succeed; also through
  `quoteRequestCommandPort.create`. (FR-003 – FR-009, FR-042, SC-001)
- [ ] T018 [Q] Implement in `quote-request-admin-commands.ts`: `for share` on A, the checks, the copy through
  `line-carry-over.ts`, `resolveReferencePrices`, the event field, the audit ids. Extend
  `quote-request-audit-sentinels.test.ts`. (FR-003 – FR-006, FR-009, FR-040, FR-042)
- [ ] T019 [Q] [PG] *Submit again* writes the link and nothing else new. Extend
  `IT/quote_requests/resubmit-event.test.ts`: link set, choice `null`, links visible to both sides at once,
  source unchanged, notifications unchanged. (FR-024)
- [ ] T020 [Q] Branch guard in `party-commands.ts`, tests first in `party-commands.test.ts` and
  `IT/quote_requests/change-parties.test.ts` [PG]: refused on a quote with a base and, by Q-B, on a quote
  with derived quotes; contact and payer changes pass; a derivation racing a branch change leaves both quotes
  in one Organization. (FR-009)

**Verification**: `VB test/contract/quote_requests/derivation-draft.test.ts test/integration/quote_requests/derive-quote.test.ts test/integration/quote_requests/resubmit-event.test.ts test/integration/quote_requests/change-parties.test.ts test/contract/quote_requests/quote-request-command-port.test.ts`;
`VQ src/backend/commands/party-commands.test.ts src/backend/services/quote-request-audit-sentinels.test.ts src/backend/services/base-quote-choice.test.ts`.

## Checkpoint A — review

Code, security (visibility, `baseLineId`) and database (migration) review the block. Phase verifications are
re-run. Findings are closed before phase 5.

---

# Block B — refusals, orders, closing, CRM and Projects

## Phase 5 — A *Superseded* quote refuses

- [ ] T021 [Q] [PG] Failing test `IT/quote_requests/superseded-refusals.test.ts`, one case per verb of FR-054:
  accept, reject, customer edit, modify, share, approve, cancel, change parties, send PDF, customer and
  representative basket give `409 RFQ_SUPERSEDED` and change nothing. Reading, PDF download, assignment, derivation
  and *Submit again* work. The expiry sweep leaves it. (FR-054, FR-057, SC-008)
- [ ] T022 [Q] Implement `assertNotSuperseded` and call it first in each path, `assertApprovedForBasket` and
  the PDF send included. (FR-054)
- [ ] T023 [Q] Status name everywhere a server writes it, tests first beside each: `admin-search-provider.ts`,
  `quote-request-status-name.ts`, `document/texts.ts`. The list filter and saved views accept it; open
  counts exclude it (`routes.sales-reps.ts`, read port). (FR-050)
- [ ] T024 [Q] `order-completion-reactor.ts`, test first: takes the row lock; leaves a *Superseded* quote alone and
  logs the quote and the order. (FR-056, FR-057)

**Verification**: `VB test/integration/quote_requests/superseded-refusals.test.ts test/contract/quote_requests/pdf-send.test.ts test/integration/quote_requests/admin-prepare-customer-basket.test.ts test/integration/quote_requests/expiry-sweep.test.ts`;
`VQ src/backend/services/order-completion-reactor.test.ts src/backend/admin-search-provider.test.ts src/backend/services/quote-request-status-name.test.ts`.

## Phase 6 — Orders: one lock for placing and closing

- [ ] T025 [Q] [PG] Failing test `IT/orders/quote-supersession-lock.test.ts`: `lockForSupersession` holds
  placement until the caller's transaction ends; reports an order that names the quote; throws outside a
  transaction; a basket relying on two quotes locks both in id order and two such placements do not
  deadlock; a basket whose **line** relies on a superseded quote is refused although its cart mark names
  another. (FR-056, SC-007, SC-008)
- [ ] T026 [Q] Implement the port in `orders/src/backend/index.ts` and `order-service.ts`, sharing one lock
  helper with placement; placement locks every relied-on quote, sorted, before reading any. Add the
  `acknowledgedDependencies` entry to `QR/src/manifest.ts`; run `manifests:generate` and `composer:generate`.
  (FR-054, FR-056)
- [ ] T027 [Q] `domain/quote-commitment.ts`, test first: *Superseded* answers `superseded`, in placement and
  preview. (FR-054)

**Verification**: `VB test/integration/orders/quote-supersession-lock.test.ts`; the existing quote placement
tests, found with `egrep -rl "QUOTE_VALIDITY_ENDED|sourceQuoteRequestId" backend/test/{contract,integration}/orders`;
`pnpm --filter @endora-commerce/mod-orders exec vitest run --maxWorkers=2 src/backend/domain`; `VB test/unit/db/module-graph.test.ts`.

## Phase 7 — Sharing B closes A

- [ ] T028 [Q] [PG] Failing test `IT/quote_requests/supersede-on-share.test.ts`: each open status of A closes,
  a revision awaiting the customer and a passed validity date included; each closed status only links; *keep
  open* leaves A alone; an unshared A closes unseen; discarding B leaves A; B then C both set to close; a
  refused share and a share vetoed by a hook change nothing; accepted A refused, then accepted when
  confirmed; an order naming an `Approved` A counts as completed; no extra notification; event emitted once,
  after commit, and not offered to webhooks; works with CRM off. (FR-051, FR-055 – FR-059, SC-006)
- [ ] T029 [Q] Implement `commands/supersede-command.ts` and extend `share-command.ts` in the lock order of
  research R-06. Audit entry and sentinel test for A. (FR-051, FR-055 – FR-059, FR-040)
- [ ] T030 [Q] [PG] `quote_request.set_base_quote_choice` and its route, tests first in
  `CTT/quote_requests/base-quote-choice.contract.test.ts`: every refusal of admin-api §3, no revision, no history
  entry, audited. (FR-053, FR-040)
- [ ] T031 [Q] [PG] Race tests `IT/quote_requests/supersede-races.test.ts`, each pair started together and
  repeated in both orders: share against accept, reject, modify, cancel, expiry sweep, order placement,
  a late completion reactor, another draft's share, and a chain B→A with A→Z. Assert the end state, not the
  winner, and no deadlock error. (FR-056, SC-007)
- [ ] T032 [Q] [PG] Re-run the leak tests of T014 with real shares and closures; extend them with a closed A
  whose B is unreadable, and with the share refusal's body. (SC-003, SC-004, FR-058)

**Verification**: `VB test/integration/quote_requests/supersede-on-share.test.ts test/integration/quote_requests/supersede-races.test.ts test/contract/quote_requests/base-quote-choice.contract.test.ts test/integration/quote_requests/base-quote-customer-visibility.test.ts test/integration/quote_requests/base-quote-admin-visibility.test.ts test/integration/quote_requests/share.test.ts test/integration/quote_requests/share-hook-veto.test.ts`;
`VQ src/backend/commands/share-command.test.ts`.

## Phase 8 — CRM and Projects

- [ ] T033 [Q] Failing tests: `quote-triggers.test.ts` (event kind; what a *Superseded* record owes, with and
  without `approvedAt`), `quote-led-seed.test.ts`, `quote-trigger-sentences.test.ts`, and [PG]
  `IT/crm/quote-superseded-trigger.test.ts`: A moves to the mapped stage and is not lost; B has its own
  opportunity; nothing moves when unmapped, kept open, already closed or won; a dropped event is caught up
  by the sweep, once; first switch-on maps it, an older installation keeps it unmapped; value not counted
  unless selected; CRM off and mode off. (FR-030 – FR-034, SC-005)
- [ ] T034 [Q] Implement in `packages/modules/crm/src/backend/{index.ts,domain/quote-triggers.ts,domain/quote-led-seed.ts,domain/quote-trigger-sentences.ts}`
  and the `.label` and `.reason` keys, EN and PL. Correct the comments that count seven triggers or six
  statuses. (FR-030 – FR-034)
- [ ] T035 [Q] Failing tests: `quote-request-origin-link-service.test.ts` and [PG]
  `IT/projects/quote-request-base-project.test.ts`: B joins A's Project as the creating administrator; an
  explicit Project origin wins; each 207 refusal leaves B created and logs one warning; A without a
  Project, Projects off and a redelivery do nothing more. (FR-004)
- [ ] T036 [Q] Implement in `quote-request-origin-link-service.ts` and its subscription, which today drops
  events without a Project origin. (FR-004, FR-042)

**Verification**: `pnpm --filter @endora-commerce/mod-crm exec vitest run --maxWorkers=2 src/backend/domain`;
`pnpm --filter @endora-commerce/mod-projects exec vitest run --maxWorkers=2 src/backend/services/quote-request-origin-link-service.test.ts`;
`VB test/integration/crm/quote-superseded-trigger.test.ts test/integration/crm/quote-led-seed.test.ts test/integration/crm/quote-led-triggers.test.ts test/contract/crm/quote-trigger-mappings.contract.test.ts test/integration/projects/quote-request-base-project.test.ts test/integration/projects/quote-request-origin.test.ts`.

## Checkpoint B — review

Code, QA, security and database (lock order, placement) review the block; the race tests are run by the
reviewer, not read. Findings are closed before phase 9.

---

# Block C — admin, storefront, release

## Phase 9 — The create screen

- [ ] T037 [A] Check whether 208 phases H1–H3 have landed on `origin/master`. If so, use their line components and
  drop what they cover from T039. Record it in research R-13.
- [ ] T038 [A] Failing tests `AT/quote_requests/RfqCreatePage.base-quote.test.tsx`: opened with `?baseQuoteId=`, the
  screen shows every prefilled field and names A as a link; left-out lines are named; dropped contact,
  payer and channel ask for a choice; the branch is locked with the reason; changing the channel to another
  currency clears the copied prices and says so; replacing a line's product drops its `baseLineId`;
  leaving writes nothing; an unknown base shows "not found". (FR-002, FR-004, FR-009, FR-010)
- [ ] T039 [A] Implement in `RfqCreatePage.tsx`: the prefill; variant and packaging read-only; note and
  description; separators as removable heading rows; copied prices protected from the price
  prefill. EN and PL in `QR/i18n/`. (FR-002, FR-004, FR-009, FR-010, FR-045)
- [ ] T040 [A] `BaseQuoteChoice.tsx`, the save body, and the confirmation of *Create and share*, tests first in the
  same file: choice shown only when the reply offers one, its default preselected; the confirmation names A and
  says whether it closes; a refused share opens B's screen with the reason, as today. (FR-052, FR-053, FR-055)

**Verification**: `VA test/modules/quote_requests/RfqCreatePage.base-quote.test.tsx test/modules/quote_requests/RfqCreatePage.share.test.tsx test/modules/quote_requests/RfqCreatePage.groups.test.tsx test/modules/quote_requests/RfqCreatePage.parties.test.tsx test/modules/quote_requests/RfqCreatePage.sales-channel.test.tsx`.

## Phase 10 — The quote screen and the list

- [ ] T041 [A] Failing tests `AT/quote_requests/RfqDetail.base-quote.test.tsx`: the action in the header menu for every
  status; base and derived links with numbers and statuses; the out-of-reach sentence without a number or
  a count; the choice editable on a draft only; the share confirmation sends the status it showed; after
  `RFQ_BASE_QUOTE_ACCEPTED` the screen reads again and asks again; *Superseded* offers no transition.
  (FR-001, FR-011, FR-012, FR-014, FR-053 – FR-055)
- [ ] T042 [A] Implement `BaseQuotePanel.tsx`, the menu action and the status handling (`TERMINAL`, variant,
  local union) in `RfqDetail.tsx`. (FR-001, FR-011, FR-012, FR-014, FR-050)
- [ ] T043 [A] Share confirmation (`share-confirm.ts`), choice editor, and history entries with full numbers as links
  in `RfqHistory.tsx`, EN and PL. Extend `RfqDetail.history.test.tsx` and `RfqDetail.share.test.tsx`. (FR-013, FR-045, FR-053, FR-058)
- [ ] T044 [A] `RfqList.tsx`: the status in the badge, the filter and saved views.
  `QuoteRequestProjectPanel.tsx`: with the new zone prop, B's missing Project is said when the reader may see
  A's, and nothing is said otherwise. Tests in `rfq-status-labels.test.tsx` and
  `AT/projects/QuoteRequestProjectPanel.base-quote.test.tsx`. (FR-004, FR-050)

**Verification**: `VA test/modules/quote_requests/RfqDetail.base-quote.test.tsx test/modules/quote_requests/RfqDetail.history.test.tsx test/modules/quote_requests/RfqDetail.share.test.tsx test/modules/quote_requests/RfqDetail.header-actions.test.tsx test/modules/quote_requests/rfq-status-labels.test.tsx test/modules/projects/QuoteRequestProjectPanel.base-quote.test.tsx`;
keyboard and 200 % zoom pass on both screens.

## Phase 11 — The customer's account

- [ ] T045 [S] Failing tests `ST/rfq/rfq-base-quote.test.tsx`, and extend `ST/rfq/rfq-detail-actions.test.tsx`,
  `ST/checkout/checkout-quote-validity.test.tsx`, `ST/account/i18n/quote-requests.test.tsx`: *Based on* and *Newer
  quote* links; nothing rendered when the API sends nothing; history entries with links; *Superseded* badge in
  list and detail; only *Submit again* offered; the "replaced by a newer quote" message. (FR-021 – FR-023, FR-025, FR-050, FR-054)
- [ ] T046 [S] Implement in `lib/api/rfq.ts`, `lib/account/labels.tsx`, both pages under
  `app/(account)/quote-requests/`, a new `components/rfq/RfqRelatedQuotes.tsx`, and
  `lib/i18n/messages/account.ts` (EN, PL). Server-rendered; colours through semantic tokens only. (FR-021, FR-022, FR-045, FR-050)
- [ ] T047 [S] The refusal in `components/rfq/RfqDetailActions.tsx`, `lib/quote-requests/{validity,quote-request-errors}.ts`,
  `lib/api/orders.ts` and `components/checkout/QuoteValidityNotice.tsx`. (FR-054, SC-008)

**Verification**: `VS test/rfq/rfq-base-quote.test.tsx test/rfq/rfq-detail-actions.test.tsx test/rfq/rfq-detail-page.test.tsx test/checkout/checkout-quote-validity.test.tsx test/account/i18n/quote-requests.test.tsx test/theme`.

## Phase 12 — Off state, documents, release

- [ ] T048 [Q] [PG] Off states: extend `IT/quote_requests/off-state.test.ts` (both new routes, the event, the fields;
  links and statuses kept and back after switching on), `IT/crm/quote-led-off-state.test.ts`,
  `IT/projects/off-state.test.ts`, and the admin and storefront tests above with the module absent. (FR-034, FR-046, SC-006)
- [ ] T049 [Q] Documentation: `QR/docs/quote_requests.md` and `packages/modules/{crm,projects,orders}/docs/`, with the
  Polish pages under `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/` and their pins
  (`docs:translations:pin`). Say that an installation that already switched quote-led mode on must map
  the trigger by hand (FR-033), and that a share refused by an API client needs `confirmedBaseQuoteStatus`.
  (FR-033, FR-041)
- [ ] T050 [Q] One changeset per meaning for contracts, quote requests, orders, CRM, projects and customers;
  a section in the upgrade notes of the release this ships in, EN and PL: the new status and what a reader does
  with it, the migration, the ids now withheld from a customer who may not read that quote, the trigger to map. Then
  `pnpm --filter backend run check:release-intent -- --since origin/master`. (FR-041)
- [ ] T051 [Q] Final pass: typecheck, lint, `check:naming`, `check:language`, `composer:generate` and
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
Phase 7 needs 5 (the guard) and 6 (the lock). Q-B must be answered before T020, Q-C before T017, Q-A before
merge.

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
| FR-007 | T017 | | FR-046 | T048 |
| FR-008 | T015, T017 | | FR-047 | review at each checkpoint |
| FR-009 | T017, T018, T020, T038, T039 | | FR-050 | T003, T005–T007, T023, T042, T044–T046 |
| FR-010 | T015, T016, T038, T039 | | FR-051 | T028, T029 |
| FR-011 | T009, T011, T041, T042 | | FR-052 | T016, T040 |
| FR-012 | T009, T011, T041, T042 | | FR-053 | T030, T040, T041, T043 |
| FR-013 | T012, T043 | | FR-054 | T021, T022, T026, T027, T041, T045, T047 |
| FR-014 | T009, T010, T012, T014, T041, T042 | | FR-055 | T028, T029, T040, T041 |
| FR-020 | T009, T010, T014 | | FR-056 | T024–T026, T028, T029, T031 |
| FR-021 | T009, T011, T013, T045, T046 | | FR-057 | T021, T024, T028, T029 |
| FR-022 | T009, T011, T013, T045, T046 | | FR-058 | T012, T013, T028, T029, T032, T043 |
| FR-023 | T009, T010, T013, T014, T045 | | FR-059 | T028, T029 |
| FR-024 | T006, T007, T019 | | SC-001 | T017, T051 |
| FR-025 | T045 | | SC-002 | T051 |
| FR-030 | T003, T004, T033, T034 | | SC-003 | T014, T032 |
| FR-031 | T033, T034 | | SC-004 | T014, T032 |
| FR-032 | T033, T034 | | SC-005 | T033, T051 |
| FR-033 | T033, T034, T049 | | SC-006 | T028, T048, T051 |
| FR-034 | T033, T034, T048 | | SC-007 | T025, T031 |
| | | | SC-008 | T021, T025, T047 |
