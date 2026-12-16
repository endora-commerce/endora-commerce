# Acceptance — spec 202, block 9a-3 (FR-095 – FR-103, User Story 5, SC-010, docs and upgrade note)

Product owner, 2026-12-04 (feat/193-product-visibility-rules). I did not author this code.
Scope: block 9a-3 only (T118 – T134). Backend reviews of checkpoint 3d-1 and UI reviews of 3d-2 are inputs, not repeated.

**Verdict: ACCEPTED-WITH-CONDITIONS.** No blocking drift between spec, code, tests and docs. Conditions are
listed at the end (T134 baseline; human browser checks).

## Verdict per requirement
| Item | Verdict | Evidence |
|---|---|---|
| FR-095 (port caller rules, P3) | accepted | `quote_requests/src/backend/services/command-port-operator.ts`: admin (impersonating included, real admin id) -> admin; admin kind with no id -> throws; customer -> `403 FORBIDDEN`, no details, no module-state check; anything else -> named system. All 7 port methods (create, update, setCustomFieldValues, assign, approve, cancel, sendDocument) call `deps.operator()` first (`quote-request-command-port.ts`), the same 7 as the contract interface. Tests: `command-port-operator.test.ts` 5/5 green on my run; `command-port-callers` 9 (QA, CI) |
| FR-096 (external intake and system callers unchecked; documented) | accepted | `orders` `restricted-bypass-regressions` 4 (QA, CI); PVR page section "Callers that act with the system scope" names `POST /api/v1/external/orders`, API key, worker, and the FR-098 consequence |
| FR-097 (impersonating admin acts as customer on buyer routes; documented) | accepted | same regression file; PVR page "An impersonating administrator" |
| FR-098 (API key create refused) | accepted | `api-key-service.ts` refuses before scopes and binding, writes and audits nothing, `403 FORBIDDEN`, details exactly `{reason, code}`; `api-key-service.product-visibility.test.ts` 7/7 green on my run; `product-visibility-refusal` 13 + invalid-body 3 (QA, CI) |
| FR-099 (impersonation start refused, both entries) | accepted | `ImpersonationService.assertMayStart`, called in `start` after the caller checks and before the target lookup; the `customers` route calls it in a pre-handler before the id shape and existence check (D15, P2). `impersonation-service.product-visibility.test.ts` 6/6 green on my run; `impersonation-product-visibility` 12 (QA, CI) |
| FR-100 (judged per request, unrestricted exempt, module off, order, reason, texts, no revoke, 30-day window) | accepted | Message and `details` match the spec word for word; en and pl keys `errors.FORBIDDEN.product_visibility_restricted_*` in `_i18n` match P1 exactly. 30 days = `SESSION_TTL_SECONDS` in `auth/session-service.ts`; password change/reset revokes impersonations (`admin-user-service.ts`). Docs state window and remedy (PVR page, `admin_users` page, upgrade note, en and pl) |
| FR-101 (minor changesets; upgrade note; module pages) | accepted-with-conditions | No `major` in any `.changeset/202-*.md`. `0.114.0.md` (en, pl) lists the breaking list (required `productVisibility`, `lineCheck`, `adminUserId`, `QuoteRequestOperator.kind`, new port methods, `ApiKeyService`/`ImpersonationService` constructors, `productVisibilityRestriction`, `RowActionMenuItemProps` union), the customer refusal of FR-095 and the refusals of FR-098 – FR-100 as behaviour changes, the three PVR migrations (files exist in `product_visibility_rules/src/migrations`) plus the `price_lists` one. Pages of `api_keys`, `admin_users`, `customers` describe shipped behaviour. Condition: T134 (below) |
| FR-102 (disabled actions with always-visible hint) | accepted-with-conditions | Hint texts equal D16 in en and pl (`_i18n` `apiKeys.create.restricted.hint`, `customers` `detail.impersonate.restricted.hint`). Tests: `ApiKeysPage.product-visibility` and `CustomerDetail.product-visibility` 15/15 green on my run (unavailable, arrow-key reachable, described by its reason; direct create form; empty list; stale-screen fallback per reviews). Condition: human browser checks |
| FR-103 (overview warnings, words not codes) | accepted-with-conditions | `roleWarning.integrations_manage` and `roleWarning.customers_impersonate` in `product_visibility_rules/i18n`; the pl `customers_impersonate` text equals D17 verbatim. `ConfigurationPage` + `real-bundles` 57/57 green on my run. Condition: human browser checks |
| SC-010 | accepted | covered by the rows above (server 100 % refused by tests; UI tests for 100 % disabled and warned) |

## User Story 5
US5-1 – US5-10 and US5-13: accepted — QA mapping of checkpoint 3d-1 to the DB-backed files, which pass on fork CI
(80 files, 646 tests, 0 failed); I re-ran the unit-level parts listed above. US5-11, US5-12: accepted
with the 3d-2 conditions. I did not re-run any DB-backed suite (no Docker).

## Documentation check
- PVR page, `api_keys`, `admin_users`, `customers`, and the 0.114.0 note (en and pl) describe the shipped behaviour with
  real routes, keys, file-level names and the 30-day window and remedy. The system-scope callers, the refusals, the hints and
  warnings are present. The PVR docs copy under `docs/docs/modules/` is byte-identical to the package page.
- No product feed or webhook mention outside the existing FR-087 row (`product-visibility-rules.md` line 344). None in the
  upgrade note or the three module pages.
  *(2026-12-09: this check no longer applies. The maintainer raised product feeds publicly on PR #2388
  and asked the docs to state the feed refusals and the webhook row; spec D27, FR-087, FR-088.)*
- Polish quality: refusal sentences, hints, `roleWarning.*` and the new pl doc passages read correctly (grammar,
  register, consistent terms "ograniczona widoczność produktów", "Zaloguj jako klient", "klucz API").

## Notes (no action blocks acceptance)
- **[note]** The spec names the "Create API key" action; the UI label is "New API key" (`apiKeys.create.action`), as the docs
  say. Wording only. Action: spec amendment (one line in FR-102) at the next spec edit, or leave.
- **[note]** On the customer screen the hint is the second line of the disabled menu entry (documented as such), not a
  separate element beside a button. This is the reviewed UX outcome of D16; the docs say it plainly.
- **[note]** I read the code of FR-095, FR-098, FR-099, the i18n texts and the docs. FR-096 / FR-097 I accepted from the
  regression tests and the CI run, not from reading the buyer-route code again.

## Conditions
1. **T134 stays open**: the OpenAPI baseline contract test needs Postgres and runs on the fork CI. If it is red, FR-101 and
   the regenerated artefacts are not accepted until the baseline is explained. Tick T134 only after it is green.
2. **Human browser checks (3d-2)**: Polish fit at 360 px (hint wrapping on the API keys screen and the menu entry), menu
   width of the disabled entry, screen readers (hint announced with the disabled control), forced-colors. FR-102 is
   accepted on the tests; these four are the remaining proof of the "reachable by touch and screen reader" claim.

## Evidence run by me
- `api_keys`: `api-key-service.product-visibility.test.ts` 7 green.
- `admin_users`: `impersonation-service.product-visibility.test.ts` 6 green.
- `quote_requests`: `command-port-operator.test.ts` 5 green.
- `admin`: `ApiKeysPage.product-visibility`, `CustomerDetail.product-visibility` 15 green; `ConfigurationPage`, `real-bundles` 57 green.
- `packages/contracts`: `product-visibility.test.ts` 39 green.
- Read: the spec text (FR-095 – FR-103, US5, SC-010, D1 – D17, P1 – P4), tasks T118 – T134, the code named above, the i18n files,
  the five doc pages in en and pl, the changesets list.
- Reported, not re-run by me: checkpoint 3d-1 and 3d-2 reviews, fork CI 646 tests.
