# Acceptance — spec 202, block 9a-2 (the "no fixed price" marker and the line refusal on admin screens; checkpoint 3b)

Product owner, 2026-12-04 (feat/193-product-visibility-rules). I did not author this code.
Scope: T085 – T088 and T087b. Code, security, QA and designer reviews of 3b (and the fix round
and re-review: no blocker) are inputs, not repeated.

**Verdict: ACCEPTED-WITH-CONDITIONS.** No blocking drift between spec, code, tests and docs. Six decisions taken during the
block were confirmed by the human owner on 2026-12-07 (D23 – D26); browser checks remain (conditions).

## Verdict per item
| Item | Verdict | Evidence |
|---|---|---|
| FR-040 (picker / browser narrowed by the Phase 5a list; variant half is the server's) | accepted | The picker and browser read the admin product list, which the server narrows (Phase 5a, checkpoint 1/2); `admin-product-visibility` tests and the catalog `visibility-list` integration test pass on fork CI. The variant half is T083 per variant, as the checkpoint text says. No quote screen has a variant chooser. |
| FR-043 (marker for restricted users; hidden once priced; fixed text; never blocks; not on order create) | accepted-with-conditions | Kit `NoFixedPriceMarker` is the one component; texts `productBrowser.marker.noFixedPrice` en "no fixed price" / pl "brak ustalonej ceny" (owner's fixed text). Shown only with `showNoFixedPriceMarker` and a row `noFixedPrice`. API field absent for unrestricted, module off, customers (contract test `no-fixed-price-field.contract.test.ts`, off-state tests, CI). `QUOTE_INCOMPLETE` and the share unchanged (`RfqCreatePage` / `RfqDetail` `.no-fixed-price` tests: share enabled state equal with and without the marker). Distinct from 192's unpriced note (different element and text, asserted). Conditions: decisions 1, 4, 5 below. |
| US3-3 (marker in search and on the line, interface language; none for unrestricted) | accepted | kit-pickers / kit-product-browser / `RfqCreatePage.no-fixed-price` / `RfqDetail.no-fixed-price` tests, en and pl texts asserted. |
| US3-4 (unrestricted: today's behaviour) | accepted | field absent byte for byte (contract test); no-marker case in the kit tests. |
| US1-14 (screen half: no marker on order create) | accepted | `OrderCreatePage.product-browser.test.tsx` new case; `OrderCreatePage` does not pass `showNoFixedPriceMarker`. FR-037 sentence "not shown on order create" holds. |
| T087a / FR-037 / FR-041 "naming the lines" as the operator sees it | accepted-with-conditions | `productVisibilityLineRefusalOf` reads `details[].path` `items.<i>` only (any other detail ignored, no product data in the message); `refusedLineKeys` maps to the keys the screen sent; index-shift cases on both create screens, mutation-checked per the build note. Order create, quote create and Modify mark the lines, show the server sentence once, tie the note to the field (`aria-invalid`, `aria-describedby`), move focus after a refused save. Conditions: decisions 2, 3, 6; browser checks. |
| Q3 (hide once priced) as built | accepted-with-conditions | Create: typed price decides. Modify: stored `agreedUnitPrice` decides until the operator edits the field, then the typed price; added or switched lines follow the typed price; Overview follows the stored price. This reads Q3 ("no agreed price above 0") literally and consistently with spec 192 (a desired price is not agreed). The spec says nothing on the opening value of the Modify field, so this is a build decision (decision 1). |
| M7 (the marker is read live; write answers keep working) | accepted-with-conditions | `rfq-admin-service-no-fixed-price` (13) and `-marker-log-fallback` (1) green on my run. A failed read after a committed write answers without the field and logs the full error (decision 4). |
| OQ-12 (marker only for restricted users) | accepted | as US3-4; server returns the field to restricted scopes only. |
| SC-003 (unrestricted answers byte-identical) | accepted | contract test on the list and detail rows; the detail now sends `Cache-Control: private, no-store` in every state, which SC-003 already excludes ("not-cacheable header of FR-036 is sent in every state"). Documented in `0.114.0.md`. |
| T085 – T088, T087b | accepted | ticked tasks match the tree: tests exist at the paths named; build notes are accurate against the diff. T087b says the OpenAPI baseline was not regenerated because CI showed it unchanged: the baseline contract test is green on the fork CI run (55 files, 623 tests, 0 failed), which is the proof; I could not run it (no Docker). |

## Decisions for the human owner (taken in the block; I judged them, they may be overruled)
*Status 2026-12-07: decisions 1 – 4 confirmed by the owner (spec D23, D24, D25, D26); decision 6 (voice of the copy) confirmed with D24; decision 5 (marker look) remains a browser check.*
1. **Modify marker rule** — stored agreed price decides until the operator edits the field, then the typed price; overview uses
   the stored price. **Accepted.** Consequence the owner should know: a line whose customer proposed a price shows the marker
   in Modify until the operator types or confirms a price, and the overview shows it for as long as nothing is agreed. This
   is what Q3 says; the spec has no sentence on it. Offer: add one sentence to FR-043 at the next spec edit (not done here —
   the owner may prefer another rule).
2. **Row note and bar reason copy** — EN "Outside your visibility category. Remove this line to continue." / PL "Poza Twoją
   kategorią widoczności. Usuń pozycję, aby kontynuować."; reason `visibility.refused.hint` EN "Remove the marked lines to
   continue." / PL "Usuń oznaczone pozycje, aby kontynuować.", linked to the disabled button (D16 pattern). **Accepted.**
   Polish reads correctly (register, imperative, consistent with the 9a-3 hints). The spec fixes no text for these; owner to
   confirm the wording.
3. **Save / Create stay disabled while a marked line remains** (beyond T087a). **Accepted.** It matches FR-041: the server
   would refuse the same line again. Edge: the mark is only lifted by removing the line (or in Modify choosing another product
   or quantity 0), never by a retry; if the owner changes the operator's category meanwhile, a marked line stays marked
   until the screen is reopened. Acceptable for a refusal state.
4. **Failed marker read after a committed write** answers without the marker and logs the full error; GET detail still
   fails loud. **Accepted** (the marker is information only; a write already committed must not read as failed; full error
   logging honours the standing rule). Owner may judge that GET failing the whole quote because an information-only marker
   could not be read is too strict; it is the safe, visible choice today.
5. **Marker look** — neutral outline badge, decorative tag icon, darker border, lowercase text as fixed. **Accepted** on the
   tests and the designer review; legibility and the "not read as Inactive" claim need the browser check below.
6. **"your" (row note) vs "this role" (9a-3 hints)**. **Accepted.** Not a drift: the note speaks to the operator whose line
   it is; the 9a-3 hints describe a role. Owner may want one voice; it is a copy change in four keys.

## Documentation check
- PVR page (package and docs copy, en + pl), `orders`, `quote_requests`, `0.114.0` (en + pl) describe the shipped behaviour:
  row note, server sentence once, which button stays disabled and the reason, what lifts the mark, the marker (who, where,
  hidden once priced on screen but answered by the API whatever the price, Modify versus Overview), `noFixedPrice` on list,
  detail and quote lines, the detail `no-store`, the breaking `QuoteLineVisibility.noFixedPriceLines` and the
  `RfqAdminServiceDeps.log` requirement (in the changeset). The PVR package page and the docs copy are identical.
- No task, block or FR names and no customer names in the public text (grep over the four pages: no match). No product feed or
  webhook text beyond the existing FR-087 row.
  *(2026-12-09: this check no longer applies. The maintainer raised product feeds publicly on PR #2388
  and asked the docs to state the feed refusals and the webhook row; spec D27, FR-087, FR-088.)*
- Changesets: `product-visibility-rules-no-fixed-price-marker`, `202-admin-ui`, `202-order-quote-line-checks`,
  `202-admin-kit-product-visibility-restricted` are all `minor`; no `major` in any `.changeset/202-*.md`. They cover contracts,
  PVR, catalog, quote_requests, orders, admin-kit, mod-i18n (and admin-users for the earlier block). No touched package is missing.

## Notes (no action blocks acceptance)
- **[note]** The `dco` workflow fails on the fork on every push (its push checkout lacks `origin/master`); infrastructure, not
  a finding. The local check you ran (`dco-signoff.ts origin/master HEAD`: 397 commits, 0 findings) is a report I did not repeat.
- **[note]** Spec US3-3 says "offer product search"; the marker is in the quote screens' product picker and browser (Create)
  and the picker (Modify). Same surface, different words; no amendment.
- **[note]** Tasks heading of checkpoint 3b was already marked with the tick in `tasks.md`; it stays.

## Conditions
1. **Human browser checks (3b)**: legibility of the marker badge (not read as the *Inactive* badge), Polish fit at 360 px of the
   row note and the bar reason beside the sticky actions, focus landing clear of the sticky bar after a refused save,
   screen-reader announcement of the preview status region and the button reason.
2. **Closed 2026-12-07**: the owner confirmed the copy (decisions 2, 6), the Modify rule (decision 1), Save / Create disabled while a marked
   line remains (decision 3) and the failed marker read after a committed write (decision 4) — spec D23 – D26, FR-043. FR-043 now carries the Modify sentence.
3. The OpenAPI baseline contract test needs Postgres: accepted on the fork CI (green); re-confirm on the next CI run on the tip.

## Evidence run by me
- `admin`: all of `test/kit` plus the quote and order `no-fixed-price`, `visibility-refusal` and `product-browser` files:
  102 files, 1193 tests, 0 failed.
- `mod-quote-requests`: `rfq-admin-service-no-fixed-price`, `-marker-log-fallback`, `admin-product-visibility` — 22 tests green.
- `mod-product-visibility-rules`: `admin-visibility-scope.test.ts` — 22 tests green.
- Read: spec FR-037, FR-040 – FR-043, Q3, OQ-12, US1-14, US3-3 – US3-5, SC-003; tasks T085 – T088, T087a, T087b with build
  notes; the four changesets; the docs diffs for PVR, orders, quote_requests, 0.114.0 (en); grep checks named above.
- Reported, not re-run by me: fork CI (623 tests incl. the DB-backed contract, off-state, catalog visibility-list and OpenAPI
  baseline tests), the reviews of 3b, the follow-up no-DB runs. Not read line by line: the Polish 0.114.0 and PVR pl passages
  (checked that the pl copy has the same additions in the diff stat, and the pl i18n keys named above).
