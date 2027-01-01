# Threat model: Product visibility rules (spec 202)

Reviewed: plan stage, `plan.md`, `research.md`, `data-model.md`, `contracts/*`, `tasks.md` as they
stood at the plan stage; platform code read at `c3e8a8755` / the worktree. No code of this feature exists yet.
This document extends the ten "Threat-model items" at the end of `tasks.md`; each finding names
the task to add or amend. Hardening requirements only; no attack procedures.

**Amended 2026-12-03** (block 9a-1 built) for the owner decisions D1 – D5, D7 – D10: actors,
TM-15 (one more accepted oracle), TM-17 – TM-19 and the §3 mapping.

**Amended 2026-12-04** (after the merge of `origin/master`; research R-26): TM-20
(note; accepted, owner D18) and TM-21 (block; fixed in this spec, owner D19, FR-104), and the §3 mapping.

**Amended 2026-12-09** (product owner, recording the maintainer's public ruling on PR #2388, spec
D27): TM-9's acceptance of product feeds is superseded in part; TM-22 (product feeds) and its §3 row
are added. Required items only. Plan and tasks took it up on 2026-12-11 (plan.md § *Review round 1*, T139 – T149; analyze round 8).

**Amended 2026-12-11** (product owner, after the security review of the D27 build at `f878dc3069`;
spec D28 – D30, owner direction): TM-22 gains the working-link exposure in the feed read model (B1)
and the draft previews and run issues (W1, W2), with their required items and residuals. Planned
2026-12-11 (plan.md § *Review round 1, addendum 2*): tests T150 – T152, build T153, docs T158 and
T159, spec record T160, review checkpoint 3g.

**Amended 2026-12-11** (product owner, recording the owner's answers to spec D27's open points
OP-27a – OP-27e): TM-22 adds feed duplicate and the delivery target update to the refused actions,
keeps the delivery connection test, edit and generate allowed, and turns its open residual into an
accepted one; its §3 row is updated.

**Amended 2026-12-14** (architect, spec D31 and D32, owner decisions): TM-22's run-count oracle is
withheld (D31, FR-109); its remaining run-outcome oracle — a run's status, publication and delivery
answering for a selection the restricted user wrote — is closed by refusing generate and a
selection-changing edit (D32, FR-110). Planned in plan.md § *Review round 1, addendum 4*, tasks
T171 – T178.

**Amended 2026-12-15** (maintainer ruling on PR #2388): the D32 residual — the selection-changing
edit was decided against the pre-handler's read, taken before the write, so another administrator's
edit committed in between let a restricted user's re-sent old value through — is **not accepted** and
is closed: the update Command re-checks the sent selection fields against the row it loads under a
row lock inside the write (TM-22, D32 item). Tasks T179 – T183.

Severity: **block** = the plan cannot meet its own stated guarantee (FR-031/033/036, SC-003,
FR-073) until fixed; **warn** = close before the Phase 5/7 review checkpoint; **note** = record.

## 1. Assets, actors, boundaries

| Asset | Who must not get it | Boundary that protects it |
| --- | --- | --- |
| Existence, name, SKU, id, attributes, stock, price history of a hidden product or variant | Admin whose role is mapped to a category the product is outside of, and no-category roles (FR-021 - FR-023) | Server-side predicate in the catalog statement (R-7); by-id guard; explicit refusal on lines |
| Aggregates over the catalogue (totals, counts, `hasMore`, per-category and per-attribute product counts) | same | Counted over visible rows only |
| The restriction itself (mappings, designations, module on/off) | The restricted user | `product_visibility:manage`, `platform.modules.activate`, `admin_users:manage`, `*` |
| Storefront channel membership of governed channels | Every writer except the rule | Kernel governor + write token (R-10) |
| Derived price flags | Anyone able to make them lie | Worker-only writes, engine-only source (FR-006) |

Actors: unrestricted admin; restricted admin (mapped); no-category admin (fail-closed);
configuration manager; module-activation holder; connector via `salesChannelMembershipPort`; API-key
integration; background workers acting for a requester; the assistant (LLM) tools; an in-process
module that can emit events; *(2026-12-03)* an administrator impersonating a customer (acting on the
buyer routes as that customer); a **customer context calling an in-process port** (a module's code
running for a storefront request that resolves another module's port, such as
`quoteRequestCommandPort`).

Trust boundaries that are new: (1) module-produced SQL text embedded into another module's
statement; (2) a kernel governor consulted inside every membership write; (3) an in-process event
turned into derived security-relevant state; (4) identity carried into off-request code.

Verified in code (no change needed): the admin id comes only from the promoted session actor
(`modules/auth/src/backend/require-admin.ts`: an `api_key` or customer actor is refused 401 on admin
routes); the role is read per request with no cache (`admin_roles/.../permission-service.ts:146`
`#roleById` is a plain `findOne`), so a role change applies on the next request; `platform_admin`
is a unique, locked role code (`admin-role-service.ts:225-302`); admin list/by-id responses carry
no server cache (no ETag / cache layer found in catalog admin paths).

## 2. Findings

### TM-1 [block] Bulk-operation routes sit outside the by-id inventory and defeat "hidden = absent"

- Where: `catalog/backend/routes.admin.ts:479-560` — `GET /api/v1/admin/catalog/bulk-operations`,
  `GET …/bulk-operations/:id`, `POST …/bulk-operations/:id/undo`; plan R-7 / T035 / T040 only
  enumerate `…/products/:id|:productId` and `…/variants/:variantId`.
- Why: the list and detail return operations by anyone, with the selected product ids and per-product
  results; undo writes back to every product the operation touched. A restricted user can therefore
  read, and write to, hidden products through an operation id. None of the three is filtered by
  requester or scope today (and `list` takes no requester at all).
- Required: T035 inventory = **every** `/api/v1/admin/catalog/**` route that returns or writes
  product data, not only the id prefix (derive from the app's routes, allow-list the ones proven
  product-free). T041 amended: operation list/detail show a restricted caller only operations with
  no hidden product in their selection (or only their own, with hidden ids dropped from `payload`
  and results); undo is refused as not-found when any affected product is hidden from the caller.
  The worker re-check must be per product at write time, not per request.

### TM-2 [block] URL-key conflict answers name the hidden product (OQ-E premise is wrong)

- Where: `catalog/backend/services/url-key.service.ts:324-337` — `URL_KEY_TAKEN` `details.conflicts[]`
  carry `heldByProductId` and `heldByProductName`; the integration-mode `issues` (`:309-316`) carry
  `heldByProductId`. Plan OQ-E says the unique-key oracle "names nothing but confirms a hidden
  product exists".
- Why: for a restricted caller this discloses id and name of a product they must not see, through
  any route that saves a URL key (product save, scoped values, bulk, variants).
- Required: new task in Phase 5b: when the holder is hidden from the caller, the conflict is
  returned without `heldByProductId` / `heldByProductName` (key and channel only). Same sweep for
  every `HttpError` details and message in catalog, price_lists and sales_channels that names a
  product other than the addressed one (grep `heldBy`, `productId`, `name` in `details`). Residual
  oracle (key/SKU "already taken", `SKU_ALREADY_EXISTS` text) stays accepted and documented (T079).

### TM-3 [block] Scope must be an explicit, required argument; nothing may default to "unrestricted"

- Where: R-7 / T037 / T038 / T041 / T043 — scope is resolved "per request", `productPredicate`
  returns `null` for unrestricted (`contracts/ports.md` §1).
- Why: the module is consulted only where a call site remembers to pass a scope. Off-request code
  (bulk worker `withSystemScopeActingFor`, undo, assistant tool execution, `prompt_actions` confirm,
  import/export jobs, scheduled work) has no request actor; an absent scope read as "no clause"
  is a silent fail-open, and `null` meaning "unrestricted" makes a bug indistinguishable from a
  decision.
- Required:
  1. `CatalogAdminService` (and `price_lists` reads) take the scope as a **required** parameter of
     a named type with an explicit `system` member for storefront/connector/system callers;
     the compiler or an architecture test fails on a call that omits it (T038).
  2. Off-request callers resolve with `resolveScope(requestedByAdminUserId)` at execution time
     (T041, T043), never from an ambient request.
  3. `productPredicate` / `variantPredicate` return a discriminated union
     (`{ kind: 'none' } | { kind: 'sql', … } | { kind: 'deny' }`), not `null`; `deny` renders a
     constant false clause.
  4. `resolveScope` never catches: a role-resolution refusal (`ADMIN_ROLE_REQUIRED`), an unreadable
     mapping or an unreadable designation gives `no_category` or a 5xx, never `unrestricted`
     (T031, T026 test per case). Module "present but failing" test in T045.

### TM-4 [block] The boundary can be lifted by the restricted role itself; the plan does not say which roles may be restricted

- Where: FR-021 - FR-023, R-13, `contracts/admin-api.md` §1, `tasks.md` item 8.
- Why: restriction applies to roles holding `rfqs:handle` or `*`. A role that also holds
  `product_visibility:manage` (deletes its own mapping), `platform.modules.activate` (switches the
  module off, FR-073), `admin_users:manage` (assigns a role; edits roles) or `*` is restricted in
  name only. Removing `rfqs:handle`/`*` from an unmapped role also turns it unrestricted.
- Required (T017/T019/T021): (a) the mapping Command refuses a role holding any "lifting"
  permission (`*`, `product_visibility:manage`, `platform.modules.activate`, `admin_users:manage`)
  with a translated error; (b) `GET /overview` shows `liftable: true` for a mapped or fail-closed
  role that acquires one later (admin_roles edits do not call this module); (c) the configuration
  write routes answer 403 to a caller whose own scope is not unrestricted; (d) audit of mapping
  changes and of module activation/deactivation names the actor (activation audit is the existing
  lifecycle ledger — verify it records the flip, T024); (e) docs state that a `*` role is not a
  restrictable role.

### TM-5 [warn] By-id guard: placement, ordering relative to interceptors, canonical answer

- Where: R-7 "Placement is the oracle question", T040, `platform/src/http/guards-before-validation.ts`,
  `platform/src/http/interceptors/dispatch.ts:19-98`.
- Assessment: the plan's concern is right (declared `preHandler` is moved to `preValidation`, so a
  guard there would answer before validation). Two further hazards:
  1. API pre-interceptors are appended to the **end** of the route's own `preHandler` chain. A guard
     that is the first statement of the handler, or a route-level hook appended after the
     interceptor dispatcher, lets other modules' pre-interceptors run (read or mutate) for a hidden id.
  2. A guard that fabricates `404 PRODUCT_NOT_FOUND` can differ from the route's own not-found
     (sub-resources, variant routes, a not-found raised after a semantic check).
- Required: guard = plugin-scope `addHook('preHandler')` on the plugin that mounts the catalog admin
  routes (scope hooks run before route-level `preHandler`, hence before the interceptor dispatcher
  and after schema validation), keyed on `request.routeOptions.url`; when the product is hidden it
  must make the route behave as if its own lookup returned nothing (route-specific not-found), not
  emit a generic 404. T035 additions: a spy pre-interceptor registered on a product route is **not
  invoked** for a hidden id; compare full envelope (status, `error.code`, message, `details` shape,
  response headers other than request id), HEAD/OPTIONS, non-UUID ids, and the request-shape matrix
  already listed. Server-side log (not response) may record the hidden-vs-absent reason at debug.

### TM-6 [warn] Aggregates and counts outside the product list

- Where: FR-031 / "no response counts hidden products"; `catalog-category-read.service.ts:257-268`
  (category `productCount`), `attribute-set.service.ts:118-140,319,536-545` (`productCount`, and
  `assertNotInUse` puts it in error details), `attributes/:idOrKey/usage`,
  `attributes/:idOrKey/scope-change-preview`; product detail aggregates over variants (variant
  count, option/axis value lists, stock totals, price ranges, media of hidden variants).
- Required (T036/T038 + new task): inventory every aggregate in `/api/v1/admin/catalog/**` and
  `price_lists` reads; narrow with the same predicate or record as accepted with the owner; a
  restricted caller's product detail derives every variant-derived aggregate from visible variants
  only. Mutating paths (T038): a payload naming a hidden variant id answers as that route answers a
  non-existent id; option/axis changes that would regenerate or delete variants must not touch
  hidden variants (merge-back rule covers omission only).

### TM-7 [warn] Derived flags: race windows that leave a stale "visible"

- Where: R-5, R-6, `data-model.md` §2, T028 - T030, OQ-A.
- Stale-visible (a product shows after it should hide) is the dangerous direction. Gaps:
  1. Mark cleared "in the same transaction that replaces the product's rows": a price change landing
     between the engine read and that transaction hits `on conflict do nothing` and is then deleted
     with the mark. Clear only marks with `marked_at` earlier than the refresh's read start (or a
     per-mark counter).
  2. A targeted refresh must read `served_generation` and write inside one transaction with the
     generation row locked; otherwise it can write into a generation just swapped away.
  3. Marks arriving while generation n+1 is building are lost for n+1 if cleared against n; keep
     them until after the swap and apply to the new served generation.
  4. After a designation change the old generation serves until swap (≤ 150 s). Make the read apply
     the `built_for_price_list_id/_sales_channel_id` snapshot: a currency whose served generation was
     not built for the **current** designation contributes no condition (fail closed), instead of
     serving the old designation's facts. Admin act, rare; costs a short "no products" window.
  5. Lost announcement: `afterBump` is best effort (`pricing-generation.ts:74-87`) and the in-process
     `EventBus.dispatch` swallows handler failures (`events/bus.ts`, `console.warn`); the only
     backstop is a nightly rebuild, i.e. up to a day of stale-visible. Required: the subscriber writes
     the mark durably before returning; the module records the pricing generation each build
     consumed and a cheap periodic check (<= a few minutes) enqueues a rebuild when it moved without a
     matching mark; nightly stays as the last resort. Add the test to T030.
  6. A partially built generation is never swapped (swap only after a complete build; a crashed
     build restarts; T028 test).

### TM-8 [warn] SQL predicate injection surface (module text embedded in catalog SQL)

- Where: `data-model.md` §2 predicates, `contracts/ports.md` §1 (`columns: { productId: string }`).
- Assessment: values (currency, generation) are placeholders as drafted; the precedent
  (`catalog-admin.service.ts:1868` `stockClause`) is sound. Remaining surface is the **identifier
  strings** the caller passes (`"products"."id"`) interpolated into the fragment, and placeholder
  ordering across the two modules' params.
- Required (T026, T031): identifiers validated by an allow-list pattern (quoted `schema`-free
  `"alias"."column"` only) and rejected otherwise; no request-derived text ever reaches a fragment;
  unit test that every fragment's `?` count equals `params.length` and that fragments contain no
  literal beyond constants; `ctx.di.providePort` JSDoc says callers embed the fragment inside
  parentheses with its params in order. No cross-request cache of scope or fragments (cache key
  would have to include the role, mapping version and every designation status; the plan says none, keep it).

### TM-9 [warn] Other admin read paths that return product data to a restricted identity

- *(2026-12-09: product feeds are no longer accepted as a whole; see TM-22 and spec D27, FR-087.)*
- Where: FR-038 and `tasks.md` item 5 treat exports/feeds as out of scope; OQ-E covers only
  `catalog`'s assistant tools. Measured at `c3e8a8755`:
  - `inventory/backend/routes.admin.ts:580-615` (`/api/v1/admin/inventory/legacy` returns
    `productSku`, `productName`, stock) and other inventory admin lists; `inventory/backend/prompt-tools.ts:86-101`
    (assistant "set stock" tool returns the product name for any id and writes).
  - `price_lists/backend/routes.price-books.ts:536-567` (`…/price-history/products/:productId`,
    `…/price-history/:changeId/lines`, `…/rows`) — by product id, amounts included; T041a/b narrow
    only the grid.
  - `import_export` products adapter (`import_export/.../adapters/products.adapter.ts`): an
    export lists the whole catalogue; an import by SKU updates a hidden product and its created/updated
    result is an existence oracle.
  - Audit-log and notification surfaces naming products (already noted in `tasks.md` item 4).
- Required: add a table "surface | narrowed / refused / accepted + reason" to this feature's docs
  (T079); the owner signs off the accepted rows. Recommended defaults: products export and import
  refused for a non-unrestricted scope (403, one check in the adapter through the port); inventory
  admin reads and all assistant tools that take a product id resolve through the scoped lookup; the
  price-history-by-product route answers as absent when the product is hidden (a read, not an
  "edit", so FR-038 does not cover it). The overview screen should warn when a mapped role holds
  `import_export:*`, `inventory:read` or `audit_log:read`.

### TM-10 [warn] Governor token and governor registration

- Where: R-10, `contracts/ports.md` §5, T054, T056.
- Required: `GovernorWriteToken` is an opaque object checked by identity (module-private `WeakSet` in
  the registry), never a string, not exported on the `./kernel` barrel as a constructible type, and
  **never placed in the DI container** (every module can resolve the cradle). Registration only
  during boot, one governor per module id, frozen afterwards. If `governs()` throws, the write is
  refused (fail closed), never treated as "not governed". The audit `source` is honoured **only when
  the governor token is present**; any caller-supplied `source` otherwise is ignored/overwritten so
  rule attribution (FR-072) cannot be forged. T053 adds: a test enumerating every writer of the
  channel-product bridge (grep for the bridge table in `packages/**`, fails on an unlisted one) so a
  new direct writer cannot bypass the service. The rule label in `CHANNEL_MEMBERSHIP_GOVERNED` is
  user-authored text: render as text only in the admin UI.

### TM-11 [warn] Website-rule preview, confirm, evaluation

- Where: R-9, R-11, `data-model.md` §3, T047 - T050.
- Required: confirm checks `created_by_admin_user_id` against the **session** admin id server-side;
  per-admin cap on concurrent previews and a size cap on `website_rule_preview_changes`
  (channels x products can reach millions of rows); `sales_channel_ids`, conditions (20), option keys
  and string lengths bounded in the Zod schema and by `bodyLimit`; the evaluator re-validates attribute
  keys at evaluation (an attribute deleted or re-scoped after save evaluates "not met", and no
  definition value is ever interpolated into SQL or a JSON path); a rule's channel list is checked
  against the caller's channel permissions if the platform has per-channel admin scope.

### TM-12 [warn] Event spoofing and rebuild amplification

- Where: R-6, `contracts/events-and-errors.md` §1.
- Assessment: the `EventBus` is in-process and does not enforce emitter ownership, so any composed
  module can emit `price_lists.catalogue_prices_changed`. This is safe only if the event is a hint.
- Required (T030): the subscriber validates the payload with `CataloguePricesChangedEventSchema`,
  never copies amounts or flags from it (flags come only from the engine, FR-006), caps array sizes
  (over the cap degrades to a whole-currency rebuild), and coalesces rebuilds (one running plus one
  queued per currency; deduplicated job ids) so a burst of price writes cannot queue unbounded
  rebuilds.

### TM-13 [warn] Module off lifts all restrictions silently

- Where: FR-073, R-3, R-15; OQ-C default off.
- Required: while the module is off and mappings or designations exist, the platform module screen
  and the overview show that restrictions are **not** applied; activation and deactivation are
  audited with actor (existing lifecycle ledger, T024 verifies); the deactivation confirmation
  states that every restricted role becomes unrestricted. Default-off at upgrade means the control is
  not in force until an operator enables it: the release note and T079 say so.

### TM-14 [warn] Client-side caches across users

- Where: tasks item 6 ("admin-kit client caches are per session").
- Required: confirm the admin SPA drops its query cache on sign-out and on a 401, and that list
  endpoints send `Cache-Control: private, no-store` (the external namespace already does,
  `catalog/backend/routes.external.ts`); add to T066/T068.

### TM-15 [note] Accepted oracles (record in docs)

- SKU / URL-key "already taken": existence only, once TM-2 is done. IDs are UUIDs; no SKU-based line
  input exists in orders at `c3e8a8755` (`orders/backend/routes.ts` has no sku lookup). If spec 192's
  quote lines add a SKU or paste-by-SKU input, the refusal for a hidden product must equal the
  not-found answer for that input (re-check in Phase 9).
- `PRODUCT_NOT_IN_VISIBILITY_CATEGORY` vs `PRODUCT_NOT_FOUND` on order/quote lines: caller supplied
  the id; keep `details` to `items.<i>` only (no category name, price, flag).
- `visibility.categoryName` in the list response is the caller's own category.
- *(2026-12-03, owner-accepted)* On a quote modify, a line paired with a stored line whose product is
  hidden from the caller **and** archived answers `409 PRODUCT_ARCHIVED`. The caller already holds
  that line, so the answer reveals only that its product is archived. Documented in T132.

### TM-16 [note] Plan items checked and adequate as drafted

Scope from session only (item 1); role change mid-session (live read); `platform_admin` unrestricted
and unmappable; fail-closed cases in item 7 provided TM-3 and TM-7(4); no per-role response cache;
no amounts in `price_lists.catalogue_prices_changed` (names only); configuration writes through the
Command Bus with before/after; module tables classified platform-global (no tenant data); no
dependency added.

### TM-17 [block] A restricted administrator mints an API key and orders hidden products through the external API

*Added 2026-12-03 (owner decisions D2, D5, D7, D9, D10; FR-096, FR-098, FR-100, FR-102, FR-103).*
- Where: `POST /api/v1/admin/api-keys` (`integrations:manage`) issues a key with any scope the issuer's
  role holds; `POST /api/v1/external/orders` (`orders:write`) places orders with no administrator, so
  no visibility check runs there (D2, by design).
- Risk: a restricted role that also holds `integrations:manage` and `orders:write` converts its own
  restriction into an unrestricted integration path.
- Required:
  - `ApiKeyService.create` refuses a restricted issuer (mapped or fail-closed) with `403 FORBIDDEN`,
    `details = { reason: 'product_visibility_restricted', code: '…_api_key_create' }`, as its first
    statement — after the route's permission and before the scope ceiling and the binding lookups,
    so the answer does not depend on the binding's existence;
  - the restriction is read per request through the degrading shell; a scope read failure is not
    caught (no fail-open); absent / off ⇒ no refusal (FR-100);
  - `createdByAdminUserId` is required, so no key is minted for an unnamed issuer;
  - keys minted before the role was restricted keep working (D7, accepted; documented);
  - the Admin UI disables "Create API key" (courtesy only) and the overview warns per role holding
    `integrations:manage` while restricted.
- Residual (accepted, D7): a key created while unrestricted. The operator can list and revoke keys.

### TM-18 [block] A restricted administrator impersonates a customer and adds hidden products on buyer routes

*Added 2026-12-03 (D4, D5, D8, D9, D10; FR-097, FR-099, FR-100, FR-102, FR-103).*
- Where: `POST /api/v1/admin/organizations/:id/impersonate` and
  `POST /api/v1/admin/customers/:id/impersonate` (`customers:impersonate`) mint an impersonation
  session; on the buyer routes (cart, quick order, quote request, order, reorder, clone) the session
  acts as the customer and runs no administrator check (D4, by design).
- Risk: a restricted role holding `customers:impersonate` reaches hidden products through the
  customer's own purchase paths.
- Required:
  - `ImpersonationService.start` refuses a restricted administrator with `403 FORBIDDEN`,
    `details = { reason: 'product_visibility_restricted', code: '…_impersonation_start' }`, after the
    caller's own checks and before any target lookup, audit, reason row or session;
  - the customers route runs the same check (`impersonationPort.assertMayStart`) **before** its
    customer-id shape and existence pre-handlers, so an unknown, malformed, deleted and existing
    customer answer identically (P2); the organisations route reaches `start` with no lookup first;
  - one raise site (`admin_users`); the administrator's own session and cookies are untouched by a
    refusal; each refusal is logged (`warn`, no category, no target id), not audited;
  - the Admin UI disables "Log in as customer" (courtesy only) and the overview warns per role holding
    `customers:impersonate` while restricted.
- **Residual window (accepted, D8)**: a session started while the role was unrestricted keeps acting
  as the customer on the buyer routes until it is ended or expires. Its lifetime is `auth`'s
  `SESSION_TTL_SECONDS` = **30 days** from the start, fixed, not renewed by activity
  (`auth/backend/services/session-service.ts:14`, `:51`). It ends sooner when the administrator ends it;
  when that administrator is deactivated, deleted, or has their password changed or reset
  (`destroyAllForAdmin` revokes the impersonations they started) — **a role change does not end
  it**; when a second factor is enforced or withdrawn; or when the customer is blocked or deleted.
  Documented for operators with the remedy "deactivate the administrator or reset their password"
  (T132; research R-25 decision 8).

### TM-19 [block] A customer context on the in-process quote port escalates to the system scope

*Added 2026-12-03 (D3, P3; FR-095).*
- Where: `quoteRequestCommandPort` (`quote_requests/backend/services/command-port-operator.ts`) mapped
  every caller without an administrator id, a customer included, to the named system, whose line
  check refuses nothing; the port checks no permission ("the caller is the gate").
- Risk: any module code running for a storefront request that resolves the port could create a quote
  on behalf, modify lines, approve, cancel, assign, send a document or write custom fields with no
  check.
- Required:
  - a customer context that is not an impersonating administrator is refused `403 FORBIDDEN` for
    every method, as the first step — before the input is parsed and before any read;
  - an impersonating administrator is judged as the real administrator (`realAdminUserId`), never as
    the customer;
  - API keys, workers and other system contexts keep the named system scope (D2); an administrator
    context with no id fails;
  - the refusal holds whatever the state of `product_visibility_rules` (P3): it is the port's own
    authorisation.
- No caller in the tree resolved the port when block 9a-1 was built; the risk is an overlay's. The upgrade note
  lists the behaviour change.

### TM-20 [note] The in-process order placement port runs no visibility-category check

*Added 2026-12-04, after the merge of `origin/master` (research R-26 decision 1; plan.md owner
item 5, answered A by the owner as **D18**).*
- Where: `orderCommandPort.place` (`orders/backend/services/order-command-port.ts:169`), published
  by master's "order placement is one Command" (#1887). The deprecated `orderPlacementPort`, which
  had the same property before the merge, delegates to it.
- What it does: places the lines a customer's basket (or a named working basket) holds. The port
  checks no permission; the caller is the gate. Placement re-judges channel availability but not an
  administrator's visibility category.
- Callers in the tree:
  - the buyer's one-click buy, under the customer's own context;
  - no administrator route. Admin order create places through the order service after its own
    FR-037 check.
- Assessment: an administrator-context call (origin `integration`) would place a basket without a
  category check, but only an overlay's route could make one. Every administrator writer of basket
  lines is checked, except the admin quick-order build, which TM-21 covers. With TM-21 closed, such
  a placement can only order lines that a buyer or a checked writer put in the basket.
- Required: none in this spec (D18):
  - document in FR-088's table that the port is judged by who acts and that its caller is the gate;
  - the follow-up, caller rules on `orderCommandPort.place` and `cartWritePort`, is the open item
    in tasks.md § *Open items outside this spec*.

  The 9b allowance (`admitRuleExcluded`) is unreachable through this port: it is never a field of
  `OrderPlaceOptions` and never derived from the placement origin (tasks.md T093, checkpoint 3c).
- *Closed 2026-12-27 by issue #2389*: `orderCommandPort.place` refuses an administrator without an
  impersonation with `403 FORBIDDEN`, whatever the state of `product_visibility_rules`.
  `cartWritePort` declares that its caller owes the line check, and
  `backend/test/unit/orders/placement-port-callers.test.ts` lists every caller in the repository.
- Rejected mitigation: a `beforeCommit` hook on `order.place`. It runs after every other write and
  refusal, and its data carries no lines.

### TM-21 [block] An administrator entry path builds a basket or a quote with no line check

*Added 2026-12-04 (research R-26 decision 2; plan.md owner item 6, answered A by the owner as **D19**;
FR-104, US5-14 – US5-18; tasks.md Phase 9c).*
- Where: `POST /api/v1/admin/quick-order/import` and `POST /api/v1/admin/quick-order/build`
  (`quick_order/backend/routes.admin.ts:80`, `:96`), guarded by `orders:write` and used by the
  "Quick order on behalf" screen. They predate this feature.
- Risk:
  - for a restricted administrator, the import recognises products outside their category, and
    returns their identifiers;
  - the build places such products in a customer's basket, or on a new quote request for the
    customer, with no visibility-category check.

  This is the same outcome FR-037, FR-039 and FR-041 refuse on admin order create, reorder,
  clone-to-quote and operator quote create.
- Required (D19, FR-104):
  - the build checks every line for the named administrator before the target module is asked, with
    the FR-041 refusal (`items.<i>`);
  - the import rejects a hidden product or variant exactly as an unknown SKU, with no count, field
    or line ordering that tells them apart;
  - the operator is named, never inferred, and the scope read is never caught;
  - absent / off: as today.
- Residual: none beyond the module-wide off state (TM-13).

### TM-22 [block] A restricted administrator takes the whole selection's product data out through a product feed

*Added 2026-12-09 (maintainer ruling on PR #2388, recorded as spec D27; FR-087, FR-088,
US5-19 – US5-23). Amended 2026-12-11 (owner's answers to OP-27a – OP-27e; US5-24 – US5-28).
Amended again 2026-12-11 after the security review of the D27 build (spec D28 – D30, owner
direction; FR-105 – FR-107, US5-29 – US5-38).*
- Where: the `product_feeds` admin routes guarded by `product_feeds:write`:
  `POST /api/v1/admin/product-feeds` (create; returns the token and public URL),
  `POST /api/v1/admin/product-feeds/:id/token/rotate` (returns a new token and URL),
  `GET /api/v1/admin/product-feeds/:id/artefact` and `GET /api/v1/admin/product-feeds/:id/runs/:runId/artefact`
  (the file); and, from 2026-12-11, `POST /api/v1/admin/product-feeds/:id/duplicate` (a new feed;
  returns its token and URL) and `PUT /api/v1/admin/product-feeds/:id/delivery` (sets where each
  run's file is pushed). The public route `GET /api/v1/public/product-feeds/:token` serves the file to anyone
  holding the token and checks no administrator, by design. From the review of the D27 build
  (2026-12-11): every admin answer carrying the feed's token view — `GET /api/v1/admin/product-feeds`,
  `GET …/:id`, `PATCH …/:id` (`product_feeds:read` or `:write`; token revoke answers `url: null`) —
  gave the **working** link (`token.url`, `urlIsLive: true`), because the token is stored recoverably;
  `POST /api/v1/admin/feed-previews/template` rendered a full item for any product id and
  `POST /api/v1/admin/feed-previews/selection` counted and sampled the whole catalogue;
  `GET …/:id/runs/:runId/issues` and `…/issues/export` named every flagged product, hidden ones
  included.
- Risk: a feed's file holds every product of its selection with prices, whatever the caller's
  category, so a restricted role that holds `product_feeds:write` reads, or hands to a third party,
  the product data its category hides. Reading the working link from the list or detail made the
  create, rotate and download refusals moot for every existing feed (review B1, block); the
  previews and the run issues disclose hidden products' identities and data in smaller pieces
  (W1, W2).
- Required (D27, FR-087; owner 2026-12-11):
  - create, token rotate, both file downloads, duplicate and the delivery target update refuse a restricted user (mapped or fail-closed)
    with `403 FORBIDDEN`, `details = { reason: 'product_visibility_restricted', code: <action key> }`
    and nothing else in `details`; no feed, token, URL or file content is returned, and no
    delivery target is created or changed; the five keys are `…_product_feed_create`,
    `…_product_feed_token_rotate`, `…_product_feed_download`, `…_product_feed_duplicate` and
    `…_product_feed_delivery_update`;
  - `POST …/:id/delivery/test` is not refused: it checks a connection and delivers no product data
    (owner, OP-27b);
  - the refusal comes after the route's permission check and before the feed or run is looked up,
    so the answer does not depend on their existence (P2 pattern; confirmed by the owner,
    2026-12-11);
  - the restriction is read per request through the same degrading shell as TM-17 and TM-18; a
    scope read failure is not caught (no fail-open); absent / off ⇒ no refusal;
  - unrestricted users unaffected; existing feeds, tokens, runs and deliveries keep working (D7
    pattern, documented);
  - (D28, FR-105; tests T150, build T153) every admin answer carrying a feed's token view gives a
    restricted user the masked form (`url` from the prefix and `…`, `urlIsLive: false`; `prefix`,
    `rotatedAt`, `revokedAt` unchanged); no admin answer carries the plaintext or a working link to
    them (the token is not even decrypted for them: a required `link` argument on the token view,
    `revealTokenFor` never reached); nothing is revoked;
  - (D29, FR-106; tests T151, build T153) the template preview answers a hidden product (or a hidden
    variant named by id) exactly as an unknown one and never picks a hidden variant; the selection
    preview's count and sample hold only visible products;
  - (D30, FR-107; tests T152, build T153) a run's issue list and export hold only issues of visible
    products and those that name no product; an issue whose product cannot be shown visible (hidden,
    or gone) is left out;
  - all three read the same per-request restriction, first in the handler, never caught (no
    fail-open: T150, T153); absent / off or unrestricted ⇒ today's answers; the docs (FR-088,
    FR-101) say it: T158, T159.
  - (D32, FR-110, 2026-12-14; tests T172 – T175, build T176) generate and an edit that changes a
    selection field (`selectionRule`, `salesChannelId`, `priceListId`, `currencyCode`,
    `pricePresentation`, `taxCountry`, `languageCode`, `feedTemplateId`) refuse a restricted user with
    the D27 envelope and their own codes; nothing is written or queued; the generate refusal precedes
    the feed lookup; the edit refusal reads only the feed's stored selection fields, only for a
    restricted caller whose body carries one, and discloses nothing the edit's own answer does not
    already return to a writer; no read is caught; unrestricted, absent / off and the system scope
    (scheduled runs) are byte-identical.
  - (D32, FR-110, maintainer ruling 2026-12-15; tests T180, T181, build T182) the edit's comparison
    is made again **inside the write**: for a restricted user the update Command loads the feed
    under a row lock (`SELECT … FOR UPDATE`) and compares the sent selection fields with that row, so
    an edit another administrator committed after the pre-handler's read is compared against and none
    can commit between the check and the write; a change is the same `403`, inside the transaction,
    with nothing written, audited or emitted. The restriction is the route's own read for the request,
    passed to `update` explicitly; a failure of it is not caught. *Closed: there is no residual
    between the pre-handler's read and the write.*
- Residual (accepted by the owner, 2026-12-11, spec D27 OP-27c – OP-27e): edit and generate change
  what an existing URL serves but hand no file to the restricted user (superseded 2026-12-14 by D32:
  generate and a selection-changing edit are refused; a name, slug, schedule or enabled edit stays); a URL the user obtained, or a
  delivery target set, before the restriction keeps working (documented, as D7 for API keys; from
  D28 the admin no longer shows them the link, so "held" means obtained before the restriction); no
  feed action is disabled in the Admin UI and no overview warning is shown in this round. Webhooks are accepted (ids and SKUs only; the `integrations:manage`
  overview warning covers them; maintainer, D27). From D28 – D30: a run's recorded counts and a
  feed's `publishedItemCount` stayed global as an accepted oracle until D31 (owner, 2026-12-14)
  withheld them from a restricted user (FR-109; T161 – T165): with the selection editable and
  generate allowed, they answered for products the user cannot see. A run's status and whether it
  published remained visible until D32 (owner, 2026-12-14) refused a restricted user generate and a
  selection-changing edit (FR-110), so no run outcome answers for a selection they wrote. Still open
  for the owner (D32): a feed template edit changes which products every feed using it skips, and a
  restricted user may still change a feed's schedule or enable it, so a scheduled run of a selection
  they did not write answers through its status; the feed screen
  shows a restricted user the masked-link copy written for early tokens, which suggests *Replace*,
  a refused action (no UI work this round, OP-27e).

## 3. Task changes requested (summary)

> **Pointer (architect, analyze round)**: the task ids below are the ids of `tasks.md` at the plan stage;
> tasks were renumbered since — the current mapping is `tasks.md` § *Threat-model finding → task map*.
> TM-4 (b)'s `liftable` flag is named `mapping_without_effect` in the plan (owner OQ-G 1 made such roles
> always unrestricted). TM-11's per-channel admin scope check is not applicable: the platform has no
> per-channel admin scope (recorded). TM-9's recommended overview warnings (`import_export:*`,
> `inventory:read`, `audit_log:read`) were replaced by FR-086: only the `audit_log:read` warning is
> planned (L4).

| Finding | Tasks to add or amend |
| --- | --- |
| TM-1 | T035 (inventory = all catalog admin routes), T041 (operations list/detail/undo, per-product worker check); 2026-12-11 (FR-033 re-affirmed): T154, T155 (the check inside each bulk write) |
| TM-2 | new task 5b (redact `heldBy*`), details sweep; T079 |
| TM-3 | T031, T032, T037, T038, T041, T043, T045 (required scope type, union predicate, no catch) |
| TM-4 | T017, T019, T021, T024, T079 |
| TM-5 | T035, T040 |
| TM-6 | T036, T038, new aggregate-inventory task |
| TM-7 | T028 - T030, T031, T033 |
| TM-8 | T026, T031 |
| TM-9 | T043, T041a/b, new inventory/price-history/import_export tasks, T079 |
| TM-10 | T053, T054, T056 |
| TM-11 | T047 - T050 |
| TM-12 | T030 |
| TM-13 | T024, T067, T079 |
| TM-14 | T066, T068 |
| TM-15 (2026-12-03 oracle) | T132 |
| TM-17 | T122, T123, T126, T129 – T131, T132 (current ids) |
| TM-18 | T124, T125, T126, T127, T129 – T131, T132 (current ids) |
| TM-19 | T118, T119, T120 (current ids) |
| TM-20 | T093 (the allowance unreachable through the port), T089 (the port keeps only vouched quote-bound lines), T093b (the D18 row); the follow-up is tasks.md § *Open items outside this spec* |
| TM-21 | T135, T135a, T136, T137, T138, T138a (D19; gate met, `analysis.md` round 7) |
| TM-22 | 2026-12-15 (maintainer ruling, D32 in-write re-check): T179 – T183. 2026-12-11 additions (D28 – D30, FR-105 – FR-107): T150 – T153 (masked link, narrowed previews, narrowed run issues; restricted, fail-closed, unrestricted and off), T158, T159 (docs), T160 (record); review checkpoint 3g. T139 – T144 (the five refusals on six routes, the en / pl keys, the tests for restricted, unrestricted and off and that the delivery connection test stays allowed, release intent), T145, T146 (docs tables, upgrade note); review checkpoint 3f |

Re-review on the diff: Phase 4 (flags, scope), Phase 5a/5b (by-id inventory, bulk), Phase 7
(governor), Phase 9 (lines) — against TM-1 - TM-14; block 9a-3 (checkpoints 3d-1, 3d-2) against
TM-17 – TM-19; block 9b (checkpoint 3c) against TM-20; block 9c (checkpoint 3e) against TM-21.
