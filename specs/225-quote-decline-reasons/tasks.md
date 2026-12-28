# Tasks: Quote decline reasons and customer change requests

**Input**: [spec.md](./spec.md), [plan.md](./plan.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/)

**Rules for every task.** Write the failing test first and see it fail for the right reason. A test proves one behaviour at the one layer named. Extend the named file before adding one. Do not test
wording, constants or whole manifests. A claim that nothing happens needs a positive control. Build a package after editing it, before another workspace reads it. Run only the
named files, with at most 2 workers. No client name, ticket id or host name anywhere.

**Every pull request also has**: a changeset per published package (`.changeset/225-*.md`, written for the consumer), EN and PL strings together, generated files regenerated
(`composer:generate`, `manifests:generate`) and committed, typecheck and lint of the touched packages, and its upgrade note (R-17). For new routes or reply fields: `backend/test/fixtures/openapi-baseline.json`, checked by
`backend/test/contract/kernel/openapi-baseline.test.ts` `[PG]`. For an edited docs page: its PL page and `pnpm --filter backend run docs:translations:pin <page>`. For a new file in `backend/test`: it must need the harness, else it belongs in the package
(`check:test-ownership`). Do not edit `AGENTS.md`.

## Format: `[ID] [P?] [Stream] Description (requirements)`

`[P]` = may run beside its neighbours. Streams: **Q** backend, **A** admin, **S** storefront, **C** CRM. `[PG]` = needs the test services.

| Short | Path |
| --- | --- |
| `CT` | `packages/contracts/src` |
| `QR` | `packages/modules/quote_requests` |
| `CRM` | `packages/modules/crm` |
| `CTT`, `IT` | `backend/test/contract`, `backend/test/integration` |
| `AT`, `ST` | `admin/test/modules/quote_requests`, `storefront/test` |

## New `[PG]` files

`~/.claude/delivery/test-standard.md` asks why an existing file cannot host the case. Four files are new; every other `[PG]` case extends an existing one.

| New file in `IT/quote_requests` | Why |
| --- | --- |
| `decline-reasons-migration.test.ts` | runs migrations down and up over rows seeded in the old schema; each migration suite here owns its database |
| `decline-reasons.test.ts` | the list's Commands and their races against a decline hold two connections and need an empty, then a filled, platform-wide list, which would make every other suite's declines require a reason |
| `change-request.test.ts` | a transition table and two-connection races. `negotiation-loop.test.ts` hosts the nearest flow, but must stay unedited as the evidence for SC-004 |
| `decline-report.test.ts` | exact totals for three readers and two time zones; any other suite's quotes would change them |

## Streams and ownership

| PR | Stream | Owns | Parallel with |
| --- | --- | --- | --- |
| 1, 2 | Q, in sequence | `CT/{quote-requests,errors}.ts`, `QR/src/{migrations,backend}`, `QR/src/admin/{lib/labels.ts,pages/RfqHistory.tsx}` | 3 |
| 3 | S | list method and list route in `QR/src/backend`, its query in `CT/quote-requests.ts`, `storefront/app/(account)/quote-requests/{page.tsx,closed/}` | 1, 2 (overlap: plan, *Shared files*) |
| 4 | S | `storefront/{app/(account)/quote-requests/[id],components/rfq}` | 6, 7, 8 |
| 6 | A | `RfqList.tsx`, `DeclineReportPage`, filter and report services | 4, 7; one at a time with 5 and 8 |
| 7 | C | `CRM/**`, `CT/crm.ts` | 4, 5, 6, 8 |
| 8 | A | `RfqDetail.tsx` | 4, 7 |
| 5, **last** | A | `DeclineReasonsPage`, its routes | 7 |

The bundles, `QR/src/manifest.ts` and the module page are shared: keep each edit in one block and rebase before pushing.

---

# PR 1 — Reasons, backend

## Phase 1 — Contracts, schema, list

- [ ] T001 [Q] Drift: `git fetch`; look for changes since `339b63960e` in the files of plan.md *Source Code*; check that spec id 225 is free; repeat the search for writers of *Canceled* (R-03) and add any new one there.
- [ ] T002 [Q] Failing tests in `CT/quote-requests.test.ts`: cancel and reject bodies take `reasonCode` and still parse without it; a code of 65 characters, one with a capital letter and an empty one are refused; a reason name of 121 characters and a blank default name are refused. (FR-002, FR-012, FR-015)
- [ ] T003 [Q] Contracts: reason schemas, `reasonCode` (`^[a-z0-9_]{1,64}$`, one schema for body, command port and list query), `declineReason` and `canceledBy` on replies and history, record and port fields with the corrected comment of `canceledBy` (contracts/admin-api.md §1–3, events-and-ports.md §2–3); the five decline-reason error codes in `CT/errors.ts`, the manifest's `errorCodes`,
  `errors.<CODE>` in both bundles, `MINTED_ERROR_CODES` in `backend/test/fixtures/error-code-routing/reference-ledgers.ts`. (FR-002, FR-011, FR-023, FR-062)
- [ ] T004 [Q] [PG] Failing test `IT/quote_requests/decline-reasons-migration.test.ts` (new, see above). `canceled_by`: from the payload; from an administrator actor and from a customer actor without a payload; from the latest of two entries; **null for an entry that names nobody**, for an invalid `canceledBy` without an actor, and without an entry. A quote created long ago and cancelled by an open transaction during the scan, committed while the migration waits for the table, is filled by the second pass.
  Text, `version` and `updated_at` unchanged; the table is empty; `down()` refuses while a reason is stored. **The repair SQL of data-model §5**: a row left null by the previous release is filled by the same rule, an unknown closer stays null, a second run changes nothing. (FR-004, FR-020, FR-024, FR-041, DR-18)
- [ ] T005 [Q] Migration (`pnpm --filter backend run migration:new -- --module quote_requests --name decline_reasons`), entity `quote-decline-reason.entity.ts`, columns on `quote-request.entity.ts`, per data-model.md §1, 2, 5, 6: both backfill passes, then the partial indexes; foreign key and checks `not valid`. (FR-003, FR-004)
- [ ] T006 [Q] [PG] Failing test `IT/quote_requests/decline-reasons.test.ts`: code derived, suffixed and unchanged by a rename; order of adding; a name taken in another case and by an archived row; two adds of one name at once give one row; delete refused while a quote uses it, a *Completed* one
  included, **and one of an Organization the caller may not reach and one hidden by the visibility setting**, with the code *in use* and not a 500; an unused one is deleted; archive twice writes one audit entry. (FR-001 – FR-003, FR-005, FR-060)
- [ ] T007 [Q] `services/decline-reason-service.ts` (list, five Commands; advisory key through `hashtextextended`; the in-use count in system scope) and wiring. No write route yet. (FR-001 – FR-005, FR-060)

**Verification**: `CT/quote-requests.test.ts` (unit: shapes); `IT/quote_requests/{decline-reasons-migration,decline-reasons}.test.ts` (integration: backfill, uniqueness, in-use).

## Phase 2 — Decline and cancel with a reason

- [ ] T008 [Q] [PG] Failing tests in `IT/quote_requests/decline-reasons.test.ts`: an add, and an archive, held open while a required decline runs, each judged by the committed list; a refused decline leaves status, history and notifications as they were; the draft discard and the command port succeed without a reason
  while one is active; a named archived reason is refused on every path, the port included; expiry and supersede store none; withdrawing an unanswered request and declining a lapsed offer still
  succeed and store the reason. **Order of refusals, for reject and cancel**, over HTTP with an unknown `reasonCode`: an unknown, a malformed, an unshared (reject), a foreign and a 222-hidden (cancel) id answer 404 with one identical body; a superseded and a closed quote answer their own code;
  as control the visible open quote answers the 422. The Command with `requireDeclineReason` on (both HTTP paths have it off in this PR) and no reason refuses the visible open quote with `RFQ_DECLINE_REASON_REQUIRED`. The 404 comes while another transaction holds the list lock, so no lock was waited for. (FR-010, FR-011, FR-013 – FR-016, FR-065)
- [ ] T009 [Q] `services/decline-reason-check.ts` (order of R-05: 404 on the plain read, status and version, list lock with the reason, row lock with all of it judged again) called by the buyer and admin Commands, with the flag `requireDeclineReason` **off on both HTTP paths**; store `decline_reason_id` and `canceled_by`; pass `reasonCode` through routes, `rfq-service.ts`, `rfq-admin-service.ts` and the command port.
  Who may close, and when, stays. (FR-010 – FR-016, FR-065)
- [ ] T010 [Q] Failing unit tests: `quote-request-audit-sentinels.test.ts` (neither comment nor reason name in the entry of a decline or cancel; code and `hasReason` present); `customer-projection.test.ts` (an operator's reason is shown, an id is not; no recorded closer names nobody); `channel-adapters.test.ts` (name in the recipient's language and comment in `reason`; the comment
  alone; HTML in a comment escaped by the rendered template); `quote-request-read-port.test.ts` (column first; for a null the event by the rule of data-model §5; **an event that names nobody gives null, not `admin`**). Failing UI case in `AT/RfqDetail.history.test.tsx`: the reason stands above the comment, and an entry without a reason is as today. (FR-020 – FR-022, FR-025, FR-060, DR-18)
- [ ] T011 [Q] Audit state and keys; customer and history projections with the live name; `reasonCode` on `rfq.canceled.v1` from both emitters (`rfq-service.ts` for the customer, the cancel Command for the operator); read port from the column with the event as fallback, its last fallback `admin` removed (R-06); composed `reason` in `facts()`; `RfqHistory.tsx` shows the reason above the comment. (FR-020 – FR-025, FR-060)
- [ ] T012 [Q] [PG] Reads. Failing first: `CTT/quote_requests/customer-routes.test.ts` (active reasons only while signed in, archived ones absent, name falls back to the default; a closed quote's `declineReason` and `canceledBy`); `CTT/quote_requests/admin-routes.test.ts` (**`declineReason` and `canceledBy` in list and detail** of a cancelled quote, null for an unrecorded closer, absent on an open one; **`declineReason` on the history entry**);
  `read-only-role.contract.test.ts` (list readable with `rfqs:read`); `IT/quote_requests/read-port-share-cancel.test.ts` (the record's reason and closer; `reasonCode` on `rfq.canceled.v1` for a decline and for a cancel, null without one); `QR/src/backend/route-permissions.test.ts` (one GET more, gate exactly `rfqs:read` or `rfqs:handle`).
  Then `GET …/decline-reasons` on both sides, declared before `/:id`. (FR-005, FR-020, FR-021, FR-023, FR-025, FR-044, FR-064)
- [ ] T063 [Q] Docs of PR 1: module page EN and PL with its pin (reasons, `reasonCode`, events, port, the null closer, error codes); changeset and upgrade note with repair statement 1 and when to run it. (FR-061, FR-062)

**Verification**: `decline-reasons.test.ts` (integration: races, refusals, order, paths); the four unit files of T010 and `route-permissions.test.ts`; `AT/RfqDetail.history.test.tsx` (UI); `CTT/quote_requests/{customer-routes,admin-routes,read-only-role.contract}.test.ts` (contract: access, shape); `IT/quote_requests/read-port-share-cancel.test.ts`. SC-004: `CTT/quote_requests/{customer-routes,admin-routes,quote-request-command-port,expiry-enforcement}.test.ts` and `IT/quote_requests/negotiation-loop.test.ts`
pass with no existing case edited. Database review and security review (plan, *Security points*) before merge.

---

# PR 2 — Change request, backend

## Phase 3 — State, Command, races

- [ ] T013 [Q] **Merge gate (R-01).** Add the `@extensible unknown values: …` marker to `RfqEventType` and `QuoteRequestHistoryEntryKind` in `CT/quote-requests.ts`, add `change-requested` and `change_requested`, and update the pinned count in `CT/quote-requests.test.ts` (284). Run
  `check:release-intent -- --since v0.117.0` with the members alone, then with the markers. No violation: merge. From the members: ship the markers alone and wait for their tag. Only from the markers: drop them. (FR-061)
- [ ] T014 [Q] Contracts: `request-change` body (comment trimmed, 1–2000), `beingChanged`, `changeRequest`, record fields, two events, three error codes with ledgers and both bundles. Test the body's bounds first in `CT/quote-requests.test.ts`. (FR-030, FR-031, FR-033, FR-062)
- [ ] T016 [Q] [PG] Failing test `IT/quote_requests/change-request.test.ts` (new, see above): a table over quotes *Created from admin* and customer requests — asking ends the wait and keeps the status and the validity date; refused when unanswered by the seller, closed, accepted, already asked, or on an older revision; accepted after the validity date; accept refused with `RFQ_BEING_CHANGED`,
  decline allowed; revision, approve, cancel, decline, expiry, supersede and order completion each end the state; a second request after an answer; *Submit again* does not end it; a merge keeps it; the customer cannot edit the quote's lines meanwhile, whoever created it. **Order of refusals** for the request, and for accept on a quote being changed: an unknown, malformed, unshared and foreign id
  answer one identical 404; as control the customer's own quote answers `RFQ_CHANGE_ALREADY_REQUESTED` and `RFQ_BEING_CHANGED`. In `decline-reasons-migration.test.ts`: `down()` refuses with a change request stored and otherwise leaves a check that still takes `superseded`; repair statement 2 clears a revised quote, leaves an unanswered request, and a second run changes nothing. (FR-016, FR-030 – FR-033, FR-036, FR-065)
- [ ] T017 [Q] [PG] Failing races in the same file, both orders each: against accept, a second request, a revision, cancel, expiry and supersede. One is stored, the loser's code names the reason, a closed quote never reads as being changed. An operator's save with a stale `If-Match` answers `VERSION_CONFLICT`; **the same save without `If-Match` is accepted and ends the state**. (FR-031, FR-033, FR-037, SC-006)
- [ ] T015 [Q] Migration `change_requests`, entity columns, event type; `services/change-request-state.ts` with the one definition as function and SQL. (FR-030, FR-032)
- [ ] T018 [Q] First a failing case in `change-request.test.ts`: the payloads of `rfq.change_requested.v1` and `rfq.change_answered.v1` hold the numbers and ids of the contract, and a comment with a unique marker is in neither. Then `commands/change-request-command.ts`; the option of `transition-lock.ts` that names the reason; accept guard and `requestChange` in `rfq-service.ts`; the modify Command clears the state. (FR-030 – FR-033, FR-036, FR-037, FR-060, FR-065)
- [ ] T019 [Q] [PG] Failing cases in `IT/quote_requests/supersede-on-share.test.ts`, each with a quote shared on *keep open*. Being changed and visible: the older quote awaits again with the same revision, the customer can accept it, `rfq.change_answered.v1` is emitted once. **Not being changed**: an unanswered *Pending* request keeps `awaiting` false and version, writes no audit entry and event, and accept answers `RFQ_NOT_QUOTED`
  (US2.12); an *Approved* and an awaiting one stay as they were. **Hidden by 222, or out of reach** (US2.11): the share succeeds, the older quote's row and history are unchanged, its audit has no entry, accept answers `RFQ_BEING_CHANGED`. A failed share leaves it being changed. In `IT/quote_requests/supersede-races.test.ts`, with its `hold`: change request against keep-open share, both orders, as R-05 describes.
  Then the child Command in `share-command.ts`: conditions on the locked rows, its own `for update` and a fresh read. (FR-032, FR-033, DR-14, SC-006)

**Verification**: `IT/quote_requests/{change-request,supersede-on-share,supersede-races,decline-reasons-migration}.test.ts` (integration: transitions, races, repair); `CT/quote-requests.test.ts` (unit: bounds); the gate of T013.

## Phase 4 — Surfaces, notifications

- [ ] T020 [Q] Failing tests: `notification-matrix.test.ts` (the new row, as in contracts/notification-matrix-amendment.md); `channel-adapters.test.ts` (comment in the e-mail, escaped; in none of bell, centre or push); `quote-request-audit-sentinels.test.ts` (no comment in the entry). (FR-034, FR-035, FR-060)
- [ ] T021 [Q] Matrix row, sentences, e-mail default, manifest template with its variables, recording in the Command. (FR-035, FR-062)
- [ ] T022 [Q] [PG] Failing cases: `CTT/quote_requests/customer-routes.test.ts` (route needs a session; **another Organization's, an unshared and an unknown id answer 404 with one body, before the 409 a visible quote gets**; a shape with comment for the customer); `CTT/quote_requests/admin-routes.test.ts` (**`beingChanged` in list and detail; `changeRequest` with comment, time and author in the detail while being changed, null after the answer; history kind with `note`**);
  `IT/quote_requests/draft-edit-rate-limit.test.ts` (the 31st `request-change` of one quote in a minute is 429, another quote is served); `IT/quote_requests/notification-off-state.test.ts` (bell off: the request is stored, its record closed); `IT/quote_requests/off-state.test.ts` (module off: the
  new routes are gone, back with data). (FR-030, FR-034, FR-063 – FR-065)
- [ ] T023 [Q] Route with the `preHandler` limiter, list and detail replies, history kind, customer event projection. (FR-030, FR-034)
- [ ] T024 [Q] [PG] Expiry: a case in `IT/quote_requests/expiry-rules.test.ts` that a change request restarts the clock, and that a validity date ahead protects the quote. Change code only if it fails. (FR-036)
- [ ] T025 [A] Failing cases in `AT/RfqDetail.history.test.tsx` (entry with its comment as text) and `AT/RfqList.sharing-filter.test.tsx` (badge). Then the label, `RfqHistory.tsx`, and the status cell of `RfqList.tsx`; the storefront's event label. If `rfqListStatus` (`fix/rfq-list-status-origin`) is on master by then, add a `beingChanged` kind that is tested first, with a case in `rfq-list-status.test.ts`: it would show such a quote as *Awaiting customer*. If this merges first, the rebase of that branch adds the kind. (FR-030, FR-034, FR-062)
- [ ] T026 [Q] Docs of PR 2: module page EN and PL with its pin (change request, events, port, error codes; an API save without a version counts as the answer); changeset and upgrade note with repair statement 2, and that code rolled back lets a customer accept a quote being changed. (FR-037, FR-061, FR-062)

**Verification**: unit files of T020; `CTT/quote_requests/{customer-routes,admin-routes}.test.ts` (contract); `IT/quote_requests/{draft-edit-rate-limit,notification-off-state,off-state,expiry-rules}.test.ts`; `AT/{RfqDetail.history,RfqList.sharing-filter}.test.tsx` (UI).

**Checkpoint: backend review** — code, QA, security, database.

---

# PR 3 — Storefront sections

## Phase 5 — Current and Closed

- [ ] T027 [S] [PG] Failing cases in `CTT/quote_requests/customer-routes.test.ts`, with a customer of their own so that the counts are exact: all seven statuses fall in the right section; the counts leave out unshared quotes and a colleague's; the answer without `section` is unchanged; an unknown section is 400. (FR-038 – FR-040, FR-064, SC-004)
- [ ] T028 [S] Contract types, the optional query, `#listSummaries` with one `where`, and the counts. (FR-038, FR-040)
- [ ] T029 [S] Failing test `ST/rfq/rfq-list-sections.test.tsx` (no existing file renders the list's navigation): current first, both counts, the open section marked, empty sentences. (FR-038)
- [ ] T030 [S] `page.tsx`, `closed/page.tsx`, one shared list component, `lib/api/rfq.ts`, EN and PL messages. (FR-038, FR-039, FR-062)
- [ ] T031 [S] Changeset and upgrade note: the *Closed* section appears on upgrade. (FR-061)

**Verification**: `CTT/quote_requests/customer-routes.test.ts` (contract: split, counts, unchanged default); `ST/rfq/{rfq-list-sections,rfq-list-total}.test.tsx` (UI).

---

# PR 4 — Storefront answers

## Phase 6 — Decline window, ask for a change

- [ ] T032 [S] Failing cases in `ST/rfq/rfq-detail-actions.test.tsx`: reasons offered in order; none offered when there are none; being changed has *Reject* and no *Accept*; *Ask for a change* only while awaiting, also past the date. (FR-010, FR-030, FR-033)
- [ ] T033 [S] Failing test `ST/rfq/rfq-answer-dialogs.test.tsx` (clicks and kept input, so `// @vitest-environment jsdom` as in `ST/checkout/coupon-keeps-checkout-form.test.tsx`): confirming without a reason sends nothing and says so; a *required* or *unavailable* refusal reloads the reasons and keeps the comment; an empty change comment sends nothing. (FR-010, FR-011, FR-030)
- [ ] T034 [S] Client dialogs on `ModalDialog`, server actions, `lib/api/rfq.ts`, error sentences. (FR-010 – FR-013, FR-030, FR-031, FR-033)
- [ ] T035 [S] Failing cases in `ST/rfq/rfq-detail-page.test.tsx`: closed by the customer's side or by the seller, reason and comment; **closer not recorded: canceled, and nobody named**; an old quote's text as today; the being-changed notice with the comment. Then the page, badge and history. (FR-021, FR-024, FR-030, FR-034)
- [ ] T036 [S] [PG] **Turn the requirement on for customers.** Failing cases first in `CTT/quote_requests/customer-routes.test.ts`: `RFQ_DECLINE_REASON_REQUIRED` while an active reason exists, and not once it is archived. Then the flag on the reject route. (FR-010)
- [ ] T037 [S] EN and PL messages; storefront docs; changeset. (FR-062)

**Verification**: `ST/rfq/{rfq-detail-actions,rfq-answer-dialogs,rfq-detail-page}.test.tsx` (UI); `CTT/quote_requests/customer-routes.test.ts` (contract: the refusal).

---

# PR 5 — Reasons screen (merged last)

**Merged and released after PR 4 and PR 8, or in one release with them** (FR-066, DR-19). It may be built earlier. Listed here to keep the task numbers.

## Phase 7 — Permission, routes, screen

- [ ] T038 [A] [PG] **Merge gate (FR-066).** The branch is rebased on a master that holds T036 and T060, or this pull request waits; the pull request names both commits, and on that base `AT/RfqDetail.cancel-dialog.test.tsx` and the *required* cases of `CTT/quote_requests/{customer-routes,admin-routes}.test.ts` pass. Failing cases in `CTT/quote_requests/admin-routes.test.ts`: the five writes with the new permission, refused with `rfqs:handle` alone; 404, *name taken* and *in use*; the list readable with the new permission alone. (FR-001, FR-044, FR-066)
- [ ] T039 [A] First extend `QR/src/backend/route-permissions.test.ts`: the five writes under `/decline-reasons` are gated by exactly `{ all: ['rfqs:manage_decline_reasons'] }`, named one by one; **every other write still by exactly `rfqs:handle`**; `GET /decline-reasons` by any of the three codes, every other GET as before. Then write routes; permission in the manifest, `adminRoles.permission.<code>` in both bundles; `requires` as advice only. (FR-001, FR-044)
- [ ] T040 [A] Failing test `AT/DeclineReasonsPage.test.tsx`: add, rename, archive, restore, delete send the right request; the first active and the last archived ask first; the server's refusal is shown and the form kept; archived rows on request. (FR-001, FR-002, FR-006)
- [ ] T041 [A] `DeclineReasonsPage.tsx`, route and navigation in `QR/src/admin/index.ts`, `api` calls. (FR-001, FR-002, FR-006)
- [ ] T042 [A] Palette action; its case in `admin/test/unit/palette-coverage.test.ts`; the screen, route and action in `IT/quote_requests/off-state.test.ts`. (FR-045, FR-063)
- [ ] T043 [A] Module page EN and PL with its pin; changeset and upgrade note: the first active reason makes one required for customers, for operators cancelling a shared quote, and for API clients of both routes. (FR-006, FR-061, FR-062)
- [ ] T062 [A] Walk [quickstart.md](./quickstart.md) on a running stack that has every pull request, in EN and PL, at phone width too, and record what was seen in the pull request. (SC-001, SC-002, SC-005)

**Verification**: `CTT/quote_requests/admin-routes.test.ts` (contract: permission, codes); `route-permissions.test.ts` (unit: gates); `AT/DeclineReasonsPage.test.tsx` (UI); `palette-coverage.test.ts`; `IT/quote_requests/off-state.test.ts`; the gate of T038.

**Checkpoint: acceptance** — after this, the last pull request, the product owner accepts against the coverage table.

---

# PR 6 — Filters and report

## Phase 8 — Find and count

- [ ] T044 [A] [PG] Failing test `IT/quote_requests/decline-report.test.ts` (new, see above): counts per reason and side; no reason; discarded draft, order-completed, *Expired* and *Superseded* quotes left out; closer not recorded in no row, under its own number and in the total; days at a zone's midnight and with `analytics` off. **Each linked count equals the total of the list read with that count's link**, which holds `status=Canceled`, for an administrator who sees all, one
  narrowed by the visibility setting, and one by reach, each with a hidden quote as control. **A reader whose reach is empty gets zeros**, while the same data gives the first reader numbers. (FR-041 – FR-043, FR-063, SC-003)
- [ ] T045 [A] [PG] Failing cases in `CTT/quote_requests/admin-list-paging.test.ts`: `beingChanged`; `closedBy` with an unshared draft and with an unrecorded closer, which neither value matches; a reason, archived too, and not on a quote an order has completed since; **an unknown code gives an empty list while quotes without a reason exist**; no reason; a period over the three closed statuses, combined with status and organization; bad combinations 400. The report route with `rfqs:read`, without it, and with a reversed range. (FR-041, FR-042, FR-044)
- [ ] T046 [A] First `QR/src/backend/route-permissions.test.ts`: one GET more, gate exactly `rfqs:read` or `rfqs:handle`. Then `quote-closure-filter.ts`, `reporting-time-zone.ts`, `decline-report-service.ts`, list query, route before `/:id`; reach (`reachesNoOrganization` first, as in `rfq-admin-service.ts`) and visibility in the report's own SQL, no cast on an indexed column; the `analytics` edge in the manifest. (FR-041 – FR-044)
- [ ] T047 [A] Failing tests: `AT/RfqList.closure-filters.test.tsx` (filters read from the address, sent, shown as chips, cleared) with a case in `AT/RfqList.saved-views.test.tsx`; `AT/DeclineReportPage.test.tsx` (period sent; every link carries `scope=all`, sharing, `status=Canceled` and its own filter; *closer not recorded* is no link, nor is the total of the null row while it is above 0; the grand total is one; error with retry). Then the list controls and `DeclineReportPage.tsx`. (FR-041, FR-042)
- [ ] T048 [A] Measure with `explain (analyze, buffers)` on 100 000 quotes, for an unrestricted and a narrowed reader, with a **one-week period in years of data**: the report, which must use `quote_requests_canceled_at_idx`; the list's period filter over shared *Canceled*, over unshared *Canceled*, over *Expired*, over *Superseded*, and over all closed; the reason and *being changed* filters. Record the plans in research R-11. A case over its threshold gets its own partial index in this pull request. (FR-041, FR-042)
- [ ] T049 [A] Palette action with its coverage and off-state cases; module page EN and PL; changeset. (FR-045, FR-062, FR-063)

**Verification**: `decline-report.test.ts` (integration: SQL, visibility, agreement); `admin-list-paging.test.ts` (contract: parameters, access); the three UI files; `route-permissions.test.ts`. Security review: counts as an oracle.

---

# PR 7 — CRM

## Phase 9 — Repeating triggers

- [ ] T050 [C] Failing unit cases: `quote-triggers.test.ts` (what the record owes: being changed, answered, closed since); `quote-led-seed.test.ts` (new stage, mappings and edges; an existing stage of another kind leaves the trigger unmapped); `triggerReason` with name and comment, name only, comment only, neither, and over 2000 characters; nothing published for a customer. (FR-050 – FR-052)
- [ ] T051 [C] `CT/crm.ts` with its pinned count (`crm.test.ts` 1216), domain files, sentences and stage names in both bundles. (FR-050 – FR-052, FR-062)
- [ ] T052 [C] [PG] Failing case in `IT/crm/migration.test.ts`: the new table takes two occurrences of one trigger and refuses a repeated settled one; **after the migration the statement of the previous release (`on conflict (opportunity_id, trigger_code) where outcome <> 'skipped'`) still works on `crm_quote_trigger_outcomes`**; `down()` refuses with a row in the new table. Then migration `quote_change_outcomes` and its entity, also in `backend/test/helpers/package-entities.ts` and `backend/test/unit/tenancy/transitive-parent-chains.test.ts`. (FR-050)
- [ ] T053 [C] [PG] Failing cases in `IT/crm/quote-led-triggers.test.ts`: ask, revise, ask, revise moves the card four times; the same event twice moves it once; an answer handled before its request leaves the card answered; a keep-open share moves it; unmapped moves nothing and is settled; a missed event is applied by the sweep only while it still holds; the same refusal of request 1 is recorded once, and that of request 2 again. **Interleaving, both orders, two connections**:
  `change_requested` against a decline whose trigger is unmapped, against one ignored because the opportunity is closed, and against an answer that finds the card already at its stage; the card never ends in *Being changed*. (FR-050)
- [ ] T054 [C] `quote-trigger-outcomes.ts` (table by occurrence; settled lookup, overtaken check and `repeatsLatestSkip` with it; **`quoteTriggerOutcomeCommand` locks the opportunity for every trigger and judges again**), `quote-trigger-service.ts` with `catchUp`, `opportunity-transition-service.ts`; the two subscriptions through `ctx.subscribe` in `index.ts`. (FR-050)
- [ ] T055 [C] [PG] Failing cases: `IT/crm/quote-led-events.test.ts` (an operator's cancel publishes the stored text, a decline publishes none; a quote whose cancel entry names nobody moves the card as *canceled* and publishes none); `IT/crm/quote-led-seed.test.ts` (an installation with the seed mark gains nothing); `IT/crm/quote-led-off-state.test.ts` (CRM off and mode off: a change request succeeds, no outcome). (FR-051, FR-052, FR-063)
- [ ] T056 [C] The CRM page EN and PL: mapping the two triggers by hand where the mode was already on; changesets. (FR-051, FR-061, FR-062)

**Verification**: unit files of T050; `IT/crm/{migration,quote-led-triggers,quote-led-events,quote-led-seed,quote-led-off-state}.test.ts` (integration: both releases on one schema, order, sweep); `transitive-parent-chains.test.ts`. Database review before merge.

---

# PR 8 — Admin quote screen (merged before PR 5)

**Starts after** PR 2 and after `feat/208-h-quote-screens` is merged. Re-read `RfqDetail.tsx` first; the line numbers of this plan are from before it.

## Phase 10 — The quote itself

- [ ] T057 [A] Failing cases in `AT/RfqDetail.cancel-dialog.test.tsx`: reasons offered and required for a shared quote, offered and not required for a draft, none asked with an empty list; the note that the customer sees both; *unavailable* reloads the list and keeps the comment. (FR-010, FR-014, FR-021)
- [ ] T058 [A] Failing test `AT/RfqDetail.change-request.test.tsx`: **the header shows the badge *Being changed* while the state holds and not otherwise**; the panel stands before the lines with comment as text, author and time, and both are gone when the quote is answered; a cancelled quote's header names closer, reason and comment, an old one's its text, and one with no recorded closer only that it was canceled. (FR-020, FR-024, FR-030, FR-034)
- [ ] T059 [A] The badge, the panel, the header and the cancel window in `RfqDetail.tsx`, each as its own component file under `QR/src/admin/components/`; every save of the screen sends `If-Match` (check, and add where one does not). (FR-010, FR-014, FR-020, FR-021, FR-030, FR-034, FR-037)
- [ ] T060 [A] [PG] **Turn the requirement on for operators.** Failing cases first in `CTT/quote_requests/admin-routes.test.ts`: a shared quote refused, a draft and a refused-then-archived list accepted. Then the flag on the cancel route. (FR-010, FR-014)
- [ ] T061 [A] Module page EN and PL with its pin; changeset and upgrade note: the quote screen. It does not announce a required reason: none can exist before PR 5. (FR-061, FR-062)

**Verification**: `AT/{RfqDetail.cancel-dialog,RfqDetail.change-request}.test.tsx` (UI); `CTT/quote_requests/admin-routes.test.ts` (contract).

**Checkpoint: screen review** — code, QA, security and design, for PR 3–6 and 8, each before its merge.

---

## Dependencies

1 → 2 → 4; 3 → 4; 2 → 6; 2 → 7; 2 and 208-h → 8; 4 and 8 → **5, last**. 5, 6 and 8 are rebased on each other one at a time. Release 4 and 8 together to avoid the interim state
(plan, *Interim state*). **Smallest useful increment**: PR 1, 2, 3, 4 and 8 give change requests and the *Closed* section; PR 5 adds reasons.

## Coverage

Tasks that hold a test are bold.

| Requirement | Tasks |
| --- | --- |
| FR-001 | **T006**, T007, **T038**, **T039**, **T040**, T041 |
| FR-002 | **T002**, T003, **T006**, T007, **T040**, T041 |
| FR-003 | T005, **T006**, T007 |
| FR-004 | **T004**, T005, T007 |
| FR-005 | **T006**, T007, **T012** |
| FR-006 | **T040**, T041, T043 |
| FR-010 | **T008**, T009, **T032**, **T033**, T034, **T036**, **T057**, T059, **T060** |
| FR-011 | T003, **T008**, T009, **T033**, T034 |
| FR-012 | **T002**, T009, T034 |
| FR-013 | **T008**, T009, T034 |
| FR-014 | **T008**, T009, **T057**, T059, **T060** |
| FR-015 | **T002**, **T008**, T009 |
| FR-016 | **T008**, T009, **T016** |
| FR-020 | **T004**, **T010**, T011, **T012**, **T058**, T059 |
| FR-021 | **T010**, T011, **T012**, **T035**, **T057**, T059 |
| FR-022 | **T010**, T011 |
| FR-023 | T003, T011, **T012** |
| FR-024 | **T004**, T011, **T035**, **T058** |
| FR-025 | **T010**, T011, **T012** |
| FR-030 | T014, T015, **T016**, T018, **T022**, T023, **T025**, **T032** – **T035**, **T058**, T059 |
| FR-031 | T014, **T016**, **T017**, T018, T034 |
| FR-032 | T015, **T016**, T018, **T019** |
| FR-033 | T014, **T016**, **T017**, T018, **T019**, **T032**, T034 |
| FR-034 | **T020**, **T022**, T023, **T025**, **T035**, **T058**, T059 |
| FR-035 | **T020**, T021 |
| FR-036 | **T016**, T018, **T024** |
| FR-037 | **T017**, T018, T026, T059 |
| FR-038 | **T027**, T028, **T029**, T030 |
| FR-039 | **T027**, T030 |
| FR-040 | **T027**, T028 |
| FR-041 | **T004**, **T044**, **T045**, T046, **T047**, T048 |
| FR-042 | **T044**, **T045**, T046, **T047**, T048 |
| FR-043 | **T044**, T046 |
| FR-044 | **T012**, **T038**, **T039**, **T045**, **T046** |
| FR-045 | **T042**, **T049** |
| FR-050 | **T050**, T051, **T052**, **T053**, T054 |
| FR-051 | **T050**, T051, **T055**, T056 |
| FR-052 | **T050**, T051, **T055** |
| FR-060 | **T006**, T007, **T010**, T011, **T018**, **T020** |
| FR-061 | **T013**, T026, T031, T043, T056, T061, T063 |
| FR-062 | T003, T014, T021, T025, T026, T030, T037, T043, T049, T051, T056, T061, T063; checks below |
| FR-063 | **T022**, **T042**, **T044**, **T049**, **T055** |
| FR-064 | **T012**, **T022**, **T027** |
| FR-065 | **T008**, T009, **T016**, T018, **T022** |
| FR-066 | T038: a merge gate that reruns **T036**, **T057** and **T060** |
| US2.11, US2.12 | **T019** |
| DR-18 | **T004**, **T010**, T011, **T035**, **T055**, **T058** |
| SC-001 | **T036**, **T060**, T062 |
| SC-002 | T062 |
| SC-003 | **T044** |
| SC-004 | **T027**, verification of phase 2 |
| SC-005 | **T004**, **T035**, T062 |
| SC-006 | **T016**, **T017**, **T019** |

**Checks for FR-062.** `check:bundle-pairing` proves that a module ships both bundle files, not that they hold the same keys. `check:error-translations`
proves both sentences of every error code. `backend/test/unit/_i18n/registered-bundles-shape.test.ts` proves the keys a manifest names, in both
languages. `ST/i18n/message-namespaces.test.ts` proves equal keys in the storefront's catalogue. No check found compares the other keys of a module bundle, so a reviewer
compares the added keys of `QR/i18n/{en,pl}.json` and of the CRM's pair.
