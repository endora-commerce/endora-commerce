# Tasks: Quote request parties — payer, branch and contact, and the document currency

**Input**: `specs/199-quote-request-parties/`:
- `spec.md`
- `plan.md`
- `research.md` (R-n)
- `data-model.md`
- `contracts/payer-candidates.md`
- `contracts/admin-api.md`

**Measured against**: `origin/master` `033367d36a`.

**Tests are required** (Constitution III, NN). Every phase lists its failing tests first and
ends with a **Verification** line naming them.

**Test budget** (`specs/conventions/backend-test-suite.md`):
- run only the files named in each Verification line;
- `pnpm run build:packages` once after a package edit;
- contract and integration files run locally against `pnpm run dev:infra:test` (D-198: pull
  requests do not run them), one path at a time, and the builder reports which ran.

**Gate**: spike T003 must be done before Phase 7.

## Format: `[ID] [P?] [Stream] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task).
- **Stream**: `PA` backend, `PB` admin UI, `PC` storefront.

## Path conventions

| Shorthand | Path |
|---|---|
| `QR/` | `packages/modules/quote_requests/` |
| `RP/` | `packages/modules/related_payers/` |
| `ORG/` | `packages/modules/organizations/` |
| `ORD/` | `packages/modules/orders/` |
| `CT/` | `packages/contracts/src/` |
| `BT/` | `backend/test/` |
| `SF/` | `storefront/` |
| `CORE_I18N` | `packages/modules/_i18n/i18n/{en,pl}.json` (history labels the quote screens read) |

## Streams and file ownership

| Stream | Owns | Starts |
|---|---|---|
| **PA** backend | `CT/**`, `QR/src/backend/**`, `QR/src/migrations/**`, `QR/src/manifest.ts`, `RP/src/**`, `ORG/src/**`, `ORD/src/**`, `BT/**`, `QR/docs/**`, `docs/docs/upgrading-an-instance/**`, `specs/192-quote-request-draft-share/spec.md` (one line), `.changeset/**` | now |
| **PB** admin UI | `QR/src/admin/**`, `admin/test/modules/quote_requests/**` | when Phase 2 (contracts) is committed |
| **PC** storefront | `SF/**` | when Phase 2 is committed |

**Shared files**: `QR/i18n/{en,pl}.json` and `CORE_I18N`.
- PA adds the error-code sentences (T007) and history labels (T036).
- PB adds UI keys only (T048), in its own commits, and rebases onto PA before checkpoint B.
- 192 kept one stream for this reason. Here the bundles are the only overlap, and the key sets
  are disjoint.

---

## Phase 1 — Setup and gates (PA)

- [x] T001 [PA] Worktree. Already done: `~/dev/endora/wt-quote-request-parties`, branch
  `feat/194-quote-request-parties` off `origin/master` `033367d36a`, number 194 checked free then
  (renumbered to 196 at the rebase, 2026-12-03: upstream took `specs/194-quick-order-partial-add`;
  renumbered to 199 at the final rebase, 2026-12-04, on the branch `feat/199-quote-request-parties`:
  upstream took 196 to 198),
  `scripts/setup-worktree.sh` run.
  - Left for the builder: run `pnpm run build:packages`.
  - Re-run the drift command of research R-14 and record the result in research R-14. Rebase if
    it prints anything.
  - Done 2026-12-02: `pnpm run build:packages` exit 0; drift command printed nothing
    (`origin/master` still `033367d36a`), recorded in research R-14.
- [x] T002 [P] [PA] Add the dated amendment line under FR-027 in
  `specs/192-quote-request-draft-share/spec.md` (contracts/admin-api.md §12; spec § *Amendment of
  192*). Done in `7d6797b364`.
- [x] T003 [PA] **Throwaway spike** for FR-009b (P2 = A, fallback B) and FR-009a's roll-up
  exception. It must not stay in the tree: delete it before the next commit. Answer two
  questions:
  1. With `carts` `replaceItemsForCustomer` owner
     `{ customerAccountId: <root account with roll-up>, organizationId: <branch> }`, is a basket
     created? Can `orders` place it (`#vouchedQuoteRequestSource`, tenant filter, payment,
     credit)?
  2. Can a roll-up root login open a branch quote's detail today (`findVisibleForCustomer` runs
     its Organization check before `#seesOrganization`)?

  Record both answers, and which FR-009b branch is built, in research R-05.
  - Done 2026-12-02 (research R-05 *Spike T003*). Q2: `404` observed. Q1: `orders` placement keys
    on `ctx.organizationId` (commitment `withdrawn`, order row). **Fallback B is built.** Open for
    T031: `prepareCustomerBasket` seeds for a head-office contact too.

**Verification**:
- `pnpm run build:packages` is green;
- the drift log and the spike answers are in research R-05 and R-14;
- `git status` shows no spike file.

---

## Phase 2 — Contracts (PA): Zod first

- [x] T004 [PA] Tests first in `CT/quote-requests.test.ts` and `CT/quote-request-admin-list.test.ts`,
  then the changes in `CT/quote-requests.ts`:
  - `payerOrganizationId` on `adminCreateQuoteRequestSchema`;
  - the `QuoteRequestCommandPort.create` doc for the optional payer and the empty-payer case
    (contract §3a);
  - `adminChangeQuoteRequestPartiesSchema` (strict, at least one key);
  - candidates query and response;
  - branch-search query and response;
  - `parties` and `currency` on `quoteRequestSchema`, with `deleted` on Organizations and
    `status` on the contact;
  - summary fields `payerOrganizationId`, `payerName`, `contactDisplayName`;
  - list filters `payerOrganizationId`, `customerAccountId`, `currency`;
  - `QuoteRequestRecord` fields `payerOrganizationId`, `payerFixedAt`, `currency`;
  - event and history kinds `parties-changed`, `parties-filled`.

  Old replies must still parse.
  - Done in the Phase 2 commit `8ffde70d3c` (`describe('199 — quote request parties …')` in
    `CT/quote-requests.test.ts`); ticked in Phase 6 (block 1 review, item 10).
  - In the tree (Phase 2 commit): every item above except the `QuoteRequestRecord` fields. Those
    are required fields with one producer (`quote-request-read-port.ts`), which needs the entity
    columns, so they land with T010/T012 in Phase 3. History entry kinds follow the snake
    spelling of the existing kinds: `parties_changed`, `parties_filled`; their two
    `rfq.detail.history.entry.*` labels (en, pl) landed here too, because
    `history-bundle-coverage.test.ts` requires one per kind (T036 keeps the rest).
- [x] T005 [P] [PA] `CT/related-payers.ts`: `LinkedPayer` and `RelatedPayerLinkReadPort`
  (contracts/payer-candidates.md §1), with a type test.
  - In the tree (Phase 2): `LinkedPayer` and its type test. The port interface carries the
    `Container name:` marker, and `check:port-shape` refuses a published port nothing registers
    (`container-name-unregistered`, measured), so it lands with its registration in T017.
- [x] T006 [P] [PA] `CT/organizations.ts`: `OrganizationDetailsPort.listTree` (contract §11),
  with a type test.
  - Moved to T018's commit: a new required method breaks `organizations`' implementation and
    four structural stubs (pwa, credit_limits, two backend unit tests) until T018 implements it.
  - Done with T018: `listTree` answers `OrganizationTreeListNode` (`organizationTreeListNodeSchema`,
    a tree node plus `taxId`), because `organizationTreeNodeSchema` has no tax ID and §2a needs it.
    Type test `CT/organizations-tree-list.test.ts`.
- [x] T007 [PA] Error codes (contract §10) in `CT/errors.ts`:
  - `RFQ_PAYER_REQUIRED`, `RFQ_PAYER_NOT_CANDIDATE`, `RFQ_PARTY_CHANGE_NOT_ALLOWED`,
    `RFQ_CHANNEL_MISMATCH`, `ORDER_CURRENCY_MISMATCH`;
  - `RFQ_SHARE_CUSTOMER_UNAVAILABLE` gains token `no_rollup`;
  - `RFQ_PARTY_CHANGE_NOT_ALLOWED` tokens are `status`, `shared`, `payer_fixed`, `channel`,
    `head_office_contact`.

  Also: `MINTED_ERROR_CODES` in `BT/fixtures/error-code-routing/reference-ledgers.ts`; the
  `errorCodes` of the `QR/` and `ORD/` manifests; `errors.<CODE>` sentences in `QR/i18n` and
  `ORD/i18n` (en, pl).
  - Done in the Phase 2 commit. **Known red until the raise sites land**:
    `check-error-translations.test.ts` › "raises every declared code that is not ledgered" (P7)
    lists the five codes. First raise: `RFQ_PARTY_CHANGE_NOT_ALLOWED`,
    `RFQ_PAYER_NOT_CANDIDATE`, `RFQ_PAYER_REQUIRED` in T015 (Phase 4); `RFQ_CHANNEL_MISMATCH` in
    T037 and `ORDER_CURRENCY_MISMATCH` in T038 (Phase 9).
  - Coordinator decision (block 1 review, item 5): the three codes still unraised are ledgered on
    `UNRAISED_ERROR_CODES` so fork CI can go green before Phase 9. Each entry leaves in the commit
    that adds its raise site (`RFQ_PAYER_REQUIRED` in Phase 6, the other two in T037/T038).
    192's foundation commit `e788fe3e28` declared `RFQ_NOT_SHARED` ahead of its raise the same way.
- [x] T008 [PA] Changeset for `@endora-commerce/contracts` (minor, additive). Contracts
  typecheck and tests.

**Verification**:
- `pnpm --filter @endora-commerce/contracts exec vitest run src/quote-requests.test.ts src/quote-request-admin-list.test.ts`
  plus the new type tests;
- contracts typecheck;
- the error-code routing tests under `BT/unit/` that read `reference-ledgers.ts`.

---

## Phase 3 — Data (PA)

- [x] T009 [PA] Migration `QR/src/migrations/<stamp>_quote_requests_quote_request_parties.ts`,
  scaffolded with `pnpm --filter backend run migration:new` (data-model §3).
  - It copies `organization_id`'s FK treatment onto `payer_organization_id`, adds the index,
    backfills `currency`, sets `payer_fixed_at` by the shared-only rule, widens the event check,
    and has a `down()`.
  - Test first: `BT/integration/quote_requests/parties-migration.test.ts`. Fixtures:
    - a quote with lines;
    - one with no lines on a channel;
    - one with a null channel;
    - a shared operator quote;
    - an **unshared operator draft** (stays open);
    - a **customer request edited only by the customer** (stays open);
    - an answered customer request.
  - Done as `Migration20261202T082402QuoteRequestsQuoteRequestParties`. `organization_id` has
    no FK, so `payer_organization_id` has none either. The NOT NULL `currency` meant adding
    `currency` to every raw `insert into quote_requests` and `em.create(QuoteRequest, …)` fixture
    in `backend/test/` and the module's tests.
- [x] T010 [PA] Entities: `QR/src/backend/entities/quote-request.entity.ts` (three properties)
  and `quote-request-event.entity.ts` (two types). Then `composer:generate`,
  `manifests:generate` and `pnpm install --lockfile-only`.
- [x] T011 [P] [PA] `QR/src/backend/merge/organization-merge-participant.ts` reassigns
  `payer_organization_id` (FR-015), with a co-located test.
  - The participant is `commands/quote-request-merge-reassign.command.ts` (a third `records`
    target, sharing the batch budget), plus the manifest's `merge.participates.references` entry.
    Test: `quote-request-merge-reassign.command.test.ts`; the integration twin
    `organization-merge-participant.test.ts` now seeds payer = loser.
- [x] T012 [P] [PA] `QR/src/backend/services/quote-request-read-port.ts`: record fields, with a
  test.
  - `QuoteRequestRecord` gains the required `payerOrganizationId`, `payerFixedAt`, `currency`
    (moved here from T005 so the contract and its only producer land together). Pulled forward
    from T022: both create paths write `currency`. Pulled forward from T036: the history
    projection's `parties-*` cases (the event union became non-exhaustive).

**Verification**:
- `pnpm --filter backend exec vitest run test/integration/quote_requests/parties-migration.test.ts`;
- the co-located merge and read-port tests;
- `pnpm --filter backend exec vitest run test/unit/db/fk-dependency-drift.test.ts test/unit/db/module-graph.test.ts`.

---

## Phase 4 — Pure rules (PA)

- [x] T013 [P] [PA] `QR/src/backend/services/payer-candidates.ts` + `.test.ts`, test first.
  Cases:
  - no tree, no link → self only (US1-2);
  - branch under a root → preset root, self as the alternative (US1-1);
  - one link → preset is the link (US1-3);
  - two links → no preset (US1-3a);
  - a root that is also the linked payer → listed once;
  - the root as buyer → self;
  - head office → region → branch: the region is never listed (US1-31, PQ-1);
  - `linked: []`, the related-payers-absent case → root and self (FR-014).
  - A linked candidate also carries the link's `addressScope`, which the FR-006 address rule
    (contracts/payer-candidates.md §2) needs; the contract's `PayerCandidate` listed only
    `billingAddressIds`.
- [x] T014 [P] [PA] `QR/src/backend/services/recipient-eligibility.ts` + test. Cases:
  - a live branch member → eligible;
  - a root member with roll-up → eligible;
  - a root member without roll-up → `no_rollup`;
  - an account that left the root → `not_member` (R3-R2);
  - deleted or anonymised → `inactive`;
  - blocked → `blocked`;
  - another branch → `not_member`;
  - an intermediate Organization's roll-up account → `not_member` (PQ-1).
- [x] T015 [P] [PA] `QR/src/backend/services/party-rules.ts` + test (data-model I-1 – I-6;
  research R-03, R-06). Cases:
  - an unshared draft's payer may change only when stale;
  - an open shared request: any candidate;
  - fixed: no change;
  - a null payer: one fill, in any status;
  - a branch change only while unshared, within the payer and on the channel;
  - a contact change only in `Pending` / `Created from admin` (US1-24: `Approved` is refused);
  - draft contact: any FR-004 account; shared contact: eligible only.
  - Exports `payerRegime`, `partyChangeRefusal(row, change, facts)` and `partyChangeEvent`. It
    raises `RFQ_PARTY_CHANGE_NOT_ALLOWED` and `RFQ_PAYER_NOT_CANDIDATE`, which clears them from
    the P7 red. `RFQ_PAYER_REQUIRED` (create and share, Phase 6+), `RFQ_CHANNEL_MISMATCH` (T037)
    and `ORDER_CURRENCY_MISMATCH` (T038) are ledgered on `UNRAISED_ERROR_CODES` until their raise
    sites land (see T007).
- [x] T016 [PA] `customerUnavailability` in `QR/src/backend/services/operator-quote-sharing.ts`
  delegates to `recipientEligibility`. The existing tests stay green, and `no_rollup` is added.

**Verification**: `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/payer-candidates.test.ts src/backend/services/recipient-eligibility.test.ts src/backend/services/party-rules.test.ts src/backend/services/operator-quote-sharing.test.ts`.

---

## Phase 5 — Ports and wiring (PA)

- [x] T017 [PA] `RP/src/backend/services/link-read-port.ts` + test: `linkedPayers` on top of
  `evaluateLinkUsability`, under system scope, without the person permission. Register it in
  `RP/src/backend/index.ts` and declare it in `RP/src/manifest.ts`. Cases:
  - revoked, inactive, or outside the window → excluded;
  - payer blocked or personal → excluded;
  - no allowed live billing address → excluded;
  - a one-address scope → exactly that id;
  - channel disabled → `[]`;
  - `salesChannelId: null` → judged on the default channel.
  - Done: `RelatedPayerLinkReadService` delegates to a new `RelatedPayerPolicyService.usableLinks`
    (one evaluation path with placement; `#evaluate` takes the instant). `#readLinks` now orders
    oldest first. The manifest declares no provided ports, so nothing was added there.
- [x] T018 [P] [PA] `ORG/src/backend/…`: `listTree` on `organizationDetailsPort`, next to the
  subtree route's service, with a co-located test. Cases: pre-order, root included, `limit`
  honoured, deleted Organizations excluded.
- [x] T019 [PA] `QR/src/manifest.ts`:
  - the `nonBindingDependencies` edge `relatedPayerLinkReadPort`, `degrades-without`
    (contracts/payer-candidates.md §3);
  - `addresses` in `dependencies`;
  - `lazyPort` resolution behind `effectiveState.isPresent('related_payers')` in
    `QR/src/backend/index.ts`.
- [x] T020 [PA] `QR/src/backend/services/party-candidates-service.ts` + test, with port doubles.
  - It composes the root (from path), the linked payers, addresses (FR-006 rule) and contacts of
    the branch and the root, with eligibility.
  - Out-of-scope Organizations are read under system scope, and only the contract's fields are
    returned (PQ-3).
  - It covers "related_payers absent → root and self" (FR-014).
- [x] T021 [PA] Routes in `QR/src/backend/routes.admin.ts`:
  - `GET …/party-candidates` (contract §2);
  - `GET …/branch-search` (contract §2a), with `QR/src/backend/services/branch-search.ts`.

  Contract tests in `BT/contract/quote_requests/party-candidates.test.ts` and
  `BT/contract/quote_requests/branch-search.test.ts`:
  - a scoped representative sees out-of-scope candidates, but `GET /admin/organizations/:rootId`
    still answers 403/404 (US1-30);
  - a search by the head office's tax ID finds only the reachable branches (FR-003);
  - off-state → 503.

**Verification**:
- `pnpm --filter @endora-commerce/mod-related-payers exec vitest run src/backend/services/link-read-port.test.ts`;
- the `ORG/` `listTree` test;
- `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/party-candidates-service.test.ts`;
- `pnpm --filter backend exec vitest run test/contract/quote_requests/party-candidates.test.ts test/contract/quote_requests/branch-search.test.ts`.

---

## Phase 6 — Creation, share, first response (PA): FR-001, FR-004, FR-004b, FR-011, FR-012, FR-016

- [x] T022 [PA] Test first: `BT/integration/quote_requests/parties-create.test.ts`.
  - Admin create:
    - the preset is applied;
    - a named payer is validated;
    - several links and no payer → `RFQ_PAYER_REQUIRED`;
    - a head-office contact is accepted;
    - a sales channel the branch is not assigned to is refused (US2-6);
    - an intermediate account or another branch → 404;
    - the currency is stored.
  - Customer submit, resubmit (US1-25: preset anew), and both *Clone to quote* routes:
    contact = submitter or owner; payer = preset, or null with several links (US1-13, US1-14,
    US1-18).
  - A tree move after create changes nothing (US1-9).

  Implement in `quote-request-admin-commands.ts` (`makeCreateOnBehalfCommand`) and
  `rfq-service.ts` (`createForCustomer`). First verify that each route reaches
  `createForCustomer`.
  - Done in Phase 6. Seen red first (7 of 10 failing). Both *Clone to quote* routes reach
    `createForCustomer` (`OrderCloneToQuoteService.clone`); customer submit, resubmit and clone
    share `makeBuyerSubmissionCommand`, which reads the preset (`PartyCandidatesService.resolve`).
  - Decision (create membership): `recipientEligibility` must answer `eligible` or `no_rollup`;
    anything else, an unknown branch included, is one `404` "Customer does not belong to the
    organization or its head office" (contract §1). A blocked or deleted account is refused at
    create too, matching contract §2's "only `eligible` and `no_rollup` may be chosen on a draft".
  - `PartyCandidatesService` is built unconditionally and required on the admin and buyer command
    deps; the composition's `addresses` option is now required.
- [x] T023 [PA] `quoteRequestCommandPort.create` (`QR/src/backend/services/quote-request-command-port.ts`),
  FR-016 / PQ-2: the optional payer is validated; several links with none named → a draft with
  an empty payer and no refusal; the caller kind is passed through `AggregateCommandOptions`.
  Test: `BT/integration/quote_requests/command-port-parties.test.ts` (US1-29). It also checks
  that a share is then refused until the payer is picked.
  - Done in Phase 6. **Deviation**: the caller kind is not on the public
    `AggregateCommandOptions`; `QuoteRequestCommandService.create` sets `allowEmptyPayer: true` on
    the Command's input (`makeCreateOnBehalfCommand`), which the admin route never sets. Written
    after the T022 implementation, so not seen red. The payer pick before the share is a column
    write until `change_parties` lands (T028).
  - Fix round item 10: seen red by reverting `allowEmpty` in `createPayer` —
    `party-rules.test.ts` 1 failed ("several links, none named…"), and, rebuilt,
    `command-port-parties.test.ts` 1 failed (US1-29). The pick is now a `change_parties` call.
- [x] T024 [PA] Share (`QR/src/backend/commands/share-command.ts`):
  - the payer is required and must be a candidate (`RFQ_PAYER_REQUIRED` / `RFQ_PAYER_NOT_CANDIDATE`
    token `stale`);
  - `recipientEligibility` runs;
  - the payer is frozen;
  - *Create and share* keeps the draft and shows the refusal (spec edge case).

  Extend `BT/integration/quote_requests/share*.test.ts` for US1-5a, 5b, 12, and US1-27
  (related_payers off).
  - Done in Phase 6: `share-parties.test.ts` (new) and `share-command.test.ts` (unit). Order of
    refusals: visibility → already shared → status → version → unpriced → **payer** → customer.
    `customerUnavailability` now requires `rootId` (block 1 review, item 8).
  - US1-5a: the share to a roll-up head-office contact goes through, but no `prepared` record is
    written for them yet: the recipients still read branch members only. That is T030.
  - *Create and share* keeps the draft: the create commits first and the share is its own
    Command, so a refused share leaves the draft (unchanged 192 behaviour; no UI work here).
  - Written after the implementation, so not seen red.
  - Fix round item 10: seen red by disabling the payer refusal in `share-command.ts` —
    `share-command.test.ts` 4 failed (empty payer, stale payer, refusal order, token `stale`), and,
    rebuilt, `share-parties.test.ts` 2 failed (US1-12, US1-27: "expected 200 to be 422").
- [x] T025 [PA] First response: the first operator `modify` or `approve` on a shared, open row
  runs the payer check and freezes the payer. A later response does not check again (R3-R4).
  Test `BT/integration/quote_requests/first-response-payer.test.ts` (US1-13, 16, 18).
  - Done in Phase 6: `freezePayerOnFirstResponse` in `quote-request-admin-commands.ts`, after the
    status, version and (for `approve`) unpriced-line refusals and the row lock; rules
    `payerFreezes` / `payerFreezeRefusal` in `party-rules.ts`. Unit cases for `approve` in
    `quote-request-admin-commands.test.ts`. Written after the implementation, so not seen red.
  - Fix round item 10: seen red by disabling the refusal in `freezePayerOnFirstResponse` —
    `quote-request-admin-commands.test.ts` 1 failed ("refuses an empty payer … and a stale one"),
    and, rebuilt, `first-response-payer.test.ts` 2 failed (US1-16, US1-18: "expected 200 to be 422").
- [x] T026 [P] [PA] Line currency guard (data-model I-1) in the line writers, with a unit test
  (US2-2).
  - Done in Phase 6: `assertLineCurrencies` (`line-currency.ts`, a plain `Error`, no code minted)
    at the four writers: buyer create/resubmit command, `patchDraft`, operator `modify` and
    `create_on_behalf`. Unit test `line-currency.test.ts`.
  - Block 1 review, item 1: every line writer and both list summaries now read the stored
    `rfq.currency`; `requestLineCurrency`, `summaryCurrency` and `channelCurrencies` are gone. The
    buyer command takes `currency` as input (the channel's at create, the source's on resubmit).
    The PDF (`document/data-builder.ts`) still derives it from the lines: `QuoteDocumentQuote`
    has no `currency` yet. That is T035 (Phase 8), noted for T033/T035.

**Block 1 review fixes folded into Phase 6**:
- Item 2 (migration): the `PLN` tier stays, named `LEGACY_LINE_CURRENCY` in the migration and
  recorded in data-model §3; `upper()` on the copied line currency; the two backfills are one
  `update`; `system_default` is unique (partial index), so `limit 1` is deterministic. QA M5
  cases added to `parties-migration.test.ts` (position tie, lowercase, tier 4, shared Canceled
  and Expired fixed).
- Item 3 (wording): `RFQ_SHARE_CUSTOMER_UNAVAILABLE` sentences (en, pl) name the contact and no
  longer say "cannot be shared"; `RFQ_PARTY_CHANGE_NOT_ALLOWED.status` speaks of the parties. Unit
  test in `operator-quote-sharing.test.ts` reads the bundles.
- Item 5 (P7): ledgered in the CI-fix commit `e6b66c5d32`; `RFQ_PAYER_REQUIRED` leaves the
  ledger in the Phase 6 commit, which raises it.
- Item 9: M2, M3 (branch move with a re-pick answers `different_customer`: intended, R-06 rule 2
  judges the branch against the stored payer first), M4 and M6 as unit tests; M5 above. M7:
  `share-parties.test.ts` › US1-27 deactivates `related_payers` (`withModuleOff`) and asserts the
  party-candidates route (T019/T021) answers root and self only, and the share, through the
  composition's `effectiveState` guard on `relatedPayerLinkReadPort` (T017), refuses the formerly
  linked payer `stale`.
- Item 10: plan.md records fallback B; T004 ticked; changeset
  `199-quote-request-parties-create-share.md` names the three `QuoteRequestRecord` fields, the
  migration and the `QuoteRequest.payerOrganizationId` merge reference; the merge reassign names
  and counts a quote once when branch and payer were both the loser.
- Items 4 and 6 (`payer.kind` `stored`, customer projection) belong to the commits that publish
  the detail DTO (T034) and first write a `parties-*` event (T028); not in this commit.

**Item 7 — the [PG] files touched by the currency commit `b3ca8e35e2`, run locally one at a time
in Phase 6** (with every `BT/integration/quote_requests` and `BT/contract/quote_requests` file):
`contract/catalog/product-order-rules`, `contract/quote_requests/{admin-detail-organization-tax-id,
list-views,quote-request-read-port-extensions}`, `integration/admin_search/{providers-off-state,
quote-requests-provider,visibility-matrix}`, `integration/carts/cart-approval-refusal-codes`,
`integration/organizations/{customer-subtree-rollup,organization-merge.e2e,roles-upgrade-replay,
rollup-scope-matrix}`, `integration/quote_requests/{line-groups-schema,notifications-migration,
organization-merge-participant,packaging-unit-id-schema,parties-migration,pricing-history-schema,
quote-request-sharing-migration,renumber-resubmitted-placeholders-migration,unshared-visibility}`,
`integration/sales_channels/delete-attribution-guard`. Results: see the Phase 6 handback.

**Verification**: the files named in T022 – T025, plus the existing
`BT/integration/quote_requests/{create-on-behalf,line-currency}.test.ts`, run with
`pnpm --filter backend exec vitest run <paths>`.

---

## Phase 7 — Changing parties, head-office contact (PA): FR-009, FR-009a, FR-009b, FR-010

Gate: T003 is done.

- [x] T027 [PA] Audit every reader of `customer_account_id` (research R-06) in `QR/`,
  `packages/modules/{carts,customers,crm}`. Write the table into research R-06; each reader that
  needs a change gets a sub-task here.
  - Done: research R-06 *T027 audit* (21 rows). Changes needed: rows 2 – 4, 11, 12 (T030),
    9 (T032 / T034), 15 (T028); row 10 is T031. No change in `carts`, `customers`, `crm`.
- [x] T028 [PA] `QR/src/backend/commands/party-commands.ts`: `quote_request.change_parties`
  (contract §3), using `party-rules` and `recipientEligibility`.
  - A contact change on a shared quote (customer requests before their first response included)
    records the `prepared` notification for the new contact.
  - It writes `parties-changed`, or `parties-filled` for a pure fill.
  - Add the notification-matrix amendment for `prepared` to
    `specs/199-quote-request-parties/contracts/admin-api.md` §3.
  - Done (block 2, Phase 7). The matrix row `prepared` gains `contactSourceEventTypes:
    ['parties-changed']`, recorded with `contactOnly` (the new contact alone, not the
    Organization's other viewers). Review item 6 / QA M1 in the same commit:
    `parties-filled` is in `ADMIN_ONLY_EVENT_TYPES`; a `parties-changed` without `contact` is
    hidden from the customer; the payload a customer reads is `{ type }` (allow-list). A no-op
    body writes nothing. The new branch is checked for the operator's reach (404).
- [x] T029 [PA] Route `PATCH /api/v1/admin/quote-requests/:id/parties` (`If-Match`).
  - Contract test: `BT/contract/quote_requests/change-parties.test.ts`, including off-state.
  - Integration test: `BT/integration/quote_requests/change-parties.test.ts`, covering US1-10,
    11, 12, 19, 20, 21, 24 and R3-R3. It asserts, on a shared quote and on a customer request
    before its first response:
    - the new contact gets exactly one `prepared` record, the previous contact none;
    - a draft contact change records none;
    - a fill records none and writes `parties-filled`.
  - Done. Deviation: `If-Match` is compared when sent, not required (no "precondition required"
    code exists; contract §3 updated). The P7 = A cases are in both test files.
- [x] T030 [PA] Customer visibility and recipients.
  - `rfq-service.ts` `findVisibleForCustomer`: the requester may read across the Organizations
    of their subtree (R-05).
  - `notifications/recipients.ts` uses `recipientEligibility` for the requester.
  - Tests:
    - `QR/src/backend/services/notifications/recipients.test.ts`, with a head-office case;
    - `BT/integration/quote_requests/head-office-contact.test.ts`. A roll-up root contact lists,
      opens, accepts and rejects a branch quote and gets `prepared`. After a contact change the
      previous contact gets 404 and no e-mail, unless they are the Organization administrator.
      The roll-up exception is asserted only as far as T003 found.
  - Done. `findVisibleForCustomer` takes `contactAcrossSubtree` for detail, accept / reject and
    convert; convert then refuses `head_office_contact` (fallback B, the customer side of T031);
    edit and resubmit stay strict (T027 rows 5, 6). The contact passes only while
    `recipientEligibility` answers `eligible`. The delivery-time check
    (`channel-adapters.ts` `viewer`) uses the same rule (`contactEligibility`); the root comes
    from `PartyCandidatesService.rootOf` (system scope). US1-5a's `prepared` assertion is back
    in `share-parties.test.ts`.
- [x] T031 [PA] FR-009b conversion owner (US1-22), following T003.
  - **P2 = A**: `convertToOrder` seeds for `rfq.organizationId`, and placement vouches against
    the basket's Organization.
  - **Fallback B**: `RFQ_PARTY_CHANGE_NOT_ALLOWED` / `head_office_contact`.
  - **Owner decision 2026-12-02 (T031)**: fallback B. The admin `prepareCustomerBasket` refuses
    when the quote's contact is a head-office account that is not a member of the branch, with
    `head_office_contact` and its own operator sentence (pl, en): the basket needs a branch user,
    so change the contact to a branch account first, or the branch orders itself. The route is
    not widened (no "operator names a branch member" option). Test it; record it in
    `contracts/admin-api.md`.
  - **Owner decision P7 = A (2026-12-02)**, for T028/T029: on an **Approved** quote whose contact
    is a head-office account not a branch member, the operator may change the contact to an
    **eligible branch member**. It writes `parties-changed` (customer projection: a contact change
    without names), records `prepared` for the new contact, keeps the quote Approved; payer and
    branch still cannot change. Every other post-decision change stays refused (`status`).
    Tests: the exception passes; Approved branch→branch refused; Approved head office→another
    head-office account refused; Canceled/Expired refused. Record in `contracts/admin-api.md`.
  - Done (block 2, Phase 7 part): `prepareCustomerBasket` refuses token
    `head_office_contact_basket` (a token of its own, so the operator sentence differs from the
    customer-facing `head_office_contact`); test in
    `BT/integration/quote_requests/admin-prepare-customer-basket.test.ts` instead of
    `head-office-contact.test.ts`, which arrives with T030. Contract §7a. The P7 = A rule is in
    `party-rules.ts` (`headOfficeContactHandOver`, facts `storedContactInBranch` /
    `contactInBranch`) with its unit tests; the Command, route and `prepared` record are T028/T029.
    The customer-side refusal (`convertToOrder`, token `head_office_contact`) becomes reachable
    only once T030 lets the contact read across the subtree, so it lands with T030.
  - Test in `head-office-contact.test.ts`.
- [x] T032 [P] [PA] Contact `status` and `deleted` Organizations in the DTOs (FR-010, FR-015;
  US1-28), with a serialisation test.
  - Done as the pure projection `QR/src/backend/services/party-projection.ts` (`contactStatus`,
    `contactParty`, `organizationParty`) with `party-projection.test.ts`, which parses each shape
    with `quoteRequestPartiesSchema`. The detail DTO has no `parties` yet: T034 assembles it from
    these.

**Verification**: the files named in T029 – T032 and `recipients.test.ts`.

**Fix round after block 2 (review of Phases 6–7)**:
- Blocker 1: `PartyCandidatesService.contactFacts(accountId, branchId)` answers the eligibility and
  the relation (`branch` / `head_office` / `none`) under the system scope; the create, the share,
  `change_parties` (new and stored contact) and `prepareCustomerBasket` all ask it. A non-member is
  `not_member` / `none`, as an unknown id. The basket fails closed: any relation but `branch` is
  refused `head_office_contact_basket`, nothing written. Test
  `BT/integration/quote_requests/scoped-rep-head-office.test.ts` (rep on the branch only, HQ
  account with roll-up): create 201, draft contact change 200, share 200, basket 409 with no cart,
  P7 hand-over 200, then basket 200. **It passed before the change too**: the customer-accounts
  port does not filter an org-scoped admin's reads, so the out-of-scope read the review described
  does not happen today. The change is hardening; the test is a regression guard. Unit cases in
  `party-candidates-service.test.ts` (`contactFacts`) were red first (7 failed).
- Item 2: `branch-search.ts` reworked (matches first, root from the root id, caps 10 trees / 500
  nodes, reach asked per node until `limit` — the sales-rep port has no batch read). Co-located
  `branch-search.test.ts` (red: 5 failed). Contract `branch-search.test.ts`: 25-branch head office,
  `q` = the 25th branch's name (red: the head office came first), a scoped-rep variant and 403
  without `rfqs:handle`. Contract §2a.
- Item 3: a no-op `change_parties` returns `skipAudit: true` right after the version check.
- Item 4: storefront label `parties-changed` — "Contact person changed" / "Zmieniono osobę
  kontaktową" (`SF/lib/account/labels.tsx`, `SF/test/account/i18n/labels.test.tsx`), pulled forward
  from T036 / T049.
- Item 5: `assertApprovedForBasket` (`rfq-service.ts`) runs before the contact refusals in
  `convertToOrder` and `prepareCustomerBasket`: a quote that is not approved answers
  `409 RFQ_NOT_QUOTED` (the platform has no `RFQ_NOT_APPROVED`).
- Item 6: `head_office_contact_basket` sentence is neutral ("not a member of this branch"), en and pl.
- Item 7: candidates list every live branch account, only `eligible` root accounts, and the current
  contact (with `quoteRequestId`) always — in `contacts` while still a member, and in the new
  `currentContact` with its status (contract §2).
- Item 8: a branch change re-runs `assertAssigneeEligible` against the new branch
  (`422 RFQ_ASSIGNEE_NOT_ELIGIBLE`, contract §3), unit-tested.
- Item 9: payer picks through `change_parties` in `command-port-parties`, `first-response-payer`
  (both picks), `share-parties`; P7 in `change-parties.test.ts` via submit → contact change →
  price → `approve` → basket refused → hand-over → basket 200. **Kept SQL**:
  `parties-create.test.ts` resubmit (the route refuses that change, `stored_payer_valid`), and the
  Canceled / Expired / Completed states.
- Item 10: T023 – T025 seen red by reverting each behaviour locally (see their notes).
- Item 11: `contactParty` answers `role: null` for a contact who left (schema nullable);
  `quoteRequestAmount` takes the quote's `currency`; the `as OrganizationRecord` casts are gone; the
  buyer create throws the (impossible) payer refusal instead of storing `null`. Not changed:
  `related_payers` types its link-read policy as the service class (same instance at runtime; a
  typed fix needs a module-internal registration).

---

## Phase 8 — Reads: lists, detail, PDF, history (PA): FR-002, FR-005 – FR-007, FR-020 – FR-023

- [x] T033 [PA] List: filters `payerOrganizationId`, `customerAccountId`, `currency` and the
  summary fields (`quote-request-list-view-service.ts`, `summarize.ts`, saved views).
  - The list's visibility is unchanged (PQ-3: the branch decides).
  - Test `BT/integration/quote_requests/list-parties-filters.test.ts`: US1-6, US1-19, US2-3, no
    cross-currency total, and a scoped representative sees no extra quotes.
  - Done: the route passes the three filters to `RfqAdminService.listAll`, each a condition of the
    one statement; rows carry `payerOrganizationId`, `payerName` and `contactDisplayName`. The
    payer's name comes from `PartyCandidatesService.organizationNames` (system scope, names only,
    PQ-3 = A). Saved views store free-form `filters`, so nothing changed there; `summarize.ts` is
    the customer list and gains nothing. Integration test written first: red 5 failed / 1 passed
    against the old build, green 6/6. Unit: `organizationNames` red first (2 failed);
    `rfq-admin-list-paging.test.ts` gained two cases. Neighbours `list-views` (12) and
    `admin-list-paging` (8) green.
- [x] T034 [PA] Detail DTOs: `parties` and `currency`.
  - The payer is shown to the customer only when frozen (US1-8, US1-17).
  - Payer address per FR-006 (US1-7a).
  - Test `BT/contract/quote_requests/detail-parties.test.ts`.
  - Done: `serializeFull` adds `currency` (stored) and `parties` from
    `PartyCandidatesService.partiesOf(quote, 'admin'|'customer')` (system scope). The payer's
    `kind` is its candidate kind, else `stored` (a payer kept on the quote that is no longer a
    candidate; new `quoteRequestPartyPayerKindSchema`). Its address is the candidate's FR-006
    address, else the payer's default billing. A customer reply omits `payer` until
    `payerFixedAt`, and never carries `payerChangeable` (`party-rules.ts` `payerChangeable`:
    `fill` | `open` | `none`). Unit: `payerChangeable` red first ("not a function"), `partiesOf`
    7 cases red first (7 failed). Contract file written first: red 4 failed against the old build,
    green 4/4 (5/5 with the T036 case). Neighbours green one at a time:
    `quote-request-response-schema` 5, `customer-routes` 14, contract `change-parties` 9,
    `share-routes` 9, `admin-detail-organization-tax-id` 2.
- [x] T035 [P] [PA] PDF: `QR/src/backend/document/blocks/parties.ts`, `data-builder.ts`,
  `sample.ts`, with co-located tests. Cases:
  - payer, branch and contact (R3-R9, R3-R10);
  - shown once when payer equals branch (FR-002);
  - a one-address link (US1-7a);
  - no address (R3-R7);
  - no payer on a shared, open request, while a draft preview prints it (US1-23, hole 2).
  - Done: `quoteRequestDocumentDataSchema.payer` (`organizationName`, `taxId`, `address`,
    `sameAsBuyer`; default `null`). `data-builder.ts` reads the parties through a `parties` dep
    (wired to `partiesOf(quote, 'admin')`), prints in `quote.currency` (the stored one, no longer
    the first line's), and leaves the payer out for a shared request whose payer is still open.
    `QuoteParties` prints the payer first, once when it is the branch; new manifest fields
    `showPayer` (default on) and `payerHeading`; texts 'Payer' / 'Płatnik'; the sample has one.
    Unit: red 6 failed / 71 passed, green 77/77. Contract `pdf-export` 18 and `pdf-send` 11 green.
- [x] T036 [P] [PA] History.
  - The storefront label for `parties-changed` landed in the fix round after block 2 (item 4).
  - `history/history-projection.ts` shows all fields to the admin.
  - `customer-projection.ts` shows "contact person changed" without names, and never a fill
    (US1-26).
  - Labels go in `CORE_I18N` (held by `QR/src/backend/history-bundle-coverage.test.ts`).
  - Unit tests.
  - Done: the admin entry of a `parties_changed` / `parties_filled` event carries `parties`
    (`[{ party, before, after }]`, each `{ id, name }` or `null`; new
    `quoteRequestHistoryPartyChangeSchema`). Names are read once per History: Organizations through
    `organizationNames`, contacts through `customerAccounts.findByIds` (deleted ones included).
    The customer projection and the labels were already in place (fix round after block 2, and
    the coverage test counts 17 entry kinds). Unit: red 2 failed, green 65 (history dir). Route:
    `detail-parties` T036 case red against the old build (no `parties` on the entry), green after.
    Neighbours: contract `history-deliveries` 3, integration `history` 12.

**Verification**: the T033 and T034 files, the co-located block and projection tests, and
`history-bundle-coverage.test.ts`.

---

## Phase 9 — FR-024: conversion and order currency (PA)

- [x] T037 [PA] Test first: `BT/integration/quote_requests/cross-channel-conversion.test.ts`, with
  a PLN channel, an EUR channel and an Organization on both.
  - An approved EUR quote converted from the PLN channel → the basket is on the EUR channel at
    the agreed EUR prices, and `checkoutUrl` is the absolute EUR storefront checkout (US2-5).
  - With no EUR storefront address → `409 RFQ_CHANNEL_MISMATCH`, nothing written (US2-7).
  - A null-channel legacy quote keeps today's channel.

  Implement in `rfq-service.ts` `convertToOrder` (R-09).
  - Done: `convertToOrder` seeds on `rfq.salesChannelId ?? <request channel>`; on another channel
    than the request's, `checkoutUrl` is that storefront's absolute checkout (new dep
    `conversionChannels`: the delivery's `storefrontUrl` and `salesChannels.getById`), else
    `409 RFQ_CHANNEL_MISMATCH` (`{ salesChannelId, salesChannelName }`) before anything is
    written; the code left `UNRAISED_ERROR_CODES`. Test written first: red 2 failed / 2 passed
    against the old build (200 instead of 409; the basket on the PLN channel), green 4/4. The EUR
    storefront address comes from `STOREFRONT_BASE_URL` (stubbed); the channel setting is the
    first rung of the same resolver the e-mails use. Neighbours green: `conversion` 6,
    `place-order-from-quote-request` 16, `admin-prepare-customer-basket` 6, contract
    `customer-routes` 14.
- [x] T038 [PA] `ORD/src/backend/services/order-service.ts`: `ORDER_CURRENCY_MISMATCH` for baskets
  made from a quote, checked before totals are computed (contract §8).
  - Test `BT/integration/orders/place-order-currency-guard.test.ts`:
    - an EUR quote basket with a PLN delivery method → refused, nothing written (US2-8);
    - an EUR basket with an EUR delivery method → an EUR order (SC-003);
    - an ordinary basket → unchanged.
  - Done: `assertQuoteBasketCurrency` after the method-channel gate and before the first stock
    reservation, for `cart.sourceQuoteRequestId` only; the code left `UNRAISED_ERROR_CODES`. Unit
    `quote-basket-currency.test.ts` red 2 failed ("not a function"), green 2/2. Integration red 2
    failed / 1 passed against the old build (a `201` PLN order of EUR lines), green 3/3. The EUR
    method is the seeded one switched to EUR for that case (the probe channel ships from the
    default warehouse; product 102 gets a stock row).
- [x] T039 [P] [PA] File a public issue for the broader defect: an ordinary order takes the
  delivery method's currency and sums lines whatever their currency (R-09). Link it from
  research R-09.
  - Done: duplicate search (currency / order currency / multi-currency / delivery method) found
    none; filed as endora-commerce#2151 and linked from R-09.
- [x] T040 [PA] Changesets for `mod-orders` and `mod-quote-requests`. Upgrade-note entry:
  conversion uses the quote's channel.
  - Done: `.changeset/199-quote-request-parties-conversion-currency.md`; `0.114.0.md` (en, pl)
    section *Quote conversion and the order currency*, pinned.

**Verification**: `pnpm --filter backend exec vitest run test/integration/quote_requests/cross-channel-conversion.test.ts test/integration/orders/place-order-currency-guard.test.ts test/integration/quote_requests/conversion.test.ts test/integration/orders/place-order-from-quote-request.test.ts`.

---

## Phase 10 — Upgrade fill, docs, hardening (PA): FR-013

- [x] T041 [PA] `quote_request.fill_parties` (system actor, `parties-filled`, no notification)
  in `party-commands.ts`, and the CLI `QR/src/backend/cli/parties-fill.ts` (dry run, `--apply`,
  idempotent), registered in `QR/src/manifest.ts` `cliCommands`.
  - Test `BT/integration/quote_requests/parties-fill-cli.test.ts` (US1-15, US1-19): the dry run
    writes nothing; apply sets the preset and leaves several-link rows empty; one history event
    per row; zero notifications; a second run changes nothing.
  - Done: `makeFillQuoteRequestPartiesCommand` (`party-commands.ts`; sets only the empty payer to
    the branch's preset, version moved, `parties-filled` with actor `System`, no notification; a
    set payer or no preset writes nothing and skips the audit), `PartiesFillService` (one Command
    per quote, under a system scope; the dry run reads the preset only), the CLI
    `cli/parties-fill.ts` (`--apply`; any other argument exits 2) and `cliCommands` in the
    manifest (generated index and module reference regenerated). Unit: 3 cases red first
    ("makeFillQuoteRequestPartiesCommand is not a function"), green 23/23. Integration
    `parties-fill-cli` 4/4. **Deviation:** the integration file was written after the code, so
    its red run against a build without T041 could not be made meaningful (the package build
    without the CLI fails to resolve); the unit red stands for it.
- [x] T042 [P] [PA] Docs:
  - `QR/docs/quote_requests.md`: parties, currency, *What the PDF prints*, the CLI;
  - `RP/docs/related-payers/index.md`: the port;
  - `docs/docs/upgrading-an-instance/<next>.md` (en + pl): migration, `parties-fill` dry run
    then apply, conversion on the quote's channel, the order currency guard.
  - Done: `quote_requests.md` *Parties: branch, contact and payer* (`#parties`, with
    *Filling quotes that exist at the upgrade*, `#parties-fill`) and the payer in *What the PDF
    prints*; `related-payers/index.md` documents `relatedPayerLinkReadPort`;
    `upgrading-an-instance/0.114.0.md` *Quote request parties* (migration, fill, operators, API,
    module authors) before *Quote conversion and the order currency*. Polish for each, the
    generated module reference's CLI table included; pinned. `check:docs-translations` 0
    findings, `check:module-docs` 0 findings.
- [x] T043 [PA] Re-run the drift command (R-14) and rebase. Then run:
  - `pnpm -r run typecheck` and `pnpm -r run lint`;
  - `pnpm run check:naming && pnpm run check:language`;
  - `check:module-boundary`, `check:custom-field-writes`, the error-code routing tests;
  - `pnpm --filter backend run test:unit:fast`;
  - the contract and integration files of Phases 3 – 10.

  Record the commands and their results here.
  - **Partly done (block 3, 2026-12-02).** Skipped, moved to the release gate by the coordinator:
    the drift re-run and rebase, `pnpm -r run typecheck` / `lint`, `test:unit:fast` and the
    full-directory contract and integration runs (ci-pg gate). Run here instead:
    - `check:naming`, `check:language`, `check:module-boundary` (0 violations),
      `check:custom-field-writes` (0 findings), `check:error-translations` (0 violations,
      `unraisedStale=0`), `check:port-shape` (0), `check:docs-translations` (0 findings),
      `check:module-docs` (0 findings), `check-release-intent` (0 violations);
    - the error-code routing tests (`error-code-routing-equality`, `platform-error-code-block`,
      `error-code-migration-progress`, `check-error-translations`): 200 passed;
    - typecheck of `mod-quote-requests`, `mod-orders`, `contracts`, the backend tests, admin and
      storefront: no errors; ESLint over every touched TS file: 0 errors;
    - unit: `mod-quote-requests` `src/backend` 64 files / 962 tests, `contracts` 174 / 3443,
      `mod-orders` `src/backend/services` 28 / 182;
    - every contract and integration file this branch touched, one at a time on the final build:
      39 files, all green (summary `tmp/194/t043.summary` plus the three Phase 9 – 10 files).
  - **Left unticked at acceptance (2026-12-03).** What remains: the drift re-run and the rebase
    onto `origin/master` (see *Product-owner acceptance*, condition 2), then the repository-wide
    typecheck and lint and the contract and integration files on the rebased tip.
  - **Done (2026-12-04).** Rebased onto upstream master `72f980da9b` and renumbered to 199. The
    fork CI gate (PR bfluks/endora-commerce#28) on `6a1bffb022` is green, except two fork
    artefacts: `dco`, which cannot resolve origin/master on the fork, and `release:changeset`,
    which reports `violations=0` but refuses a verdict because the fork's master is stale at
    v0.106.0. The `ci-pg` run 47336381100 is green.

**Verification**: T041's file and T043's list, all green.

### Review checkpoint A — backend

When PA's Phase 10 is done, whatever the state of PB and PC: `qa-engineer`, `code-reviewer` and
`security-engineer` review the PA diff (Phases 1 – 10) in parallel, on a model other than the
author's.

**Security focus**:
- the PQ-3 disclosure through the candidates and branch-search routes (fields, gate, scope);
- the requester read across the subtree (T030);
- the system scope in `linkedPayers` and `listTree`;
- the conversion owner (T031).

Findings go back to PA. Checkpoint B starts only after A's findings are closed.

**Fix round (checkpoint A findings, built by PA)**:
- [x] D1 — cross-channel `checkoutUrl` from the channel's own `sales_channels.storefront_url` only,
  validated as an `https:` origin (`http:` outside production); absent or invalid → `409
  RFQ_CHANNEL_MISMATCH`, nothing written (`conversion-storefront.ts`, `cross-channel-conversion.test.ts`).
- [x] D2 — the P7 hand-over and the basket refusal cover any stored contact that is not a branch
  member (head-office, left the tree, deleted): `isBranchMember` (`party-commands.test.ts`,
  `change-parties.test.ts`).
- [x] D3 — `RFQ_CHANNEL_MISMATCH` token `unnamed` for a channel with no name (en, pl).
- [x] Security warn 1 — the History names a previous branch only to an operator who reaches it;
  payers and the current branch under the system scope (`partyIdsOf` split,
  `scoped-rep-head-office.test.ts`).
- [x] Review warn 1 — the PDF's parties read joins the `Promise.all` (no dangling rejection).
- [x] Review warn 2 — `parties-fill` catches each quote's failure (`failed=`, id and error code,
  exit `1`) and names each skip's real reason.
- [x] Review warn 3, 4 — the 0.114.0 upgrade note (en, pl) and the changesets, written for the
  consumer; `mod-quote-requests` and `mod-orders` are `minor`.
- [x] Review warn 5 — `pnpm run cli quote_requests parties-fill`, dry run and `--apply`, run for
  real against a database cloned from the test template with two seeded legacy quotes; switched
  off, the module's command exits `1` and writes nothing.
- [x] Notes — the orphaned docblock in `order-service.ts` moved to `deliveryMethodNotActive`; the
  currency guard also applies when any line carries a `quoteRequestId` (`isQuoteSourcedBasket`).

**Raw-SQL test state** (declared, checkpoint A note). The tests below set state with SQL where no
route or fixture writes it; each is the state the test is about, not a shortcut past a rule:
- tree placement, `organizations.parent_id` / `path` (no fixture nests an Organization):
  `change-parties`, `admin-prepare-customer-basket`, `first-response-payer`, `share-parties`,
  `scoped-rep-head-office`, contract `detail-parties`;
- the pre-upgrade row, `quote_requests.payer_organization_id = null`: `change-parties`,
  `first-response-payer`, `parties-fill-cli`, contract `party-candidates`;
- a legacy row with no channel, `quote_requests.sales_channel_id`: `cross-channel-conversion`,
  `place-order-currency-guard`;
- an account that left or was deleted or blocked, `customer_accounts.organization_id` /
  `organization_role_id` / `deleted_at` / `blocked_at`: `change-parties`,
  `admin-prepare-customer-basket`, `share-parties`, contract `detail-parties`;
- a terminal status, `quote_requests.status`: `change-parties`;
- a delivery method in another currency, `delivery_methods.currency`: `place-order-currency-guard`;
- a default address, `addresses.is_default`: contract `detail-parties`;
- the rep-assignment cleanup, `organization_sales_rep_assignments`: contract `party-candidates`,
  `scoped-rep-head-office`.

---

## Phase 11 — Admin UI (PB): FR-001 – FR-005, FR-009, FR-009a, FR-021, FR-022

- [x] T044 [PB] Component tests first (`admin/test/modules/quote_requests/`), then
  `QR/src/admin/pages/RfqCreatePage.tsx`:
  - a customer search through `branch-search` showing "branch — head office" (FR-003);
  - a payer select with the preset, which cannot be saved without a payer when there is no preset
    (R3-R1);
  - contacts grouped branch / head office, with a `no_rollup` hint;
  - each channel option shows its currency (FR-021), and only the branch's assigned channels are
    offered: a branch assigned only to the PLN channel gets no EUR option (US2-6).
  - Builds against contract mocks (the Phase 2 Zod schemas); the dev-stack walk waits for PA's
    Phases 5 – 7 (candidates, branch search, create, change parties).
  - **Closed**: the currency on each channel option (FR-021) was open after block 4, because the
    admin channel reply carried none. `OrganizationSalesChannelOptionSchema` now has an optional
    `defaultCurrency`, filled by the organizations module on
    `GET /api/v1/admin/organizations/:id/sales-channels` and `.../sales-channel-options`. The create
    screen shows it in each option (`rfqCreate.channelOption`) and under the field for the chosen
    channel (`rfqCreate.hint.salesChannelCurrency`). The assigned-channels-only rule (US2-6) is built
    and tested.
- [x] T045 [PB] `QR/src/admin/components/PartiesCard.tsx` on `RfqDetail.tsx`:
  - payer (address, "payer not set", fixed state, deleted), branch, and contact with its status;
  - shown once when payer equals branch;
  - currency next to the totals;
  - `ChangePartiesDialog.tsx` with every refusal's message (contract §3).

  An out-of-scope payer is shown as text, with no link to its card (PQ-3).
- [x] T046 [P] [PB] `RfqList.tsx`: payer, branch, contact and currency columns and filters,
  saved views (R3-R8), no cross-currency totals.
- [x] T047 [P] [PB] `RfqHistory.tsx` labels for the two events, and
  `QR/src/admin/document-blocks/QuoteParties.ts` canvas props.
- [x] T048 [PB] UI keys in `QR/i18n/{en,pl}.json` (UI keys only), then `check:language`.

**Verification**: `pnpm --filter admin exec vitest run test/modules/quote_requests`;
`pnpm --filter admin run typecheck`; lint.

## Phase 12 — Storefront (PC): FR-007, FR-023, FR-024

- [x] T049 [PC] Tests first. Quote list and detail in `SF/app/(account)/quote-requests/**` and
  `SF/components/rfq/**`:
  - payer (when present), branch and contact, shown once when payer equals branch;
  - currency next to every price;
  - convert follows an absolute `checkoutUrl` and shows the `RFQ_CHANNEL_MISMATCH` message.

  FR-023 covers the storefront only: the module's customer notifications (bell, centre, e-mail
  via `notifications/channel-adapters.ts`) carry the quote number and no price, so no template
  needs a currency case.

  Semantic colour tokens only.

  Done (block 4): parties on the detail (`components/rfq/RfqParties.tsx`), currency in the
  header and every price, absolute `checkoutUrl` validated against the channel storefront
  origins (`lib/quote-requests/checkout-url.ts`, followed by a server-side `redirect()`),
  `RFQ_CHANNEL_MISMATCH` and the `head_office_contact` refusal. Gaps: the customer **list**
  shows no parties, because `quoteRequestSummarySchema` carries payer and contact for the
  admin list only (its prices already carry `currency`).

  Closed after block 4: the `RFQ_CHANNEL_MISMATCH` sentence names the channel (FR-024). The URL
  still carries only the code; the name comes from the buyer's quote detail, whose customer reply
  now carries `salesChannelName` (the name the `409` gives, `quoteChannelName`), through
  `lib/quote-requests/error-notice.ts`. No name (none recorded, an unnamed channel, an older
  backend) says the sentence without one, and the `unnamed` token keeps its own sentence.
- [x] T050 [PC] Storefront i18n (pl + en) and typecheck.

**Verification**: `pnpm --filter storefront exec vitest run <the quote test files>`;
`pnpm --filter storefront run typecheck`.

### Review checkpoint B — UI

`endora-commerce-designer`, `qa-engineer`, `code-reviewer` and `security-engineer` review PB and
PC in parallel, on a model other than the author's, and walk US1 and US2 on the dev stack.

**Security focus**:
- the storefront follows the absolute `checkoutUrl` from the convert response: it must accept
  only an http(s) URL on a configured storefront origin of the platform (no open redirect);
- the new admin dialogs (`ChangePartiesDialog`, the create page's branch search): output encoding
  of foreign Organization names and e-mails, and no client-side bypass of the refusals.

**Fix round (checkpoint B findings)** — notes:
- D-6 skipped, no code change: `head_office_contact` is raised only on the customer convert route,
  so the customer reads it and the admin needs no operator copy for it.
- [x] D-8 — the storefront offers *Place order* only to a viewer of the quote's Organization
  (viewer's `organizationId` against the quote's); another one reads the refusal sentence instead,
  and the server's `409` stays the safety net.

### Product-owner acceptance

After checkpoint B's findings are closed: `product-owner` accepts FR-001 – FR-025 and US1 / US2
against the dev stack. Phase 13 starts only after acceptance.

**Acceptance record (2026-12-03, code commit `a8a251fc9f`): accepted with conditions.**

Run or read for this record:
- fork CI on `a8a251fc9f`: every check green except `dco` (the job cannot resolve its base ref;
  all 66 commits of `033367d36a..db06dc33b0` carry a `Signed-off-by`);
- the Postgres-backed run on `a8a251fc9f`: 41 contract and integration files, 0 failed, 314 tests;
  it includes the 17 contract and integration files this feature added or that the *FR → task →
  test* table names (`parties-*`, `share-parties`, `first-response-payer`, `change-parties`,
  `head-office-contact`, `admin-prepare-customer-basket`, `scoped-rep-head-office`,
  `list-parties-filters`, `cross-channel-conversion`, `command-port-parties`,
  `place-order-currency-guard`, contract `party-candidates`, `branch-search`, `change-parties`,
  `detail-parties`);
- run again here, one invocation per package: admin `RfqDetail.parties`, `RfqCreatePage.parties`,
  `RfqCreatePage.sales-channel`, `RfqList.parties`, `RfqDetail.validity` (91 tests); storefront
  `checkout-url`, `checkout-url.lookalikes`, `convert-action`, `rfq-error-notice`, `rfq-parties`,
  `rfq-detail-page`, `rfq-detail-actions` (116 tests); module unit `payer-candidates`,
  `recipient-eligibility`, `party-rules`, `customer-projection`, `party-projection`,
  `document/blocks/blocks`, `document/data-builder`, `line-currency`,
  `quote-request-merge-reassign.command` (117 tests). All green;
- the two dev-stack walks of checkpoint B (the second on `a8a251fc9f`) and the four reviews.

Per requirement: spec.md, *Clarifications*, session 2026-12-03 (product-owner acceptance).

Conditions (none needs new behaviour except, possibly, A-1):
1. **A-1, owner decision** — the PDF's buyer block prints the registered address; with payer =
   buyer that is also the payer's address on the PDF, against FR-006. Amend FR-006 or change
   `QR/src/backend/document/data-builder.ts` / `blocks/parties.ts`. Decide before the upstream PR.
   **Done.** Owner 2026-12-03: PDF prints the default billing address (FR-006 as written). The
   data builder now prints the branch's default billing address (`parties.branch.address`) in
   the buyer block, whether or not the buyer pays (`document/data-builder.test.ts`,
   `document/blocks/blocks.test.ts`).
2. **Rebase (T043)** — `origin/master` moved 259 commits past `033367d36a` (now `83c37ae25f`). A
   trial merge conflicts in `ORD/src/backend/services/order-service.ts` (the FR-024 currency
   guard; upstream made order placement one Command), in
   `QR/src/backend/commands/quote-request-merge-reassign.command.ts` (FR-015), in
   `ORG/src/backend/index.ts` and in the `0.114.0` upgrade note (en, pl, translation cache).
   After the rebase FR-015 and FR-024 are accepted only on a green re-run of
   `place-order-currency-guard`, `cross-channel-conversion`, `organization-merge-participant`
   and the merge-reassign unit test.
3. **Spec number** — upstream now has `specs/194-quick-order-partial-add`. Upstream already
   carries two `192-*` directories, so a shared number has a precedent; whether this directory,
   the changeset names and the upgrade-note anchor keep 194 is the maintainer's call (human).
   **Done.** Owner decision 2026-12-03: renumbered to 196 (195 is taken by an open upstream PR);
   the directory, the changesets, the code and test references and the 192 amendment line cite
   196, on the branch `feat/196-quote-request-parties`. Owner decision 2026-12-04: at the final
   rebase, renumbered again to the next free number, 199 (upstream took `specs/196-newsletter-consents`,
   197 and 198), on the branch `feat/199-quote-request-parties`; every reference above cites 199.
4. **Owner's manual test** (T051) covers what no walk reached: an order placed from a quote
   basket (US2-5, US2-8), a checkout completed on a second storefront origin with the buyer's
   session there, a scoped representative (US1-30), a UI create submit, and the one-time fill.

Notes on status honesty:
- T049 names the customer **list**; the list shows the currency and no parties. FR-007 is about
  the opened quote, so this is recorded in the spec as scope, not as a gap.
- Two titles in `parties-create.test.ts` carry the wrong scenario tag: the several-links submit
  (scenario 18) is tagged US1-13/14, and *Clone to quote* (scenario 14) is tagged US1-18. The
  assertions are right; a title fix can ride any later commit.
- Scenarios whose test does not name them: US1-22 (`head-office-contact.test.ts`, "accepts the
  quote, and converting it is refused"), US1-23 (`data-builder.test.ts`, "a shared request before
  its first response carries no payer"), US1-26 (`customer-projection.test.ts` and
  `change-parties.test.ts` US1-11), US1-32 (`admin-prepare-customer-basket.test.ts`), US2-4
  (`party-rules.test.ts` token `channel`, `line-currency.test.ts`; the strict
  `adminPatchQuoteRequestSchema` and `adminChangeQuoteRequestPartiesSchema` have no quote-level
  currency or sales-channel key).

Follow-ups after the merge (none blocks acceptance):
- a separate specification: placing an order from a quote in the Admin UI (P6);
- a possible specification: a head-office contact ordering for a branch (P2 = A, orders module);
- endora-commerce#2151, the order currency of an ordinary basket (T039);
- ~~the *Change customer* dialog on a draft: the Buyer field shows its placeholder, not the
  current buyer (designer);~~ done 2026-12-04 (owner manual test, item 2);
- ~~the storefront still offers *Submit again* to a viewer of another Organization (a head-office
  contact), where the server answers 404; hide it as *Place order* is hidden (designer);~~
  done 2026-12-03: hidden on the same condition as *Place order*, an unknown viewer keeps it
  (`storefront/test/rfq/rfq-detail-page.test.tsx`);
- ~~one price notation on the storefront quote page (designer);~~ done 2026-12-04 (owner manual
  test, item 7);
- the hint "Only a buyer the quote's payer pays for." reads stiffly (copy);
- ~~the shared core texts "Customer" / "Klient" on the create screen (copy)~~ done 2026-12-04
  (owner manual test, item 11: overridden locally); the list's search placeholder is unchanged;
- docs: `QR/docs/quote_requests.md` and the `0.114.0` note match what is built (D1, P7, the payer
  on the PDF); they do not say which address the buyer block prints, which follows A-1 (closed
  2026-12-03: the default billing address);
- operator docs: a sales channel's name is shown to customers in the FR-024 message, so it must
  be customer-safe (tech-writer);
- trim the customer reply's `parties` to what the storefront prints (architect; security note);
- the history actor literals should become a contract enum (architect);
- a test of the create screen's select width that does not assert class names (designer);
- the storefront total row shows an uppercase "ZŁ" (pre-existing CSS, not from this feature).

### Owner manual test 2026-12-04

Code comments cite "owner manual test 2026-12-04, item N". Commits are on
`feat/196-quote-request-parties`, `9844259777..6e7ede53e6` (hashes before the final rebase onto
`origin/master`; the commits are now on `feat/199-quote-request-parties`).

- [x] 1. Head-office accounts marked in the contact selects; groups "Konta oddziału" / "Konta
  centrali" / "Konta nabywcy": `deb344cf0b`, `e82ac1e56c`.
- [x] 2. The dialog on a draft shows the current buyer; Cancel is focused first only when the
  buyer search leads: `63046c638f`, `aa34b5c395`, `006834583b`.
- [x] 3. Only the refusal for a buyer the payer does not pay for: `0fa17699ec`.
- [x] 4. Neutral current-contact note first; "a contact is required" once touched and blank:
  `f32c46cbda`, `586df98e36`, `4e7d820439`.
- [x] 5. Prepare-basket confirmation title matches its button: `dfb62c7dd5`.
- [x] 6. Storefront heading "Strony oferty" / "Quote parties": `4e4cc9fa13`.
- [x] 7. Storefront unit prices in the totals' format: `36b8e3d01d`.
- [x] 8. History actor labels translated at render time: `d1f753eccd`, `90ab6fcbd5`.
- [x] 9. List currency filter as wide as its neighbours: `a7ac74c003`.
- [x] 10. Empty buyer search hint (name of 2+ characters or a full tax ID): `36d5fe0a35`,
  `721b7a3f11`.
- [x] 11. "Strony oferty" card, "Zmień strony oferty" dialog, "Zaktualizowano strony oferty"
  toast; core keys overridden, three unused `rfqCreate.*` keys removed: `54e7957b82`,
  `a940ddd98b`.
- Also: the create screen's contact and payer selects take the card's width (`45b6f81e5f`);
  tests `08df2a6b04`; changesets `e98b833e9d`, `6e7ede53e6`.

**T043 and T051 closed (2026-12-04).** The final rebase onto `origin/master` and the renumbering
to 199 are done (T043, ticked above); the upstream PR, endora-commerce#2291, merged as `84394b0f0`
(T051, ticked below). Two `specs/199-*` directories exist upstream, so cite this one by its slug,
`specs/199-quote-request-parties/`.

## Phase 13 — Release (PA)

- [x] T051 [PA] Remaining changesets (`mod-quote-requests` admin, `mod-related-payers`,
  `mod-organizations`, storefront).
  - Push to `fork` and open a fork-internal draft PR as the CI gate. Run the `ci-pg` run for the
    named contract and integration files.
  - The upstream PR opens after the owner's manual test. No merge without the owner.
  - **State (2026-12-04), closed by the merge of endora-commerce#2291 (`84394b0f0`).** Done: the changesets for `mod-quote-requests` (admin
    screens included), `mod-related-payers`, `mod-organizations`, `mod-orders`, `contracts`,
    `mod-i18n` and `admin-kit`; the storefront is a private package and takes none; the rebase
    (T043), the spec renumbered to 199, the fork draft PR with green CI on `6a1bffb022` (except
    the fork artefacts `dco` and `release:changeset`, see T043) and a green `ci-pg` run
    47336381100; the upstream PR, endora-commerce#2291, with every check green on its head
    `9fcef3662a`, `dco` and `release:changeset` included.

**Verification**: green fork CI on the exact tip, and a green `ci-pg` run.

---

## FR → task → test

| Requirement / scenario | Tasks | Main test |
|---|---|---|
| FR-001, US1-1 – 3a, R3-R1, hole 1 | T013, T017, T020, T022, T044 | `payer-candidates.test.ts`, `link-read-port.test.ts`, `parties-create.test.ts` |
| FR-002 | T035, T045, T049 | PDF block tests, admin and storefront tests |
| FR-003, US1-4 | T006, T018, T021, T044 | `branch-search.test.ts`, admin create test |
| FR-004, US1-5, US1-31 | T014, T022 | `recipient-eligibility.test.ts`, `parties-create.test.ts` |
| FR-004b, US1-5a/5b, R3-R2 | T014, T016, T024, T030 | `share*.test.ts`, `head-office-contact.test.ts` |
| FR-005, US1-6, US1-30, PQ-3 | T020, T021, T033, T046 | `party-candidates.test.ts`, `list-parties-filters.test.ts` |
| FR-006, US1-7/7a, US1-23 | T034, T035 | `detail-parties.test.ts`, PDF block tests |
| FR-007, US1-8, US1-17 | T034, T049 | `detail-parties.test.ts`, storefront tests |
| FR-008, US1-9 | T009, T022 | `parties-create.test.ts` |
| FR-009, US1-10, R3-R3 | T015, T028, T029 | `change-parties.test.ts` |
| FR-009a, US1-11, 20, 21, 24, 26 | T015, T028 – T030, T036 | `change-parties.test.ts`, `head-office-contact.test.ts`, projection tests |
| FR-009b, US1-22 | T003, T031 | `head-office-contact.test.ts` |
| FR-010 | T032 | serialisation test |
| FR-011, US1-13, 14, 16, 18, 25 | T022, T025 | `parties-create.test.ts`, `first-response-payer.test.ts` |
| FR-012, US1-12 | T024, T025 | `share*.test.ts`, `first-response-payer.test.ts` |
| FR-013, US1-15, 19 | T009, T041 | `parties-migration.test.ts`, `parties-fill-cli.test.ts` |
| FR-014, US1-27 | T013, T019, T020, T024 | `payer-candidates.test.ts`, `party-candidates-service.test.ts`, `share*.test.ts` |
| FR-015, US1-28 | T011, T032 | merge participant test, serialisation test |
| FR-016, US1-29 | T004, T023 | `command-port-parties.test.ts` |
| FR-020, FR-025, US2-2, 4 | T009, T022, T026 | `parties-migration.test.ts`, line guard test |
| FR-021, US2-1, 6 | T022, T044 | `parties-create.test.ts`, admin create test |
| FR-022, US2-3 | T033, T046 | `list-parties-filters.test.ts` |
| FR-023 | T034, T049 | storefront tests |
| FR-024, US2-5, 7, 8, SC-003 | T037, T038, T039 | `cross-channel-conversion.test.ts`, `place-order-currency-guard.test.ts` |

## Dependencies

```text
T001 ─▶ Phase 2 ─┬─▶ Phases 3–6 ─────────────▶ Phase 7 ─▶ 8 ─▶ 9 ─▶ 10 ─▶ Checkpoint A
T003 (spike) ─────┼── in parallel with 2–6 ──▶┘ (must be done before Phase 7)
                  ├─▶ Phase 11 (PB, contract mocks; dev-stack walk after PA Phases 5–7) ─┐
                  └─▶ Phase 12 (PC) ─────────────────────────────────────────────────────┴▶ Checkpoint B (after A closed)
                                                                                            ─▶ PO acceptance ─▶ Phase 13
T002: done (7d6797b364).
```

## Commits

Conventional, scoped `(199)` or by module, signed off (`git commit -s`, DCO). No AI trailers.
