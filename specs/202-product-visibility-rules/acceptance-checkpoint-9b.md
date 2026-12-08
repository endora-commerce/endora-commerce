# Acceptance — spec 202, block 9b (sales-team purchase paths for products the website rule alone leaves out; checkpoint 3c)

Product owner, 2026-12-07, tip 2c90010425 (feat/193-product-visibility-rules), block range f543bee08d..2c90010425.
I did not author this code. Scope: T089 – T093c (incl. T093a, T093b). The code+QA and security reviews of 3c are inputs, not repeated.

**Verdict: ACCEPTED-WITH-CONDITIONS.** No blocking drift between spec, code, tests and docs. The two recorded coverage gaps are
acceptable (conditions 1 and 2 are closed by reading, not by new tests). Conditions are listed at the end.

## Verdict per requirement
| Item | Verdict | Evidence |
|---|---|---|
| FR-090 (accepted-quote conversion keeps a rule-only-excluded line) | accepted | `catalog` `filterAvailable` with `admitRuleExcluded`: today's answer first, then the dropped ids are asked of `excludedOnlyByRule` and re-judged by `ruleExcludedAvailabilityCondition` (no membership clause; deleted, archived, channel languages, window, audience as for a member). `excludedOnlyByRule` requires a live product (`isLive`), a non-member, a governed channel and a stored channel status that is not `inactive`. Cart view and submit-for-approval: `carts` `quoteLineRecords` admits only lines whose `quoteRequestId` is the basket's own `sourceQuoteRequestId`. Placement and checkout preview: `orders` `quoteBoundProductIds` over the vouched quote, vouch moved before the catalogue read (lock order unchanged, documented in code). The flag is not a field of `OrderPlaceOptions` / `orderCommandPort.place`. DB: `quote-conversion-rule-excluded.test.ts`; unit: `cart-availability.quote-lines`, `cart-approval-service.quote-lines`, `placement-minimums.admit-rule-excluded`, `order-command-port.admit-rule-excluded` |
| FR-091 (admin create, preview, clone keep; reorder seeds; list closed) | accepted | `order-creation-admin-service.ts` sets the flag on the working-basket add and on placement; preview route asks non-members with the flag; `order-clone-to-quote-service.ts` passes it explicitly via `CreateForCustomerOptions.admitRuleExcluded` (`rfq-service.ts`, create path only, not derived from `minimums: 'warn'`). Operator quote create, buyer add and quick order do not set it (grep of non-test sources: only the files above). DB: `admin-order-rule-excluded.test.ts` (create, preview, clone, H2 A, 9b-C2 reorder, N1 / window / audience / inactive refusals, restricted admin category check first) |
| FR-051 (storefront unchanged) | accepted-with-conditions | By construction: the flag is absent from every listing, product page, buyer add and search read; cart line carries `productSlug: null`. DB: storefront page, listing and add unchanged. Search and type-ahead are not tested (see condition 2) |
| FR-073 (feature off = as if never installed) | accepted | `catalog/src/backend/index.ts` presence probe returns an empty set when `product_visibility_rules` is not present; manifest `degrades-without` text updated; DB cases "module off on both axes" and "rule detached" |
| FR-088 (rows for 9b and D18) | accepted | PVR page table carries the `orderCommandPort.place` row (D18 wording matches the spec) and the "product a website rule alone leaves off the channel" row. No product feed or webhook text added beyond the existing FR-087 row |
| US4-10 | accepted | DB: convert and prepare-customer-basket, cart view available with `productSlug` null, preview no below-minimum message, checkout 201 |
| US4-12 (H2 A) | accepted | `ruleExcludedAvailabilityCondition` reads the channel status only (`coalesce(c.status, ap.status)`, no per-language join); DB case on conversion and on admin create |
| US4-13 (N1) | accepted | `excludedOnlyByRule` treats a stored `inactive` as not rule-excluded; `channelStatusesFrom` reads the channel cell only; unit `product-rule-governance-port.test.ts` and DB cases on both families |
| 9b-C1 | accepted | window and audience re-applied in the re-judging condition; DB refusals for both |
| 9b-C2 | accepted | admin reorder unchanged (seeds), customer checkout refuses (no vouched quote origin); DB case. Docs state it |
| 9b-C3 | accepted | `POST /cart/from-quote-request/:id` unchanged, still `not_purchasable`; DB case; docs and upgrade note say so |
| N1, H2 A | accepted | see US4-12, US4-13 |
| D18 | accepted | accepted-and-documented, no code change; port case kept when vouched, `404` when not (DB) |
| D19 | not in scope of 3c | 9c / 3e; the spec line that quick order "treats such a line as today" holds (no flag set there) |
| D20 | accepted | operator quote create unchanged, advisory warning kept; docs say so |
| D21 | accepted | cart line reads available, judged on minimums, no link; `quoteLineRecords` is kept out of the slug / URL computation |
| T089 – T093c, T093a, T093b | accepted | boxes ticked and match the tree: all named test files exist; `rules.page.help` restored in en and pl; docs and changeset present |

## Documentation and release
- PVR page "Sales-team purchase paths", carts and catalog pages, the module-reference catalog row and the 0.114.0 note (en and pl,
  `docs/i18n/pl/.../current/`) describe the shipped routes, the `productSlug: null`, the vouch condition, the `404 PRODUCT_NOT_FOUND`
  fallback and the closed list of paths. The global-status wording ("the product's own status must be active") matches `isLive`.
- Public text (docs, changeset, i18n) contains no task or block names, no bare "193", no customer names (grep of the added lines).
- Changeset `product-visibility-rules-sales-team-quote-lines.md`: all six packages `minor` (contracts, catalog, carts, orders,
  quote-requests, product-visibility-rules), no `major`; covers every package with a non-test source change.
- The copy under `docs/docs/modules/` is git-ignored and generated; the local one is stale by two lines of the package page. Not tracked,
  not a finding.

## Conditions
1. **Submit-for-approval has no end-to-end DB case** (needs an organisation with approval roles). Accepted: the path shares
   `quoteLineRecords` with the cart view (DB-covered) and `cart-approval-service.quote-lines.test.ts` pins the wiring, including the
   source-quote binding. Condition: add the DB case if an approval fixture is built for another spec.
2. **Search and type-ahead are not tested for "storefront unchanged"** (Meilisearch). Accepted: by construction the flag is set only in
   the files listed under FR-091 and FR-090 and the setter guard test (`admit-rule-excluded-setters.test.ts`) pins the callers.
   Condition: Phase 11 / checkpoint 4 walks (`quickstart-walk-p11.md`) keep the search and type-ahead hide check for a rule-excluded product.
3. **Human**: the fork's `dco` job fails on every push because the fork lacks `origin/master`; the local DCO script is clean. Confirm
   on the real repository's CI before merge.
4. **Spec wording (note)**: FR-090 says "the line is kept"; the admin create path accepts every basket line bound by product rather than
   by line (documented invariant in code). No reachable case differs today; amend only if a second source of `quoteRequestId` appears.

## Evidence run by me
- `mod-catalog`: `product-availability.admit-rule-excluded`, `product-availability.sql` 11 green.
- `mod-carts`: `cart-availability.quote-lines`, `cart-approval-service.quote-lines` 6 green.
- `mod-orders`: `order-command-port.admit-rule-excluded`, `placement-minimums.admit-rule-excluded`, `order-clone-to-quote-scope` 14 green.
- `mod-quote-requests`: `rfq-scope-language` 7 green. `mod-product-visibility-rules`: `product-rule-governance-port` 10 green.
- `backend` `admit-rule-excluded-setters.test.ts` did not run here: it needs Postgres (auth failure on connect). Reported by CI as green.
- Read: spec FR-051, FR-073, FR-090, FR-091, D18, D20, D21, 9b-C1 – C3, US4-10/12/13; the source diff of catalog, carts, orders,
  quote_requests, product_visibility_rules and contracts; the docs diff (en and pl list), the changeset.
- Reported, not re-run by me: red-first (14 of 44), fork CI 347 tests / 209 tests, code, QA and security reviews, DCO.
