# Implementation Plan: Quote request parties — payer, branch and contact, and the document currency

**Branch**: `feat/199-quote-request-parties` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)

**Input**: `specs/199-quote-request-parties/spec.md`, clarified with 0 markers. It carries the
owner decisions Q1 – Q7, R2-*, R3-*, P1, P2, P5, P6 and holes 1 – 5, plus PQ-1 – PQ-3
(round 2).

**Measured against**: `origin/master` `033367d36a`. Drift is covered in research R-14; re-run
it in T001.

## Summary

**What a quote stores**:
- the **branch** in the existing `organization_id`;
- the **contact** in the existing `customer_account_id`;
- new: a stored **payer** (`payer_organization_id`), `payer_fixed_at`, and a stored
  **document currency** (`currency`).

**Payer candidates** come from a pure rule in `quote_requests` (R-02):
- the branch's usable `related_payers` links, read through a new
  `relatedPayerLinkReadPort` on a `degrades-without` edge (FR-014: absent → none);
- the tree root;
- the branch itself.

Intermediate Organizations are never candidates or contacts (PQ-1).

**When the payer is checked and frozen**:
- at the share;
- at the first operator response to a customer request.

**Who may set the payer**: three regimes, derived from the two columns (R-03):
- **open**: the operator may still pick;
- **fixed**: frozen at the share or the first response;
- **to be picked**: empty.

**Writes and creation**:
- A new Command, `quote_request.change_parties`, changes contact, branch or payer under
  FR-009 and FR-009a without creating a revision (R-06).
- The cross-module command port's create takes an optional payer. With several links it creates
  the draft with an empty payer (FR-016, PQ-2).

**Head-office contact**: one `recipientEligibility` rule serves the share, the recipients, the
customer detail and the contact change (R-05). It amends 192 FR-027.

**Scoped representatives** (PQ-3, R-12):
- they see the out-of-scope payer and head-office contacts on a quote they handle;
- a new branch search finds branches they reach, including via a head office's name or tax ID;
- `organizations` gains one additive read method, `listTree`.

**FR-024**: conversion seeds the basket on the quote's own channel, or refuses when that channel
has no storefront. `orders` refuses a basket made from a quote whose line currency is not the
order currency (R-09).

**Upgrade**: a migration fills currency and freeze state. `pnpm run cli quote_requests
parties-fill` fills payers once, with a dry run, history entries and no notifications (R-08).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.17.

**Primary Dependencies**: existing only (Fastify, MikroORM, Zod, the Command Bus, React 19 with
`@endora-commerce/admin-kit`, Next.js 15). **No new dependency.**

**Storage**: PostgreSQL, one module migration:
- 3 columns on `quote_requests`;
- 1 index;
- 2 values in `qre_event_type_check`.

**Testing**:
- module co-located vitest (`QR/src/**/*.test.ts`, `packages/modules/related_payers/src/**`,
  `packages/modules/organizations/src/**`);
- backend contract and integration (`backend/test/{contract,integration}/quote_requests/`,
  `backend/test/integration/orders/`);
- admin component tests (`admin/test/modules/quote_requests/`);
- storefront vitest.

**Target Platform**: backend API, Admin SPA, storefront.

**Project Type**: modular monorepo.
- Owning module: `quote_requests`.
- Touched through published surfaces: `related_payers` (new port), `organizations` (new port
  method), `orders` (guard), `addresses` (read port, newly declared).

**Performance Goals**:
- Candidates cost one Organization read, one link read and two account lists per call.
- Customer submit adds one Organization read and one link read.
- The list adds one indexed equality.

**Constraints**:
- Every write is one transaction under the row lock (192 pattern), and a refusal writes nothing.
- `related_payers` off degrades to root and branch.
- `quote_requests` off makes nothing new reachable.

**Scale/Scope**: about 30 backend files, 8 admin files, 4 storefront files, 3 contracts files,
1 migration and 1 CLI command.

## Constitution Check

*Gate before Phase 0 and re-checked after design: both pass.* Checked against constitution
4.9.0.

| Principle | Verdict | How |
|---|---|---|
| I Modular (NN) | Pass | State and rules stay in `quote_requests`. `related_payers` is reached through its new published port on a non-binding edge, which avoids the cycle through `orders` → `carts`. `organizations` gets an additive port method. `addresses` is reached through `addressReadPort` (declared; `nonDeactivatable`). `orders` owns its guard. There is no internal import and no foreign table read in the migration (R-08). |
| II API-first | Pass | Zod first ([contracts/admin-api.md](contracts/admin-api.md), [contracts/payer-candidates.md](contracts/payer-candidates.md)). Every change is additive or widens an input. |
| III TDD (NN) | Pass | The pure rules come first. Every FR maps to a test in tasks.md. |
| IV YAGNI | Pass | No dependency, no setting, no extension point (P1). |
| V / VI / VIII | Pass | TypeScript; names `parties`, `payer`, `contact`; English artefacts. |
| VII SEO | Pass | Account pages only, SSR, no new client fetch. |
| IX UI reuse | Pass | Admin-kit primitives (`Combobox`, `Select`, `Badge`, `Dialog`, `useConfirmDialog`). No new primitive. |
| X Queues | Pass | No worker. The fill is an operator CLI step (the `orders transition-effects-repair` precedent). |
| XI Tenancy (NN) | Pass | `QuoteRequest` stays `@OrgScoped` on the branch. The head-office requester's read is bounded by the subtree tenant filter. The PQ-3 system-scope reads return quote-bound fields only (R-12). There is no no-organization path. |
| XII Channel scoping (NN) | Pass | Currency comes from the stored raised-on channel. Conversion uses the stored channel. Storefront addresses come from the existing resolver. |
| XIII Command Bus (NN) | Pass | `change_parties` and `fill_parties` are Commands. Share, modify, approve and create gain checks inside their Commands. |
| XIV Custom fields | Pass, justified | Business rules read payer and currency (R-01). |
| XV Untouched core | Pass | A generic core feature. The 192 share hook still lets a deployment veto. No deployment code is involved. |
| XVI Palette | Pass | No new destination. |
| XVII Toggleable (NN) | Pass | New routes sit in the module plugin, with off-state tests. `related_payers` absent is handled (FR-014). |

**Gate: PASS.**

## Project Structure

### Documentation (this feature)

```text
specs/199-quote-request-parties/
├── spec.md
├── plan.md                 # this file
├── research.md             # R-01 … R-14
├── data-model.md           # columns, invariants, regimes, migration, DTOs
├── contracts/
│   ├── payer-candidates.md # the port, the pure rule, the manifest edge
│   └── admin-api.md        # routes, schemas, refusals, command port, CLI, listTree, 192 amendment
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/contracts/src/
├── quote-requests.ts        # create payer, change-parties, candidates, branch-search, DTO parties/currency,
│                            #   list filters, record fields, event types, command-port doc
├── related-payers.ts        # LinkedPayer, RelatedPayerLinkReadPort
├── organizations.ts         # OrganizationDetailsPort.listTree
└── errors.ts                # RFQ_PAYER_REQUIRED, RFQ_PAYER_NOT_CANDIDATE, RFQ_PARTY_CHANGE_NOT_ALLOWED,
                             #   RFQ_CHANNEL_MISMATCH, ORDER_CURRENCY_MISMATCH; token no_rollup

packages/modules/quote_requests/
├── src/manifest.ts          # non-binding edge, addresses dependency, cliCommands, error codes
├── src/migrations/<stamp>_quote_requests_quote_request_parties.ts
├── src/backend/entities/{quote-request,quote-request-event}.entity.ts
├── src/backend/services/{payer-candidates,recipient-eligibility,party-rules,party-candidates-service,branch-search}.ts   # new
├── src/backend/services/{rfq-service,rfq-admin-service,operator-quote-sharing,customer-projection,
│                         quote-request-read-port,quote-request-command-port,summarize,quote-request-list-view-service}.ts
├── src/backend/services/notifications/recipients.ts
├── src/backend/services/history/history-projection.ts
├── src/backend/commands/{party-commands.ts (new),share-command.ts,quote-request-admin-commands.ts}
├── src/backend/merge/organization-merge-participant.ts
├── src/backend/document/{blocks/parties.ts,data-builder.ts,sample.ts}
├── src/backend/routes.admin.ts, routes.customer.ts
├── src/backend/cli/parties-fill.ts                # new
├── src/admin/pages/{RfqCreatePage,RfqDetail,RfqList,RfqHistory}.tsx
├── src/admin/components/{PartiesCard,ChangePartiesDialog}.tsx   # new
├── src/admin/document-blocks/QuoteParties.ts
├── i18n/{en,pl}.json
└── docs/quote_requests.md

packages/modules/related_payers/src/backend/services/link-read-port.ts   # new (+ index.ts, manifest)
packages/modules/organizations/src/backend/…       # listTree implementation beside the subtree service
packages/modules/orders/src/backend/services/order-service.ts            # guard (+ manifest, i18n)
storefront/app/(account)/quote-requests/**, storefront/components/rfq/** # parties, currency, convert
docs/docs/upgrading-an-instance/<next>.md (+ pl)
specs/192-quote-request-draft-share/spec.md        # one dated amendment line under FR-027
```

## Delivery order and streams

**Phases**: see [tasks.md](tasks.md).
1. Contracts first.
2. Then backend stream PA.
3. Admin UI (PB) and storefront (PC) in parallel once the contracts are committed.

Each stream's file ownership is in tasks.md. The i18n bundles are shared: PA adds error and
history keys in its phases, PB adds UI keys only, in separate commits, and rebases onto PA before
checkpoint B.

**Gates**: spike T003 must be done before Phase 7 (party changes and conversion owner, FR-009b).

## Test strategy

- **Pure rules** get unit tests first.
- **Each FR** has a contract or integration test named in its task's Verification line.
- **Off-state tests** cover the three new routes.
- **`related_payers` off** is tested (FR-014).
- **Builder runs** only the files named, against `pnpm run dev:infra:test`. D-198: PRs do not run
  contract or integration suites.

## Checks the merge request must pass

- `pnpm -r run typecheck`, `pnpm -r run lint`, `pnpm run check:naming && pnpm run check:language`
- `check:module-boundary`, `check:custom-field-writes`, the error-code routing ledgers
- `backend/test/unit/db/module-graph.test.ts`, `fk-dependency-drift.test.ts`
- `pnpm --filter backend run test:unit:fast`, plus the named contract and integration files
- changesets per touched package; `composer:generate` and `manifests:generate` committed

## Risks

1. **The head-office contact cannot convert or open a branch quote today** (R-05). Spike T003
   decides before Phase 7, and fallback B is specified (FR-009b).
2. **The PQ-3 disclosure**: names, tax IDs, addresses and e-mails of Organizations outside a
   representative's scope. It is bounded to quote-bound fields and the `rfqs:handle` gate, and
   checkpoint A reviews it (R-12).
3. **Pre-existing quotes show "payer not set" until the CLI runs**. The upgrade note puts the
   CLI right after the migration (R-08).
4. **Drift** in `quote_requests` while the PR is open. T001 and T043 re-run the drift command.

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
|---|---|---|
| An operator CLI step at upgrade instead of a pure migration | The fill needs ports, the Command Bus and history events (R-08) | A migration cannot read the switchable `related_payers` and has no container |
| A new `organizations` port method (`listTree`) | Branch search must expand trees whose root a scoped representative cannot reach (PQ-3, R-12) | The admin subtree route checks reach on the root; a `path` query from `quote_requests` would be a foreign-table read |

## Handoff to `endora-commerce-dev`

Next step: **platform analyze** (`speckit.analyze`), then implement by stream (PA first; PB and
PC once Phase 2 is committed).
- **Spike T003** gates Phase 7 and records which branch of FR-009b is built. **Answer
  (T003, commit `d031ebc2c8`): fallback B is built** — the head-office contact accepts or rejects,
  and a branch user or the operator turns the quote into a basket; owner decision of 2026-12-02
  confirms it for `prepareCustomerBasket` (T031) and adds P7 = A (see tasks.md T031).
- **PR gate**: the fork CI gate and a draft PR before the upstream PR. No merge without the
  owner.
