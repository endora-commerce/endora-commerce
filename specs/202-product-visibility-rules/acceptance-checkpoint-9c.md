# Acceptance — spec 202, block 9c (admin quick order on behalf under limited product visibility; checkpoint 3e)

Product owner, 2026-12-07, tip cd725d6bd8 (feat/193-product-visibility-rules), block range fe68a4b6de..cd725d6bd8.
I did not author this code. Scope: FR-104, US5-14 – US5-18, D19 (with its 2026-12-04 clarification), the pointers in
FR-037 / FR-039 / FR-041 / FR-088 / FR-101, and T135, T135a, T136, T137, T138, T138a. The code, security, QA and designer reviews of 3e are inputs, not repeated.

**Verdict: ACCEPTED-WITH-CONDITIONS.** No blocking drift between spec, code, tests and docs. The one product-owner clarification was confirmed by the
owner on 2026-12-07 (condition 1, closed); the others are notes.

## Verdict per requirement
| Item | Verdict | Evidence |
|---|---|---|
| FR-104 build, both targets, before any write | accepted | `quick-order-build-service.ts`: `assertLinesInCategory` runs after the presence check and the item bound and before `buildCart` / `buildQuoteRequest`; `items.<i>` is the request index; the refusal is raised by the port (`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`). Integration `admin-quick-order-visibility.test.ts` fingerprints baskets with lines and quote requests (count, business ids) |
| FR-104 operator named, never inferred, never system by omission | accepted | `routes.admin.ts` takes the administrator from `adminContextResolver` (401 with none), not the body; `QuickOrderBuildOptions` is a union (`actor: 'operator'` requires `lineCheck`; a call without it throws; a service composed without the shell throws for an `admin` check). Unit cases in `quick-order-build-service.test.ts` |
| FR-104 import narrowing, indistinguishable from unknown | accepted | `import-pipeline.ts`: hidden products and by-SKU variants are dropped before any row is judged, so the row falls through to the unknown-SKU answer at its own place; whole-response comparison with the fixture where the SKUs do not exist (`import-pipeline.test.ts`, integration) |
| FR-104 attribute columns (clarified D19) | accepted | by-parent variants are filtered before the columns are matched: a hidden variant answers `variant_not_resolved`, never ambiguous; a product with variants but none visible answers `variant_not_resolved`, never simple. Matches spec FR-104, US5-16 and D19 as corrected in `cd725d6bd8` (spec wording written by me; the T136 note's "left to the product owner" is closed) |
| FR-104 fail-closed (FR-023) | accepted | integration: every line refused with every `items.<i>`; every import row unknown, `recognizedCount` 0 |
| FR-104 missing product refused like hidden (PO clarification) | accepted as built; owner confirmed 2026-12-07 (D22) | integration cases on both targets (product and variant id); unrestricted administrator keeps today's answers (regression pins: cart per-line report, quote today's whole-request answer). Condition 1 (closed) |
| FR-104 screen | accepted | `QuickOrderOnBehalfPage.tsx` + 12 component cases (en, pl): sentence once, rows marked from `details[].path`, both builds disabled with the hint, focus to the first marked row, announced once; designer's two WARNs fixed in `cf1c3c39a1` |
| FR-073 / off-state | accepted | manifest `nonBindingDependencies` `degrades-without` on `product_visibility_rules` (`adminProductVisibilityPort`); presence probed in `index.ts` in front of the lazy port; absent reads as the system scope; scope read failure answers 5xx (TM-3 (4)) |
| FR-097 buyer paths untouched, US5-18 | accepted | the buyer's route supplies no `visibility` and no `lineCheck`; integration pins buyer import and build, also by an impersonating administrator |
| FR-091 / 9b flag not set here | accepted | rule-excluded line judged as today (integration pin on the unrestricted cart build) |
| US5-14, US5-15, US5-16, US5-17, US5-18 | accepted | cases as listed above; each scenario traces to at least one test in `admin-quick-order-visibility.test.ts`, `import-pipeline.test.ts`, `quick-order-build-service.test.ts` or the component file |
| FR-037 / 039 / 041 pointers; FR-088; FR-101 | accepted | PVR page FR-088 table has the two rows (import narrowed, build refused per line) and the line-checks and screen paragraphs; upgrade note and `quick_order` page carry the behaviour change and the manifest edge; tasks FR map points FR-104 to T135 – T138a |
| D19 | accepted | built as decided: build refused per line, import narrowed, operator named, off-state as today, manifest edge declared. Clarification of 2026-12-04 built and written; the all-variants-hidden tell is now recorded as accepted in the clarification (NIT from the re-review) |
| T135, T135a, T136, T137, T138, T138a | accepted | boxes match the tree: every named test file and source exists; build and fix-round notes present; ledger reason text updated (`reference-ledgers.ts`) |

## Documentation and release
- `docs/docs/upgrading-an-instance/0.115.0.md` + pl: new file because 0.114.0 is released; it names the screen, both routes, the `422`
  with `details`, the narrowed rows and reasons, the 5xx on an unreadable scope, the manifest edge and the optional `lucide-react` peer.
  Matches the code (`QUICK_ORDER_BUILD_MAX_ITEMS` 200, button labels in `i18n/en.json`). The `specs/202-product-visibility-rules/` path
  follows the precedent in the 0.114.0 note.
- `quick_order` page (package + pl) and the PVR page (package + pl) describe shipped behaviour; sibling modules are named, not linked.
- Grep of the added lines in docs, packages and changeset: no task or block names, no FR / D / TM codes, no customer names, no product
  feed or webhook text.
- Changeset `product-visibility-rules-quick-order-on-behalf.md`: `mod-quick-order` and `mod-product-visibility-rules`, both `minor`, no `major`.
- The generated module-reference row for quick order carries the `degrades-without` line (en; pl pinned).

## Conditions
1. **Closed 2026-12-07**: the owner confirmed (D22) that for a restricted administrator a build line naming a missing product (or variant) is refused as a hidden
   one (`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`), not `404 PRODUCT_NOT_FOUND` / the per-line report. Reason: D1 and FR-033, no hidden-versus-missing tell.
   Unrestricted administrators keep today's answers. Built, documented in all three places; spec FR-104 records the confirmation.
2. **Human**: the fork's `dco` job fails because the fork lacks `origin/master`; confirm on the real repository's CI. The 0.115.0 add/add
   conflict with master's own page is resolved at the later master merge (the older product-visibility sections of 0.114.0.md must move there too).
3. **Accepted note**: a product whose variants are all hidden answers `variant_not_resolved` while a variantless product is accepted: shows
   a restricted user that the visible product has variants they cannot see. Recorded in the D19 clarification.
4. **Note**: the manifest `reason` text cites spec ids (manifest prose reaches the generated module reference). Not blocking; precedent in other manifests.

## Evidence
- Reported by the caller, not re-run by me (no Docker): fork CI at cd725d6bd8 with Postgres, 45 files, 534 tests, 0 failed; failing-first
  evidence in the T135 – T138a build notes; code+security, designer and re-review (0 blocker, 0 warn, 3 NITs).
- Read by me: spec FR-104, D19 and clarification, US5-14 – 18; tasks T135 – T138a; the source diff of `quick_order` (build service, import
  pipeline, admin routes, shell, manifest); the docs diff (0.115.0 en and pl head, `quick_order` page, PVR page, module reference);
  the changeset; grep of added lines for task / FR / feed text; i18n keys for the button labels.
