# Feature Specification: Tenant scoping for unauthenticated requests

**Feature Branch**: `feat/request-scope-instrumentation` (stage A)
**Created**: 2026-12-07
**Status**: Stage A implemented; soak, B1–B7 and C open
**Input**: A request that identifies nobody — no session, or an API key bound to no organization —
runs in the `system` tenant context, which the tenant predicates read as "no restriction". Give it a
scope that matches nothing, and let the flows that legitimately read tenant rows for it opt in
through the one sanctioned widening. Rulings of 2026-12-07; the decisions are in
[`decision-record.md`](decision-record.md).

## Today

`actorTenantContext` (`packages/platform/src/kernel/actor-tenant-context.ts`) answers every actor
that is not a customer, an admin or an organization-bound API key with
`systemTenantContext('actor:<kind>')`. `orgFilterCond` and `customerFilterCond`
(`tenancy/filters.ts`) answer `{}` for `system`, and `orgConstraintFor` (`tenancy/derived-scope.ts`)
answers `{ kind: 'all' }`, which every derived-scope helper and the org write guard read. So such a
request reads and writes every organization's rows, and nothing records it, because it never passes
through `withSystemScope`. Guest flows (a guest basket, a guest return case, a newsletter
subscription, registration and sign-in lookups) are correct today only because each constrains its
own queries by a token or an e-mail.

## The plan, in stages

Each stage ships in its own release or pull request. Stage C lands only in a release after one that
shipped stage A, and only once the soak has measured the work list empty.

| Stage | What | Behaviour change |
| --- | --- | --- |
| **A** (this branch) | D-302 markers on the actor-kind and scope-mode unions; a "would have refused" log line; the harness runs the platform's mapping and gains a strict switch; the routes reachable without authentication are pinned | None |
| **Soak** | One release in service with the log line on. Its lines, plus the harness strict-mode runs, are the B work list | None |
| **B1** Identity | Sign-in, password reset, registration uniqueness, invitation accept, the federated callback's basket carry-over (`customer_accounts`, `customers`, `organizations`, `mfa`) | None while the filter still answers `{}` |
| **B2** Guest artefacts | `carts` guest basket, `comparisons` `/me` | None |
| **B3** Guest returns | `returns` guest and tracking routes; spec 181 R-1 revised (D-304) | None |
| **B4** Newsletter | subscribe, confirm, unsubscribe, status | None |
| **B5** Small writers | `forms` public entry, `inventory` availability notification, `pwa` subscriptions, `analytics` ingest. *Not* the CMS contact form — see Q3 | None |
| **B6** Asset visibility | How `assets_library`'s visibility classes a request that identifies nobody | None |
| **B7** Subscribers | Whatever the soak's log names that no route group above owns — chiefly event subscribers, which inherit the emitter's scope | None |
| **C** Flip | The `anonymous` scope mode and actor kind; the match-nothing predicates; the actor checks that treat `system` specially; comments, docs, and a changeset with an upgrade note for overlays | **Yes**; reverted by a revert, no runtime toggle (Principle IV) |

Each B change opts its flow in with `withSystemScope` — or, where it suffices, the narrower option
D-304 defines — and proves itself by running that flow's tests with the harness strict switch on.
Before C, the list of changes to the forms field-permission and extension-read checks goes to the
owner of `specs/193-admin-form-extensions/`, whose code those are.

The API key bound to no organization is a separate, later track (decision record, *Out of scope*).
Stage A only measures it.

## Stage A requirements

- **FR-A1** `TenantScopeMode`, a new `TenantActorKind` (extracted from `TenantActor.kind`) and a new
  `CommandActorKind` (extracted from `CommandActor.kind`) carry the D-302 marker, in the grammar
  `check:release-intent` parses, with their members unchanged. Held by
  `backend/test/unit/tenancy/actor-kind-extensible.test.ts`.
- **FR-A2** When a request that identifies nobody builds a tenant predicate in its own `system`
  context — an org or customer filter, a derived-scope helper, the org write guard — the platform
  writes one line, `tenancy.unscoped_anonymous_access`, naming the method and route pattern (never
  the URL), the entity class, the reason (`unauthenticated` or `unbound-api-key`) and the site. At
  most once per (reason, route, entity, site) per process; no per-row work; no answer changes. A
  widening the handler opened with `withSystemScope` is not reported. Held by
  `packages/platform/src/tenancy/unscoped-request-access.test.ts`.
- **FR-A3** The backend harness scopes a request with the platform's `tenantContextMappingFor`, the
  function `composeApp` calls, and `TEST_ANONYMOUS_SCOPE=strict` answers an unauthenticated request
  with a scope that matches no tenant-scoped row. Off by default. Held by
  `backend/test/contract/kernel/anonymous-request-scope.test.ts`.
- **FR-A4** The routes a caller with no session and no API key gets past the gate of are a two-way
  pinned list. Held by `backend/test/contract/http/unauthenticated-routes.test.ts` and its ledger.
- **FR-A5** No existing suite changes outcome with the strict switch off.

## Questions traced in stage A

### Q2 — does the contract-surface comparison see `./commands` and `./tenancy`?

**No.** `check:release-intent --since` materialises `packages/contracts/src` and the module `ports/`
directories only (`materialiseContractBase` in `backend/scripts/lib/contract-surface.ts`), and its
closed-set reader, `closedSets`, reads only that tree. `specs/conventions/contract-surface.md` lists
`@endora-commerce/platform`'s barrels as *not on the list, deliberately*, held by
`check:platform-surface` — which holds which names a barrel carries, not how their types change.

**Not added in stage A**, for two reasons. The exclusion is written as deliberate, so including the
platform's barrels is a new row in the convention's kinds table, which is a ruling to take rather
than an edit to make. And the comparison would have to materialise `packages/platform/src`, whose
import graph reaches MikroORM, Fastify and the whole kernel, where today it compiles a contracts
tree that reaches only `zod`; that is a change to the instrument's cost and its limits section, not
a line in this branch.

What stage A does instead: the three markers are written in the D-302 grammar on the exported
aliases, so a later derivation that does cover the platform takes the licence from the release that
shipped them; and `actor-kind-extensible.test.ts` reads them with the comparison's own reader. Until
such a derivation exists the markers are a documented signal carried by the changeset, not an
instrument. Raised as an open item for the owner.

### Q3 — does the CMS contact form write a `FormEntry`?

**No.** `ContactFormService.submit` (`packages/modules/cms/src/backend/services/contact-form/`)
stores nothing of the submission: it reads the channel's recipients from settings and sends one
message per recipient through the `email` module's mailer, whose delivery record, `EmailDelivery`,
is `@GlobalEntity`. It touches no tenant-scoped entity, so no B group owns it, and it is not part of
B5. Its route stays in the pinned list, as every route reachable without authentication does.

## Stage A measurements — the start of the B work list

These are measurements of today's behaviour, not defects in stage A. With the switch off, every
suite below passes unchanged (*FR-A5*).

### Strict-mode sample

The guest-flow files the stage-A analysis names (43 contract files, 26 integration files) were run
with `TEST_ANONYMOUS_SCOPE=strict` on this branch on 2026-12-07: **38 of 69 files fail, 139 of 479
tests**. With the switch off, the same files pass. Failing files by B group:

| Group | Failing files (tests) |
| --- | --- |
| B1 Identity | `contract/auth/customer-login-cart-merge` (6), `customer-login-invalid-credentials` (1); `contract/organizations/login-channel-access` (6), `login-cart-merge-skipped` (1), `login-comparisons-off` (2), `register` (3), `register-unchanged` (4), `register-custom-fields` (6), `register-join-request` (7), `register-registry-lookup` (13), `register-sends-verification-email` (1), `accept-invite` (1); `contract/customers/register-routes` (2), `register-channel` (2); `contract/mfa/federated-channel-access` (4); `integration/customer_accounts/mixed-case-email-login` (6); `integration/mfa/customer-oauth` (2), `customer-oauth-basket-carry-over` (2); `integration/carts/merge-on-login` (1), `merge-on-login-line-bound` (1), `merge-on-login-permission` (2) |
| B2 Guest artefacts | `contract/carts/guest-basket-unchanged` (1); `contract/comparisons/public-crud` (5), `public-pdf` (2), `public-share` (3); `contract/catalog/storefront-minimum-dto` (1, its comparison case) |
| B3 Guest returns | `contract/returns/guest-filing` (2), `guest-tracking` (6); `integration/returns/guest-submit` (7), `guest-tracking` (10), `guest-erasure` (7), `guest-erase-request` (5), `guest-settlement` (5), `guest-emails` (4), `guest-link-reissue` (4), `guest-notifications` (3), `guest-uploads` (2), `guest-admin-visibility` (1) |

Passing under the switch: the public CMS, blog and asset files (global data, as expected), the CMS
contact form (Q3), `contract/inventory/notify-when-available-anonymous-as-composed`,
`contract/newsletter/routes.storefront`, `integration/newsletter/{subscribe,stats-tracking,cms-block-subscribe}`,
`integration/related_payers/{invitations,no-account}` (already opted in), `contract/returns/guest-identity`,
`integration/returns/guest-{availability,migration,verification}` and two `customer-oauth` files.

**The newsletter and inventory files pass but the log names their routes** (below): their tests do
not observe what an empty scope changes — a subscriber row written with no organization, for one.
B4 and B5 start from the log, not from these green files.

### Log sample from the contract suite

`test/contract` in full (774 files, 2 workers) with the switch off wrote the new line for 34 routes
and 11 entity classes (56 distinct route/entity/site combinations). The entities are `CustomerAccount`
(15 combinations), `Cart` (11), `Comparison` (6), `ReturnCase` (5), `ReturnCaseAttachment` (5),
`ShoppingList` (4), `NewsletterSubscriber` (4), `OrganizationInvitation` (2), `OrganizationJoinRequest`
(2), `AvailabilityNotification` (1) and `EmailVerificationToken` (1). The routes are the cart and
comparison `/me` routes, newsletter subscribe/confirm/unsubscribe, guest return filing and tracking,
customer sign-in, MFA verify and setup, OAuth exchange, e-mail verification, registration (both
routes), invitation accept and the availability notification. No line had reason `unbound-api-key`:
the suite drives no unbound key through a tenant-scoped read. This is a sample; the soak's lines
from a deployment are the measurement that decides when B is done.
