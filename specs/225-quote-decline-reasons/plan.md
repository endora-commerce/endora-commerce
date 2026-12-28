# Implementation Plan: Quote decline reasons and customer change requests

**Branch**: `feat/225-quote-decline-reasons` | **Date**: 2026-12-28 | **Spec**: [spec.md](./spec.md)

**Input**: `specs/225-quote-decline-reasons/spec.md`, clarification exhausted (OQ-1 – OQ-3 answered).

**Measured against**: `origin/master` `339b63960e`, release `0.117.0`. T001 repeats the drift check.

## Summary

- **Reasons.** One new table in `quote_requests`. A decline or cancel names a reason by code. Whether one is required is decided
  inside the Command, under a lock shared with every change to the list.
- **Change request.** A new customer Command sets a moment and a number on the quote. *Being changed* is that moment plus an open status, so
  no closed quote can carry it. A revision, or sharing a quote that keeps this one open, ends it.
- **Who closed it.** A new column, filled for old quotes from their history.
- **Closed section.** An optional parameter of the customer list; without it the answer is unchanged.
- **Filters and report.** One set of conditions for both, with reach and visibility, so their numbers agree.
- **CRM.** Two built-in triggers that may repeat, which needs one column on the trigger outcomes.
- **Delivery.** Eight pull requests. No announcement release is needed (R-01).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2.

**Primary Dependencies**: existing only: Fastify, MikroORM, Zod, the Command Bus, React 19 with `@endora-commerce/admin-kit`, Next.js 15. **No new dependency.**

**Storage**: PostgreSQL. 1 table, 5 columns, 6 indexes (1 of them replaced), 1 widened check, 1 backfill, in 3 migrations.

**Testing**: vitest. Co-located in `packages/**/src`; `backend/test/{contract,integration}/{quote_requests,crm}`; `admin/test/modules/quote_requests`;
`storefront/test`. Contract and integration tests need the test services and do not run on a pull request, so each phase names its files.

**Target Platform**: Linux server; admin SPA; storefront SSR.

**Project Type**: monorepo web application.

**Performance Goals**: a decline gains one advisory lock and one small read. The report is one grouped statement through a partial index. The storefront list reads one
page instead of every quote, plus one count. A quote detail gains one read of its reason and, while being changed, one of the latest request.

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
| R-04 | Moment and number on the quote; the state is derived with the status |
| R-05 | Same people and pins as accept; the loser of a race gets the reason |
| R-06 | `canceled_by` column; quotes with no recorded closer stay null |
| R-07 | Reasons are named by code; names are read live |
| R-08 | The e-mail variable `reason` carries name and comment |
| R-09 | Notification row equal to a decline's |
| R-10 | Limits, escaping and readers of free text |
| R-11 | One definition for filters and report |
| R-12 | Optional `section` on the customer list |
| R-13 | `occurrence` on trigger outcomes |
| R-14 | Lost reason composed from the record, cut at 2000 |
| R-15 | `rfqs:manage_decline_reasons` |
| R-16, R-17 | Three migrations; notes in changesets and module page |

## Delivery

One pull request per row. Each may be merged and released alone.

| PR | Content | Needs | Why it is safe alone |
| --- | --- | --- | --- |
| 1 | Reasons: table, service, decline and cancel accept a reason, `canceled_by`, e-mail text | – | No route can add a reason yet, so nothing changes for anyone |
| 2 | Change request: Command, route, refusals, notification, history and list badge | 1 | No storefront control yet. An API client that uses it is answered by the bell, the list badge and the history entry |
| 3 | Storefront sections *Current* and *Closed* | – | Follows the status only |
| 4 | Storefront: decline window, *Ask for a change*, being changed; **a customer's reason becomes required** | 2, 3 | Requirement and picker arrive together. Still no reason can exist |
| 5 | Reasons screen, write routes, permission, palette | 1, 4 | Customers can already pick. An operator's cancel does not require one yet |
| 6 | List filters and report | 1, 2 | Reads only |
| 7 | CRM triggers and lost reason | 1, 2 | Unmapped where the mode is on already |
| 8 | Admin quote screen: reason, cancel window, change-request panel; **an operator's reason becomes required** | 5, and `feat/208-h-quote-screens` merged | Requirement and picker arrive together |

```text
1 ──▶ 2 ──┬──▶ 4 ──▶ 5 ──▶ 8 (also waits for 208-h)
3 ────────┘
      2 ──┬──▶ 6
          └──▶ 7
```

**In parallel**: 3 beside 1 or 2; 7 beside 4, 5 or 6. 5 and 6 share routes, manifest and test files, so one follows the other, in either order.
If the gate of PR 2 fails, PR 4 is split so that reasons do not wait (R-01). Block *backend* = PR 1 and 2; block *screens* = PR 3–6 and 8; CRM = PR 7.

**Interim gap.** Between a release with PR 5 and one with PR 8, an operator may cancel a shared quote without a reason although the list has one (FR-010), and the
unanswered comment is found in the history rather than above the lines (FR-034). The texts of PR 5 do not claim otherwise. The feature is complete, and is
announced as such, only with PR 8.

### Shared files with other work

| Work | Files both touch |
| --- | --- |
| `feat/208-h-quote-screens` | `QR/src/admin/pages/RfqDetail.tsx` (PR 8 only; `RfqCreatePage.tsx` is not touched here), `QR/i18n/{en,pl}.json`, `QR/src/manifest.ts`, `QR/docs/quote_requests.md` with its PL page and translation pin |
| 222 follow-ups | `quote-visibility.ts` (read only here), `rfq-admin-service.ts`, `quote-request-read-port.ts`, `QR/src/manifest.ts`, the module page |
| 223 | `backend/src/db/migrations-registry.generated.ts` and other generated files: regenerate after a rebase, never merge by hand. The projects dictionary is a model only |

`QR` here = `packages/modules/quote_requests`. Between our own pull requests the shared files are `packages/contracts/src/quote-requests.ts`, the two bundles, the
manifest, the module page and `rfq-service.ts`: 1 → 2 are in sequence for that reason. 3 also edits `packages/contracts/src/quote-requests.ts` (the list query), `rfq-service.ts` (the list method) and
`routes.customer.ts` (the list route): three separate places, and its tests have a file of their own. Whichever merges second rebases.

## Failure and rollback

| Failure | Result |
| --- | --- |
| The list changes during a decline | one of the two waits; the decline is judged by the list as it stands then |
| A race between two answers | one is stored; the other gets the reason; no half write |
| Sharing with *keep open* fails | nothing is committed for either quote |
| The older quote is out of the sharer's reach or hidden | untouched, as 219 decided; it stays being changed (*Open points*) |
| `admin_notifications` or a mail server is down | the change request is stored; the delivery record closes or retries, as today |
| `analytics` off | days are counted in UTC, and the report names the zone |
| CRM misses an event | the sweep applies it if the quote is still in that state |
| A migration meets a busy table | fails in 3 s and changes nothing; run it again |
| Rollback of code | older code ignores the new columns and does not know the new event type's label. Turn the requirement off by archiving every reason |
| Rollback of the schema | refused while the new data exists; roll forward |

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
packages/modules/crm/src/{migrations,backend/{domain,services,entities,index.ts}}, i18n/, docs/
storefront/{app/(account)/quote-requests,components/rfq,lib/api/rfq.ts,lib/account,lib/i18n,lib/quote-requests}
```

## Reviews

- **Threat model: yes**, on PR 1, 2 and 6. New customer write with free text that reaches other people's mail; a new permission; counts that may become an oracle.
- **Database review: yes**, on PR 1, 2 and 7: backfill and locks on two busy tables, a changed check on the event table, a replaced unique index, lock order. PR 6: the plans of T048.

## Risks

| Risk | Answer |
| --- | --- |
| Adding the first reason breaks an API client or a shop's own storefront | FR-006 confirmation, release notes, a specific error code |
| 208-h is late | only PR 8 waits; the interim gap is stated above |
| Report and list disagree | one filter module and one test that compares them for a restricted reader |
| A card stuck in *Being changed* | occurrence rule under the opportunity's lock, tested out of order |
| A CRM installation expects the new stages by itself | documented: map them by hand (FR-051) |

## Open points for the product owner

None blocks PR 1. Defaults are applied and can be changed.

1. **Quotes with no recorded closer.** Very old quotes migrated as *Canceled* have no history entry. Default: neither *declined* nor *cancelled*, counted in the total and named (R-06). FR-041
   says the filters must cover older quotes, and these it cannot place.
2. **Keep-open share by someone who may not see the older quote.** 219 leaves that quote untouched, so it stays being changed, while FR-032 ends the state. Default: 219's rule stands, since acting would
   reveal or change a hidden quote; whoever may see it can answer it.

## Complexity Tracking

No violation to justify. No new runtime dependency.

## Handoff

Next: `speckit.analyze` by the product owner over spec, plan and tasks. Not implementation.
