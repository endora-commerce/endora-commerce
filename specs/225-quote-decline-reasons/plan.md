# Implementation Plan: Quote decline reasons and customer change requests

**Branch**: `feat/225-quote-decline-reasons` | **Date**: 2026-12-28 | **Spec**: [spec.md](./spec.md)

**Input**: `specs/225-quote-decline-reasons/spec.md`, clarification exhausted (OQ-1 – OQ-3 answered; DR-1 – DR-19, 45 requirements).

**Measured against**: `origin/master` `339b63960e`, release `0.117.0`; compared again on 2026-12-28 after `dc3ada2421` (research, *Drift*). T001 repeats the check.

## Summary

- **Reasons.** One new table in `quote_requests`. A decline or cancel names a reason by code. Whether one is required is decided
  inside the Command, under a lock shared with every change to the list.
- **Change request.** A new customer Command sets a moment and a number on the quote. *Being changed* is that moment plus an open status, so
  no closed quote can carry it. A revision, or sharing a quote that keeps this one open, ends it.
- **Who closed it.** A new column, filled for old quotes from their history.
- **Closed section.** An optional parameter of the customer list; without it the answer is unchanged.
- **Filters and report.** One set of conditions for both, with reach and visibility, so their numbers agree.
- **CRM.** Two built-in triggers that may repeat. Their outcomes get a small table of their own, so the previous release keeps working on the new schema.
- **Delivery.** Eight pull requests; the screen that adds reasons is released last (FR-066). No announcement release is needed (R-01).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2.

**Primary Dependencies**: existing only: Fastify, MikroORM, Zod, the Command Bus, React 19 with `@endora-commerce/admin-kit`, Next.js 15. **No new dependency.**

**Storage**: PostgreSQL. 2 new tables, 4 new columns on `quote_requests`, 3 partial indexes there, 1 widened check, 1 backfill, in 3 additive migrations. No existing index changes.

**Testing**: vitest. Co-located in `packages/**/src`; `backend/test/{contract,integration}/{quote_requests,crm}`; `admin/test/modules/quote_requests`;
`storefront/test`. Contract and integration tests need the test services and do not run on a pull request, so each phase names its files.

**Target Platform**: Linux server; admin SPA; storefront SSR.

**Project Type**: monorepo web application.

**Performance Goals**: a decline gains one advisory lock and one small read. The report is one grouped statement through a partial index. The storefront list reads one
section instead of every quote, plus one count. A quote detail gains one read of its reason and, while being changed, one of the latest request.

**Constraints**: with an empty list, every existing API test of declining, cancelling and listing passes unedited (SC-004). No count may reveal a hidden quote.

**Scale/Scope**: 2 modules (`quote_requests`, `crm`), contracts, admin, storefront.

## Constitution Check

Constitution 4.9.0. Principles II and XIII and the convention document of XVII were read; the others through their summary in `AGENTS.md`.
Checked again after the design was finished.

| Principle | Result |
| --- | --- |
| I Modular architecture | Pass. `quote_requests` names neither CRM nor Projects; the loss-reason behaviour is written again, not imported |
| II API-first | Pass. Only optional fields and new routes. The new refusal appears only once an operator adds a reason, and the release notes say so |
| III TDD | Pass. Each phase opens with failing tests |
| IV YAGNI | Pass. No dependency, setting, cache or shared dictionary helper |
| VI, VIII Naming, English | Pass |
| IX UI reuse | Pass. `ListPage`, `ModalDialog`, the storefront's `ModalDialog` |
| X Queue consumers | Pass. No new worker; existing delivery and sweeps |
| XI Tenant isolation | Pass. The customer route uses the existing finder; the report adds reach and visibility to its own SQL (R-11) |
| XII Channel scoping | Pass. The list is platform-wide by FR-004; notifications keep the quote's channel |
| XIII Command Bus | Pass. Every write is a Command; the expiry sweep keeps its existing exemption |
| XIV Custom fields | Not touched |
| XV Untouched core | Pass. No deployment wording; no example reasons |
| XVI Command palette | Pass. Two actions |
| XVII Toggleable modules | Pass. Off-state cases for `quote_requests`, `crm`, quote-led mode, `analytics` and the bell |

## Design decisions

Reasoning and rejected alternatives are in [research.md](./research.md).

| # | Decision |
| --- | --- |
| R-01 | New history kind and event type ship at once; the sets are marked extensible in the same change; T013 is the gate |
| R-02 | Own table; behaviour of the projects dictionary |
| R-03 | Requirement checked in the Command; list lock first, then the quote row; a flag per HTTP path |
| R-04 | Moment and number on the quote; the state is derived with the status; a keep-open share ends it only when it is on and the sharer may see the quote |
| R-05 | Same people and pins as accept; one order of refusals, not found first; the loser of a race gets the reason |
| R-06 | `canceled_by` column; quotes with no recorded closer stay null, in the read port too |
| R-07 | Reasons are named by code; names are read live |
| R-08 | The e-mail variable `reason` carries name and comment |
| R-09 | Notification row equal to a decline's |
| R-10 | Limits, escaping and readers of free text |
| R-11 | One definition for filters and report |
| R-12 | Optional `section` on the customer list, no pager |
| R-13 | A new table for the outcomes of repeating triggers; every outcome is written under the opportunity's lock |
| R-14 | Lost reason composed from the record, cut at 2000 |
| R-15 | `rfqs:manage_decline_reasons` |
| R-16, R-17 | Three migrations; notes in changesets and module page |

## Delivery

One pull request per row. The numbers are names; the order is the graph. Each may be merged and released alone once what it needs is released **or in the same release**.

| PR | Content | Needs | Why it is safe |
| --- | --- | --- | --- |
| 1 | Reasons: table, service, decline and cancel accept a reason, `canceled_by`, e-mail text | – | No route can add a reason yet, so nothing changes for anyone |
| 2 | Change request: Command, route, refusals, notification, history and list badge | 1 | No storefront control yet. An API client that uses it is answered by the bell, the list badge and the history entry |
| 3 | Storefront sections *Current* and *Closed* | – | Follows the status only |
| 4 | Storefront: decline window, *Ask for a change*, being changed; **a customer's reason becomes required** | 2, 3 | Requirement and picker arrive together. No reason can exist yet |
| 6 | List filters and report | 1, 2 | Reads only |
| 7 | CRM triggers and lost reason | 1, 2 | Additive table; unmapped where the mode is on already |
| 8 | Admin quote screen: closer, reason, cancel window, change-request panel; **an operator's reason becomes required** | 1, 2, and `feat/208-h-quote-screens` merged | Requirement and picker arrive together. No reason can exist yet |
| 5 | **Last.** Reasons screen, write routes, permission, palette | 1, 4, 8 | Both windows already ask, so the first reason breaks no screen (FR-066) |

```text
1 ──▶ 2 ──┬──▶ 4 ───────────────┐
3 ────────┘                     ├──▶ 5 (last)
      2 ──┬──▶ 8 (also 208-h) ──┘
          ├──▶ 6
          └──▶ 7
```

**In parallel**: 3 beside 1 or 2; 7 beside 4, 5, 6 or 8; 4 beside 6 or 8. PR 5 may be **built** beside 8, but is merged only after it (gate T038). 6 shares routes, manifest and
test files with 5 and the admin tests with 8, so those three are rebased on each other one at a time.
If the gate of PR 2 fails, PR 4 and 8 are split so that reasons do not wait (R-01). Block *backend* = PR 1 and 2; block *screens* = PR 3–6 and 8; CRM = PR 7.

**Interim state.** From a release with PR 4 until one with PR 8, customers can ask for a change, while the admin quote screen shows neither the state (FR-030), nor the comment above the lines
(FR-034), nor who closed a quote and why (FR-020). Operators have the bell, the badge in the list and the comment in the history, and may answer by a revision as always. Until PR 5
the list of reasons and its warnings do not exist (FR-006), no installation can have a reason, and so nobody is asked for one (FR-010). To avoid the gap, release 4 and 8 together.
The feature is complete, and is announced as such, only with PR 5.

### Shared files with other work

| Work | Files both touch |
| --- | --- |
| `feat/208-h-quote-screens` | `QR/src/admin/pages/RfqDetail.tsx` (PR 8 only; `RfqCreatePage.tsx` is not touched here), `QR/i18n/{en,pl}.json`, `QR/src/manifest.ts`, `QR/docs/quote_requests.md` with its PL page and translation pin |
| 222 follow-ups | `quote-visibility.ts` (read only here), `rfq-admin-service.ts`, `quote-request-read-port.ts`, `QR/src/manifest.ts`, the module page |
| 223 | `backend/src/db/migrations-registry.generated.ts` and other generated files: regenerate after a rebase, never merge by hand. The projects dictionary is a model only |

`QR` here = `packages/modules/quote_requests`. Between our own pull requests the shared files are `packages/contracts/src/quote-requests.ts`, the two bundles, the
manifest, the module page and `rfq-service.ts`: 1 → 2 are in sequence for that reason. 3 also edits `packages/contracts/src/quote-requests.ts` (the list query), `rfq-service.ts` (the list method),
`routes.customer.ts` (the list route) and `customer-routes.test.ts` (new cases): separate places. Whichever merges second rebases.

## Failure and rollback

| Failure | Result |
| --- | --- |
| The list changes during a decline | one of the two waits; the decline is judged by the list as it stands then |
| A race between two answers | one is stored; the other gets the reason; no half write |
| Sharing with *keep open* fails | nothing is committed for either quote |
| The older quote is out of the sharer's reach or hidden | the share succeeds, the older quote is untouched and stays being changed until somebody with access answers it |
| An API client saves without `If-Match` | accepted, and counts as the answer; the overwrite protection of FR-037 covers saves that state a version |
| `admin_notifications` or a mail server is down | the change request is stored; the delivery record closes or retries, as today |
| `analytics` off | days are counted in UTC, and the report names the zone |
| CRM misses an event | the sweep applies it if the quote is still in that state |
| A migration meets a busy table | fails in 3 s and changes nothing; run it again |
| The previous release still runs after a migration (rolling deploy) | supported by all three: they are additive, and the CRM's existing index is untouched. It leaves `canceled_by` null on quotes it closes, and `change_requested_at` set after a revision |
| Rollback of code | the same two leftovers. The older code prints the new event type as it stands, does not require a reason, and **lets a customer accept a quote created by an operator while a change is requested** |
| After either | when only the new release runs again, run the re-runnable repair SQL of data-model §5. The upgrade note carries it. Until then those quotes are missing from *declined* and *cancelled*, and an answered one still reads as being changed |
| Rollback of the schema | refused while the new data exists; roll forward. The event type check returns `not valid` and keeps `superseded` |
| The requirement must go off at once | archive every reason |

Logs: a refused decline or change request is logged with quote id, code and versions, without any text a person typed.

## Project Structure

### Documentation (this feature)

```text
specs/225-quote-decline-reasons/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── contracts/{admin-api,customer-api,events-and-ports,notification-matrix-amendment,ui}.md
├── quickstart.md
└── tasks.md
```

### Source Code

```text
packages/contracts/src/{quote-requests,crm,errors}.ts
packages/modules/quote_requests/
├── src/migrations/                          two new files
├── src/backend/entities/                    quote-decline-reason (new), quote-request, quote-request-event
├── src/backend/commands/                    buyer, admin, share, change-request (new)
├── src/backend/services/                    decline-reason-service, decline-reason-check, change-request-state,
│                                            quote-closure-filter, decline-report-service, reporting-time-zone (new);
│                                            rfq-service, rfq-admin-service, read and command ports, projections, notifications, transition-lock
├── src/backend/routes.{admin,customer}.ts
├── src/admin/pages/                         DeclineReasonsPage, DeclineReportPage (new), RfqList, RfqHistory; RfqDetail in PR 8
└── src/manifest.ts, i18n/, docs/
packages/modules/crm/src/{migrations (one new file),backend/{domain,services,entities,index.ts}}, i18n/, docs/
storefront/{app/(account)/quote-requests,components/rfq,lib/api/rfq.ts,lib/account,lib/i18n,lib/quote-requests}
```

## Security points

These replace a separate threat-model file: the trust boundaries are the existing ones, with one new customer write, one new permission, one new aggregate. The security reviewer of PR 1, 2, 5, 6 and 8 checks the diff against them.

| Point | Rule | Test |
| --- | --- | --- |
| Existence of a quote (FR-065) | one `404` for unknown, malformed, unshared, foreign and 222-hidden ids, before any refusal about state, version or reason, and before any lock | T008, T015, T016, T022 |
| Hidden older quote | a share that keeps it open neither changes it nor says anything about it | T019 |
| Counts as an oracle | the report applies reach and visibility itself; an empty reach gives zeros | T044 |
| Permission gates | exact gates pinned in `route-permissions.test.ts`; no existing gate is loosened | T012, T039, T046 |
| Free text | escaped in HTML mail; in no subject, bell, push, log, audit entry or new event payload | T010, T018, T020 |
| Reason codes from outside | `^[a-z0-9_]{1,64}$`, resolved by parameter, never put into SQL text | T002, T045 |
| Repeated writes | one open change request at a time; `preHandler` limiter on `request-change` | T016, T022 |
| *In use* refusal | says only that some quote uses the reason; no id, no number (R-15) | T006 |

## Reviews

- **Security review: yes**, on PR 1, 2, 5, 6 and 8, against the table above.
- **Database review: yes**, on PR 1, 2 and 7: backfill and locks on two busy tables, a changed check on the event table, a new CRM table, lock order. PR 6: the plans of T048.

## Risks

| Risk | Answer |
| --- | --- |
| Adding the first reason breaks an API client or a shop's own storefront | FR-006 confirmation, release notes, a specific error code |
| 208-h is late | PR 8 waits, and PR 5 with it: **no installation can use reasons until 208-h is merged**. Change requests, sections, filters, report and CRM do not wait |
| Report and list disagree | one filter module and one test that compares them for a restricted reader |
| A card stuck in *Being changed* | every trigger outcome is written under the opportunity's lock; tested out of order and against an unmapped closing trigger |
| A CRM installation expects the new stages by itself | documented: map them by hand (FR-051) |

## Settled product points

1. **Quotes with no recorded closer** (DR-18): neither *declined* nor *cancelled*, counted under their own label, no link, and no screen or port names a closer.
2. **Keep-open share by someone who may not see the older quote** (FR-032): the share succeeds and that quote stays being changed.
3. **Release order** (DR-19, FR-066): the reasons screen comes with or after the operator's cancel window.

**One reading to confirm in analyze.** FR-065 puts not found before any answer about "a comment". The plan applies it to answers that depend on the quote or on the list. A body of the wrong shape, such as an empty change
comment, stays a `400` before the lookup, as on every route; it is the same for every id and reveals nothing.

## Complexity Tracking

No violation to justify. No new runtime dependency.

## Handoff

Next: `speckit.analyze` by the product owner over spec, plan and tasks. Not implementation.
