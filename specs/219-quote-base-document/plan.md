# Implementation Plan: New quote based on an existing one, and the base-document chain

**Branch**: `feat/219-quote-base-document` | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md)

**Input**: `specs/219-quote-base-document/spec.md`, clarification exhausted (Q1–Q11 and Q-A–Q-C answered).

**Measured against**: `origin/master` `eecfc594df`. T001 re-runs the drift check.

## Summary

A = the base quote, B = the quote derived from it.

- **Link.** Three columns on `quote_requests`: the base, the choice made for it, the closing moment. One
  migration, with a backfill for earlier *Submit again* (data-model.md).
- **Deriving.** A read-only endpoint builds the prefill; the existing create route stores B, its link and
  its choice in one Command. A line may name the base line it came from, and the server copies what the
  screen does not show.
- **Seeing.** One service decides, for a given reader, which related quote may be shown. Every reply,
  history entry and error goes through it. A's "derived quote created" entry is projected at read time,
  so an unshared B leaves nothing behind.
- **Closing.** Sharing B runs a child Command that sets A to *Superseded*, in the same transaction, under
  one fixed lock order that `orders` takes part in.
- **CRM.** `superseded` becomes the eighth built-in quote trigger, fed by a new event. The quote side does
  not know CRM exists.

The owner decided Q-A, Q-B and Q-C as recommended (research.md, last section). **Q-A sets a merge gate**: the release
that announces the extensible status set must be tagged first.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2.

**Primary Dependencies**: existing only: Fastify, MikroORM, Zod, the Command Bus, React 19 with
`@endora-commerce/admin-kit`, Next.js 15. **No new dependency.**

**Storage**: PostgreSQL. One `quote_requests` migration: 3 columns, 1 partial index, 2 new checks, 2
widened checks, 1 backfill.

**Testing**: vitest. Co-located in `packages/**/src`;
`backend/test/{contract,integration}/{quote_requests,orders,crm,projects}`; `admin/test/modules`; `storefront/test`.
Contract and integration need the test services and do not run on a pull request (`AGENTS.md`), so each phase names
the ones to run by path.

**Target Platform**: Linux server; admin SPA; storefront SSR.

**Project Type**: monorepo web application.

**Performance Goals**: a quote detail gains one query for the base and one for its derived quotes, both by
index. Lists gain none. Share gains one advisory lock and one row lock. Placement gains one advisory lock
per distinct quote in the basket, usually one, which it takes today.

**Constraints**: Customer replies must not differ by an unshared B. Nothing may write A's row except the
closure. CRM off, orders' race and a hook veto must leave no half result.

**Scale/Scope**: 5 modules (`quote_requests`, `orders`, `crm`, `projects`, `customers`), contracts, admin,
storefront. 51 tasks in 12 phases.

## Constitution Check

Constitution 4.9.0. Checked against the finished design. Principles II, III, XIII and XVII were read in full,
the others through their summary in `AGENTS.md`.

| Principle | Result |
| --- | --- |
| I Modular architecture | Pass. New cross-module touch points are one port method, two event fields or names and one zone prop. `quote_requests` names neither CRM nor Projects |
| II API-first | Pass **with a gate**: the status widens a published closed set. Compatible only after a release ships the marker (R-01, T002). Replies only gain fields; ids of a related quote in history payloads are withheld when unreadable, which FR-014 and FR-023 require |
| III TDD | Pass. Each phase opens with failing tests |
| IV YAGNI | Pass. No dependency, no new table, no setting for the default, no chain view |
| VI, VIII Naming, English | Pass |
| IX UI reuse | Pass. Existing create screen, detail header menu, badges, confirm |
| X Queue consumers | Pass. No new worker; the expiry sweep and the CRM sweep are reused |
| XI Tenant isolation | Pass. Same Organization is checked under lock at creation and kept by a guard on both quotes (Q-B), and checked again before A is closed. Reads go through the existing visibility functions |
| XII Channel scoping | Pass. A's channel is offered only while active for the Organization |
| XIII Command Bus | Pass. Two new Commands, three extended. A's projected history entry is not a write (R-04) |
| XIV Custom fields | Pass. Values are copied through the existing write path with the administrator's rules |
| XV Untouched core | Pass. No deployment wording |
| XVI Command palette | Not applicable: no new screen (FR-044) |
| XVII Toggleable modules | Pass. Off-state tests for `quote_requests`, `crm`, quote-led mode and `projects` (T048) |

## Design decisions

The full reasoning and the alternatives are in [research.md](./research.md). Prior specs cited by number:
`192-quote-request-draft-share`, `199-quote-request-parties`, `207-new-quote-entry-points`,
`208-quote-line-editing`, `209-quote-led-crm`.

| # | Decision |
| --- | --- |
| R-01 | Marker in one release, the status in the next |
| R-02 | Every status reader listed; PDF send and the completion reactor need real fixes, not a label |
| R-03 | Columns on the quote, not a link table |
| R-04 | A's derivation entry is projected; only the closure is stored |
| R-05 | One visibility service; `serializeFull` must be told its reader |
| R-06 | Lock order: orders' advisory lock, then both quote rows by id |
| R-07 | One guard, one code, `RFQ_SUPERSEDED`; checkout says `superseded` |
| R-08 | Server copies hidden line data by `baseLineId` |
| R-09 | Built-in CRM trigger, not a registered one |
| R-10 | Project link through the existing event and Projects' own panel |
| R-11 | The choice is its own Command; the share carries the status the representative saw |
| R-12 | Backfill inside the migration |

## Failure and rollback

| Failure | Result |
| --- | --- |
| Share refused, or vetoed by a hook | B stays a draft with its choice; A untouched; no event |
| Process dies after commit, before events | Both quotes are right. CRM catches up from the status. The *prepared* notification follows its own delivery queue, as today |
| Project link refused | B exists; a warning is logged; the panel says B is not in the base's Project |
| Reference price not resolved | B is created without it, as a customer request is today |
| Migration meets a busy table | fails in 3 s and changes nothing; run it again |
| A process of the previous release still runs after the migration | not supported: its resubmits get no link and it cannot read the new status. The upgrade note says to stop it first |
| A is out of the sharing administrator's reach, or of another Organization | B is shared with its link, A is untouched, a warning is logged, nothing about A is said |
| Rollback of the release | `down()` refuses while a *Superseded* quote exists. Roll the code forward instead: older code does not know the status |

Logs carry both quote ids, the Organization, the choice and A's status for every closure, refusal and
reactor guard.

## Project Structure

### Documentation (this feature)

```text
specs/219-quote-base-document/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── contracts/
│   ├── admin-api.md
│   ├── customer-api.md
│   ├── events-and-ports.md
│   └── ui.md            layout, states and text of block C
└── tasks.md
```

No `quickstart.md`: each user story has an *Independent Test* in the spec, and T051 runs them.

### Source Code

```text
packages/contracts/src/{quote-requests,orders,crm,errors,admin-contributions}.ts
packages/modules/quote_requests/
├── src/migrations/<timestamp>_base_quote_chain.ts            new
├── src/backend/services/base-quote-chain.ts                  new: who may see which related quote
├── src/backend/services/base-quote-choice.ts                 new: the default, the one place
├── src/backend/services/derivation-draft.ts                  new: the prefill
├── src/backend/commands/supersede-command.ts                 new
├── src/backend/commands/base-quote-choice-command.ts         new
├── src/backend/commands/{share-command,quote-request-admin-commands,quote-request-buyer-commands,party-commands,document-template-commands}.ts
├── src/backend/services/{rfq-service,rfq-admin-service,customer-projection,order-completion-reactor}.ts
├── src/backend/services/history/history-projection.ts
├── src/admin/components/{BaseQuotePanel,BaseQuoteChoice}.tsx  new
├── src/admin/pages/{RfqCreatePage,RfqDetail,RfqHistory,RfqList}.tsx
└── {i18n,docs}/
packages/modules/orders/src/backend/{index.ts,services/order-service.ts,domain/quote-commitment.ts}
packages/modules/crm/src/backend/{index.ts,domain/*}, i18n/, docs/
packages/modules/projects/src/{backend/services/quote-request-origin-link-service.ts,admin/zones/QuoteRequestProjectPanel.tsx}
packages/modules/customers/src/admin/lib/labels.ts
storefront/{app/(account)/quote-requests,components/rfq,components/checkout,lib}
```

**Structure Decision**: extend the modules that own each rule. No new module, package or service.

## Delivery

Three blocks, each ending in a review: A (contracts, schema, reading, deriving), B (refusals, orders,
closing, CRM and Projects), C (admin, storefront, release). One builder for A and B: the phases share the
same backend files. In C the admin and the storefront are disjoint and may be built by two; the gain is
about one phase, so one builder is the default.

The database, security and UI reviews of this plan are done, and their findings are in the tasks.

## Risks

1. **Merge date.** Without the marker in `0.116.0`, this feature waits one more release.
2. **Placement.** Locking every relied-on quote changes order placement for all quote baskets.
3. **Overlap with `specs/208-quote-line-editing/`**, whose admin phases H1–H3 edit the same screens (R-13).
4. **Suites not on pull requests.** The race and leak tests are integration tests; they must be run by path
   before each checkpoint.
5. **Business confirmation of the default** is still expected (spec, Assumptions). It changes one function.

## Complexity Tracking

No constitution violation and no new dependency. Two choices that cost something:

| Choice | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| A port method that takes the caller's transaction | FR-056: an order and a closure must exclude each other | A plain read leaves a gap in which an order is placed at A's prices and A is closed |
| Widening `QuoteCommitmentRefusal` | FR-054: the customer is told the quote was replaced | `withdrawn` also covers cancelled and re-opened quotes |

## Handoff

Analyze and the three plan reviews are worked in. Block A may start; merging waits for T002.
