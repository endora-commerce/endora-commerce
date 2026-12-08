# Acceptance — spec 202, review checkpoint 5 (final acceptance after the master merge and the security fix series)

Product owner, 2026-12-02, tip 70a110da8b (feat/193-product-visibility-rules, draft PR #25). Previous acceptance
(checkpoint 3/4) was on fa1cf252f8. Range re-checked: `fa1cf252f8..70a110da8b`. Phases 9a/9b stay out of scope.

**Verdict: ACCEPTED for the in-scope FR/SC, CONDITIONAL on the ci-pg run (pending, see Evidence).** No blocking spec
drift. Both blockers of the earlier acceptance are closed: (1) upstream drift (master `ba325b30f8` merged in
`f0ea8f33a5`, conflicts resolved, regenerated); (2) T099 re-walked on the merged tip (`quickstart-walk-p11.md`).
If ci-pg is red, the verdict is void until the failing file is explained.

## Verdicts changed or confirmed since the last acceptance
| Item | Verdict | Evidence |
|---|---|---|
| FR-080 – FR-082 (links, assistant tools, taken-key answers) | accepted | unchanged behaviour; assistant tool previews and ids now canonical (lower-case) at ingress (`canonicalUuidSchema`, `packages/contracts/src/common.ts`); `catalog-product-id-canonical.test.ts` 9/9 green on my run |
| FR-083 – FR-085 (inventory lists, price history, CSV) | accepted | `price_lists` and `inventory` `admin-product-visibility.id-case.test.ts` 2/2 each green on my run; mixed-case hidden id no longer slips past `filterVisible` |
| FR-086, FR-087 (audit, feeds, other modules) | accepted | docs table rows unchanged and still match the code; no new surface found |
| FR-088 (document every surface) | accepted, with notes | the module page lists the new rows (soft-deleted product, `?extensions=`, bulk-operation list/detail/undo, variants) and the new accepted oracle; the six hooked actions in the page equal the six `ctx.commandHooks` entries in `product_visibility_rules/src/backend/index.ts`. Enforced by the default-closed `BY_ID_ROUTES` with mount-time refusal (`hidden-product-guard.test.ts` 5/5, `.interceptors.test.ts` 2/2 green on my run) and `backend/test/contract/catalog/visibility-route-inventory.test.ts` (soft-deleted hidden target, malformed and unclaimed `extensions` shapes) |
| FR-033 bulk operations (list, detail, undo) | accepted | `bulk-operations-visibility.test.ts` extended in 849c5a8de0 and 70a110da8b |
| SC-005 (website-governed channel, search) | accepted | `quickstart-walk-p11.md`: 0/48 and 0/76 leaver hits, admitted products within 1.5 – 27 s, worker clean |
| SC-006 (configure in < 5 min) | accepted | scripted 1.0 s, about 14 requests; human estimate 1.5 – 2.5 min carried from the p10 browser walk; screens untouched since |
| SC-007 (restricted list within +50 ms) | accepted by owner ruling | R-16: counts +33/+51 ms, restricted search +46/+35/+52 ms, accepted 2026-12-01 |
| FR-076 / WT-4 activation confirm | accepted by owner ruling | manifest description beside the switch; platform has no confirm-on-enable hook; not built |
| ?extensions existence oracle | fixed in 202 (owner ruling) | hidden product answers `404 PRODUCT_NOT_FOUND` before the parameter is parsed; documented on the module page |
| Boot gate (`UnorderedCommandHooksError`) | accepted | `commandHookOrder: { 'product.update': [...] }` in the example `divergence.ts`; upgrade page lists all six hooked actions; fork CI boot-gate green |

Real defects the hardening closed (record, not findings): PATCH / duplicate of a soft-deleted hidden product
(productStanding now sees soft-deleted rows); assistant `archive_product` with an upper-case hidden id (write leak).

## Owner rulings in force (recorded in spec.md "Session 2026-12-01", R-16, tasks.md)
- Restricted admin search +52 ms: accepted. WT-4 activation confirm: accepted (no hook). `?extensions` oracle: fix in 202 (done).
- Accepted oracle, new: a soft-deleted product the user's rules let through answers on routes marked `ANY` where the
  detail answers 404 (docs, Accepted oracles; research.md). Never for a product the rules hide.

## Evidence run by me
- `packages/modules/catalog`: `vitest run src/backend/hidden-product-guard` — 2 files, 7 tests green.
- `packages/contracts`: `vitest run src/catalog-product-id-canonical.test.ts` — 9 tests green.
- `packages/modules/inventory`, `packages/modules/price_lists`: `admin-product-visibility.id-case.test.ts` — 2 tests each, green.
- Read, not run: `quickstart-walk-p11.md` (SC-005/SC-006 figures), the docs table and Accepted oracles in
  `packages/modules/product_visibility_rules/docs/product-visibility-rules.md`, `visibility-route-inventory.test.ts`, git log of the range.
- Reported by coordinator, not re-run by me: fork CI on 70a110da8b all green including boot-gate (`dco` is a known false red).
- **ci-pg: PENDING.** Postgres/Redis/Meili service tests, 430 files incl. PVR, catalog, sales_channels, search,
  quote_requests, price_lists, inventory integration and the catalog contract test. This verdict is conditional on it.
  I did not run backend integration suites (need services).

## Deferred (not blocking this acceptance)
- Phases 9a/9b: FR-037, FR-039, FR-040 – FR-043, FR-090, FR-091 (T080 – T093). Gate released (spec 192 merged 2026-11-30);
  two product questions to the human are open before building (see the clarify round). T093a (help sentence) open.
- T004 remainder: code `PRODUCT_NOT_IN_VISIBILITY_CATEGORY` joins with T081/T084.
- Module page "Not in this release" stays true and must be rewritten when 9a/9b land.

## Open follow-ups (not blocking; owners per item)
1. Platform administrator gets 500 on a non-UUID id on four routes (PATCH `:id`, PATCH scopes, PUT scoped-values, PUT links order) — developer.
2. By-id route params are written raw (not canonicalised) into the audit `objectId` — developer.
3. Other modules' assistant tools do not canonicalise ids — developer/architect (outside 202's surface).
4. Secret-key redaction is exact-match — developer.
5. Redaction logic is duplicated in catalog and search — developer (refactor).
6. A raw English SearchIndexBusy / LeaseLost message appears in a bulk-operation row (not localised) — developer.
7. ERROR-level log on the expected 503 `MODULE_DISABLED` — developer (log level; keep error detail elsewhere).
8. Per-boot `searchIndexSyncNoWorker` warn — developer/devops.
9. `cms_block` seed race — developer.
10. Upstream Redis-prefix issue not filed — owner.
11. Docs: `docs/docs/modules/` is a gitignored generated copy; the source is `packages/modules/product_visibility_rules/docs/product-visibility-rules.md` (and pl). Not stale in git, but a local build must be regenerated before reading it.
12. Docs/spec note: the module page does not say that product ids are matched case-insensitively (canonicalised to lower-case) for restricted callers, and spec.md does not carry the new accepted oracle (it lives in research.md and the docs). Spec amendment optional; no behaviour contradicts the spec.
