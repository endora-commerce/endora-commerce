# Admin API (spec 202)

Zod schemas in `packages/contracts/src/product-visibility.ts`. All routes registered through
`ctx.routes` (gated by the module's effective presence). Writes take `If-Match` (row `version`)
where the row has one, run one Command each (FR-070), and answer the module's error codes
(contracts/events-and-errors.md §2). Permissions: `product_visibility:read` (GET),
`product_visibility:manage` (writes; `requires: ['product_visibility:read']`). **TM-4 c**: every
write also answers `403 FORBIDDEN` unless the caller's own scope is `unrestricted` — unreachable end
to end since FR-026 makes every `product_visibility:manage` holder unrestricted; kept as defence in
depth and unit-tested with a stubbed scope (T020). The overview
reports `mapping_without_effect` for a mapped role that later gained `*`, `product_visibility:manage`,
`platform.modules.activate` or `admin_users:manage` (always unrestricted, FR-026), and warns on a
mapped or fail-closed role holding `audit_log:read` (FR-086).

## 1. Configuration — `/api/v1/admin/product-visibility`

| Method | Path | Body / answer |
| --- | --- | --- |
| GET | `/overview` | currencies (active + used-but-inactive) with designation, `designationStatus`, served generation and `building` flag; categories with conditions; roles with `{ effect: 'unrestricted' \| 'mapped_unrestricted' \| 'mapped' \| 'unmappable_unrestricted' \| 'mapping_without_effect' \| 'sees_no_products', categoryId?, handlesQuoteRequests: boolean, warnings: 'audit_logs_read'[] }` (FR-024, FR-026, FR-086; `handlesQuoteRequests`: holds `rfqs:handle` or `*`, C2-04); website rules and attachments |
| POST | `/categories` | `{ name, conditions[{ currencyCode, threshold }] (≥1) }` → 201 |
| PATCH | `/categories/:id` | same fields, partial |
| DELETE | `/categories/:id` | 409 `VISIBILITY_CATEGORY_IN_USE` with `details[].issue = roleId` (FR-013) |
| PUT | `/role-mappings/:roleId` | `{ target: { kind: 'category', categoryId } \| { kind: 'unrestricted' } \| null }` (I-2); 409 `ROLE_NOT_MAPPABLE` for `platform_admin` and for a role holding a self-lifting permission (FR-022, FR-026) |
| PUT | `/designations/:currencyCode` | `{ priceListId, salesChannelId }`; 422 `DESIGNATION_INVALID` with the `designationStatus` reason when it is `not_found`, `currency_mismatch`, `not_regular`, `audience_restricted` or `not_on_channel` (RQ-1 A, US2-8); `not_active` / `outside_schedule` are accepted |
| DELETE | `/designations/:currencyCode` | back to the base book |
| GET | `/designations/:currencyCode/options` | `designatableBooks` |
| GET | `/attributes` | boolean/choice, non-scoped attributes with options (rule editor); each option `{ key, labelDefault, label }` — a rule names an option by `key`, the editor shows its label in the admin's language, else `labelDefault` (T103) |
| POST | `/product-rules` | `{ name, definition }` → 201 |
| GET | `/product-rules/:id` | `{ id, name, version, definition, attachments[{ salesChannelId, attachedAt }] }`, `ETag` = `version` (T103; `product_visibility:read`); a channel deleted while governed is not listed; unknown id ⇒ 404 `NOT_FOUND` |
| PATCH | `/product-rules/:id` | `{ name?, definition? }` — a definition change on an **attached** rule is refused here (409 `WEBSITE_RULE_PREVIEW_REQUIRED`); it goes through a preview; a stale `If-Match` ⇒ 409 `VERSION_CONFLICT` |
| DELETE | `/product-rules/:id` | 409 `PRODUCT_RULE_ATTACHED` |
| POST | `/website-rules/previews` | `{ kind: 'attach', productRuleId, salesChannelIds[] }` or `{ kind: 'change', productRuleId, definition }` → 202 `{ previewId }`; optional `If-Match` = the rule version read — a rule that moved since ⇒ 409 `VERSION_CONFLICT` (T103: a change drafted on an older definition cannot replace a newer one) |
| GET | `/website-rules/previews/:id` | `{ status, counts: { [channelId]: { join, leave } }, expiresAt }` |
| POST | `/website-rules/previews/:id/confirm` | applies (attach / change Command); 409 `WEBSITE_RULE_PREVIEW_STALE` (expired, rule version moved, or a channel got another rule); 409 `CHANNEL_ALREADY_GOVERNED` (FR-051) |
| DELETE | `/website-rules/attachments/:salesChannelId` | detach (FR-058) |
| GET | `/website-rules/attachments/:salesChannelId/left-off` | products the rule could not add to the channel (issue #3495); `product_visibility:read` |

## 2. Catalog admin changes (`catalog`, Phases 5a – 5c)

- `GET /api/v1/admin/catalog/products`: for a restricted or no-category caller, `items`, `total`,
  `counts` cover visible products only; the response gains
  `visibility?: { restricted: true, reason?: 'no_category', categoryName?: string }` — **absent** for
  unrestricted callers (SC-003 byte-identical).
- `POST …/products/resolve-ids`, `POST …/products/batch-by-id`: visible only; totals likewise.
- `GET …/products/:productId/variants`: restricted ⇒ qualifying variants only (RQ-3 A); a product
  detail that embeds variants likewise.
- Every route under `…/products/:id` / `…/products/:productId` (≈ 60): hidden ⇒ the same answer as a
  non-existent id (`404 PRODUCT_NOT_FOUND`, or the route's own not-found), nothing written
  (FR-033); a hidden variant under `…/variants/:variantId` ⇒ that route's variant not-found. A
  soft-deleted product the rules hide is hidden too (several handlers act on a deleted row). Except
  on the nine `'in-handler'` routes (they parse their own body or query first and answer a hidden
  product at their own lookup), for a restricted caller the guard also answers, before the
  handler, a missing product (and, on the variant routes, a missing variant), an id in any form other
  than hyphenated 8-4-4-4-12, and a deleted product where the handler reads only live rows — so a refusal
  the handler makes before its lookup (a price field, a content attribute value, a malformed
  `?extensions=` list) is reached only for a product the caller sees. Every by-id route is
  declared in `BY_ID_ROUTES` (`hidden-product-guard.ts`) with its parameter named `:id` or
  `:productId`; any other route under `…/products/:<param>` refuses to mount.
- `GET …/products/:id?extensions=<module,…>` and `PATCH …/products/:id?extensions=…` (master's
  `specs/193-admin-form-extensions/` D-300.1, FR-127): hidden ⇒ `404 PRODUCT_NOT_FOUND` from the
  guard before the parameter is parsed or any `adminReads` loader runs; a visible product's
  `extensions` holds only its own id's values (FR-088). For a restricted caller a hidden id answers
  the same 404 as a missing id, whatever the list: the guard also answers a missing id on these two
  routes before the handler, so a malformed list (400), an unclaimed body `extensions` key (422) or
  a top-level price field (400) is refused only for a product the caller sees.
- `GET …/bulk-operations`, `GET …/bulk-operations/:id`, `POST …/bulk-operations/:id/undo` (TM-1): a
  restricted caller sees only operations with no hidden product in their selection; undo of one
  touching a hidden product answers not-found.
- `URL_KEY_TAKEN` and every other error naming another product drop that product's id and name
  when it is hidden from the caller (TM-2).
- List routes send `Cache-Control: private, no-store` (TM-14).
- `POST …/products/bulk-update`: hidden ids treated as absent; a patch naming a governed channel
  ⇒ 409 `CHANNEL_MEMBERSHIP_GOVERNED` before enqueue (FR-054).
- Admin global search (`admin_search` host, catalog provider): visible products only, `hasMore`
  over visible rows (FR-034).
- FR-080 (OQ-D A, decided): links / grouped items / bundle options of a visible product omit hidden
  targets; adding a hidden target ⇒ target not-found.

## 3. Phases 9a, 9b (gate on spec 192 met; re-designed 2026-12-02, research R-23, R-24)

**Refusal** (FR-037, FR-039, FR-041; and, since 2026-12-04, FR-104: the admin quick-order build
`POST /api/v1/admin/quick-order/build`, both targets, block 9c): `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`,
`details = [{ "path": "items.<i>" }, …]`, one entry per offending line in request order, nothing
else in `details` (no category, price, flag, product name — TM-15); nothing is saved. Raised only for
a `restricted` or `no_category` caller while `product_visibility_rules` is on. The system scope is
named, never inferred from a missing administrator id: on `quoteRequestCommandPort` an API key, a
worker or another system context acts with the system scope and is never refused by this feature; an
administrator, an impersonating one included, is checked as that real administrator; a customer
context that is not an impersonating administrator is refused `403 FORBIDDEN` for every method,
whatever the module state (FR-095, D3, §4). The API-key order intake does not use these paths and is
unchanged (FR-096).

| Route | `<i>` indexes | Checked lines |
| --- | --- | --- |
| `POST /api/v1/admin/orders` | `body.items` | all |
| `POST /api/v1/admin/orders/preview` | `body.items` | all — the same refusal, not a per-line `messages` entry |
| `POST /api/v1/admin/orders/:id/reorder` | the order's lines in display order (as `GET /api/v1/admin/orders/:id` lists them) | all; nothing seeded |
| `POST /api/v1/admin/orders/:id/clone-to-quote` | as reorder | all; no quote created |
| `POST /api/v1/admin/quote-requests` (and `quoteRequestCommandPort.create`) | `body.items` | all (every line of a create is new) |
| `PATCH /api/v1/admin/quote-requests/:id` (and `quoteRequestCommandPort.update`) | `body.items` | lines `pairLines` leaves unpaired, and paired lines whose variant changes (Q2, Q4); a paired line with an unchanged variant is never checked — quantity, price, removal stay free (FR-042) |
| `POST /api/v1/admin/quote-requests/:id/share` | — | none: a share re-checks nothing (Q1) |
| `POST /api/v1/admin/quick-order/build` (FR-104; targets `cart` and `quote_request`) | `body.items` | all. A line naming a missing product or variant is refused like a hidden one (FR-104 clarification); nothing is added to the basket and no quote is created |
| `POST /api/v1/admin/quick-order/import` (FR-104) | — | not refused: narrowed. A hidden product's or variant's SKU is a `rejected` row `product_not_found`, as an unknown SKU. Through the existing `adminProductVisibilityPort.filterVisible` (`packages/contracts/src/product-visibility.ts:150`), so there is no contract change |

The buyer's routes (storefront reorder, clone-to-quote, quote create / edit, quick-order import and build) are unchanged (FR-097, US5-18).

**Marker** (FR-043, additive, restricted callers only, absent otherwise — SC-003):
- `GET /api/v1/admin/catalog/products` rows and `GET /api/v1/admin/catalog/products/:id` gain
  `noFixedPrice?: true` (flags tables, the same generation as the list narrowing). Variant rows do
  not (R-23 decision 4).
- The admin quote-request line (`quoteRequestItemSchema`, admin replies only — `GET`, `POST`, `PATCH`
  `/api/v1/admin/quote-requests[/:id]`, `POST …/:id/share`) gains `noFixedPrice?: true`, computed live
  through `checkLines`. It is the product fact; the screens show the marker only while the line has no
  agreed price above 0 (Q3). It never affects `QUOTE_INCOMPLETE` or the share. Customer replies never
  carry it.
- Texts (fixed, not editable): en "no fixed price", pl "brak ustalonej ceny"; shown by
  `ProductPicker` / product browser only when the host passes `showNoFixedPriceMarker` (the two
  quote-request screens), never on order create, preview or reorder (RQ-2 C, OQ-12).

**Rule-excluded products** (FR-090, FR-091, Q3, N1, H2 A): no request or response shape changes.
These accept a product absent from the channel only because of its website rule (catalog's
`admitRuleExcluded`, ports.md §6):
- the conversion of an accepted quote (buyer convert-to-order, admin `prepare-customer-basket`);
- the reads and checkout / placement of basket lines bound to that vouched quote;
- admin order create, preview and clone-to-quote.

Admin reorder has no channel filter today and stays so. Every other out-of-channel case answers as
today, including `POST /cart/from-quote-request/:id` (9b-C3, resolved 2026-12-02: not an accepted-quote
conversion) and the customer's checkout of an operator-reordered cart (9b-C2). The publication window and
the audience still apply to an allowed line (9b-C1).

## 4. Block 9a-3 — restricted-role refusals (FR-095 – FR-103; research R-25)

**Shared envelope of the two refusals** (FR-098, FR-099, FR-100):

```json
{ "error": {
    "code": "FORBIDDEN",
    "message": "<P1 sentence in the response language>",
    "details": { "reason": "product_visibility_restricted",
                 "code": "product_visibility_restricted_api_key_create" } } }
```

- `details.reason` is always `product_visibility_restricted`: the stable value a client branches on
  to tell this refusal from a missing permission (whose `FORBIDDEN` carries no such reason).
- `details.code` is `product_visibility_restricted_api_key_create` (FR-098) or
  `product_visibility_restricted_impersonation_start` (FR-099). It selects the sentence
  `errors.FORBIDDEN.<details.code>` in the `_i18n` bundle (`core` on the client); en and pl texts are
  FR-100's (P1). The spec's `product_visibility_restricted.api_key_create` /
  `.impersonation_start` are spelled with `_` because a refusal token may not contain a dot (R-25
  decision 5; owner decision D11).
- Nothing else is in `details`: no category, condition, product, role, or mapped versus fail-closed.
- Raised only for a restricted caller (mapped or fail-closed) while `product_visibility_rules` is
  present and on; never for unrestricted callers; never while the module is absent, disabled or
  switched off.
- Order (P2): after the route's permission check (`integrations:manage`, `customers:impersonate`) and
  body schema; before any lookup of the target. The answer is byte-identical whether the
  organisation, the customer (unknown, malformed id, soft-deleted, existing) or the key's binding
  exists.

| Route | Refusal | What is not done |
| --- | --- | --- |
| `POST /api/v1/admin/api-keys` | `…_api_key_create` | no key row, no token, no audit entry, no binding lookup, no scope-ceiling answer |
| `POST /api/v1/admin/organizations/:id/impersonate` | `…_impersonation_start` | no customer lookup, no audit entry, no reason row, no session, no cookie; the admin session is unchanged |
| `POST /api/v1/admin/customers/:id/impersonate` | `…_impersonation_start` | as above; the id's shape and existence are not checked first |
| `GET` / `DELETE /api/v1/admin/api-keys[/:id]` | — | unchanged (FR-098) |
| `POST /api/v1/admin/impersonation/end` | — | unchanged; a running session is not ended (D8) |

*(2026-12-09, spec D27, extended 2026-12-11 by the owner's answers to OP-27a and OP-27b; planned in
plan.md § *Review round 1 — PR #2388*, tasks T139 – T144)* Product feeds join this pattern, with the
same `403 FORBIDDEN` and `details` and the guard placed after the route's `product_feeds:write`
check. **Unlike the rows above, the refusal also precedes the request body's parse** (the six routes
parse params and body inside the handler), so a malformed body answers the refusal, not
`400 VALIDATION_FAILED`; and it precedes the feed and the run, so the answer is the same whether
either exists (FR-087, P2):

| Route | Refusal | What is not done |
| --- | --- | --- |
| `POST /api/v1/admin/product-feeds` | `…_product_feed_create` | no feed, no token, no public URL |
| `POST /api/v1/admin/product-feeds/:id/duplicate` | `…_product_feed_duplicate` | no feed, no token, no public URL |
| `POST /api/v1/admin/product-feeds/:id/token/rotate` | `…_product_feed_token_rotate` | the feed keeps its token and URL; no new token or URL |
| `GET /api/v1/admin/product-feeds/:id/artefact`, `GET /api/v1/admin/product-feeds/:id/runs/:runId/artefact` (and the `HEAD` Fastify derives from each) | `…_product_feed_download` | no file content, whoever created the feed |
| `PUT /api/v1/admin/product-feeds/:id/delivery` | `…_product_feed_delivery_update` | no delivery target created or changed; the stored target and its credentials stay |
| `POST /api/v1/admin/product-feeds/:id/generate` *(2026-12-14, D32)* | `…_product_feed_generate` | no run created or queued; the answer does not depend on the feed, its enabled flag or its template |
| `PATCH /api/v1/admin/product-feeds/:id` whose body changes a selection field *(2026-12-14, D32)* | `…_product_feed_selection_update` | nothing written, the other fields of the same body included; no Command, no audit entry |
| every other route of the module, including `POST …/:id/delivery/test`, a `PATCH` that changes no selection field, `DELETE …/:id/delivery`, token revoke, the public route | — | not refused (FR-087, FR-110, OP-27b – OP-27d); some answers are narrowed, see below |

*2026-12-14 (spec D32, FR-110; planned in plan.md § *Review round 1, addendum 4*, tasks
T171 – T178).* The selection fields of the `PATCH` are `selectionRule`, `salesChannelId`,
`priceListId`, `currencyCode`, `pricePresentation`, `taxCountry`, `languageCode` and
`feedTemplateId`; `name`, `slug`, `schedule` and `enabled` stay allowed. A field counts as changed
only when its value differs from the stored one after the write's normalisation (upper-case currency
and tax country, `''` tax country as `null`, ids without regard to case, the rule compared as
parsed); a value that does not parse is a change. **Unlike the other refusals, this one reads the
feed**: after `requireAdmin` and the restriction, and only for a restricted caller whose body carries
a selection field, it reads the feed's stored selection fields; a malformed id or a missing feed is
left to the handler (`400` / `404` as today). *2026-12-15 (maintainer ruling, T179 – T183):* that
read is the early answer; the authoritative one is made again inside the write, against the row the
update Command loads under a row lock (`SELECT … FOR UPDATE`), so an edit another administrator
committed in between is compared against — the old value re-sent is refused with the same `403`, and
nothing is written or audited. Generate follows the general rule (before the params and the feed).
No request or response shape changes; the OpenAPI baseline is unchanged.

*2026-12-11 (spec D28 – D30; planned in plan.md § *Review round 1, addendum 2*, built by tasks
T150 – T153, review checkpoint 3g):* none of these routes is refused and no request or response
**shape** changes (the OpenAPI baseline is unchanged). For a restricted user (mapped or fail-closed)
while `product_visibility_rules` is present and on, the answers below are **narrowed**; for every
other caller, and while the module is absent, disabled or switched off, they are today's. The
restriction is read once per request, first in the handler, and a failed read answers 5xx, never the
unnarrowed answer (TM-22).

| Route | For a restricted user | Spec |
| --- | --- | --- |
| `GET /api/v1/admin/product-feeds`, `GET …/:id`, `PATCH …/:id` (when not refused, FR-110) | each feed's `token` is the **masked** view: `url` is the public URL built from `prefix` and `…` (a form that serves nothing), `urlIsLive: false`; `prefix`, `rotatedAt`, `revokedAt` as stored; no plaintext in any part of the body | FR-105, US5-29 – US5-31 |
| `POST …/:id/token/revoke` | `token.url: null`, `urlIsLive: false` (as for every user after a revoke); the link stops serving as today | FR-105, US5-30 |
| (the masking, in general) | withdraws nothing: the token stays live, the public URL keeps serving, scheduled runs and deliveries go on | FR-105, US5-32 |
| `POST /api/v1/admin/feed-previews/template` | a product hidden from the user answers exactly as a product id that does not exist (`404 NOT_FOUND`, `Product not found.`, nothing rendered); a hidden variant of a visible product named by id answers as an unknown variant (`404 NOT_FOUND`, `Product variant not found.`); with no variant named a hidden variant is never picked; a product with no visible variant answers `Product not found.` | FR-106, US5-33 |
| `POST /api/v1/admin/feed-previews/selection` | `matchedCount` counts, and `sample` holds, only products visible to the user; only hidden products match ⇒ `matchedCount: 0`, `sample: []` | FR-106, US5-34 |
| `GET …/:id/runs/:runId/issues` | holds the issues of visible products and the issues that name no product, with the `severity` / `reason` filters and `limit` applied to those rows; an issue whose product or variant is hidden, or no longer exists, is left out; each kept row is as today; `pagination` is `{ cursor: null, hasMore: false, limit }` as today | FR-107, US5-36 |
| `GET …/:id/runs/:runId/issues/export` | the CSV holds exactly the rows the list would hold (filters off), header and `Content-Disposition` unchanged | FR-107, US5-37 |
| `GET …/:id/runs`, `GET …/:id/runs/:runId`, the feed's `publishedItemCount` (list, detail, `PATCH`, token revoke, `lastRun`) | **withheld** for a restricted user (D31, 2026-12-14; before: unchanged, an accepted oracle): `consideredCount`, `emittedCount`, `skippedCount`, `warningCount`, `issueOverflow`, `artefact.itemCount`, `artefact.byteSize`, `publishedItemCount` and a `skip_threshold_exceeded` run's `failureDetail` are `null`, and the answer carries `countsWithheld: true`; unchanged for everyone else | FR-109, FR-107, FR-088, US5-38 – US5-41 |

Contract comment, no schema change: `productFeedTokenSchema` (`packages/contracts/src/product-feeds.ts`)
documents that `url` / `urlIsLive` also take the masked form for a restricted administrator; an
empty changeset for `@endora-commerce/contracts` records it (T153). The Admin UI is not changed
(OP-27e): the feed screen's masked-link copy, written for early tokens, is inaccurate for a
restricted user and points at *Replace*, which is refused; accepted for this round (FR-105).

**`quoteRequestCommandPort` callers** (FR-095, FR-096; in-process, not HTTP): see ports.md §7.

**`GET /api/v1/admin/me`** (FR-102) — additive optional field:

| Field | Type | When |
| --- | --- | --- |
| `data.productVisibilityRestricted` | `true` (optional) | present only when the caller's role is mapped to a category or fail-closed and `product_visibility_rules` is present; absent otherwise (the answer is then byte-identical to today's). A failure to read it is logged and the field omitted: sign-in never fails on it |

**`GET /api/v1/admin/product-visibility/overview`** (FR-103) — `roles[].warnings[]` takes two more
values beside `audit_logs_read`: `integrations_manage` (the role holds `integrations:manage`) and
`customers_impersonate` (the role holds `customers:impersonate`), each only for a role whose
`effect` is `mapped` or `sees_no_products`.

**Not changed**: `POST /api/v1/external/orders` (API key, `orders:write`) runs no visibility check
(FR-096, D2); the buyer reorder (`POST /api/v1/orders/:id/reorder`) and clone
(`POST /api/v1/orders/:id/clone-to-quote`) run none, also under an impersonation (FR-097, D4).
